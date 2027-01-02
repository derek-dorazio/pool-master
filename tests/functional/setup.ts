import path from 'node:path';
import fs from 'node:fs';
import { z } from 'zod';
import { PrismaClient, type Prisma } from '@prisma/client';
import { separateRelationLoads } from '../../packages/core-api/src/core/relation-load-strategy';
import { createClient, createConfig, type Client } from '@poolmaster/contract/sdk';
import { FIXTURE_EDITION_EVENTS } from '../support/event-edition';
import { automaticResettlesDueNow } from '../support/automatic-resettle';
import { deleteMatchesAndOverrides } from '../support/override-held-deletes';
import { adaptersOver, seedUnit } from '../support/adapters-over';
import { systemJobRequests } from '../support/failed-jobs';
import { closeLeagueChampionshipYearJob } from '../../packages/core-api/src/modules/championship/year-close-job-requests';
import { activateEventContestsJob } from '../../packages/core-api/src/modules/events/event-contests-job-requests';
const FUNCTIONAL_TEST_EMAIL_DOMAIN = '@functional.test';

const FunctionalServerStateSchema = z.object({
  pid: z.number(),
  port: z.number(),
  baseUrl: z.string(),
  runId: z.string(),
});
export type FunctionalServerState = z.infer<typeof FunctionalServerStateSchema>;

export interface FunctionalErrorExpectation {
  status: number;
  code: string;
}

function getStateFilePath(): string {
  const configuredPath = process.env.FUNCTIONAL_SERVER_STATE_FILE;
  if (configuredPath) {
    return configuredPath;
  }

  const invocationId = process.env.FUNCTIONAL_INVOCATION_ID;
  if (invocationId) {
    return path.join(
      process.cwd(),
      'coverage',
      'service-functional-api',
      'runs',
      invocationId,
      'server-state.json',
    );
  }

  return path.join(
    process.cwd(),
    'coverage',
    'service-functional-api',
    'server-state.json',
  );
}

let prisma: PrismaClient | undefined;
const DAEMON_STATE_FILE_PATH = path.join(
  process.cwd(),
  'coverage',
  'service-functional-api',
  'daemon',
  'server-state.json',
);

function readStateFile(filePath: string): Partial<FunctionalServerState> | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }

  try {
    return FunctionalServerStateSchema.partial().parse(JSON.parse(fs.readFileSync(filePath, 'utf8')));
  } catch {
    return null;
  }
}

function readState(): FunctionalServerState {
  const stateFilePath = getStateFilePath();
  const parsed = readStateFile(stateFilePath)
    ?? (() => {
      const daemonState = readStateFile(DAEMON_STATE_FILE_PATH);
      if (!daemonState) {
        return null;
      }

      const runId = process.env.FUNCTIONAL_RUN_ID;
      return {
        ...daemonState,
        runId: typeof runId === 'string' && runId.length > 0
          ? runId
          : daemonState.runId,
      } satisfies Partial<FunctionalServerState>;
    })();

  if (
    !parsed ||
    typeof parsed.pid !== 'number' ||
    typeof parsed.port !== 'number' ||
    typeof parsed.baseUrl !== 'string' ||
    typeof parsed.runId !== 'string'
  ) {
    throw new Error(
      `Functional server state file not found at ${stateFilePath}. ` +
        'Did the functional global setup run?',
    );
  }

  return parsed as FunctionalServerState;
}

export function getFunctionalServerState(): FunctionalServerState {
  return readState();
}

export function getFunctionalRunId(): string {
  return readState().runId;
}

export function getFunctionalBaseUrl(): string {
  return readState().baseUrl;
}

/**
 * A write to one event: a slot's status change (a COMPLETED or CANCELLED slot settles its contests in
 * jobs, 18.A), its release (each template contest takes the edition in a job, #1318), or a game's
 * result, late quarter score or cancellation (its squares contests settle in a job, #1460).
 */
const EVENT_WRITE_PATH = /\/api\/v1\/events\/([^/]+)\//;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JOB_WAIT_MS = 30_000;
const JOB_POLL_MS = 50;

type JobWhere = Prisma.BackgroundJobWhereInput;

/**
 * Waits until the jobs `where` names have run. A job that fails, or is still waiting after
 * JOB_WAIT_MS, fails the test with its last error. Callers name only the jobs queued since their
 * write was sent, or jobs scoped to the contests the write's event covers, so an earlier test's
 * failed job never fails a later one.
 */
async function awaitJobs(what: string, where: JobWhere): Promise<void> {
  const database = getFunctionalPrisma();
  const deadline = Date.now() + JOB_WAIT_MS;
  for (;;) {
    const unfinished = await database.backgroundJob.findMany({
      where: { ...where, status: { in: ['QUEUED', 'RUNNING'] } },
      select: { status: true },
    });
    const failed = await database.backgroundJob.findFirst({
      where: { ...where, OR: [{ status: 'FAILED' }, { status: 'QUEUED', attempts: { gt: 0 } }] },
      select: { lastError: true },
    });
    if (failed) throw new Error(`${what} failed: ${failed.lastError ?? 'no error recorded'}`);
    if (unfinished.length === 0) return;
    if (Date.now() > deadline) throw new Error(`${what} was still ${unfinished[0]?.status} after ${JOB_WAIT_MS} ms`);
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_MS));
  }
}

/**
 * Waits until no job of these events is queued to run now or running (#3555): what a clean-up
 * calls before it deletes the events' rows, so it never deletes from under a job the file's own
 * writes queued (a tiebreaker refresh moving a slot onto a Game the clean-up deletes deadlocks with
 * it). A job's failure is the test's business, not the clean-up's, so it does not throw on one.
 */
export async function awaitEventJobsStopped(sportEventIds: readonly string[]): Promise<void> {
  if (sportEventIds.length === 0) return;
  const database = getFunctionalPrisma();
  const deadline = Date.now() + JOB_WAIT_MS;
  const ofEvents: JobWhere = { OR: [{ sportEventId: { in: [...sportEventIds] } }, ...sportEventIds.map((id) => ({ payload: { path: ['sportEventId'], equals: id } }))] };
  for (;;) {
    const busy = await database.backgroundJob.count({
      where: { AND: [ofEvents, { OR: [{ status: 'RUNNING' }, { status: 'QUEUED', runAt: { lte: new Date() } }] }] },
    });
    if (busy === 0) return;
    if (Date.now() > deadline) throw new Error(`Events ${sportEventIds.join(', ')} still had ${String(busy)} jobs running after ${JOB_WAIT_MS} ms`);
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_MS));
  }
}

/**
 * Waits until no job of these sport leagues is queued to run now or running: what a clean-up calls
 * before it deletes leagues whose feed a test's write set syncing (removing an override that hands
 * a fact back to the feed queues the league's sync), so it never deletes from under that sync. A
 * job's failure is the test's business, not the clean-up's, so it does not throw on one.
 */
export async function awaitLeagueJobsStopped(sportLeagueIds: readonly string[]): Promise<void> {
  if (sportLeagueIds.length === 0) return;
  const database = getFunctionalPrisma();
  const deadline = Date.now() + JOB_WAIT_MS;
  const ofLeagues: JobWhere = { OR: [{ sportLeagueId: { in: [...sportLeagueIds] } }, ...sportLeagueIds.map((id) => ({ payload: { path: ['sportLeagueId'], equals: id } }))] };
  for (;;) {
    const busy = await database.backgroundJob.count({
      where: { AND: [ofLeagues, { OR: [{ status: 'RUNNING' }, { status: 'QUEUED', runAt: { lte: new Date() } }] }] },
    });
    if (busy === 0) return;
    if (Date.now() > deadline) throw new Error(`Sport leagues ${sportLeagueIds.join(', ')} still had ${String(busy)} jobs running after ${JOB_WAIT_MS} ms`);
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_MS));
  }
}

/**
 * Runs one league's year end (#2666) as the hourly championship year check queues it once the year
 * is past its settle date: a CLOSE_LEAGUE_CHAMPIONSHIP_YEAR job the server's runner picks up. The
 * check itself goes by the clock, which a scenario cannot move, so the scenario queues its job and
 * waits for that job by its id: a claim takes a job's dedupe key away (a retry has none), so a wait
 * by key ends the moment the runner claims it, before the year is closed (#2841). A scenario runs
 * it once every contest the year counts is final and its cups are crowned, which its event writes
 * wait for, so a year still open after it fails with what holds it.
 */
export async function runYearEnd(leagueId: string, championshipYear: number): Promise<void> {
  const database = getFunctionalPrisma();
  const { id } = await seedUnit(database, async () => adaptersOver(database).backgroundJobs.enqueueReturning(closeLeagueChampionshipYearJob(systemJobRequests(database), { leagueId, championshipYear })));
  await awaitJobs(`League ${leagueId}'s ${String(championshipYear)} year end`, { id });
  const closed = await database.leagueChampionshipYear.findUnique({ where: { leagueId_championshipYear: { leagueId, championshipYear } }, select: { id: true } });
  if (closed !== null) return;
  const [contests, openCups] = await Promise.all([
    database.contest.findMany({ where: { leagueId, championshipYear }, select: { name: true, status: true } }),
    database.cup.findMany({ where: { leagueId, status: 'OPEN', sportLeagueSeason: { championshipYear } }, select: { id: true } }),
  ]);
  throw new Error(`League ${leagueId}'s ${String(championshipYear)} year end left the year open: contests ${JSON.stringify(contests)}, open cups ${String(openCups.length)}`);
}

/**
 * A correction's automatic Re-settle of an event's slots (#3060), made due now, run by the server's
 * job runner as it would be half an hour on: waits for the slot jobs, then for the contest's own
 * Re-settle job they queue, which writes its standings. Answers how many slot jobs it made due. Waits
 * on the jobs, never on the clock, so a busy runner is not a timeout.
 */
export async function runAutomaticResettles(sportEventId: string, contestId: string): Promise<number> {
  const since = new Date();
  const madeDue = await automaticResettlesDueNow(getFunctionalPrisma(), { sportEventId });
  await awaitJobs(`Event ${sportEventId}'s Re-settles`, { type: 'RESETTLE_SLOT_CONTESTS', sportEventId, runAt: { lte: new Date() } });
  await awaitJobs(`Contest ${contestId}'s Re-settle`, { type: 'RESETTLE_CONTEST', payload: { path: ['contestId'], equals: contestId }, createdAt: { gte: since } });
  return madeDue;
}

/**
 * Waits until the jobs an event's write queued for its contests have run: taking them live when it
 * starts (#1952), settling them when a slot of it finishes (18.A), or a decided game's squares contests (each
 * slot's tiebreaker game is chosen in the write itself, #3117), then crowning the cups they finish and closing their years (#2036). The server runs these after the write answers, and the scenarios read the contests
 * next, as a member would once the jobs are done.
 */
async function awaitEventContestJobs(sportEventId: string, since: Date): Promise<void> {
  await awaitJobs(`Event ${sportEventId}'s contest jobs`, {
    type: { in: ['ACTIVATE_EVENT_CONTESTS', 'SETTLE_SLOT_CONTESTS', 'SETTLE_GAME_CONTESTS', 'SETTLE_GAME_CONTEST'] },
    payload: { path: ['sportEventId'], equals: sportEventId },
    AND: [{
      OR: [
        // A job this write queued that is due within the wait. A go-live job waiting for a later
        // lock is not: the go-live job a contest's opening queued can run just after this write is
        // sent, and queue itself for that lock then, after `since`.
        { createdAt: { gte: since }, runAt: { lte: new Date(Date.now() + JOB_WAIT_MS) } },
        // The event's go-live job to run now is deduplicated while it waits (#2946), so a write that
        // finds one an earlier write asked for (opening a contest asks for one) joins it, and that job
        // is older than this write: it is waited for whenever it was created, by its key while it
        // waits and once claimed (a claim takes the key away) while it runs. A go-live job waiting
        // for a later lock carries that time in its key and is not waited for until it runs.
        { dedupeKey: activateEventContestsJob(systemJobRequests(getFunctionalPrisma()), sportEventId).dedupeKey },
        { status: 'RUNNING' },
        // A claimed job that failed and waits for its retry has no key either: matched, so its error fails the write.
        { status: 'QUEUED', attempts: { gt: 0 } },
      ],
    }],
  });
  // A finished slot's job queues one settle job per contest covering it (18.A), which names no event.
  // A contest's settle job is deduplicated while it waits, so a write that finds one an earlier write
  // queued joins it, and that job is older than this write (#2874): the jobs of the contests the
  // event covers are waited for whenever they were created.
  // A path under /events/ that names no event (a Season's, say) covers no contest.
  const covering = UUID.test(sportEventId)
    ? await getFunctionalPrisma().contestSeasonSlot.findMany({
      where: { seasonSlot: { eventSlot: { sportEventId } } },
      select: { contestId: true },
      distinct: ['contestId'],
    })
    : [];
  await awaitJobs(`Event ${sportEventId}'s contest settle jobs`, {
    type: 'SETTLE_CONTEST',
    AND: [{
      OR: [
        { createdAt: { gte: since } },
        ...covering.map(({ contestId }) => ({ payload: { path: ['contestId'], equals: contestId } })),
      ],
    }],
  });
  // A contest gone final or a slot finished can crown its cups (#2036). No event closes a championship year (#2666).
  await awaitJobs(`Event ${sportEventId}'s cup crowning jobs`, { type: 'CROWN_DUE_CUPS', createdAt: { gte: since } });
}

/** When each write was sent: the jobs it queued are the ones created since. */
const writeSentAt = new WeakMap<Request, Date>();

/**
 * A successful write answers only once the jobs it queued for what the scenarios read next have
 * run: an event's contest jobs. A board needs no job: the next read computes it (#3114).
 */
function waitingForQueuedJobs(client: Client): Client {
  client.interceptors.request.use((request: Request) => {
    if (request.method !== 'GET') writeSentAt.set(request, new Date());
    return request;
  });
  client.interceptors.response.use(async (response: Response, request: Request) => {
    const sentAt = writeSentAt.get(request);
    if (!sentAt || !response.ok) return response;
    const write = EVENT_WRITE_PATH.exec(new URL(request.url).pathname);
    if (write?.[1]) await awaitEventContestJobs(decodeURIComponent(write[1]), sentAt);
    return response;
  });
  return client;
}

export function getSdkClient(): Client {
  return waitingForQueuedJobs(createClient(
    createConfig({
      baseUrl: getFunctionalBaseUrl(),
      throwOnError: true,
    }),
  ));
}

export function createAuthenticatedClient(accessToken: string): Client {
  const client = createClient(
    createConfig({
      baseUrl: getFunctionalBaseUrl(),
      throwOnError: true,
    }),
  );

  client.interceptors.request.use((request: Request) => {
    request.headers.set('Authorization', `Bearer ${accessToken}`);
    return request;
  });

  return waitingForQueuedJobs(client);
}

/** The refresh token an answer set as a cookie: no answer's body carries it. */
export function refreshCookieOf(response: Response): string {
  const value = response.headers.getSetCookie().map((cookie) => /^poolmaster_refresh=([^;]+)/.exec(cookie)?.[1]).find((found) => found !== undefined);
  if (value === undefined) throw new Error('The answer set no refresh cookie');
  return decodeURIComponent(value);
}

export function createCookieSessionClient(session: {
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
}, options?: {
  includeCsrfHeader?: boolean;
}): Client {
  const client = createClient(
    createConfig({
      baseUrl: getFunctionalBaseUrl(),
      throwOnError: true,
    }),
  );

  const cookieHeader = [
    `poolmaster_access=${encodeURIComponent(session.accessToken)}`,
    `poolmaster_refresh=${encodeURIComponent(session.refreshToken)}`,
    `poolmaster_csrf=${encodeURIComponent(session.csrfToken)}`,
  ].join('; ');

  client.interceptors.request.use((request: Request) => {
    request.headers.set('Cookie', cookieHeader);
    if (options?.includeCsrfHeader !== false) {
      request.headers.set('X-CSRF-Token', session.csrfToken);
    }
    return request;
  });

  return waitingForQueuedJobs(client);
}

export function getFunctionalPrisma(): PrismaClient {
  if (!prisma) {
    prisma = separateRelationLoads(new PrismaClient());
  }
  return prisma;
}

export async function disconnectFunctionalPrisma(): Promise<void> {
  if (prisma) {
    await prisma.$disconnect();
    prisma = undefined;
  }
}

async function cleanupContestArtifacts(
  database: PrismaClient,
  contestIds: string[],
): Promise<void> {
  if (contestIds.length === 0) {
    return;
  }

  await database.contestEntryPick.deleteMany({
    where: {
      entry: {
        contestId: {
          in: contestIds,
        },
      },
    },
  });
  // A whole-Season contest's picks are of Season teams (#3075), in their own table.
  await database.contestEntrySeasonTeamPick.deleteMany({ where: { entry: { contestId: { in: contestIds } } } });
  // The golf extension cascades from the core standing.
  await database.contestEntryStanding.deleteMany({
    where: {
      contestId: {
        in: contestIds,
      },
    },
  });
  await database.contestEntry.deleteMany({
    where: {
      contestId: {
        in: contestIds,
      },
    },
  });
  await database.contestConfiguration.deleteMany({
    where: {
      contestId: {
        in: contestIds,
      },
    },
  });
  await database.contest.deleteMany({
    where: {
      id: {
        in: contestIds,
      },
    },
  });
}

async function cleanupSportEventParticipantArtifacts(
  database: PrismaClient,
  sportEventParticipantIds: string[],
): Promise<void> {
  if (sportEventParticipantIds.length === 0) {
    return;
  }

  await database.contestEntryPick.deleteMany({
    where: {
      sportEventParticipantId: {
        in: sportEventParticipantIds,
      },
    },
  });
  // Matches name field rows and each other with RESTRICT foreign keys, so the whole bracket of
  // an event goes before its teams.
  await deleteMatchesAndOverrides(database, {
    sportEvent: {
      sportEventParticipants: { some: { id: { in: sportEventParticipantIds } } },
    },
  });
  await database.sportEventParticipantStanding.deleteMany({
    where: {
      sportEventParticipantId: {
        in: sportEventParticipantIds,
      },
    },
  });
  await database.sportEventSlotParticipantValuation.deleteMany({
    where: {
      sportEventParticipantId: {
        in: sportEventParticipantIds,
      },
    },
  });
  // A field row's overrides restrict its delete (#3499): they go first.
  await database.adminOverride.deleteMany({ where: { sportEventParticipantId: { in: sportEventParticipantIds } } });
  await database.sportEventParticipant.deleteMany({
    where: {
      id: {
        in: sportEventParticipantIds,
      },
    },
  });
}

export async function cleanupFunctionalData(): Promise<void> {
  const database = getFunctionalPrisma();

  const users = await database.user.findMany({
    where: {
      email: {
        endsWith: FUNCTIONAL_TEST_EMAIL_DOMAIN,
      },
    },
    select: {
      id: true,
    },
  });
  const userIds = users.map((user) => user.id);
  // The suite's events are each on a fixture edition (#2004: an event names no provider of its own).
  const providerSportEvents = await database.sportEvent.findMany({
    where: FIXTURE_EDITION_EVENTS,
    select: {
      id: true,
    },
  });
  const providerSportEventIds = providerSportEvents.map((event) => event.id);
  const providerSportEventParticipants = providerSportEventIds.length > 0
    ? await database.sportEventParticipant.findMany({
        where: {
          sportEventId: {
            in: providerSportEventIds,
          },
        },
        select: {
          id: true,
          participantId: true,
        },
      })
    : [];
  const providerSportEventParticipantIds = providerSportEventParticipants.map(
    (participant) => participant.id,
  );
  const providerParticipantIds = [...new Set(
    providerSportEventParticipants.map((participant) => participant.participantId),
  )];
  const leagues = await database.league.findMany({
    // #202 — no `createdBy` arm. League creation always writes the creator's
    // COMMISSIONER membership, so the membership filter already covers them.
    where: {
      memberships: {
        some: {
          userId: {
            in: userIds,
          },
        },
      },
    },
    select: {
      id: true,
    },
  });
  const leagueIds = leagues.map((league) => league.id);
  const contests = await database.contest.findMany({
    where: {
      OR: [
        {
          leagueId: {
            in: leagueIds,
          },
        },
        {
          seasonSlots: { some: { seasonSlot: { eventSlot: { sportEventId: { in: providerSportEventIds } } } } },
        },
      ],
    },
    select: {
      id: true,
    },
  });
  const contestIds = contests.map((contest) => contest.id);

  await cleanupContestArtifacts(database, contestIds);

  if (leagueIds.length > 0) {
    // The outbox keeps an email when what it is about goes, so the test leagues' emails go first.
    await database.emailMessage.deleteMany({
      where: {
        leagueId: {
          in: leagueIds,
        },
      },
    });
    await database.leagueInvitation.deleteMany({
      where: {
        leagueId: {
          in: leagueIds,
        },
      },
    });
    await database.leagueMembership.deleteMany({
      where: {
        leagueId: {
          in: leagueIds,
        },
      },
    });
    await database.squadMembership.deleteMany({
      where: {
        leagueId: {
          in: leagueIds,
        },
      },
    });
    await database.squadOwnerInvitation.deleteMany({
      where: {
        leagueId: {
          in: leagueIds,
        },
      },
    });
    // A closed year's standings and finishes, and a cup's, restrict their teams' delete (#4017): they go first.
    await database.leagueChampionshipYear.deleteMany({ where: { leagueId: { in: leagueIds } } });
    await database.cup.deleteMany({ where: { leagueId: { in: leagueIds } } });
    await database.squad.deleteMany({
      where: {
        leagueId: {
          in: leagueIds,
        },
      },
    });
    await database.league.deleteMany({
      where: {
        id: {
          in: leagueIds,
        },
      },
    });
  }
  await cleanupSportEventParticipantArtifacts(database, providerSportEventParticipantIds);
  if (providerSportEventIds.length > 0) {
    // A run names a Provider row (#2040), so the test's runs are the ones of its events, gone first.
    await database.providerSyncRun.deleteMany({ where: { sportEventId: { in: providerSportEventIds } } });
    await database.sportEvent.deleteMany({
      where: {
        id: {
          in: providerSportEventIds,
        },
      },
    });
  }
  if (providerParticipantIds.length > 0) {
    // A participant's overrides of its own facts restrict its delete (#3285): they go first.
    await database.adminOverride.deleteMany({ where: { participantId: { in: providerParticipantIds } } });
    await database.sportLeagueParticipantProviderMapping.deleteMany({
      where: {
        participantId: {
          in: providerParticipantIds,
        },
      },
    });
    await database.sportLeagueParticipant.deleteMany({
      where: {
        id: {
          in: providerParticipantIds,
        },
        sportEventParticipants: {
          none: {},
        },
        providerMappings: {
          none: {},
        },
      },
    });
  }
  // Sports are migration reference data: a participant's sport row stays when its last test
  // participant goes, or every suite after this one finds no sport to load into.
  if (userIds.length > 0) {
    await database.refreshToken.deleteMany({
      where: {
        userId: {
          in: userIds,
        },
      },
    });
    await database.passwordResetToken.deleteMany({
      where: {
        userId: {
          in: userIds,
        },
      },
    });
  }
  await database.platformRuntimeConfig.deleteMany();
  if (userIds.length > 0) {
    await database.user.deleteMany({
      where: {
        id: {
          in: userIds,
        },
      },
    });
  }
}

export function expectFunctionalError(
  result: { error: unknown; response?: Response | undefined; data?: unknown },
  expected: FunctionalErrorExpectation,
): void {
  expect(result.data).toBeUndefined();
  expect(result.response?.status).toBe(expected.status);

  // The standard envelope nests `{ code }` under `error`; a body that never reached the
  // error handler may carry `error` or `code` as a top-level string instead.
  const payload = z.object({ error: z.unknown(), code: z.unknown() }).partial().safeParse(result.error).data;
  const nestedError = z.object({ code: z.unknown() }).partial().safeParse(payload?.error).data;
  const actualCode =
    typeof nestedError?.code === 'string'
      ? nestedError.code
      : typeof payload?.error === 'string'
        ? payload.error
        : typeof payload?.code === 'string'
          ? payload.code
          : undefined;

  expect(actualCode).toBe(expected.code);
}

export function createFunctionalEmail(prefix = 'pilot'): string {
  const runId = getFunctionalRunId();
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return `functional-${runId}-${prefix}-${stamp}@functional.test`;
}
