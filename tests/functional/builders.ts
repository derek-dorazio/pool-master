import { createLeague, getEvent, loginUser, registerUser, setEventSlotStatus, type Client } from '@poolmaster/contract/sdk';
import { randomUUID } from 'node:crypto';
import type { ContestConfigTemplate } from '@prisma/client';
import { withCurrentSeason } from '../support/event-edition';
import { contestOnEvents, fixtureTemplateId, placeEventForTemplate } from '../support/contest-rows';
import { testSlotDefinitionId } from '../support/test-slots';
import { type LeagueStatus, entrySlotIdsOf, GamePickBasis, SeasonSlotStatus, SportEventStatus, TemplateCoverageMode, type ContestRules, type ContestType, type Sport } from '@poolmaster/shared/domain';
import {
  createAuthenticatedClient,
  createFunctionalEmail,
  getFunctionalPrisma,
  getSdkClient,
  refreshCookieOf,
} from './setup';
import { insertTestSportLeague } from '../support/test-sport-league';
import { inPlayOrder } from '../../packages/core-api/src/adapters/covered-slot-order';
import { COVERED_SLOT_PLAY_ORDER_SELECT } from '../../packages/core-api/src/adapters/season-slot-select';
import { copiedTemplateScoringConfigurationId, templateScoringConfigurationId } from '../support/scoring-configuration';
import { copiedTemplateRulesConfigurationId, newRulesConfigurationId, templateRulesConfigurationId } from '../support/rules-configuration';
import { typeDefinitionOf } from '../support/contest-type-definitions';

function describeSdkFailure(result: {
  response?: Response | undefined;
  error?: unknown;
}): string {
  const status = result.response?.status;
  const payload = result.error;
  const details = payload ? JSON.stringify(payload) : 'no error payload';
  return `status=${status ?? 'unknown'} payload=${details}`;
}

export interface RegisteredUserContext {
  client: Client;
  firstName: string;
  lastName: string;
  displayName: string;
  email: string;
  username: string;
  login: {
    tokens: {
      accessToken: string;
      csrfToken: string;
    };
    user: {
      id: string;
      email: string;
      username: string;
      firstName: string;
      lastName: string;
    };
  };
  /** The refresh token sign-in set as a cookie, for `createCookieSessionClient`. */
  refreshToken: string;
  password: string;
  registration: {
    tokens: {
      accessToken: string;
      csrfToken: string;
    };
    user: {
      id: string;
      email: string;
      username: string;
      firstName: string;
      lastName: string;
    };
  };
  token: string;
  userId: string;
}

export async function buildRegisteredUser(overrides?: {
  firstName?: string;
  lastName?: string;
  displayName?: string;
  email?: string;
  username?: string;
  password?: string;
}): Promise<RegisteredUserContext> {
  const email = overrides?.email ?? createFunctionalEmail('auth');
  const username = overrides?.username ?? email;
  const password = overrides?.password ?? 'FuncTest123!';
  const fallbackName = overrides?.displayName ?? 'Functional Pilot User';
  const [fallbackFirstName = 'Functional', ...fallbackLastParts] = fallbackName.split(/\s+/);
  const firstName = overrides?.firstName ?? fallbackFirstName;
  const lastName = overrides?.lastName ?? (fallbackLastParts.join(' ').trim() || 'User');
  const displayName = `${firstName} ${lastName}`;

  const registration = await registerUser({
    client: getSdkClient(),
    body: {
      username,
      email,
      password,
      firstName,
      lastName,
    },
  });

  const login = await loginUser({
    client: getSdkClient(),
    body: {
      identifier: username,
      password,
    },
  });

  const token = login.data.tokens.accessToken;
  const client = createAuthenticatedClient(token);

  return {
    client,
    firstName,
    lastName,
    displayName,
    email,
    username,
    login: login.data,
    refreshToken: refreshCookieOf(login.response),
    password,
    registration: registration.data,
    token,
    userId: registration.data.user.id,
  };
}

/** A new root admin's user id, for a test that sets something by hand as a root admin does below the API. */
export async function rootAdminUserId(): Promise<string> {
  const admin = await buildRegisteredUser({ displayName: 'Root Admin' });
  await promoteToRootAdmin(admin);
  return admin.userId;
}

/**
 * Promotes a user to root admin **and re-issues their session** (#213).
 *
 * Root-admin authority is read from the access-token claim on every surface now (access rule
 * A10), so writing `isRootAdmin: true` straight to the database does not affect a token already
 * in hand. Four suites had their own version of this; three of them promoted without the
 * re-login and only passed because `/admin/*` still re-read the user row. One rule, one place.
 *
 * Mutates the context in place, so callers keep using the same object.
 */
export async function promoteToRootAdmin(user: RegisteredUserContext): Promise<void> {
  await getFunctionalPrisma().user.update({
    where: { id: user.userId },
    data: { isRootAdmin: true },
  });

  const login = await loginUser({
    client: getSdkClient(),
    body: { identifier: user.username, password: user.password },
  });

  const token = login.data.tokens.accessToken;
  if (!token) {
    throw new Error(
      `Builder: could not re-issue a session after promoting ${user.userId} (${describeSdkFailure(login)})`,
    );
  }

  user.token = token;
  user.client = createAuthenticatedClient(token);
}

export async function buildLeagueWithCommissioner(overrides?: {
  firstName?: string;
  lastName?: string;
  displayName?: string;
  email?: string;
  username?: string;
  leagueName?: string;
  password?: string;
}): Promise<{
  league: {
    id: string;
    leagueCode: string;
    name: string;
    status: LeagueStatus;
    iconKey: string;
    createdAt?: string;
    description?: string | null;
    role?: string;
  };
  commissioner: RegisteredUserContext;
  commissionerClient: Client;
}> {
  const commissioner = await buildRegisteredUser({
    firstName: overrides?.firstName,
    lastName: overrides?.lastName,
    displayName: overrides?.displayName,
    email: overrides?.email,
    username: overrides?.username,
    password: overrides?.password,
  });

  const leagueResponse = await createLeague({
    client: commissioner.client,
    body: {
      name: overrides?.leagueName ?? 'Functional Pilot League',
      leagueCode: `FUNC${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`,
    },
  });

  return {
    league: leagueResponse.data.league,
    commissioner,
    commissionerClient: commissioner.client,
  };
}

/**
 * A contest row with no sporting event, written straight to the database. #245 retired the
 * event-less create that used to make these through the API; the one create now needs a
 * contest-ready event. Tests whose subject is entries, visibility or selection state rather
 * than creation — and contests on no event, such as these budget and snake ones — seed the rows create and "Open to league" leave behind: an OPEN contest members can
 * see and enter, and a configuration defaulting to one entry per team. `status: 'DRAFT'` seeds
 * the commissioner-only draft create itself writes (#117).
 */
/**
 * The template a functional contest is created from (#2014: every contest is made from one and
 * covers a slot it lists): the first event's league's default of the contest type. A run's own
 * test league has none, so it gets a copy of a seeded league's, of its sport where one has the
 * type, as the migration that adds a league seeds them (`placeEventsForTemplate` then fits it).
 * `setup.pickBasis` asks for a pick'em setup that is, or is not, scored against the spread:
 * whether a spread is offered is the template's scoring (#2016, #2018). `setup.templateKey` asks
 * for the seeded setup of that key, for a suite whose expected scores are that setup's.
 */
export async function contestTemplateFor(
  sportEventIds: readonly string[],
  contestType: ContestType,
  setup: { pickBasis?: GamePickBasis; templateKey?: string } = {},
): Promise<string> {
  const prisma = getFunctionalPrisma();
  const firstId = sportEventIds.at(0);
  if (firstId === undefined) throw new Error('fixture: a contest template needs an event');
  const first = await prisma.sportEvent.findUniqueOrThrow({ where: { id: firstId }, select: { sportLeagueId: true, sportLeague: { select: { sportId: true } } } });
  const order = [{ isDefault: 'desc' as const }, { sortOrder: 'asc' as const }, { id: 'asc' as const }];
  const configWhere = {
    ...(setup.pickBasis !== undefined && { scoringConfiguration: { gamePoints: { pickBasis: setup.pickBasis } } }),
    ...(setup.templateKey !== undefined && { templateKey: setup.templateKey }),
  };
  // The league's template listing a slot the events play (a playoff survivor rather than the
  // regular season's), else its default.
  const [owned, played] = await Promise.all([
    prisma.contestConfigTemplate.findMany({ where: { sportLeagueId: first.sportLeagueId, contestType, active: true, ...configWhere }, orderBy: order, select: { id: true, slots: { select: { sportLeagueCompetitionSlotId: true } } } }),
    prisma.sportEventSlot.findMany({ where: { sportEventId: { in: [...sportEventIds] } }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } }),
  ]);
  const playedDefinitionIds = new Set(played.map((slot) => slot.seasonSlot.sportLeagueCompetitionSlotId));
  const own = owned.find((template) => template.slots.some((slot) => playedDefinitionIds.has(slot.sportLeagueCompetitionSlotId))) ?? owned.at(0);
  if (own !== undefined) return placedTemplate(sportEventIds, own.id);
  // Against-the-spread setups are seeded switched off until a feed sends spreads (#2360); the
  // scoring is still exercised on a run's switched-on copy of one.
  const seeded = { contestType, ...(setup.pickBasis !== GamePickBasis.AGAINST_THE_SPREAD && { active: true }), sportLeague: { displayOrder: { not: null } }, ...configWhere };
  // The source's own id and timestamps are left out of the read, so the copy gets new ones.
  const omit = { id: true, createdAt: true, updatedAt: true } as const;
  const source = await prisma.contestConfigTemplate.findFirst({ where: { ...seeded, sportLeague: { ...seeded.sportLeague, sportId: first.sportLeague.sportId } }, orderBy: order, omit })
    ?? await prisma.contestConfigTemplate.findFirstOrThrow({ where: seeded, orderBy: order, omit });
  return copiedTemplate(sportEventIds, source);
}

/**
 * A copy of the seeded template `templateKey` in the first event's league, fitted to the events: a
 * run's own test league holds no templates, so a suite that checks a particular seeded setup (its
 * scoring table, its tiers) plays a copy of it, as the migration that adds a league seeds them.
 */
export async function copyOfSeededTemplate(sportEventIds: readonly string[], templateKey: string): Promise<string> {
  const omit = { id: true, createdAt: true, updatedAt: true } as const;
  // The seeded row, never an earlier run's copy, which keeps its key.
  return copiedTemplate(sportEventIds, await getFunctionalPrisma().contestConfigTemplate.findFirstOrThrow({ where: { templateKey }, orderBy: { createdAt: 'asc' }, omit }));
}

/** A copy of the template `templateId` in the first event's league, fitted to the events, as `copyOfSeededTemplate` copies one by key. */
export async function copyOfTemplate(sportEventIds: readonly string[], templateId: string): Promise<string> {
  const omit = { id: true, createdAt: true, updatedAt: true } as const;
  return copiedTemplate(sportEventIds, await getFunctionalPrisma().contestConfigTemplate.findUniqueOrThrow({ where: { id: templateId }, omit }));
}

async function copiedTemplate(
  sportEventIds: readonly string[],
  source: Omit<ContestConfigTemplate, 'id' | 'createdAt' | 'updatedAt'>,
): Promise<string> {
  const prisma = getFunctionalPrisma();
  const firstId = sportEventIds.at(0);
  if (firstId === undefined) throw new Error('fixture: a contest template needs an event');
  const { sportLeagueId } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: firstId }, select: { sportLeagueId: true } });
  // The copy is a new row of the event's league: its own id and timestamps, and no slots yet. One
  // over several events covers each one's listed slot.
  const copy = await prisma.contestConfigTemplate.create({
    data: {
      ...source, sportLeagueId, active: true,
      // The copy keeps the seeded template's tiebreaker and rules, on configurations of its own (#2018, #2120).
      scoringConfigurationId: await copiedTemplateScoringConfigurationId(prisma, source.scoringConfigurationId),
      rulesConfigurationId: await copiedTemplateRulesConfigurationId(prisma, source.rulesConfigurationId),
      ...(sportEventIds.length > 1 && { coverageMode: TemplateCoverageMode.ALL_LISTED }),
    },
    select: { id: true },
  });
  return placedTemplate(sportEventIds, copy.id);
}

/**
 * Fits the template to the events for a contest made from it (#2014): a template listing no slot
 * (a run's copy of a league's setups) lists the events' slot definitions, and each event is put
 * in a slot the template lists unless it holds one (`placeEventForTemplate`).
 */
export async function placeEventsForTemplate(sportEventIds: readonly string[], templateId: string): Promise<void> {
  const prisma = getFunctionalPrisma();
  const template = await prisma.contestConfigTemplate.findUniqueOrThrow({ where: { id: templateId }, select: { sportLeagueId: true, slots: { select: { id: true } } } });
  if (template.slots.length === 0) {
    const slots = await prisma.sportEventSlot.findMany({ where: { sportEventId: { in: [...sportEventIds] } }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } });
    const definitionIds = new Set(slots.map((slot) => slot.seasonSlot.sportLeagueCompetitionSlotId));
    await prisma.contestConfigTemplateSlot.createMany({
      data: [...definitionIds].map((sportLeagueCompetitionSlotId) => ({ sportLeagueId: template.sportLeagueId, templateId, sportLeagueCompetitionSlotId })),
    });
  }
  for (const sportEventId of sportEventIds) {
    await placeEventForTemplate(prisma, sportEventId, templateId);
  }
}

/** The template, once fitted to the events (`placeEventsForTemplate`). */
export async function placedTemplate<Id extends string | undefined>(sportEventIds: readonly string[], templateId: Id): Promise<Id> {
  if (templateId !== undefined) await placeEventsForTemplate(sportEventIds, templateId);
  return templateId;
}

export async function seedContestFixture(leagueId: string, options: {
  name: string;
  contestType: ContestType;
  status?: 'DRAFT' | 'OPEN';
  configuration?: {
    maxEntriesPerSquad?: number;
    /**
     * The contest's typed rules (#479, #93). The selection room reads the roster from here:
     * without them a room has a roster of 0 and refuses every pick as unconfigured.
     */
    rules?: ContestRules;
  };
}): Promise<{ contestId: string }> {
  const prisma = getFunctionalPrisma();
  // A contest is in a Season (#2014); one seeded before its event takes the event's when it is
  // attached (`attachContestEvent`), so any 2026 Season holds it meanwhile: the attach writes the
  // event's Season and year over it, whatever year the run is in.
  const season = await prisma.sportLeagueSeason.findFirstOrThrow({ where: { championshipYear: 2026 }, orderBy: { id: 'asc' }, select: { id: true, sportLeagueId: true, championshipYear: true } });
  const contest = await prisma.contest.create({
    data: {
      leagueId,
      sportLeagueSeasonId: season.id,
      championshipYear: season.championshipYear,
      name: options.name,
      status: options.status ?? 'OPEN',
      contestType: options.contestType,
    },
  });
  const templateId = await fixtureTemplateId(prisma, { sportLeagueId: season.sportLeagueId, contestType: options.contestType });
  const { rules, ...configuration } = options.configuration ?? {};
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await templateScoringConfigurationId(prisma, templateId),
      // The rules given, else the template's (#2120).
      rulesConfigurationId: rules === undefined ? await templateRulesConfigurationId(prisma, templateId) : await newRulesConfigurationId(prisma, rules),
      contestId: contest.id,
      templateId,
      maxEntriesPerSquad: 1,
      ...configuration,
    },
  });
  return { contestId: contest.id };
}

/**
 * Adds `sportEventId` to the end of a seeded contest's events (#713), as "Events in this
 * contest" does: every entry the contest already has gets a DRAFT status in the new event.
 * Fixtures that enter a contest before it has an event, so the entry does not wait on a loaded
 * field, attach the event with this afterwards.
 */
export async function attachContestEvent(contestId: string, sportEventId: string): Promise<void> {
  const prisma = getFunctionalPrisma();
  const { sportLeagueSeasonId, championshipYear, seasonSlots } = await contestOnEvents(prisma, [sportEventId]);
  // A contest seeded with no event takes its first event's Season, and that Season's year (#2014).
  if (await prisma.contestSeasonSlot.count({ where: { contestId } }) === 0) {
    await prisma.contest.update({ where: { id: contestId }, data: { sportLeagueSeasonId, championshipYear } });
  }
  await prisma.contestSeasonSlot.createMany({
    data: seasonSlots.create.map((slot) => ({ contestId, sportLeagueSeasonId, ...slot })),
  });
  // Each entry gets its rows on the contest's entry slots, as covering a slot gives them (#2016).
  const contest = await prisma.contest.findUniqueOrThrow({
    where: { id: contestId },
    select: { contestType: true, seasonSlots: { select: { id: true, seasonSlot: { select: COVERED_SLOT_PLAY_ORDER_SELECT } } } },
  });
  const rowSlotIds = entrySlotIdsOf({ typeDefinition: typeDefinitionOf(contest.contestType), coveredSlots: inPlayOrder(contest.seasonSlots).map((slot, playOrder) => ({ contestSeasonSlotId: slot.id, playOrder })) });
  const entries = await prisma.contestEntry.findMany({ where: { contestId }, select: { id: true } });
  await prisma.contestEntrySlot.createMany({
    data: entries.flatMap((entry) => rowSlotIds.map((contestSeasonSlotId) => ({ contestEntryId: entry.id, contestId, contestSeasonSlotId }))),
    skipDuplicates: true,
  });
}

/**
 * A run's own sport league, standing in for one a migration adds: a test data file loads into a
 * league the site has and never creates one, so a suite that loads a file under a tagged league
 * name adds that league first, playing as its sport's leagues do. Returns its id.
 */
export async function addRunSportLeague(sport: Sport, name: string): Promise<string> {
  // A migration adds a league with its Seasons and slot definitions; this year's Season stands in
  // for them, made current, with one definition (TEST_EVENT) a test slot can play.
  const { id } = await insertTestSportLeague(getFunctionalPrisma(), { sport, name });
  const seasonId = await withCurrentSeason(getFunctionalPrisma(), id);
  await testSlotDefinitionId(getFunctionalPrisma(), id, seasonId);
  return id;
}

/**
 * Makes `championshipYear`'s Season the league's current one, for a test that creates events
 * through the API in that year: a new event goes in its league's current Season (#2003), which
 * the daily recompute sets on a real site. Functional suites run one at a time, so moving a shared
 * league's current Season reaches no other test. Returns the league id.
 */
export async function inCurrentSeason(sportLeagueId: string, championshipYear: number): Promise<string> {
  const seasonId = await withCurrentSeason(getFunctionalPrisma(), sportLeagueId, championshipYear);
  await testSlotDefinitionId(getFunctionalPrisma(), sportLeagueId, seasonId);
  return sportLeagueId;
}

/**
 * The slots a test sets by hand to take a test event to `toStatus` (#2013), as a root admin does in
 * the event's Slots tab: In Progress starts its first slot when none has started, Completed
 * completes every slot that is not yet complete or cancelled. A slot its results have already moved
 * is left to them.
 */
function testSlotsToSet<Slot extends { status: SeasonSlotStatus; allowedStatusMoves: readonly SeasonSlotStatus[] }>(
  slots: readonly Slot[],
  toStatus: typeof SportEventStatus.IN_PROGRESS | typeof SportEventStatus.COMPLETED,
): Slot[] {
  const movable = slots.filter((slot) => slot.allowedStatusMoves.includes(toStatus));
  if (toStatus === SportEventStatus.COMPLETED) return movable;
  return slots.some((slot) => slot.status !== SeasonSlotStatus.SCHEDULED) ? [] : movable.slice(0, 1);
}

/**
 * Plays an event forward as a root admin does by hand (#2013), through the slots `testSlotsToSet`
 * names. The event follows its slots in the same request; one whose
 * automatic lifecycle is on may already be following its results in a job, so the test waits for
 * it. Answers the event's last response.
 */
export async function setEventSlotsStatus(client: Client, eventId: string, toStatus: typeof SportEventStatus.IN_PROGRESS | typeof SportEventStatus.COMPLETED) {
  const read = await getEvent({ throwOnError: false, client, path: { eventId } });
  if (!read.data) throw new Error(`Could not read event ${eventId}: ${JSON.stringify(read.error)}`);
  let response: Awaited<ReturnType<typeof getEvent>> = read;
  for (const slot of testSlotsToSet(read.data.event.slots, toStatus)) {
    const set = await setEventSlotStatus({ throwOnError: false, client, path: { eventId, seasonSlotId: slot.id }, body: { toStatus } });
    if (!set.data) throw new Error(`Could not set slot ${slot.id} to ${toStatus}: ${JSON.stringify(set.error)}`);
    // The move answers what it did; the event as it stands after is read through its own route.
    response = await getEvent({ client, path: { eventId } });
  }
  // The event follows its slots in the move's own unit of work (#3111), so the read above is final.
  return response;
}
