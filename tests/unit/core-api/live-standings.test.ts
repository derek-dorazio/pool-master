/**
 * Live standings emails (#877, catalog rows E2 to E6): when a stroke-play round counts as
 * finished, which standings email is due, who gets it, what it shows, and that a second check
 * never sends one twice. The contest world is in memory and the leaderboard is a fixed board;
 * the email service is the real one over an in-memory outbox, so the tests assert on the emails
 * recorded.
 */
import { ContestLiveStandingsJobPayloadSchema, ContestStandingsMomentJobPayloadSchema, type ContestStandingsAbout } from '../../../packages/core-api/src/modules/notifications/live-standings-job-requests';
import { gameReadersOver, inMemoryMatchReads } from '../../support/in-memory-match-reads';
import { legacyMatch } from '../../support/match-sides';
import { sportPlay } from '../../support/sport-play';
import type { StandingsEmailPosition } from '@poolmaster/shared/db';
import {
  ContestStatus,
  LeagueMembershipStatus,
  LeagueRole,
  MatchStatus,
  GameSideStatus,
  PickOutcome,
  ParticipantStandingStatus,
  BackgroundJobType,
  ContestType,
  EmailSubjectKind,
  SeasonSlotStatus,
  SlotKind,
  Sport,
  SportEventParticipantStatus,
  SportEventStatus,
  SurvivorWeekOutcome,
  type Contest,
  type SportEventRound,
  type SportEventRoundMatchResults,
  firstCoveredSlotOfEvent,
} from '@poolmaster/shared/domain';
import type { BracketLeaderboardEntryRow } from '../../../packages/core-api/src/mappers/bracket-leaderboard.mapper';
import type { ContestLeaderboardEntryRow, ContestLeaderboardModel } from '../../../packages/core-api/src/mappers/contests.mapper';
import type { PickEmLeaderboardModel } from '../../../packages/core-api/src/mappers/pick-em-leaderboard.mapper';
import type { SurvivorLeaderboardModel } from '../../../packages/core-api/src/mappers/survivor-leaderboard.mapper';
import { EMAIL_SETTINGS, EmailService } from '../../../packages/core-api/src/modules/email';
import type { SportEventParticipantView } from '@poolmaster/shared/db';
import { LiveStandings } from '../../../packages/core-api/src/modules/notifications/live-standings';
import { BackgroundJobQueue, BackgroundJobRunner } from '../../../packages/core-api/src/modules/background-jobs';
import { contestLiveStandingsJobHandler, contestStandingsMomentJobHandler, sportEventLiveStandingsJobHandler } from '../../../packages/core-api/src/modules/notifications/live-standings-job-handler';
import { DISCARD_BACKGROUND_JOB, QueuesJobs } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { calledVia, inMemoryBackgroundJobs, jobHandlers, testCurrentJobStart, type InMemoryBackgroundJobs, testJobStarts, viaJobHandler, TEST_JOB_START } from '../../support/in-memory-background-jobs';
import { lastFinishedMatchRound } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/finished-rounds';
import { lastFinishedRound } from '../../../packages/core-api/src/modules/scoring-families/stroke-play/finished-rounds';
import { fakeLogger, loggedEntries } from '../../support/fake-logger';
import { inMemoryEmailMessages, inMemoryEmailOptOuts, inMemoryEmailSuppressions, type InMemoryEmailMessages } from '../../support/in-memory-email-messages';
import { TEST_UNSUBSCRIBE, TEST_PLAN_ENTITLEMENTS } from '../../support/email-service';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { roundSlot } from '../../support/round-slots';
import { golfRound, golfStanding } from '../../support/golf-rounds';
import { expectDefined } from '../../support/expect-defined';
import { buildCoveredSlot, buildSportEventParticipantView } from '../../factories';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { endOfAnswer } from '../../support/job-answers';
import type { WholeSportEvent } from '../../support/sport-event-reads';

/** The covered slot an event's standings are kept on in the contest (#2016): the event's first. */
function slotOf(world: InMemoryContestWorld, contestId: string, sportEventId: string): string {
  return expectDefined(firstCoveredSlotOfEvent(expectDefined(world.contests.get(contestId)), sportEventId), 'the event\'s covered slot');
}

const MINUTE = 60_000;
const ROUND_1_DONE = new Date('2026-04-09T23:10:00.000Z');
const ROUND_2_DONE = new Date('2026-04-10T23:20:00.000Z');

function after(at: Date, minutes: number): Date {
  return new Date(at.getTime() + minutes * MINUTE);
}

interface RoundSpec {
  roundNumber: number;
  /** The round's FIELD Game side status: null while the golfer is still playing it. */
  status: GameSideStatus | null;
  completedAt?: Date | null;
  updatedAt?: Date;
  thru?: number | null;
}

/** One field row, with only what round detection and cut news read. */
function golfer(id: string, rounds: RoundSpec[], options: { standing?: ParticipantStandingStatus; withdrawn?: boolean } = {}): SportEventParticipantView {
  return buildSportEventParticipantView({
    entry: { id, status: options.withdrawn === true ? SportEventParticipantStatus.WITHDRAWN : SportEventParticipantStatus.ACTIVE },
    participant: { name: `Golfer ${id}` },
    standing: options.standing === undefined ? null : golfStanding({ sportEventParticipantId: id, scoreToPar: null, status: options.standing }),
    // Each round is the golfer's side in that round's FIELD Game (#2008), finished when its Game was.
    fieldResults: rounds.map((round) => golfRound({
      roundNumber: round.roundNumber,
      strokes: 70,
      scoreToPar: -2,
      thru: round.thru === undefined ? 18 : round.thru,
      status: round.status,
      completedAt: round.completedAt === undefined ? null : round.completedAt,
      updatedAt: round.updatedAt ?? new Date(0),
    })),
  });
}

function done(roundNumber: number, completedAt: Date): RoundSpec {
  return { roundNumber, status: GameSideStatus.FINISHED, completedAt };
}

const HOLES_PER_ROUND = 18;

describe('lastFinishedRound', () => {
  it('is nothing while any golfer still in the event is playing the only round started', () => {
    expect(lastFinishedRound([
      golfer('a', [done(1, ROUND_1_DONE)]),
      golfer('b', [{ roundNumber: 1, status: null, thru: 14 }]),
    ], HOLES_PER_ROUND)).toBeNull();
  });

  it('is the round every golfer has completed, finished when the last of them did', () => {
    expect(lastFinishedRound([
      golfer('a', [done(1, after(ROUND_1_DONE, -90))]),
      golfer('b', [done(1, ROUND_1_DONE)]),
    ], HOLES_PER_ROUND)).toEqual({ roundNumber: 1, finishedAt: ROUND_1_DONE });
  });

  it('reads a round with no completion time as finished when its score was last written, as an admin entering scores leaves it', () => {
    expect(lastFinishedRound([
      golfer('a', [{ roundNumber: 1, status: GameSideStatus.FINISHED, completedAt: null, updatedAt: ROUND_1_DONE }]),
      golfer('b', [done(1, after(ROUND_1_DONE, -30))]),
    ], HOLES_PER_ROUND)).toEqual({ roundNumber: 1, finishedAt: ROUND_1_DONE });
  });

  it('counts a round with every one of its holes scored as finished before its status catches up, and not one a hole short', () => {
    expect(lastFinishedRound([
      golfer('a', [{ roundNumber: 1, status: null, thru: 18, completedAt: null, updatedAt: ROUND_1_DONE }]),
    ], HOLES_PER_ROUND)?.roundNumber).toBe(1);
    expect(lastFinishedRound([
      golfer('a', [{ roundNumber: 1, status: null, thru: 17, completedAt: null, updatedAt: ROUND_1_DONE }]),
    ], HOLES_PER_ROUND)).toBeNull();
    expect(lastFinishedRound([
      golfer('a', [{ roundNumber: 1, status: null, thru: 9, completedAt: null, updatedAt: ROUND_1_DONE }]),
    ], 9)?.roundNumber).toBe(1);
  });

  it('is the last round the whole field finished while the next one is under way', () => {
    expect(lastFinishedRound([
      golfer('a', [done(1, ROUND_1_DONE), done(2, ROUND_2_DONE)]),
      golfer('b', [done(1, ROUND_1_DONE), { roundNumber: 2, status: null, thru: 9 }]),
    ], HOLES_PER_ROUND)).toEqual({ roundNumber: 1, finishedAt: ROUND_1_DONE });
  });

  it('leaves out golfers who are out of the event: cut, withdrawn or removed from the field', () => {
    expect(lastFinishedRound([
      golfer('a', [done(1, ROUND_1_DONE), done(2, ROUND_2_DONE), done(3, after(ROUND_2_DONE, 1440))]),
      golfer('cut', [done(1, ROUND_1_DONE), { roundNumber: 2, status: GameSideStatus.FINISHED, completedAt: ROUND_2_DONE }], { standing: ParticipantStandingStatus.ELIMINATED }),
      golfer('withdrew', [{ roundNumber: 1, status: GameSideStatus.DID_NOT_FINISH, thru: 7 }], { standing: ParticipantStandingStatus.WITHDRAWN }),
      golfer('removed', [], { withdrawn: true }),
    ], HOLES_PER_ROUND)?.roundNumber).toBe(3);
  });
});

/** The names of the slots a bracket's rounds are played in, first to final, as the test sets them (#2006). */
let slotNames: readonly string[] = [];

function game(roundNumber: number, status: MatchStatus, updatedAt: Date, extra: Partial<SportEventRoundMatchResults> & { completedAt?: Date | null } = {}): SportEventRoundMatchResults {
  // Each round in a slot of its own, named by the slot; the last the FINAL.
  const slot = roundSlot(roundNumber === slotNames.length ? SlotKind.FINAL : SlotKind.QUARTERFINAL, {
    seasonSlotId: `slot-${String(roundNumber)}`, name: slotNames[roundNumber - 1] ?? null,
  });
  return legacyMatch({ id: `game-${String(roundNumber)}`, roundNumber, status, updatedAt, scheduledDate: null, slot, advancesToMatchId: null, ...extra });
}

describe('lastFinishedMatchRound', () => {
  const DONE = new Date('2026-03-20T04:00:00.000Z');

  it('is nothing while any game of the only round started is still to be decided', () => {
    expect(lastFinishedMatchRound([game(1, MatchStatus.COMPLETED, DONE), game(1, MatchStatus.IN_PROGRESS, DONE)])).toBeNull();
  });

  it('is the highest round whose every game has a result or was cancelled', () => {
    expect(lastFinishedMatchRound([
      game(1, MatchStatus.COMPLETED, DONE),
      game(2, MatchStatus.COMPLETED, DONE),
      game(2, MatchStatus.CANCELLED, DONE),
      game(3, MatchStatus.SCHEDULED, DONE),
    ])).toBe(2);
  });

  it('is a round whose every game was cancelled, since none is left to play', () => {
    expect(lastFinishedMatchRound([game(1, MatchStatus.CANCELLED, DONE), game(1, MatchStatus.CANCELLED, DONE), game(2, MatchStatus.SCHEDULED, DONE)])).toBe(1);
  });
});

describe('LiveStandings.tellContest, the CONTEST_LIVE_STANDINGS job', () => {
  let world: InMemoryContestWorld;
  let jobRows: InMemoryBackgroundJobs;
  let outbox: InMemoryEmailMessages;
  let logger: ReturnType<typeof fakeLogger>;
  let fields: Map<string, SportEventParticipantView[]>;
  let boards: Map<string, ContestLeaderboardEntryRow[]>;
  let pickEmBoards: Map<string, PickEmLeaderboardModel>;
  let survivorBoards: Map<string, SurvivorLeaderboardModel>;
  let bracketBoards: Map<string, { entries: BracketLeaderboardEntryRow[] }>;
  let matches: Map<string, SportEventRoundMatchResults[]>;
  let positions: Map<string, number | null>;
  let failingContestId: string | null;
  /** Events whose Round rows the rounds read leaves out. */
  let missingRounds: Set<string>;
  let failure: unknown;
  let sportLeagueFound: boolean;
  /** The job table's clock: a job queued with no time is due at once on it, as the table's default is. */
  let jobClock: () => Date;

  beforeEach(() => {
    world = new InMemoryContestWorld();
    jobClock = () => new Date();
    jobRows = inMemoryBackgroundJobs(() => jobClock());
    outbox = inMemoryEmailMessages();
    logger = fakeLogger();
    fields = new Map();
    boards = new Map();
    pickEmBoards = new Map();
    survivorBoards = new Map();
    bracketBoards = new Map();
    matches = new Map();
    slotNames = ['First Round', 'Second Round', 'Sweet 16', 'Elite Eight', 'Final Four', 'National Championship'];
    positions = new Map();
    failingContestId = null;
    missingRounds = new Set();
    failure = new Error('leaderboard unavailable');
    sportLeagueFound = true;
  });

  /** The event's Round rows, as the rounds read returns them: one per round it counts or has matches in. */
  function roundsOf(sportEventId: string): SportEventRound[] {
    if (missingRounds.has(sportEventId)) return [];
    const roundCount = Math.max(world.sportEvents.get(sportEventId)?.roundCount ?? 0, ...(matches.get(sportEventId) ?? []).map((match) => match.roundNumber));
    return Array.from({ length: roundCount }, (_, index) => ({
      id: roundIdOf(sportEventId, index + 1),
      sportEventId,
      roundNumber: index + 1,
      scheduledDate: new Date('2026-01-01T00:00:00.000Z'),
      scheduledEndAt: null,
      slot: roundSlot(SlotKind.TOURNAMENT),
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    }));
  }

  function roundIdOf(sportEventId: string, roundNumber: number): string {
    return `${sportEventId}-round-${String(roundNumber)}`;
  }

  /** What the email is about. */
  function aboutOf(email: { id: string }) {
    return outbox.abouts.get(email.id);
  }

  /** The moments a contest's check answers, one CONTEST_STANDINGS_MOMENT job each (#3069). */
  function momentsOf(answer: unknown): ContestStandingsAbout[] {
    return answer instanceof QueuesJobs ? answer.jobs.map((job) => ContestStandingsMomentJobPayloadSchema.parse(job.payload)) : [];
  }

  /**
   * The live standings, with `queueDue(now)` running every contest's CONTEST_LIVE_STANDINGS job at
   * `now`, then each CONTEST_STANDINGS_MOMENT job it queues, as the jobs a results write queued
   * would run then (#2849, #3069). A job that throws fails alone, as it would; the others run.
   */
  function standings(config = EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' })) {
    const service = liveStandings(config);
    return {
      service,
      queueDue: async (now: Date): Promise<void> => {
        for (const contestId of world.contests.keys()) {
          const answer = await service.tellContest(contestId, now).catch(() => DISCARD_BACKGROUND_JOB);
          for (const about of momentsOf(answer)) await service.tellMoment(about, now).catch(() => undefined);
        }
      },
    };
  }

  function liveStandings(config: ReturnType<typeof EMAIL_SETTINGS.defaults>): LiveStandings {
    const email = new EmailService({ now: () => new Date(),
      messages: outbox,
      providerName: 'smtp',
      readConfig: () => config,
      planEntitlements: TEST_PLAN_ENTITLEMENTS,
      senderAddress: 'noreply@poolmaster.test',
      suppressions: inMemoryEmailSuppressions(),
      optOuts: inMemoryEmailOptOuts(),
      unsubscribe: TEST_UNSUBSCRIBE,
      logger,
    });
    // Each job's handler runs in the job's own scope, as the runner runs it (#3414).
    return calledVia(new LiveStandings({
      contests: world.contestRepo(),
      sportEvents: world.sportEventRepo(),
      eventField: { roundProgress: async (sportEventId) => fields.get(sportEventId) ?? [] },
      slotStandings: world.slotStandingRepo(),
      rounds: { findIdByNumber: async (sportEventId, roundNumber) => roundsOf(sportEventId).find((round) => round.roundNumber === roundNumber)?.id ?? null },
      leaderboards: {
        leaderboardOf: async (contest: Contest, sportEventId?: string): Promise<ContestLeaderboardModel> => {
          if (contest.id === failingContestId) throw failure;
          return {
            contestId: contest.id,
            contestStatus: contest.status,
            events: [],
            sportEventId: sportEventId ?? '',
            sport: 'GOLF',
            ...sportPlay(Sport.GOLF),
            scoringDefinitionId: 'STROKES_TO_PAR_TOTAL',
            countingRule: { type: 'BEST_N', count: 4, pickCount: 6 },
            upsetBonus: false,
            unplayedRoundToPar: 8,
            currentRound: null,
            participants: fields.get(sportEventId ?? '') ?? [],
            entries: boards.get(contest.id) ?? [],
            standsLevel: false,
            asOf: null,
          };
        },
        pickEmLeaderboardOf: async (contest: Contest) => {
          const board = pickEmBoards.get(contest.id);
          if (!board) throw new Error('no pick\'em board');
          return board;
        },
        survivorLeaderboardOf: async (contest: Contest) => {
          const board = survivorBoards.get(contest.id);
          if (!board) throw new Error('no survivor board');
          return board;
        },
        bracketStandingsOf: async (contest: Contest) => {
          const board = bracketBoards.get(contest.id);
          if (!board) throw new Error('no bracket board');
          return {
            leaderboard: { contestId: contest.id, contestStatus: contest.status, sportEventId: contest.sportEventIds[0] ?? '', eventCancelled: false, gameCount: 63, finalTotalPoints: null, entries: board.entries },
            live: null,
          };
        },
      },
      eventGames: gameReadersOver(inMemoryMatchReads(async () => [...matches.entries()].flatMap(([sportEventId, games]) => games.map((game) => ({ ...game, sportEventId }))))).eventGames,
      sportLeagues: { findNames: async (ids) => new Map(sportLeagueFound ? ids.map((id) => [id, 'PGA Tour']) : []) },
      positions: {
        findByContest: async (contestId) => new Map(
          [
            ...(boards.get(contestId) ?? []),
            ...(pickEmBoards.get(contestId)?.entries ?? []),
            ...(survivorBoards.get(contestId)?.entries ?? []),
            ...(bracketBoards.get(contestId)?.entries ?? []),
          ].flatMap((row) => {
            const position = positions.get(row.entryId);
            return position === undefined || position === null ? [] : [[row.entryId, position] as const];
          }),
        ),
        record: async (rows: readonly StandingsEmailPosition[]) => {
          for (const row of rows) positions.set(row.contestEntryId, row.position);
        },
      },
      leagues: world.leagueRepo(),
      squadMemberships: world.squadMembershipRepo(),
      users: world.userRepo(),
      email,
      jobs: new BackgroundJobQueue({ now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }),
      readConfig: () => config,
      appBaseUrl: 'https://app.example.test/',
      logger,
    }), viaJobHandler);
  }

  /** A member of the league who owns a squad of their own. */
  function member(leagueId: string, firstName: string, options: { role?: LeagueRole; membership?: LeagueMembershipStatus } = {}) {
    const user = world.addUser({ firstName, lastName: 'Member' });
    world.addMember(leagueId, user.id, { role: options.role ?? LeagueRole.MEMBER, status: options.membership ?? LeagueMembershipStatus.ACTIVE });
    const squad = world.addSquad(leagueId, `${firstName}'s Squad`);
    world.addSquadMember(squad.id, user.id);
    return { user, squad };
  }

  /** A board row: the entry's total and place, as the leaderboard ranks it. */
  function row(entryId: string, squad: { id: string; name: string }, position: number | null, score: number | null, extra: Partial<ContestLeaderboardEntryRow> = {}): ContestLeaderboardEntryRow {
    return {
      entryId,
      entryName: `Entry ${entryId}`,
      entryNumber: 1,
      squadId: squad.id,
      squadName: squad.name,
      score,
      position,
      displayPosition: position === null ? null : String(position),
      scoredPickCount: 4,
      tiebreakerValue: null,
      picksOutsideField: [],
      picks: [],
      events: [],
      ...extra,
    };
  }

  /** A live golf contest on a 4-round event whose whole field finished round 1 at ROUND_1_DONE. */
  function liveMasters(overrides: Partial<WholeSportEvent> = {}) {
    const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
    const masters = world.addSportEvent({ name: 'The Masters', startDate: new Date('2026-04-09T11:40:00.000Z'), status: SportEventStatus.IN_PROGRESS, roundCount: 4, ...overrides });
    const contest = world.addContest(league.id, { name: 'Masters Pick 6', status: ContestStatus.ACTIVE, sportEventIds: [masters.id] });
    fields.set(masters.id, [golfer('g1', [done(1, ROUND_1_DONE)]), golfer('g2', [done(1, after(ROUND_1_DONE, -20))])]);
    return { league, masters, contest };
  }

  function emailsTo(userId: string) {
    return outbox.rows.filter((email) => email.recipientUserId === userId);
  }

  it('sends round standings once the buffer has passed, to every entry owner and the commissioners, and to no member without an entry', async () => {
    const { league, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    const ben = member(league.id, 'Ben');
    const casey = member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });
    const watcher = member(league.id, 'Wes');
    member(league.id, 'Gone', { membership: LeagueMembershipStatus.INACTIVE });
    boards.set(contest.id, [row('e1', ana.squad, 1, -6), row('e2', ben.squad, 2, -3)]);

    await standings().queueDue(after(ROUND_1_DONE, 29));
    expect(outbox.rows).toHaveLength(0);

    await standings().queueDue(after(ROUND_1_DONE, 31));
    expect(outbox.rows.map((email) => email.recipientUserId ?? '').sort((left, right) => left.localeCompare(right)))
      .toEqual([ana.user.id, ben.user.id, casey.user.id].sort((left, right) => left.localeCompare(right)));
    expect(emailsTo(watcher.user.id)).toHaveLength(0);
    const [toAna] = emailsTo(ana.user.id);
    expect(toAna.templateKey).toBe('CONTEST_STANDINGS');
    expect(toAna.subject).toBe('After round 1: Masters Pick 6');
    expect(toAna.textBody).toContain('Round 1 standings\nThe Masters (PGA Tour), Masters Pick 6 · 2 entries');
    expect(toAna.textBody).toContain('1. Entry e1, yours, -6');
    expect(toAna.textBody).toContain('2. Entry e2, -3\n');
    expect(toAna.textBody).toContain(`Full leaderboard: https://app.example.test/league/OFFICE24/contests/${contest.id}\n`);
  });

  it('links each of the reader\'s own entries to that entry opened on the contest page, and nobody else\'s', async () => {
    const { league, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    const ben = member(league.id, 'Ben');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6), row('e2', ben.squad, 2, -3)]);

    await standings().queueDue(after(ROUND_1_DONE, 31));

    const [toAna] = emailsTo(ana.user.id);
    expect(toAna.textBody).toContain(`1. Entry e1, yours, -6 <https://app.example.test/league/OFFICE24/contests/${contest.id}/entries/e1>`);
    expect(toAna.htmlBody).toContain(`href="https://app.example.test/league/OFFICE24/contests/${contest.id}/entries/e1"`);
    expect(toAna.htmlBody).not.toContain('/entries/e2');
  });

  it('queues each round\'s standings once however many checks run in its hour, and none more than an hour late', async () => {
    const { league, masters, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6)]);
    const service = standings();

    await service.queueDue(after(ROUND_1_DONE, 31));
    await service.queueDue(after(ROUND_1_DONE, 36));
    await service.queueDue(after(ROUND_1_DONE, 89));
    expect(outbox.rows.map((email) => [email.recipientUserId, aboutOf(email)])).toEqual([[ana.user.id, { kind: EmailSubjectKind.CONTEST_ROUND, contestId: contest.id, sportEventRoundId: roundIdOf(masters.id, 1) }]]);

    outbox.rows.length = 0;
    await standings().queueDue(after(ROUND_1_DONE, 91));
    expect(outbox.rows).toHaveLength(0);
  });

  it('keeps the places the queued email showed as the next one\'s baseline, though the board changes in the rest of its hour', async () => {
    const { league, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    const ben = member(league.id, 'Ben');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6), row('e2', ben.squad, 2, -3)]);
    const service = standings();
    await service.queueDue(after(ROUND_1_DONE, 31));

    // A score correction later in the hour reorders the board.
    boards.set(contest.id, [row('e2', ben.squad, 1, -7), row('e1', ana.squad, 2, -6)]);
    await service.queueDue(after(ROUND_1_DONE, 36));

    expect(positions).toEqual(new Map([['e1', 1], ['e2', 2]]));
  });

  it('waits the buffer the settings name', async () => {
    const { league, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6)]);
    const config = { ...EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' }), standingsBufferMinutes: 60 };

    await standings(config).queueDue(after(ROUND_1_DONE, 45));
    expect(outbox.rows).toHaveLength(0);
    await standings(config).queueDue(after(ROUND_1_DONE, 61));
    expect(outbox.rows).toHaveLength(1);
  });

  it('shows each entry\'s movement since the last standings email, measured from the places that email recorded', async () => {
    const { league, masters, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    const ben = member(league.id, 'Ben');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6), row('e2', ben.squad, 2, -3)]);
    await standings().queueDue(after(ROUND_1_DONE, 31));
    expect(positions).toEqual(new Map([['e1', 1], ['e2', 2]]));

    fields.set(masters.id, [golfer('g1', [done(1, ROUND_1_DONE), done(2, ROUND_2_DONE)]), golfer('g2', [done(1, ROUND_1_DONE), done(2, ROUND_2_DONE)])]);
    boards.set(contest.id, [row('e2', ben.squad, 1, -9), row('e1', ana.squad, 2, -7)]);
    await standings().queueDue(after(ROUND_2_DONE, 31));

    const [round2] = emailsTo(ana.user.id).filter((email) => email.subject?.startsWith('After round 2'));
    expect(round2.textBody).toContain('1. Entry e2, -9, up 1');
    expect(round2.textBody).toContain('2. Entry e1, yours, -7, down 1');
    expect(positions).toEqual(new Map([['e1', 2], ['e2', 1]]));
  });

  it('sends nothing after the event\'s last round, which the event\'s result covers', async () => {
    const { league, contest } = liveMasters({ roundCount: 1 });
    const ana = member(league.id, 'Ana');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6)]);

    await standings().queueDue(after(ROUND_1_DONE, 31));

    expect(outbox.rows).toHaveLength(0);
  });

  it('sends nothing for a contest that is not live, or for an event that is not stroke play', async () => {
    const { league, masters, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6)]);
    world.contests.set(contest.id, { ...contest, status: ContestStatus.COMPLETED });
    const race = world.addSportEvent({ name: 'Kentucky Derby', sport: 'HORSE_RACING', startDate: new Date('2026-05-02T22:57:00.000Z'), status: SportEventStatus.IN_PROGRESS, roundCount: 2 });
    const derby = world.addContest(league.id, { status: ContestStatus.ACTIVE, sportEventIds: [race.id] });
    fields.set(race.id, fields.get(masters.id) ?? []);
    boards.set(derby.id, [row('e9', ana.squad, 1, 10)]);

    await standings().queueDue(after(ROUND_1_DONE, 31));

    expect(outbox.rows).toHaveLength(0);
  });

  it('lists the top 10 with anyone tied with the 10th, then the reader\'s entries placed below them', async () => {
    const { league, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    const others = member(league.id, 'Ben');
    const leaders = Array.from({ length: 9 }, (_, index) => row(`L${String(index + 1)}`, others.squad, index + 1, -10 + index));
    boards.set(contest.id, [
      ...leaders,
      row('T10a', others.squad, 10, 0, { displayPosition: 'T10' }),
      row('T10b', others.squad, 10, 0, { displayPosition: 'T10' }),
      row('L12', others.squad, 12, 1),
      row('mine', ana.squad, 13, 2),
    ]);

    await standings().queueDue(after(ROUND_1_DONE, 31));

    const [toAna] = emailsTo(ana.user.id);
    expect(toAna.textBody).toContain('Top 11 of 13:');
    expect(toAna.textBody).toContain('T10. Entry T10b, E');
    expect(toAna.textBody).not.toContain('Entry L12');
    expect(toAna.textBody).toContain('Your entry:\n13. Entry mine, yours, +2');
  });

  it('tells a reader which of their golfers missed the cut in the round', async () => {
    const { league, masters, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    fields.set(masters.id, [
      golfer('g1', [done(1, ROUND_1_DONE), done(2, ROUND_2_DONE)]),
      golfer('g2', [done(1, ROUND_1_DONE), { roundNumber: 2, status: GameSideStatus.FINISHED, completedAt: ROUND_2_DONE }], { standing: ParticipantStandingStatus.ELIMINATED }),
    ]);
    const pick = (sportEventParticipantId: string) => ({ sportEventParticipantId }) as ContestLeaderboardEntryRow['picks'][number];
    boards.set(contest.id, [row('e1', ana.squad, 1, -6, { picks: [pick('g1'), pick('g2')] })]);

    await standings().queueDue(after(ROUND_2_DONE, 31));

    const [toAna] = emailsTo(ana.user.id);
    expect(toAna.subject).toBe('After round 2: Masters Pick 6');
    expect(toAna.textBody).toContain(`Missed the cut from Entry e1: Golfer g2. <https://app.example.test/league/OFFICE24/contests/${contest.id}/entries/e1>`);
  });

  it('sends a season contest\'s result for an event once it settles, with each entry\'s result in it and the next event, but not after the last event', async () => {
    const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
    const masters = world.addSportEvent({ name: 'The Masters', startDate: new Date('2026-04-09T11:40:00.000Z'), status: SportEventStatus.COMPLETED, roundCount: 4 });
    const pga = world.addSportEvent({ name: 'PGA Championship', startDate: new Date('2026-05-14T11:00:00.000Z'), status: SportEventStatus.SCHEDULED, roundCount: 4 });
    const contest = world.addContest(league.id, {
      name: 'Majors Pool',
      status: ContestStatus.ACTIVE,
      contestType: ContestType.TIERED,
      sportEventIds: [masters.id, pga.id],
    });
    const ana = member(league.id, 'Ana');
    const settledAt = new Date('2026-04-13T00:00:00.000Z');
    await world.slotStandingRepo().upsertMany(contest.id, [slotOf(world, contest.id, masters.id)], [{
      contestId: contest.id,
      contestEntryId: 'e1',
      contestSeasonSlotId: slotOf(world, contest.id, masters.id),
      position: 2,
      displayPosition: 'T2',
      scoredPickCount: 4, correctPickCount: null, survivor: null, rosterPicks: null,
      totalScore: -9,
      asOf: settledAt,
      settledAt,
    }], []);
    boards.set(contest.id, [row('e1', ana.squad, 1, -9, { events: [{ sportEventId: masters.id, score: -9, position: 2, displayPosition: 'T2' }] })]);

    await standings().queueDue(after(settledAt, 31));

    const [toAna] = emailsTo(ana.user.id);
    expect(toAna.subject).toBe('After The Masters: Majors Pool');
    expect(toAna.textBody).toContain('1. Entry e1, yours, -9, this event T2, -9');
    expect(toAna.textBody).toContain('Next event: PGA Championship');
    expect(toAna.textBody).toContain('Picks close: ');
    expect(aboutOf(toAna)).toEqual({ kind: EmailSubjectKind.CONTEST_EVENT, contestId: contest.id, sportEventId: masters.id });

    outbox.rows.length = 0;
    world.sportEvents.set(pga.id, { ...pga, status: SportEventStatus.COMPLETED });
    const pgaSettledAt = new Date('2026-05-18T00:00:00.000Z');
    await world.slotStandingRepo().upsertMany(contest.id, [slotOf(world, contest.id, pga.id)], [{
      contestId: contest.id,
      contestEntryId: 'e1',
      contestSeasonSlotId: slotOf(world, contest.id, pga.id),
      position: 1,
      displayPosition: '1',
      scoredPickCount: 4, correctPickCount: null, survivor: null, rosterPicks: null,
      totalScore: -5,
      asOf: pgaSettledAt,
      settledAt: pgaSettledAt,
    }], []);
    await standings().queueDue(after(pgaSettledAt, 31));
    expect(outbox.rows).toHaveLength(0);
  });

  /** The "Picks close" line of a season contest's result email after the Masters, the PGA Championship next with the lock `locksAt` on it. */
  async function picksCloseLine(locksAt: Date | null): Promise<string | undefined> {
    const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
    const masters = world.addSportEvent({ name: 'The Masters', startDate: new Date('2026-04-09T11:40:00.000Z'), status: SportEventStatus.COMPLETED, roundCount: 4 });
    const pga = world.addSportEvent({ name: 'PGA Championship', startDate: new Date('2026-05-14T11:00:00.000Z'), status: SportEventStatus.SCHEDULED, roundCount: 4 });
    const added = world.addContest(league.id, {
      name: 'Majors Pool',
      status: ContestStatus.ACTIVE,
      contestType: ContestType.TIERED,
      sportEventIds: [masters.id, pga.id],
    });
    world.contests.set(added.id, {
      ...added,
      coveredSlots: added.coveredSlots.map((slot) => (slot.sportEventId === pga.id ? { ...slot, locksAt } : slot)),
    });
    const ana = member(league.id, 'Ana');
    const settledAt = new Date('2026-04-13T00:00:00.000Z');
    await settle(added.id, masters.id, 'e1', settledAt);
    boards.set(added.id, [row('e1', ana.squad, 1, -9, { events: [{ sportEventId: masters.id, score: -9, position: 2, displayPosition: 'T2' }] })]);

    await standings().queueDue(after(settledAt, 31));

    const [toAna] = emailsTo(ana.user.id);
    return expectDefined(toAna.textBody, 'the plain text').split('\n').find((line) => line.startsWith('Picks close: '));
  }

  it('names the next event\'s picks closing at the contest\'s lock on it, a day before its start, not at the start', async () => {
    const closes = await picksCloseLine(new Date('2026-05-13T04:00:00.000Z'));

    expect(closes).toContain('May 13');
    expect(closes).not.toContain('May 14');
  });

  it('names no picks close for a next event the contest has no lock on yet', async () => {
    expect(await picksCloseLine(null)).toBeUndefined();
  });

  /** A live prediction contest of three weeks whose first week settled at `settledAt`. */
  async function liveWeeks(contestType: typeof ContestType.PICK_EM | typeof ContestType.SURVIVOR, settledAt: Date) {
    const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
    const week1 = world.addSportEvent({ name: 'Week 1', startDate: new Date('2026-09-11T00:20:00.000Z'), status: SportEventStatus.COMPLETED });
    const week2 = world.addSportEvent({ name: 'Week 2', startDate: new Date('2026-09-18T00:15:00.000Z'), status: SportEventStatus.SCHEDULED });
    const week3 = world.addSportEvent({ name: 'Week 3', startDate: new Date('2026-09-25T00:15:00.000Z'), status: SportEventStatus.SCHEDULED });
    const contest = world.addContest(league.id, {
      name: contestType === ContestType.PICK_EM ? 'NFL Pick\'em' : 'Last One Standing',
      status: ContestStatus.ACTIVE,
      contestType,
      sportEventIds: [week1.id, week2.id, week3.id],
    });
    await settle(contest.id, week1.id, 'e1', settledAt);
    return { league, contest, week1, week2, week3 };
  }

  async function settle(contestId: string, sportEventId: string, contestEntryId: string, settledAt: Date) {
    await world.slotStandingRepo().upsertMany(contestId, [slotOf(world, contestId, sportEventId)], [{
      contestId,
      contestEntryId,
      contestSeasonSlotId: slotOf(world, contestId, sportEventId),
      position: 1,
      displayPosition: '1',
      scoredPickCount: 1, correctPickCount: null, survivor: null, rosterPicks: null,
      totalScore: 1,
      asOf: settledAt,
      settledAt,
    }], []);
  }

  function pickEmBoard(contestId: string, weekIds: string[], entries: Array<{ entryId: string; squad: { id: string; name: string }; position: number; total: number; week1: { position: number; points: number; display?: string } | null }>): PickEmLeaderboardModel {
    return {
      contestId,
      contestStatus: ContestStatus.ACTIVE,
      currentWeekId: weekIds[0] ?? null,
      currentWeekLive: true,
      mode: 'STRAIGHT_UP',
      againstTheSpread: false,
      rankedTopN: null,
      weeks: weekIds.map((sportEventId, index) => ({
        contestSeasonSlotId: slotOf(world, contestId, sportEventId),
        sportEventId,
        name: `Week ${String(index + 1)}`,
        roundOfEvent: false,
        startDate: new Date(0),
        status: index === 0 ? SportEventStatus.COMPLETED : SportEventStatus.SCHEDULED,
        started: index === 0,
        settled: index === 0,
        gameCount: 16,
        tiebreakerTotalPoints: null,
        placedEntryCount: index === 0 ? entries.length : 0,
        winnerEntryIds: index === 0 ? entries.filter((entry) => entry.week1?.position === 1).map((entry) => entry.entryId) : [],
      })),
      entries: entries.map((entry) => ({
        entryId: entry.entryId,
        entryName: `Entry ${entry.entryId}`,
        entryNumber: 1,
        squadId: entry.squad.id,
        squadName: entry.squad.name,
        position: entry.position,
        displayPosition: String(entry.position),
        totalPoints: entry.total,
        weeks: weekIds.map((sportEventId, index) => ({
          contestSeasonSlotId: slotOf(world, contestId, sportEventId),
          sportEventId,
          submitted: index === 0 && entry.week1 !== null,
          points: index === 0 ? entry.week1?.points ?? null : null,
          position: index === 0 ? entry.week1?.position ?? null : null,
          displayPosition: index === 0 && entry.week1 ? entry.week1.display ?? String(entry.week1.position) : null,
          weeklyWinner: index === 0 && entry.week1?.position === 1,
          correctPickCount: index === 0 ? entry.week1?.points ?? null : null,
          missedPicks: [],
        })),
        currentWeekPicks: [],
      })),
      currentWeekGames: [],
    };
  }

  it('sends a settled pick\'em week\'s results once the buffer has passed: the week\'s winner and leaders, the season, next week and a picks link for readers with an entry, but not after the last week', async () => {
    const settledAt = new Date('2026-09-15T04:00:00.000Z');
    const { league, contest, week1, week2, week3 } = await liveWeeks(ContestType.PICK_EM, settledAt);
    const ana = member(league.id, 'Ana');
    const ben = member(league.id, 'Ben');
    const casey = member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });
    const watcher = member(league.id, 'Wes');
    pickEmBoards.set(contest.id, pickEmBoard(contest.id, [week1.id, week2.id, week3.id], [
      { entryId: 'e1', squad: ana.squad, position: 1, total: 12, week1: { position: 1, points: 12 } },
      { entryId: 'e2', squad: ben.squad, position: 2, total: 9, week1: { position: 2, points: 9 } },
      { entryId: 'e3', squad: ben.squad, position: 3, total: 0, week1: null },
    ]));

    await standings().queueDue(after(settledAt, 29));
    expect(outbox.rows).toHaveLength(0);
    await standings().queueDue(after(settledAt, 31));

    expect(outbox.rows.map((email) => email.recipientUserId ?? '').sort((left, right) => left.localeCompare(right)))
      .toEqual([ana.user.id, ben.user.id, casey.user.id].sort((left, right) => left.localeCompare(right)));
    expect(emailsTo(watcher.user.id)).toHaveLength(0);
    const [toBen] = emailsTo(ben.user.id);
    expect(toBen.subject).toBe('After Week 1: NFL Pick\'em');
    expect(aboutOf(toBen)).toEqual({ kind: EmailSubjectKind.CONTEST_SLOT, contestId: contest.id, contestSeasonSlotId: slotOf(world, contest.id, week1.id) });
    expect(toBen.textBody).toContain('Week 1 is done. Entry e1 won Week 1.');
    expect(toBen.textBody).toContain(`Week 1, everyone:\n1. Entry e1, 12\n2. Entry e2, yours, 9 <https://app.example.test/league/OFFICE24/contests/${contest.id}/entries/e2>\n`);
    expect(toBen.textBody).toContain(`Season standings, by points:\n1. Entry e1, 12\n2. Entry e2, yours, 9 <https://app.example.test/league/OFFICE24/contests/${contest.id}/entries/e2>\n3. Entry e3, yours, 0`);
    expect(toBen.textBody).toContain('Next week: Week 2, first kickoff');
    expect(toBen.textBody).toContain(`Make picks for next week: https://app.example.test/league/OFFICE24/contests/${contest.id}\n`);
    const [toCasey] = emailsTo(casey.user.id);
    expect(toCasey.textBody).not.toContain('Make picks for next week');
    expect(positions).toEqual(new Map([['e1', 1], ['e2', 2], ['e3', 3]]));

    outbox.rows.length = 0;
    const lastSettledAt = new Date('2026-09-29T04:00:00.000Z');
    world.setEventStatus(week2.id, SportEventStatus.COMPLETED);
    world.setEventStatus(week3.id, SportEventStatus.COMPLETED);
    await settle(contest.id, week2.id, 'e1', after(lastSettledAt, -60));
    await settle(contest.id, week3.id, 'e1', lastSettledAt);
    await standings().queueDue(after(lastSettledAt, 31));
    expect(outbox.rows).toHaveLength(0);
  });

  /** The contest's covered slots, each named as its league names it (a playoff's rounds, a season's weeks). */
  function nameSlots(contestId: string, names: readonly string[]): string[] {
    const contest = expectDefined(world.contests.get(contestId), 'the contest');
    const coveredSlots = contest.coveredSlots.map((slot, index) => ({ ...slot, name: names[index] ?? slot.name }));
    world.contests.set(contestId, { ...contest, coveredSlots });
    return coveredSlots.map((slot) => slot.contestSeasonSlotId);
  }

  /** A live contest on one event that plays three covered slots, as a playoff plays its rounds or a season played as one event its weeks. */
  function oneEventOfThreeSlots(contestType: typeof ContestType.PICK_EM | typeof ContestType.SURVIVOR, names: readonly string[]) {
    const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
    const sportEvent = world.addSportEvent({ name: 'NFL Playoffs', startDate: new Date('2027-01-09T21:30:00.000Z'), status: SportEventStatus.IN_PROGRESS });
    world.addSeasonSlot(sportEvent.id, { startsAt: new Date('2027-01-16T21:30:00.000Z'), status: SeasonSlotStatus.SCHEDULED });
    world.addSeasonSlot(sportEvent.id, { startsAt: new Date('2027-01-24T20:00:00.000Z'), status: SeasonSlotStatus.SCHEDULED });
    const contest = world.addContest(league.id, {
      name: contestType === ContestType.PICK_EM ? 'Playoff Pick\'em' : 'Playoff Survivor',
      status: ContestStatus.ACTIVE,
      contestType,
      sportEventIds: [sportEvent.id],
    });
    const slotIds = nameSlots(contest.id, names);
    return { league, sportEvent, contest, slotIds };
  }

  async function settleSlot(contestId: string, contestSeasonSlotId: string, contestEntryId: string, settledAt: Date) {
    await world.slotStandingRepo().upsertMany(contestId, [contestSeasonSlotId], [{
      contestId,
      contestEntryId,
      contestSeasonSlotId,
      position: 1,
      displayPosition: '1',
      scoredPickCount: 1, correctPickCount: null, survivor: null, rosterPicks: null,
      totalScore: 1,
      asOf: settledAt,
      settledAt,
    }], []);
  }

  /** `board` with its weeks moved onto the contest's own slots, in order, all played in `sportEventId`. */
  function onSlots<Board extends { weeks: Array<{ contestSeasonSlotId: string; sportEventId: string | null }>; entries: Array<{ weeks: Array<{ contestSeasonSlotId: string; sportEventId: string | null }> }> }>(
    board: Board,
    slotIds: readonly string[],
    sportEventId: string,
  ): Board {
    const move = <Week extends { contestSeasonSlotId: string; sportEventId: string | null }>(week: Week, index: number): Week => ({ ...week, contestSeasonSlotId: slotIds[index] ?? week.contestSeasonSlotId, sportEventId });
    return { ...board, weeks: board.weeks.map(move), entries: board.entries.map((entry) => ({ ...entry, weeks: entry.weeks.map(move) })) };
  }

  it('sends a week\'s results from when its settle ran, so a week settled two hours after it finished still tells the league, and a Re-settle in the hour after sends no second email (#2690)', async () => {
    const ranAt = new Date('2026-09-15T06:00:00.000Z');
    const { league, contest, week1, week2, week3 } = await liveWeeks(ContestType.PICK_EM, ranAt);
    const ana = member(league.id, 'Ana');
    pickEmBoards.set(contest.id, pickEmBoard(contest.id, [week1.id, week2.id, week3.id], [
      { entryId: 'e1', squad: ana.squad, position: 1, total: 12, week1: { position: 1, points: 12 } },
    ]));

    await standings().queueDue(after(ranAt, 31));
    expect(emailsTo(ana.user.id).map((email) => email.subject)).toEqual(['After Week 1: NFL Pick\'em']);

    const sent = outbox.rows.length;
    const resettledAt = after(ranAt, 40);
    await settle(contest.id, week1.id, 'e1', resettledAt);
    await standings().queueDue(after(resettledAt, 31));
    expect(outbox.rows).toHaveLength(sent);
  });

  it('tells a survivor entry knocked out in the first round of a playoff played as one event, though the playoff is the contest\'s last event, naming the round', async () => {
    const { league, sportEvent, contest, slotIds } = oneEventOfThreeSlots(ContestType.SURVIVOR, ['Wild Card Round', 'Divisional Round', 'Conference Championships']);
    const ana = member(league.id, 'Ana');
    const ben = member(league.id, 'Ben');
    survivorBoards.set(contest.id, onSlots(survivorBoard(contest.id, [sportEvent.id, sportEvent.id, sportEvent.id], [
      { entryId: 'e1', squad: ana.squad, position: 1, weeksSurvived: 1 },
      { entryId: 'e2', squad: ben.squad, position: 2, weeksSurvived: 0, outInWeek1: { team: 'Chicago Bears' } },
    ]), slotIds, sportEvent.id));
    const settledAt = new Date('2027-01-13T04:00:00.000Z');
    await settleSlot(contest.id, slotIds[0], 'e1', settledAt);

    await standings().queueDue(after(settledAt, 31));

    const [toBen] = emailsTo(ben.user.id);
    expect(toBen.subject).toBe('After Wild Card Round: Playoff Survivor');
    expect(toBen.textBody).toContain(`Entry e2 is out: Chicago Bears didn't win in Wild Card Round. <https://app.example.test/league/OFFICE24/contests/${contest.id}/entries/e2>`);
    expect(toBen.textBody).toContain('Next week: Divisional Round, first kickoff');
    expect(aboutOf(toBen)).toEqual({ kind: EmailSubjectKind.CONTEST_SLOT, contestId: contest.id, contestSeasonSlotId: slotIds[0] });
  });

  it('tells each week of a pick\'em season played as one event as it settles, not only the first', async () => {
    const { league, sportEvent, contest, slotIds } = oneEventOfThreeSlots(ContestType.PICK_EM, ['Week 1', 'Week 2', 'Week 3']);
    const ana = member(league.id, 'Ana');
    pickEmBoards.set(contest.id, onSlots(pickEmBoard(contest.id, [sportEvent.id, sportEvent.id, sportEvent.id], [
      { entryId: 'e1', squad: ana.squad, position: 1, total: 12, week1: { position: 1, points: 12 } },
    ]), slotIds, sportEvent.id));
    const week1SettledAt = new Date('2027-01-13T04:00:00.000Z');
    await settleSlot(contest.id, slotIds[0], 'e1', week1SettledAt);
    await standings().queueDue(after(week1SettledAt, 31));
    expect(emailsTo(ana.user.id).map((email) => email.subject)).toEqual(['After Week 1: Playoff Pick\'em']);

    outbox.rows.length = 0;
    const week2SettledAt = new Date('2027-01-20T04:00:00.000Z');
    await settleSlot(contest.id, slotIds[1], 'e1', week2SettledAt);
    await standings().queueDue(after(week2SettledAt, 31));

    const [toAna] = emailsTo(ana.user.id);
    expect(toAna.subject).toBe('After Week 2: Playoff Pick\'em');
    expect(toAna.textBody).toContain('Next week: Week 3, first kickoff');
    expect(aboutOf(toAna)).toEqual({ kind: EmailSubjectKind.CONTEST_SLOT, contestId: contest.id, contestSeasonSlotId: slotIds[1] });
  });

  /** A live pick'em of four weeks, the first three played, and a board on which Entry e2 won Week 2 and Entry e1 every other. */
  function pickEmOfFourWeeks() {
    const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
    const weeks = [
      world.addSportEvent({ name: 'Week 1', startDate: new Date('2026-09-11T00:20:00.000Z'), status: SportEventStatus.COMPLETED }),
      world.addSportEvent({ name: 'Week 2', startDate: new Date('2026-09-18T00:15:00.000Z'), status: SportEventStatus.COMPLETED }),
      world.addSportEvent({ name: 'Week 3', startDate: new Date('2026-09-25T00:15:00.000Z'), status: SportEventStatus.COMPLETED }),
      world.addSportEvent({ name: 'Week 4', startDate: new Date('2026-10-02T00:15:00.000Z'), status: SportEventStatus.SCHEDULED }),
    ];
    const contest = world.addContest(league.id, { name: 'NFL Pick\'em', status: ContestStatus.ACTIVE, contestType: ContestType.PICK_EM, sportEventIds: weeks.map((week) => week.id) });
    const ana = member(league.id, 'Ana');
    const ben = member(league.id, 'Ben');
    const board = pickEmBoard(contest.id, weeks.map((week) => week.id), [
      { entryId: 'e1', squad: ana.squad, position: 1, total: 30, week1: { position: 1, points: 12 } },
      { entryId: 'e2', squad: ben.squad, position: 2, total: 25, week1: { position: 2, points: 9 } },
    ]);
    const winnerOf = (index: number): string => (index === 1 ? 'e2' : 'e1');
    pickEmBoards.set(contest.id, {
      ...board,
      weeks: board.weeks.map((week, index) => (index < 3 ? { ...week, settled: true, winnerEntryIds: [winnerOf(index)] } : week)),
      entries: board.entries.map((entry) => ({
        ...entry,
        weeks: entry.weeks.map((week, index) => {
          if (index === 0 || index > 2) return week;
          const place = entry.entryId === winnerOf(index) ? 1 : 2;
          return { ...week, submitted: true, points: 12 - place, position: place, displayPosition: String(place), weeklyWinner: place === 1 };
        }),
      })),
    });
    return { contest, weeks, ana, ben };
  }

  it('sends one email for three pick\'em weeks settled in one sitting, once the last is due, naming each week with its own winner and leaders over the board after the last', async () => {
    const { contest, weeks, ana } = pickEmOfFourWeeks();
    const [week1, week2, week3] = weeks.map((week) => week.id);
    const week1SettledAt = new Date('2026-09-29T04:00:00.000Z');
    await settle(contest.id, week1, 'e1', week1SettledAt);
    await settle(contest.id, week2, 'e1', after(week1SettledAt, 10));
    await settle(contest.id, week3, 'e1', after(week1SettledAt, 20));

    // Week 1 is due at 30 minutes, but Weeks 2 and 3 settled with it are not yet: the email waits for Week 3.
    await standings().queueDue(after(week1SettledAt, 31));
    expect(outbox.rows).toHaveLength(0);
    await standings().queueDue(after(week1SettledAt, 51));
    await standings().queueDue(after(week1SettledAt, 56));

    const toAna = emailsTo(ana.user.id);
    expect(toAna.map((email) => email.subject)).toEqual(['After Week 1, Week 2, and Week 3: NFL Pick\'em']);
    const [email] = toAna;
    expect(email.textBody).toContain('Week 1, Week 2, and Week 3 are done. Entry e1 won Week 1. Entry e2 won Week 2. Entry e1 won Week 3. Here\'s where NFL Pick\'em stands.');
    expect(email.textBody).toContain('Week 2, everyone:\n1. Entry e2, 11\n2. Entry e1, yours, 10');
    expect(email.textBody).toContain('Week 3, everyone:\n1. Entry e1, yours, 11');
    expect(email.textBody).toContain('Next week: Week 4, first kickoff');
    expect(aboutOf(email)).toEqual({ kind: EmailSubjectKind.CONTEST_SLOT, contestId: contest.id, contestSeasonSlotId: slotOf(world, contest.id, week3) });
  });

  it('covers only the weeks settled since the last week told, so a week already told is never named again', async () => {
    const { contest, weeks, ana } = pickEmOfFourWeeks();
    const [week1, week2, week3] = weeks.map((week) => week.id);
    const week1SettledAt = new Date('2026-09-29T04:00:00.000Z');
    await settle(contest.id, week1, 'e1', week1SettledAt);
    await standings().queueDue(after(week1SettledAt, 31));
    await settle(contest.id, week2, 'e1', after(week1SettledAt, 35));
    await settle(contest.id, week3, 'e1', after(week1SettledAt, 40));

    await standings().queueDue(after(week1SettledAt, 71));

    expect(emailsTo(ana.user.id).map((email) => email.subject)).toEqual(['After Week 1: NFL Pick\'em', 'After Week 2 and Week 3: NFL Pick\'em']);
  });

  it('counts a week that finished with nothing to settle, as one no entry submitted, as played rather than still to come, so the last settled week sends nothing', async () => {
    const settledAt = new Date('2026-09-15T04:00:00.000Z');
    const { league, contest, week1, week2, week3 } = await liveWeeks(ContestType.PICK_EM, settledAt);
    const ana = member(league.id, 'Ana');
    pickEmBoards.set(contest.id, pickEmBoard(contest.id, [week1.id, week2.id, week3.id], [
      { entryId: 'e1', squad: ana.squad, position: 1, total: 12, week1: { position: 1, points: 12 } },
    ]));
    world.setEventStatus(week2.id, SportEventStatus.COMPLETED);
    world.setEventStatus(week3.id, SportEventStatus.COMPLETED);
    const week3SettledAt = new Date('2026-09-29T04:00:00.000Z');
    await settle(contest.id, week3.id, 'e1', week3SettledAt);

    await standings().queueDue(after(week3SettledAt, 31));

    expect(outbox.rows).toHaveLength(0);
  });

  function survivorBoard(contestId: string, weekIds: string[], entries: Array<{ entryId: string; squad: { id: string; name: string }; position: number; displayPosition?: string; weeksSurvived: number; outInWeek1?: { team: string | null }; lifeLostInWeek1?: { team: string } }>): SurvivorLeaderboardModel {
    return {
      contestId,
      contestStatus: ContestStatus.ACTIVE,
      rules: { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true },
      currentWeekId: weekIds.length === 0 ? null : slotOf(world, contestId, expectDefined(weekIds[0])),
      currentWeekLive: false,
      weeks: weekIds.map((sportEventId, index) => ({
        contestSeasonSlotId: slotOf(world, contestId, sportEventId),
        sportEventId,
        weekNumber: index + 1,
        name: `Week ${String(index + 1)}`,
        roundOfEvent: false,
        startDate: new Date(0),
        status: index === 0 ? SportEventStatus.COMPLETED : SportEventStatus.SCHEDULED,
        started: index === 0,
        decided: index === 0,
        aliveCount: index === 0 ? entries.filter((entry) => !entry.outInWeek1).length : 0,
      })),
      entries: entries.map((entry) => ({
        entryId: entry.entryId,
        entryName: `Entry ${entry.entryId}`,
        entryNumber: 1,
        squadId: entry.squad.id,
        squadName: entry.squad.name,
        alive: !entry.outInWeek1,
        eliminatedInSlotId: entry.outInWeek1 ? slotOf(world, contestId, expectDefined(weekIds[0])) : null,
        weeksSurvived: entry.weeksSurvived,
        livesLeft: entry.outInWeek1 ? 0 : 1,
        livesLost: entry.outInWeek1 || entry.lifeLostInWeek1 ? 1 : 0,
        position: entry.position,
        displayPosition: entry.displayPosition ?? String(entry.position),
        weeks: weekIds.map((sportEventId, index) => ({
          contestSeasonSlotId: slotOf(world, contestId, sportEventId),
          sportEventId,
          roundNumber: 1,
          outcome: index === 0
            ? (entry.outInWeek1 ? SurvivorWeekOutcome.ELIMINATED : entry.lifeLostInWeek1 ? SurvivorWeekOutcome.LIFE_LOST : SurvivorWeekOutcome.SURVIVED)
            : null,
          team: index === 0 ? (entry.outInWeek1?.team ?? entry.lifeLostInWeek1?.team ?? (entry.outInWeek1 ? null : 'Kansas City Chiefs')) : null,
          teamShortName: null,
          game: null,
        })),
      })),
    };
  }

  it('sends a settled survivor week\'s results with how many are still in, telling each reader whose entry went out how, and a picks link only to readers with an entry still in', async () => {
    const settledAt = new Date('2026-09-15T04:00:00.000Z');
    const { league, contest, week1, week2, week3 } = await liveWeeks(ContestType.SURVIVOR, settledAt);
    const ana = member(league.id, 'Ana');
    const ben = member(league.id, 'Ben');
    survivorBoards.set(contest.id, survivorBoard(contest.id, [week1.id, week2.id, week3.id], [
      { entryId: 'e1', squad: ana.squad, position: 1, weeksSurvived: 1 },
      { entryId: 'e2', squad: ben.squad, position: 2, displayPosition: 'T2', weeksSurvived: 0, outInWeek1: { team: 'Chicago Bears' } },
      { entryId: 'e3', squad: ben.squad, position: 2, displayPosition: 'T2', weeksSurvived: 0, outInWeek1: { team: null } },
    ]));

    await standings().queueDue(after(settledAt, 31));

    const [toBen] = emailsTo(ben.user.id);
    expect(toBen.subject).toBe('After Week 1: Last One Standing');
    expect(toBen.textBody).toContain('Week 1 is done. 1 of 3 entries is still in Last One Standing.');
    expect(toBen.textBody).toContain(`Entry e2 is out: Chicago Bears didn't win in Week 1. <https://app.example.test/league/OFFICE24/contests/${contest.id}/entries/e2>`);
    expect(toBen.textBody).toContain('Entry e3 is out: it had no pick in Week 1.');
    expect(toBen.textBody).toContain('Standings, by weeks survived:\n1. Entry e1, 1\nT2. Entry e2, yours, 0, out');
    expect(toBen.textBody).not.toContain('Make picks for next week');
    const [toAna] = emailsTo(ana.user.id);
    expect(toAna.textBody).not.toContain(' is out:');
    expect(toAna.textBody).toContain('Make picks for next week: ');
  });

  it('tells no reader an entry is out when it lost a life it stays in with, and counts it still in, in a two-life survivor contest', async () => {
    const settledAt = new Date('2026-09-15T04:00:00.000Z');
    const { league, contest, week1, week2, week3 } = await liveWeeks(ContestType.SURVIVOR, settledAt);
    const ana = member(league.id, 'Ana');
    const ben = member(league.id, 'Ben');
    survivorBoards.set(contest.id, survivorBoard(contest.id, [week1.id, week2.id, week3.id], [
      { entryId: 'e1', squad: ana.squad, position: 1, weeksSurvived: 1 },
      { entryId: 'e2', squad: ben.squad, position: 2, weeksSurvived: 0, lifeLostInWeek1: { team: 'Chicago Bears' } },
    ]));

    await standings().queueDue(after(settledAt, 31));

    const [toBen] = emailsTo(ben.user.id);
    expect(toBen.textBody).toContain('Week 1 is done. 2 of 2 entries are still in Last One Standing.');
    expect(toBen.textBody).not.toContain(' is out:');
    expect(toBen.textBody).toContain('Make picks for next week: ');
  });

  it('names as a season contest\'s next event the one still to play, passing over an event that finished but has not settled', async () => {
    const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
    const masters = world.addSportEvent({ name: 'The Masters', startDate: new Date('2026-04-09T11:40:00.000Z'), status: SportEventStatus.COMPLETED, roundCount: 4 });
    const pga = world.addSportEvent({ name: 'PGA Championship', startDate: new Date('2026-05-14T11:00:00.000Z'), status: SportEventStatus.COMPLETED, roundCount: 4 });
    const open = world.addSportEvent({ name: 'The Open', startDate: new Date('2026-07-16T06:00:00.000Z'), status: SportEventStatus.SCHEDULED, roundCount: 4 });
    const contest = world.addContest(league.id, {
      name: 'Majors Pool',
      status: ContestStatus.ACTIVE,
      contestType: ContestType.TIERED,
      sportEventIds: [masters.id, pga.id, open.id],
    });
    const ana = member(league.id, 'Ana');
    const settledAt = new Date('2026-04-13T00:00:00.000Z');
    await settle(contest.id, masters.id, 'e1', settledAt);
    boards.set(contest.id, [row('e1', ana.squad, 1, -9)]);

    await standings().queueDue(after(settledAt, 31));

    const [toAna] = emailsTo(ana.user.id);
    expect(toAna.textBody).toContain('Next event: The Open');
    expect(toAna.textBody).not.toContain('PGA Championship');
  });

  it('sends one season contest result for two events settled in one sitting, naming both and the earliest event still to play', async () => {
    const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
    const masters = world.addSportEvent({ name: 'The Masters', startDate: new Date('2026-04-09T11:40:00.000Z'), status: SportEventStatus.COMPLETED, roundCount: 4 });
    const pga = world.addSportEvent({ name: 'PGA Championship', startDate: new Date('2026-05-14T11:00:00.000Z'), status: SportEventStatus.COMPLETED, roundCount: 4 });
    const open = world.addSportEvent({ name: 'The Open', startDate: new Date('2026-07-16T06:00:00.000Z'), status: SportEventStatus.SCHEDULED, roundCount: 4 });
    const usOpen = world.addSportEvent({ name: 'U.S. Open', startDate: new Date('2026-06-18T11:00:00.000Z'), status: SportEventStatus.SCHEDULED, roundCount: 4 });
    const contest = world.addContest(league.id, {
      name: 'Majors Pool',
      status: ContestStatus.ACTIVE,
      contestType: ContestType.TIERED,
      sportEventIds: [masters.id, pga.id, open.id, usOpen.id],
    });
    const ana = member(league.id, 'Ana');
    boards.set(contest.id, [row('e1', ana.squad, 1, -9)]);
    // A commissioner settles a backlog: the PGA Championship 30 minutes after the Masters.
    const mastersSettledAt = new Date('2026-05-20T00:00:00.000Z');
    await settle(contest.id, masters.id, 'e1', mastersSettledAt);
    await settle(contest.id, pga.id, 'e1', after(mastersSettledAt, 30));

    for (const minutes of [31, 36, 61, 66]) await standings().queueDue(after(mastersSettledAt, minutes));

    const toAna = emailsTo(ana.user.id);
    expect(toAna.map((email) => email.subject)).toEqual(['After The Masters and PGA Championship: Majors Pool']);
    const [email] = toAna;
    expect(email.textBody).toContain('The Masters and PGA Championship are done.');
    expect(aboutOf(email)).toEqual({ kind: EmailSubjectKind.CONTEST_EVENT, contestId: contest.id, sportEventId: pga.id });
    // The next event is the earliest still to play, whatever order the contest lists them in.
    expect(email.textBody).toContain('Next event: U.S. Open');
  });

  /** A live bracket whose first round's last result went in at `done`, with round 2 set to start. */
  function liveBracket(done: Date) {
    const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
    const tournament = world.addSportEvent({ name: 'NCAA Tournament', sport: 'BASKETBALL', startDate: new Date('2026-03-19T16:00:00.000Z'), status: SportEventStatus.IN_PROGRESS, roundCount: 6 });
    const contest = world.addContest(league.id, {
      name: 'March Madness',
      status: ContestStatus.ACTIVE,
      contestType: ContestType.BRACKET,
      sportEventIds: [tournament.id],
    });
    matches.set(tournament.id, [
      game(1, MatchStatus.COMPLETED, after(done, -60)),
      game(1, MatchStatus.COMPLETED, done),
      game(2, MatchStatus.SCHEDULED, new Date(0), { scheduledDate: new Date('2026-03-21T16:10:00.000Z') }),
      game(2, MatchStatus.SCHEDULED, new Date(0), { scheduledDate: new Date('2026-03-21T18:40:00.000Z') }),
      ...[3, 4, 5, 6].map((roundNumber) => game(roundNumber, MatchStatus.SCHEDULED, new Date(0))),
    ]);
    return { league, tournament, contest };
  }

  function bracketRow(
    entryId: string,
    squad: { id: string; name: string },
    position: number,
    points: number,
    maxPossiblePoints: number,
    champion: { name: string; outcome: PickOutcome } | null = null,
  ): BracketLeaderboardEntryRow {
    return {
      entryId,
      entryName: `Entry ${entryId}`,
      entryNumber: 1,
      squadId: squad.id,
      squadName: squad.name,
      position,
      displayPosition: String(position),
      points,
      maxPossiblePoints,
      correctPickCount: 0,
      tiebreakerValue: null,
      champion: champion ? { sportEventParticipantId: `sep-${champion.name}`, seedNumber: 1, ...champion } : null,
    };
  }

  it('sends a bracket round\'s results once its last game is decided and the buffer has passed, with each reader\'s champion pick and the next round\'s start', async () => {
    const done = new Date('2026-03-21T04:30:00.000Z');
    const { league, tournament, contest } = liveBracket(done);
    const ana = member(league.id, 'Ana');
    const ben = member(league.id, 'Ben');
    bracketBoards.set(contest.id, {
      entries: [
        bracketRow('e1', ana.squad, 1, 30, 190, { name: 'Duke', outcome: PickOutcome.PENDING }),
        bracketRow('e2', ben.squad, 2, 20, 120, { name: 'Kansas', outcome: PickOutcome.BUSTED }),
      ],
    });

    await standings().queueDue(after(done, 29));
    expect(outbox.rows).toHaveLength(0);
    await standings().queueDue(after(done, 31));

    const [toBen] = emailsTo(ben.user.id);
    expect(toBen.subject).toBe('After First Round: March Madness');
    expect(aboutOf(toBen)).toEqual({ kind: EmailSubjectKind.CONTEST_ROUND, contestId: contest.id, sportEventRoundId: roundIdOf(tournament.id, 1) });
    expect(toBen.textBody).toContain('First Round of NCAA Tournament is done.');
    expect(toBen.textBody).toContain(`Entry e2: your champion, Kansas, is out, with 120 points possible. <https://app.example.test/league/OFFICE24/contests/${contest.id}/entries/e2>`);
    expect(toBen.textBody).not.toContain('Duke');
    expect(toBen.textBody).toContain('Standings, by points:\n1. Entry e1, 30\n2. Entry e2, yours, 20');
    expect(toBen.textBody).toContain('Next round: Second Round, Sat, Mar 21, 2026');
    const [toAna] = emailsTo(ana.user.id);
    expect(toAna.textBody).toContain('Entry e1: your champion, Duke, is still alive, with 190 points possible.');
    expect(positions).toEqual(new Map([['e1', 1], ['e2', 2]]));
  });

  it('sends a bracket round\'s results at the check queued for its last result, even when a decided game is written again later without changing its result', async () => {
    const done = new Date('2026-03-21T04:30:00.000Z');
    const { league, tournament, contest } = liveBracket(done);
    const ana = member(league.id, 'Ana');
    bracketBoards.set(contest.id, { entries: [bracketRow('e1', ana.squad, 1, 30, 190)] });
    // Both first-round games were decided by `done`; ten minutes later a non-deciding write (a broadcast
    // note, a venue fix) touches the second, moving its row's last write but not when its game finished.
    matches.set(tournament.id, [
      game(1, MatchStatus.COMPLETED, after(done, -60), { completedAt: after(done, -60) }),
      game(1, MatchStatus.COMPLETED, after(done, 10), { completedAt: done }),
      ...[2, 3, 4, 5, 6].map((roundNumber) => game(roundNumber, MatchStatus.SCHEDULED, new Date(0))),
    ]);

    // The check queued for the round's last result runs a buffer after it.
    await standings().queueDue(after(done, 31));

    expect(emailsTo(ana.user.id).map((email) => email.subject)).toEqual(['After First Round: March Madness']);
  });

  it('sends a bracket round whose every game was cancelled once the last of them is written off, since none of its games has a result to time it by', async () => {
    const writtenOff = new Date('2026-03-21T04:30:00.000Z');
    const { league, tournament, contest } = liveBracket(writtenOff);
    const ana = member(league.id, 'Ana');
    bracketBoards.set(contest.id, { entries: [bracketRow('e1', ana.squad, 1, 30, 190)] });
    matches.set(tournament.id, [
      game(1, MatchStatus.CANCELLED, after(writtenOff, -600)),
      game(1, MatchStatus.CANCELLED, writtenOff),
      ...[2, 3, 4, 5, 6].map((roundNumber) => game(roundNumber, MatchStatus.SCHEDULED, new Date(0))),
    ]);

    await standings().queueDue(after(writtenOff, 31));

    expect(emailsTo(ana.user.id).map((email) => email.subject)).toEqual(['After First Round: March Madness']);
  });

  it('names a bracket\'s rounds from its own games when its event stores no round count, so a four-round playoff is named in its league\'s words', async () => {
    const done = new Date('2026-04-30T04:30:00.000Z');
    const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
    const playoffs = world.addSportEvent({ name: 'NBA Playoffs', sport: 'BASKETBALL', startDate: new Date('2026-04-18T17:00:00.000Z'), status: SportEventStatus.IN_PROGRESS });
    const contest = world.addContest(league.id, { name: 'Playoff Bracket', status: ContestStatus.ACTIVE, contestType: ContestType.BRACKET, sportEventIds: [playoffs.id] });
    slotNames = ['First Round', 'Conference Semifinals', 'Conference Finals', 'NBA Finals'];
    matches.set(playoffs.id, [
      game(1, MatchStatus.COMPLETED, after(done, -2880)),
      game(2, MatchStatus.COMPLETED, done),
      game(3, MatchStatus.SCHEDULED, new Date(0)),
      game(4, MatchStatus.SCHEDULED, new Date(0)),
    ]);
    const ana = member(league.id, 'Ana');
    bracketBoards.set(contest.id, { entries: [bracketRow('e1', ana.squad, 1, 30, 190)] });

    await standings().queueDue(after(done, 31));

    const [toAna] = emailsTo(ana.user.id);
    expect(toAna.subject).toBe('After Conference Semifinals: Playoff Bracket');
  });

  it('sends nothing after a bracket\'s final, which the final results cover', async () => {
    const done = new Date('2026-03-21T04:30:00.000Z');
    const { league, tournament, contest } = liveBracket(done);
    const ana = member(league.id, 'Ana');
    bracketBoards.set(contest.id, { entries: [bracketRow('e1', ana.squad, 1, 30, 190)] });

    matches.set(tournament.id, Array.from({ length: 6 }, (_, index) => game(index + 1, MatchStatus.COMPLETED, done)));
    await standings().queueDue(after(done, 31));
    expect(outbox.rows).toHaveLength(0);
  });

  it('keeps the last baseline when the emails cannot be queued, so the job\'s next try sends them with the real movement', async () => {
    const { league, masters, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    const ben = member(league.id, 'Ben');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6), row('e2', ben.squad, 2, -3)]);
    await standings().queueDue(after(ROUND_1_DONE, 31));
    fields.set(masters.id, [golfer('g1', [done(1, ROUND_1_DONE), done(2, ROUND_2_DONE)]), golfer('g2', [done(1, ROUND_1_DONE), done(2, ROUND_2_DONE)])]);
    boards.set(contest.id, [row('e2', ben.squad, 1, -9), row('e1', ana.squad, 2, -7)]);
    const recordMany = outbox.recordMany.bind(outbox);
    outbox.recordMany = () => Promise.reject(new Error('database unavailable'));
    logger.info.mockClear();

    await standings().queueDue(after(ROUND_2_DONE, 31));

    expect(positions).toEqual(new Map([['e1', 1], ['e2', 2]]));
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'email.liveStandings.sendFailed' }),
      'Failed to queue the live standings emails',
    );
    expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'email.liveStandings.queued' }), expect.any(String));

    outbox.recordMany = recordMany;
    await standings().queueDue(after(ROUND_2_DONE, 36));

    const [round2] = emailsTo(ana.user.id).filter((email) => email.subject?.startsWith('After round 2'));
    expect(round2.textBody).toContain('2. Entry e1, yours, -7, down 1');
    expect(positions).toEqual(new Map([['e1', 2], ['e2', 1]]));
  });

  it('logs a contest whose standings fail and still sends the others', async () => {
    const { league, masters, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6)]);
    const broken = world.addContest(league.id, { name: 'Broken Pool', status: ContestStatus.ACTIVE, sportEventIds: [masters.id] });
    failingContestId = broken.id;

    await standings().queueDue(after(ROUND_1_DONE, 31));

    expect(outbox.rows).toHaveLength(1);
    const [failure] = loggedEntries(logger.error);
    expect(failure.action).toBe('email.liveStandings.failed');
    expect(failure.data?.['contestId']).toBe(broken.id);
  });
  it('logs a contest whose event has no Round row for the round that finished, and sends it no round email', async () => {
    const { league, masters, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6)]);
    missingRounds.add(masters.id);

    await standings().queueDue(after(ROUND_1_DONE, 31));

    expect(outbox.rows).toHaveLength(0);
    const [failure] = loggedEntries(logger.error);
    expect(failure).toMatchObject({ action: 'email.liveStandings.failed', data: { contestId: contest.id, error: `Event ${masters.id} has no round 1 to report standings after` } });
  });

  it('sends nothing and logs nothing when no contest is live', async () => {
    liveMasters({ status: SportEventStatus.COMPLETED });
    for (const contest of world.contests.values()) world.contests.set(contest.id, { ...contest, status: ContestStatus.COMPLETED });

    await standings().queueDue(after(ROUND_1_DONE, 31));

    expect(outbox.rows).toHaveLength(0);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs a failure that is not an Error by its text', async () => {
    const { contest } = liveMasters();
    failingContestId = contest.id;
    failure = 'leaderboard timed out';

    await standings().queueDue(after(ROUND_1_DONE, 31));

    const [failed] = loggedEntries(logger.error);
    expect(failed).toMatchObject({ action: 'email.liveStandings.failed', data: { error: 'leaderboard timed out' } });
  });

  it('sends nothing for a contest whose league is gone', async () => {
    const { contest } = liveMasters();
    world.contests.set(contest.id, { ...contest, leagueId: 'no-such-league' });
    boards.set(contest.id, [row('e1', { id: 'squad-x', name: 'X' }, 1, -6)]);

    await standings().queueDue(after(ROUND_1_DONE, 31));

    expect(outbox.rows).toHaveLength(0);
  });

  it('measures an event\'s settling from the first of its standings to freeze', async () => {
    const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
    const masters = world.addSportEvent({ name: 'The Masters', startDate: new Date('2026-04-09T11:40:00.000Z'), status: SportEventStatus.COMPLETED, roundCount: 4 });
    const pga = world.addSportEvent({ name: 'PGA Championship', startDate: new Date('2026-05-14T11:00:00.000Z'), status: SportEventStatus.SCHEDULED, roundCount: 4 });
    const contest = world.addContest(league.id, { name: 'Majors Pool', status: ContestStatus.ACTIVE, sportEventIds: [masters.id, pga.id] });
    const ana = member(league.id, 'Ana');
    const firstAt = new Date('2026-04-13T00:00:00.000Z');
    await settle(contest.id, masters.id, 'e1', firstAt);
    // The slot is written whole, so the later entry's write keeps the first one's row.
    const first = (await world.slotStandingRepo().findByContest(contest.id)).map(({ id: _id, ...standing }) => ({ ...standing, survivor: null, rosterPicks: null }));
    await world.slotStandingRepo().upsertMany(contest.id, [slotOf(world, contest.id, masters.id)], [...first, {
      contestId: contest.id, contestEntryId: 'e2', contestSeasonSlotId: slotOf(world, contest.id, masters.id), position: 2, displayPosition: '2',
      scoredPickCount: 4, correctPickCount: null, survivor: null, rosterPicks: null, totalScore: -3, asOf: after(firstAt, 90), settledAt: after(firstAt, 90),
    }], []);
    boards.set(contest.id, [row('e1', ana.squad, 1, -9)]);

    await standings().queueDue(after(firstAt, 31));

    expect(emailsTo(ana.user.id).map((email) => email.subject)).toEqual(['After The Masters: Majors Pool']);
  });

  it('passes over a standing kept on a covered slot no event is linked to, and still sends the settled event\'s result', async () => {
    const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
    const masters = world.addSportEvent({ name: 'The Masters', startDate: new Date('2026-04-09T11:40:00.000Z'), status: SportEventStatus.COMPLETED, roundCount: 4 });
    const pga = world.addSportEvent({ name: 'PGA Championship', startDate: new Date('2026-05-14T11:00:00.000Z'), status: SportEventStatus.SCHEDULED, roundCount: 4 });
    const added = world.addContest(league.id, { name: 'Majors Pool', status: ContestStatus.ACTIVE, sportEventIds: [masters.id, pga.id] });
    const unlinked = buildCoveredSlot({ seasonSlotId: 'season-slot-unlinked', sportEventId: null });
    world.contests.set(added.id, { ...added, coveredSlots: [...added.coveredSlots, unlinked] });
    const ana = member(league.id, 'Ana');
    const settledAt = new Date('2026-04-13T00:00:00.000Z');
    await settle(added.id, masters.id, 'e1', settledAt);
    await world.slotStandingRepo().upsertMany(added.id, [unlinked.contestSeasonSlotId], [{
      contestId: added.id, contestEntryId: 'e1', contestSeasonSlotId: unlinked.contestSeasonSlotId, position: 1, displayPosition: '1',
      scoredPickCount: 1, correctPickCount: null, survivor: null, rosterPicks: null, totalScore: 1, asOf: after(settledAt, 10), settledAt: after(settledAt, 10),
    }], []);
    boards.set(added.id, [row('e1', ana.squad, 1, -9)]);

    await standings().queueDue(after(settledAt, 31));

    expect(emailsTo(ana.user.id).map((email) => email.subject)).toEqual(['After The Masters: Majors Pool']);
  });

  it('shows no score for an entry the board has not placed, and no event score for an entry with none in the event', async () => {
    const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
    const masters = world.addSportEvent({ name: 'The Masters', startDate: new Date('2026-04-09T11:40:00.000Z'), status: SportEventStatus.COMPLETED, roundCount: 4 });
    const pga = world.addSportEvent({ name: 'PGA Championship', startDate: new Date('2026-05-14T11:00:00.000Z'), status: SportEventStatus.IN_PROGRESS, roundCount: 4 });
    const contest = world.addContest(league.id, { name: 'Majors Pool', status: ContestStatus.ACTIVE, sportEventIds: [masters.id, pga.id] });
    const ana = member(league.id, 'Ana');
    const settledAt = new Date('2026-04-13T00:00:00.000Z');
    await settle(contest.id, masters.id, 'e1', settledAt);
    boards.set(contest.id, [row('e1', ana.squad, null, null, {
      events: [{ sportEventId: masters.id, position: null, displayPosition: null, score: null }],
    })]);

    await standings().queueDue(after(settledAt, 31));

    const [toAna] = emailsTo(ana.user.id);
    expect(toAna.textBody).toContain('Entry e1, yours');
    expect(toAna.textBody).not.toContain('Entry e1, yours, -');
    expect(toAna.textBody).not.toContain('Next event: PGA Championship, picks close');
  });

  it('shows no week score for an entry the week placed without points, and no season score for an entry the season has not placed', async () => {
    const settledAt = new Date('2026-09-15T04:00:00.000Z');
    const { league, contest, week1, week2, week3 } = await liveWeeks(ContestType.PICK_EM, settledAt);
    const ana = member(league.id, 'Ana');
    const board = pickEmBoard(contest.id, [week1.id, week2.id, week3.id], [
      { entryId: 'e1', squad: ana.squad, position: 1, total: 0, week1: { position: 1, points: 0 } },
    ]);
    board.entries[0] = { ...board.entries[0], position: null, displayPosition: null, weeks: board.entries[0].weeks.map((week, index) => (index === 0 ? { ...week, points: null } : week)) };
    pickEmBoards.set(contest.id, board);

    await standings().queueDue(after(settledAt, 31));

    const [toAna] = emailsTo(ana.user.id);
    expect(toAna.textBody).toContain('Week 1, everyone:\n1. Entry e1, yours, no score yet');
    expect(toAna.textBody).toContain('Season standings, by points:\n-. Entry e1, yours, no score yet');
  });

  it('counts entries still in from the entries themselves when the board has no row for the week', async () => {
    const settledAt = new Date('2026-09-15T04:00:00.000Z');
    const { league, contest, week1, week2, week3 } = await liveWeeks(ContestType.SURVIVOR, settledAt);
    const ben = member(league.id, 'Ben');
    const board = survivorBoard(contest.id, [week1.id, week2.id, week3.id], [
      { entryId: 'e1', squad: ben.squad, position: 1, weeksSurvived: 1 },
      { entryId: 'e2', squad: ben.squad, position: 2, weeksSurvived: 0, outInWeek1: { team: 'Chicago Bears' } },
    ]);
    survivorBoards.set(contest.id, { ...board, weeks: board.weeks.slice(1) });

    await standings().queueDue(after(settledAt, 31));

    expect(emailsTo(ben.user.id)[0].textBody).toContain('1 of 2 entries is still in Last One Standing.');
  });

  it('sends nothing for a bracket whose event is not under way', async () => {
    const done = new Date('2026-03-21T04:30:00.000Z');
    const { league, tournament, contest } = liveBracket(done);
    const ana = member(league.id, 'Ana');
    bracketBoards.set(contest.id, { entries: [bracketRow('e1', ana.squad, 1, 30, 190)] });
    world.sportEvents.set(tournament.id, { ...tournament, status: SportEventStatus.SCHEDULED });

    await standings().queueDue(after(done, 31));

    expect(outbox.rows).toHaveLength(0);
  });

  it('names a bracket round from its sport\'s own words, under no league name, when its sport league is not found', async () => {
    const done = new Date('2026-03-21T04:30:00.000Z');
    const { league, contest } = liveBracket(done);
    const ana = member(league.id, 'Ana');
    bracketBoards.set(contest.id, { entries: [bracketRow('e1', ana.squad, 1, 30, 190)] });
    sportLeagueFound = false;

    await standings().queueDue(after(done, 31));

    const [toAna] = emailsTo(ana.user.id);
    expect(toAna.subject).toBe('After First Round: March Madness');
    expect(toAna.textBody).toContain('NCAA Tournament, March Madness');
    expect(toAna.textBody).not.toContain('PGA Tour');
  });

  it('logs a failure to queue that is not an Error by its text', async () => {
    const { league, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6)]);
    const locked: unknown = 'outbox locked';
    outbox.recordMany = async () => {
      throw locked;
    };

    await standings().queueDue(after(ROUND_1_DONE, 31));

    const [failed] = loggedEntries(logger.error);
    expect(failed).toMatchObject({ action: 'email.liveStandings.sendFailed', data: { error: 'outbox locked' } });
  });

  describe('LiveStandings.queueEventContests, the SPORT_EVENT_LIVE_STANDINGS job', () => {
    const queuedChecks = () => jobRows.rows
      .filter((job) => job.type === BackgroundJobType.CONTEST_LIVE_STANDINGS)
      .map((job) => ({ contestId: ContestLiveStandingsJobPayloadSchema.parse(job.payload).contestId, runAt: job.runAt }));
    /** The event's job as the runner runs and ends it: the checks it answers are written to the job table. */
    const queueEventContests = (service: LiveStandings, sportEventId: string, now: Date) => viaJobHandler(async () =>
      endOfAnswer(await service.queueEventContests(sportEventId, now), (requests) => jobRows.enqueueAll(requests)));

    it('queues one check per live contest on the event, due a buffer after the write, and none for a contest not live, a squares board or another event', async () => {
      const { league, masters, contest } = liveMasters();
      world.addContest(league.id, { status: ContestStatus.OPEN, sportEventIds: [masters.id] });
      world.addContest(league.id, { status: ContestStatus.ACTIVE, contestType: ContestType.SQUARES, sportEventIds: [masters.id] });
      const elsewhere = world.addSportEvent({ startDate: ROUND_1_DONE, status: SportEventStatus.IN_PROGRESS });
      world.addContest(league.id, { status: ContestStatus.ACTIVE, sportEventIds: [elsewhere.id] });

      const answer = await queueEventContests(standings().service, masters.id, ROUND_1_DONE);

      expect(answer).toEqual({ changedCount: 1, result: { contestCount: 1 } });
      expect(queuedChecks()).toEqual([{ contestId: contest.id, runAt: after(ROUND_1_DONE, 30) }]);
      expect(outbox.rows).toHaveLength(0);
    });

    it('queues no second check for a write in the same minute, but one of its own for a later write', async () => {
      const { masters, contest } = liveMasters();
      const service = standings().service;

      // Two writes 10 and 50 seconds into a minute, each due a buffer later rounded up to the next whole minute.
      await queueEventContests(service, masters.id, new Date(ROUND_1_DONE.getTime() + 10_000));
      await queueEventContests(service, masters.id, new Date(ROUND_1_DONE.getTime() + 50_000));
      await queueEventContests(service, masters.id, after(ROUND_1_DONE, 5));

      expect(queuedChecks()).toEqual([
        { contestId: contest.id, runAt: after(ROUND_1_DONE, 31) },
        { contestId: contest.id, runAt: after(ROUND_1_DONE, 35) },
      ]);
    });

    it('leaves no row for an event with no live contest', async () => {
      const quiet = world.addSportEvent({ startDate: ROUND_1_DONE, status: SportEventStatus.IN_PROGRESS });

      await expect(queueEventContests(standings().service, quiet.id, ROUND_1_DONE)).resolves.toBe(DISCARD_BACKGROUND_JOB);
      expect(queuedChecks()).toEqual([]);
    });
  });

  it('runs a results write\'s event job, then each live contest\'s check when it comes due, through the app\'s handlers', async () => {
    const { league, masters, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6)]);
    let now = after(ROUND_1_DONE, 1);
    jobClock = () => now;
    const { service } = standings();
    const run = () => new BackgroundJobRunner({ starts: testJobStarts, 
      unitOfWork: passThroughUnitOfWork,
      jobs: jobRows,
      handlers: jobHandlers({
        SPORT_EVENT_LIVE_STANDINGS: sportEventLiveStandingsJobHandler(service, () => now),
        CONTEST_LIVE_STANDINGS: contestLiveStandingsJobHandler(service, () => now),
        CONTEST_STANDINGS_MOMENT: contestStandingsMomentJobHandler(service, () => now),
      }),
      logger: fakeLogger(),
      now: () => now,
    }).drain();
    // The round's last score write queued its event's job (`tellLiveStandingsOnResultsChangedHandler`).
    const queue = new BackgroundJobQueue({ now: () => new Date(), jobs: jobRows, currentStart: () => TEST_JOB_START });
    await queue.enqueueAll([queue.request(BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS, { sportEventId: masters.id }, { dedupeKey: null, runAt: now })]);

    await run();
    expect(outbox.rows).toHaveLength(0);
    now = after(ROUND_1_DONE, 31);
    await run();

    expect(emailsTo(ana.user.id)).toHaveLength(1);
  });

  it('sends a round finished mid-minute when its contest\'s check runs at the time it was queued for, never a moment early', async () => {
    const { league, masters, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6)]);
    // The round's last score lands 40 seconds into the minute.
    const finishedAt = new Date(ROUND_1_DONE.getTime() + 40_000);
    fields.set(masters.id, [golfer('g1', [done(1, finishedAt)]), golfer('g2', [done(1, after(finishedAt, -20))])]);
    let now = new Date(finishedAt.getTime() + 5_000);
    jobClock = () => now;
    const { service } = standings();
    const run = () => new BackgroundJobRunner({ starts: testJobStarts, 
      unitOfWork: passThroughUnitOfWork,
      jobs: jobRows,
      handlers: jobHandlers({
        SPORT_EVENT_LIVE_STANDINGS: sportEventLiveStandingsJobHandler(service, () => now),
        CONTEST_LIVE_STANDINGS: contestLiveStandingsJobHandler(service, () => now),
        CONTEST_STANDINGS_MOMENT: contestStandingsMomentJobHandler(service, () => now),
      }),
      logger: fakeLogger(),
      now: () => now,
    }).drain();
    const queue = new BackgroundJobQueue({ now: () => new Date(), jobs: jobRows, currentStart: () => TEST_JOB_START });
    await queue.enqueueAll([queue.request(BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS, { sportEventId: masters.id }, { dedupeKey: null, runAt: now })]);
    await run();

    // The check runs the moment it was queued for, as the runner would pick it up.
    const check = expectDefined(jobRows.rows.find((job) => job.type === BackgroundJobType.CONTEST_LIVE_STANDINGS));
    now = expectDefined(check.runAt);
    await run();

    expect(emailsTo(ana.user.id)).toHaveLength(1);
  });

  it('queues each due moment as a job of its own, so one whose emails cannot be queued fails alone and the other is still sent (#3069)', async () => {
    const { league, masters, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6)]);
    // A second event under way whose first round also finished: two round emails due in one check.
    const heritage = world.addSportEvent({ name: 'RBC Heritage', startDate: masters.startDate, status: SportEventStatus.IN_PROGRESS, roundCount: 4 });
    fields.set(heritage.id, [golfer('h1', [done(1, ROUND_1_DONE)]), golfer('h2', [done(1, after(ROUND_1_DONE, -20))])]);
    world.contests.set(contest.id, { ...contest, sportEventIds: [masters.id, heritage.id] });
    const recordMany = outbox.recordMany.bind(outbox);
    let calls = 0;
    outbox.recordMany = (...args) => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error('database unavailable')) : recordMany(...args);
    };

    const { service } = standings();
    const now = after(ROUND_1_DONE, 31);
    const moments = momentsOf(await service.tellContest(contest.id, now));
    expect(moments).toHaveLength(2);
    const [first, second] = moments;

    await expect(service.tellMoment(expectDefined(first), now)).rejects.toThrow('database unavailable');
    await expect(service.tellMoment(expectDefined(second), now)).resolves.toEqual({ changedCount: 1 });

    expect(emailsTo(ana.user.id)).toHaveLength(1);
    // The failed moment's job is tried again, and sends then.
    await expect(service.tellMoment(expectDefined(first), now)).resolves.toEqual({ changedCount: 1 });
    expect(emailsTo(ana.user.id)).toHaveLength(2);
    // The contest's next check finds both told and queues nothing.
    await expect(service.tellContest(contest.id, now)).resolves.toBe(DISCARD_BACKGROUND_JOB);
  });

  it('leaves no row for a contest no longer live, telling it nothing', async () => {
    const { league, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6)]);
    world.contests.set(contest.id, { ...contest, status: ContestStatus.COMPLETED });

    await expect(standings().service.tellContest(contest.id, after(ROUND_1_DONE, 31))).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(outbox.rows).toHaveLength(0);
  });

  it('CONTEST_LIVE_STANDINGS [run-twice]: a contest\'s check run again at the same time queues the same moment, sends nothing itself, and queues nothing once it is told', async () => {
    const { league, masters, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6)]);
    const service = standings().service;
    const now = after(ROUND_1_DONE, 31);
    const round1 = { kind: EmailSubjectKind.CONTEST_ROUND, contestId: contest.id, sportEventRoundId: roundIdOf(masters.id, 1) };

    expect(momentsOf(await service.tellContest(contest.id, now))).toEqual([round1]);
    expect(momentsOf(await service.tellContest(contest.id, now))).toEqual([round1]);
    expect(outbox.rows).toHaveLength(0);
    await service.tellMoment(round1, now);
    await expect(service.tellContest(contest.id, now)).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(emailsTo(ana.user.id)).toHaveLength(1);
  });

  it('CONTEST_STANDINGS_MOMENT [run-twice]: a moment\'s job run again at the same time sends no email twice and leaves no row the second time', async () => {
    const { league, masters, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6)]);
    const service = standings().service;
    const round1 = { kind: EmailSubjectKind.CONTEST_ROUND, contestId: contest.id, sportEventRoundId: roundIdOf(masters.id, 1) };

    await expect(service.tellMoment(round1, after(ROUND_1_DONE, 31))).resolves.toEqual({ changedCount: 1 });
    await expect(service.tellMoment(round1, after(ROUND_1_DONE, 31))).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(emailsTo(ana.user.id)).toHaveLength(1);
  });

  it('discards a moment\'s job whose contest is no longer live by the time it runs, sending nothing', async () => {
    const { league, masters, contest } = liveMasters();
    const ana = member(league.id, 'Ana');
    boards.set(contest.id, [row('e1', ana.squad, 1, -6)]);
    world.contests.set(contest.id, { ...contest, status: ContestStatus.COMPLETED });
    const round1 = { kind: EmailSubjectKind.CONTEST_ROUND, contestId: contest.id, sportEventRoundId: roundIdOf(masters.id, 1) };

    await expect(standings().service.tellMoment(round1, after(ROUND_1_DONE, 31))).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(emailsTo(ana.user.id)).toEqual([]);
  });

  it('fails a moment\'s job whose board cannot be read, so the runner tries it again within the hour, and logs it', async () => {
    const { league, masters, contest } = liveMasters();
    member(league.id, 'Ana');
    failingContestId = contest.id;
    const round1 = { kind: EmailSubjectKind.CONTEST_ROUND, contestId: contest.id, sportEventRoundId: roundIdOf(masters.id, 1) };

    await expect(standings().service.tellMoment(round1, after(ROUND_1_DONE, 31))).rejects.toBe(failure);
    expect(logger.error).toHaveBeenCalledWith(
      { action: 'email.liveStandings.failed', data: { contestId: contest.id, leagueId: league.id, about: EmailSubjectKind.CONTEST_ROUND, error: 'leaderboard unavailable' } },
      expect.any(String),
    );
  });
});
