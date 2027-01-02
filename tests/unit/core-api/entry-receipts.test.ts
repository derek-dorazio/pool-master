/**
 * Entry receipts for the formats whose members pick games (#867): a pick'em week, a bracket and a
 * survivor week. The contest world is in memory; the email service is the real one over an
 * in-memory outbox, so the tests assert on the emails recorded.
 */
import { PickHolderKind } from '@poolmaster/contract';
import { teamHolder } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/pick-holder';
import { AWAY_SIDE, HOME_SIDE, legacyMatch } from '../../support/match-sides';
import { jest } from '@jest/globals';
import {
  ContestEntryStatus,
  HomeAway,
  MatchSideOutcome,
  PickEmMode,
  ContestType,
  Sport,
  type ContestEntryRoundMatchPrediction,
  TiebreakerKind,
  SeriesFormat,
} from '@poolmaster/shared/domain';
import { EMAIL_SETTINGS, EmailService } from '../../../packages/core-api/src/modules/email';
import { EntryReceipts, type DrawnSquaresBoard, type EntryReceiptDeps } from '../../../packages/core-api/src/modules/notifications';
import type { GamePickGame, GamePickTeam, GamePicksView } from '../../../packages/core-api/src/modules/selections/prediction-service';
import { fakeLogger } from '../../support/fake-logger';
import { inMemoryEmailMessages, inMemoryEmailOptOuts, inMemoryEmailSuppressions, type InMemoryEmailMessages } from '../../support/in-memory-email-messages';
import { TEST_UNSUBSCRIBE, TEST_PLAN_ENTITLEMENTS } from '../../support/email-service';
import { expectDefined } from '../../support/expect-defined';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { namedSlotOfRound } from '../../support/round-slots';
import { emailTemplateDefinitions } from '../../support/email-template-definitions';

/** The names of the slots a bracket's rounds are played in, first to final, as a test sets them (#2006). */
let slotNames: readonly string[] = [];

const SUBMITTED_AT = new Date('2026-09-10T12:00:00.000Z');
const KICKOFF = new Date('2026-09-13T17:00:00.000Z');

function team(name: string): GamePickTeam {
  return { sportEventParticipantId: `sep-${name}`, participantId: `participant-${name}`, name, shortName: null, seedNumber: null };
}

/** One game of the view: `away` at `home`, the entry's pick of `picked`, unpicked when undefined. */
function game(options: {
  id: string;
  away: string;
  home: string;
  picked?: string;
  confidence?: number;
  homeSpread?: number;
  roundNumber?: number;
  matchNumber?: number;
  kickoff?: Date;
  predictedAway?: string;
  predictedHome?: string;
  /** Played at a neutral site: neither side home or away. */
  neutral?: boolean;
  /** Out of a ranked pick'em's slate (#2165) when false. */
  inSlate?: boolean;
  /**
   * The away side is a play-in-fed seat the entry picked as the seat (10h.2f.2), and `cameThrough`
   * the team its play-in sent through, while undefined it is unplayed. `picked` is then left out.
   */
  seatPick?: { seasonSeatId: string; candidates: readonly string[]; cameThrough?: string };
}): GamePickGame {
  const away = team(options.away);
  const home = team(options.home);
  return {
    match: legacyMatch({
      id: options.id,
      homeSportEventParticipantId: home.sportEventParticipantId,
      awaySportEventParticipantId: away.sportEventParticipantId,
      isNeutralSite: options.neutral ?? false,
      homeSpread: options.homeSpread ?? null,
      roundNumber: options.roundNumber ?? 1, slot: namedSlotOfRound(options.roundNumber ?? 1, slotNames),
      matchNumber: options.matchNumber ?? 1,
    }),
    kickoff: options.kickoff ?? KICKOFF,
    kickoffScheduled: true,
    locksAt: null,
    isNeutralSite: options.neutral ?? false,
    sides: [
      {
        sideNumber: AWAY_SIDE,
        homeAway: options.neutral ? HomeAway.NONE : HomeAway.AWAY,
        team: away,
        outcome: MatchSideOutcome.PENDING,
        predictedTeam: options.seatPick !== undefined
          ? (options.seatPick.cameThrough === undefined ? null : team(options.seatPick.cameThrough))
          : options.predictedAway === undefined ? away : team(options.predictedAway),
        predictedFedSeat: options.seatPick === undefined ? null : { seasonSeatId: options.seatPick.seasonSeatId, seedNumber: 16, candidates: options.seatPick.candidates.map(team) },
        pickHolder: options.seatPick !== undefined
          ? { kind: PickHolderKind.FED_SEAT, seasonSeatId: options.seatPick.seasonSeatId }
          : teamHolder((options.predictedAway === undefined ? away : team(options.predictedAway)).sportEventParticipantId),
        reachedByPickOutcome: null,
        spread: options.homeSpread === undefined ? null : 0 - options.homeSpread,
        pollRank: null,
        pickRefusal: null,
        usedInSlot: null,
      },
      {
        sideNumber: HOME_SIDE,
        homeAway: options.neutral ? HomeAway.NONE : HomeAway.HOME,
        team: home,
        outcome: MatchSideOutcome.PENDING,
        predictedTeam: options.predictedHome === undefined ? home : team(options.predictedHome),
        predictedFedSeat: null,
        pickHolder: teamHolder((options.predictedHome === undefined ? home : team(options.predictedHome)).sportEventParticipantId),
        reachedByPickOutcome: null,
        spread: options.homeSpread ?? null,
        pollRank: null,
        pickRefusal: null,
        usedInSlot: null,
      },
    ],
    locked: false,
    inSlate: options.inSlate ?? true,
    canPick: true,
        revealed: true,
    pick: options.seatPick !== undefined
      ? {
        sportEventRoundMatchId: options.id,
        sportEventParticipantId: null,
        fedSeasonSeatId: options.seatPick.seasonSeatId,
        confidence: null,
      } as ContestEntryRoundMatchPrediction
      : options.picked === undefined
        ? null
        : {
          sportEventRoundMatchId: options.id,
          sportEventParticipantId: `sep-${options.picked}`,
          fedSeasonSeatId: null,
          confidence: options.confidence ?? null,
        } as ContestEntryRoundMatchPrediction,
    pickScore: null,
    survivorOutcome: null,
  };
}

describe('EntryReceipts', () => {
  let world: InMemoryContestWorld;
  let outbox: InMemoryEmailMessages;
  let logger: ReturnType<typeof fakeLogger>;

  beforeEach(() => {
    world = new InMemoryContestWorld();
    world.sportLeagueNames.set('pga-tour', 'NFL');
    outbox = inMemoryEmailMessages();
    slotNames = [];
    logger = fakeLogger();
  });

  function receipts(reads: Pick<EntryReceiptDeps, 'squadMemberships' | 'users'> = {
    squadMemberships: world.squadMembershipRepo(),
    users: world.userRepo(),
  }): EntryReceipts {
    const config = EMAIL_SETTINGS.defaults('prod');
    const email = new EmailService({ emailTemplateDefinitions, now: () => new Date(),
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
    return new EntryReceipts({ emailTemplateDefinitions,
      leagues: world.leagueRepo(),
      ...reads,
      sportEvents: world.sportEventRepo(),
      email,
      appBaseUrl: 'https://app.example.test/',
      logger,
    });
  }

  /** A league with a squad of two active owners and a closed account, an entry in a contest on `event`. */
  async function entryIn(contestType: ContestType, eventOverrides: Parameters<InMemoryContestWorld['addSportEvent']>[0]) {
    const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
    const event = world.addSportEvent(eventOverrides);
    const contest = world.addContest(league.id, { name: 'Office Pool', contestType, sportEventIds: [event.id] });
    const squad = world.addSquad(league.id, 'Birdie Brigade');
    const owners = ['Nora', 'Cora'].map((firstName) => {
      const user = world.addUser({ firstName, lastName: 'Owner' });
      world.addMember(league.id, user.id);
      world.addSquadMember(squad.id, user.id);
      return user;
    });
    const closed = world.addUser({ firstName: 'Cal', lastName: 'Closed', status: 'INACTIVE' });
    world.addMember(league.id, closed.id);
    world.addSquadMember(squad.id, closed.id);
    const created = await world.entryRepo().create({ contestId: contest.id, squadId: squad.id, nameOf: () => 'Entry 1', contestSeasonSlotIds: world.entrySlotIdsOfContest(contest.id) }, { entriesPerContest: () => null, entriesPerSquad: null });
    if (created.status !== 'created') throw new Error('entry not created');
    return { contest, event, entry: created.entry, owners };
  }

  function view(base: { contestId: string; entryId: string; sportEventId: string }, overrides: Partial<GamePicksView>): GamePicksView {
    return {
      ...base,
      contestSeasonSlotId: 'contest-slot-week',
      entryName: 'Entry 1',
      contestType: ContestType.PICK_EM,
      mode: null,
      againstTheSpread: false,
      slate: null,
      tiebreaker: { kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 0, max: 999 },
      survivor: null,
      bracket: null,
      status: ContestEntryStatus.SUBMITTED,
      submittedAt: SUBMITTED_AT,
      picksCloseAt: KICKOFF,
      ownEntry: true,
      submitRefusal: 'ALREADY_SUBMITTED',
      missedWeek: false,
      canEdit: false,
      pickedCount: 0,
      gameCount: 0,
      confidenceCount: null,
      confidenceValues: [],
      tiebreakerMatchId: null,
      tiebreakerSeriesFormat: null,
      tiebreakerValue: null,
      tiebreakerRefusal: 'NO_TIEBREAKER',
      points: null,
      maxPossiblePoints: null,
      games: [],
      voidedPicks: [],
      times: { answeredAt: SUBMITTED_AT, checkAgainAt: null },
      ...overrides,
    };
  }

  /** The submitted week as PredictionService hands it over: the contest, entry, event and squad memberships it already loaded. */
  async function submitted(picks: GamePicksView, sent: EntryReceipts = receipts()): Promise<void> {
    const [entry, sportEvent] = await Promise.all([
      world.entriesWithSquads().findByIdWithSquad(picks.entryId),
      world.sportEventRepo().findContestEvents([picks.sportEventId]).then((events) => events.at(0)),
    ]);
    const contest = world.contests.get(picks.contestId);
    if (!contest || !entry || !sportEvent) throw new Error('week missing');
    const squadMemberships = await world.squadMembershipRepo().findBySquads([entry.squadId]);
    return sent.gamePicksSubmitted(picks, { contest, entry, sportEvent, squadMemberships });
  }

  /** The drawn board with its contest's entries and its event's id, as SquaresService hands them over. */
  async function drawn(board: DrawnSquaresBoard, sent: EntryReceipts = receipts()): Promise<void> {
    const entries = await world.entriesWithSquads().findNamesByContestWithSquad(board.contest.id);
    const sportEventId = expectDefined(world.contests.get(board.contest.id)?.sportEventIds[0], 'the contest\'s event');
    return sent.squaresDrawn({ board, entries, sportEventId });
  }

  function textTo(userId: string): string {
    return outbox.rows.find((row) => row.recipientUserId === userId)?.textBody ?? '';
  }

  it('sends each active owner a pick\'em receipt under the week\'s header with every pick at its spread and confidence and the tiebreaker in points, from the contest\'s league', async () => {
    const { contest, event, entry, owners } = await entryIn(ContestType.PICK_EM, { name: 'Week 1', sport: Sport.FOOTBALL, startDate: KICKOFF });

    await submitted(view({ contestId: contest.id, entryId: entry.id, sportEventId: event.id }, {
      mode: PickEmMode.CONFIDENCE,
      againstTheSpread: true,
      tiebreakerMatchId: 'game-1',
      tiebreakerSeriesFormat: SeriesFormat.SINGLE_GAME,
      tiebreakerValue: 45,
      games: [
        game({ id: 'game-1', away: 'Bills', home: 'Chiefs', picked: 'Chiefs', confidence: 2, homeSpread: -3.5 }),
        game({ id: 'game-2', away: 'Bears', home: 'Lions', picked: 'Bears', confidence: 1, homeSpread: -7 }),
        game({ id: 'game-3', away: 'Jets', home: 'Giants' }),
      ],
    }));

    expect(outbox.rows.map((row) => row.recipientUserId ?? '').sort((left, right) => left.localeCompare(right)))
      .toEqual(owners.map((owner) => owner.id).sort((left, right) => left.localeCompare(right)));
    expect(outbox.rows.every((row) => row.templateKey === 'CONTEST_ENTRY_COMPLETED' && row.fromName === 'Office League')).toBe(true);
    const text = textTo(owners[0].id);
    expect(text).toContain('Entry completed\nWeek 1 (NFL), ');
    expect(text).toContain('Week 1 picks:');
    expect(text).toContain('- Bills at Chiefs: Chiefs -3.5 (2)');
    expect(text).toContain('- Bears at Lions: Bears +7 (1)');
    expect(text).not.toContain('Jets at Giants');
    expect(text).toContain('Tiebreaker: 45 total points (Bills at Chiefs)');
    expect(text).toContain(`Review entry: https://app.example.test/league/OFFICE24/contests/${contest.id}/entries/${entry.id}`);
  });

  it.each([
    [SeriesFormat.BEST_OF, 'Tiebreaker: 212 total points in the last game (Celtics at Lakers)'],
    [SeriesFormat.AGGREGATE, 'Tiebreaker: 212 total points over every leg (Celtics at Lakers)'],
  ])('says what a guess counts of a match won as %s: "%s"', async (tiebreakerSeriesFormat, line) => {
    const { contest, event, entry, owners } = await entryIn(ContestType.PICK_EM, { name: 'The Finals', sport: Sport.BASKETBALL, startDate: KICKOFF });

    await submitted(view({ contestId: contest.id, entryId: entry.id, sportEventId: event.id }, {
      tiebreakerMatchId: 'series-1',
      tiebreakerSeriesFormat,
      tiebreakerValue: 212,
      games: [game({ id: 'series-1', away: 'Celtics', home: 'Lakers', picked: 'Lakers' })],
    }));

    expect(textTo(owners[0].id)).toContain(line);
  });

  it('leaves off a pick whose team the game no longer shows, and lists the others', async () => {
    const { contest, event, entry, owners } = await entryIn(ContestType.PICK_EM, { name: 'Matchday 1', sport: Sport.SOCCER, startDate: KICKOFF });

    await submitted(view({ contestId: contest.id, entryId: entry.id, sportEventId: event.id }, {
      games: [
        game({ id: 'game-1', away: 'Arsenal', home: 'Chelsea', picked: 'Spurs' }),
        game({ id: 'game-2', away: 'Fulham', home: 'Everton', picked: 'Everton', matchNumber: 2 }),
      ],
    }));

    const text = textTo(owners[0].id);
    expect(text).not.toContain('Arsenal at Chelsea');
    expect(text).toContain('- Fulham at Everton: Everton');
  });

  it('lists only a ranked pick\'em\'s slate games, leaving off a game outside the week\'s slate', async () => {
    const { contest, event, entry, owners } = await entryIn(ContestType.PICK_EM, { name: 'Week 3', sport: Sport.FOOTBALL, startDate: KICKOFF });

    await submitted(view({ contestId: contest.id, entryId: entry.id, sportEventId: event.id }, {
      games: [
        game({ id: 'game-1', away: 'Navy', home: 'Tulane', picked: 'Navy', inSlate: false }),
        game({ id: 'game-2', away: 'Auburn', home: 'Alabama', picked: 'Alabama', matchNumber: 2 }),
      ],
    }));

    const text = textTo(owners[0].id);
    expect(text).not.toContain('Navy at Tulane');
    expect(text).toContain('- Auburn at Alabama: Alabama');
  });

  it('reads a neutral-site game as "vs", a team not yet known as To be decided, a pick on a game with no line by the team alone, and a tiebreaker on no listed game by its total', async () => {
    const { contest, event, entry, owners } = await entryIn(ContestType.PICK_EM, { name: 'Week 1', sport: Sport.FOOTBALL, startDate: KICKOFF });
    const neutral = game({ id: 'game-1', away: 'Bills', home: 'Chiefs', picked: 'Chiefs', neutral: true });
    const lions = game({ id: 'game-2', away: 'Bears', home: 'Lions', picked: 'Lions' });
    const undecided = { ...lions, sides: lions.sides.map((side) => (side.sideNumber === AWAY_SIDE ? { ...side, team: null, predictedTeam: null } : side)) };

    await submitted(view({ contestId: contest.id, entryId: entry.id, sportEventId: event.id }, {
      againstTheSpread: true,
      tiebreakerMatchId: 'game-9',
      tiebreakerSeriesFormat: SeriesFormat.SINGLE_GAME,
      tiebreakerValue: 38,
      games: [neutral, undecided],
    }));

    const text = textTo(owners[0].id);
    expect(text).toContain('- Bills vs Chiefs: Chiefs');
    expect(text).toContain('- To be decided at Lions: Lions');
    expect(text).toContain('Tiebreaker: 38 total points\n');
  });

  it('names the side playing away first whichever side number it has, "at" the home side', async () => {
    const { contest, event, entry, owners } = await entryIn(ContestType.PICK_EM, { name: 'Week 1', sport: Sport.FOOTBALL, startDate: KICKOFF });
    const billsAtChiefs = game({ id: 'game-1', away: 'Bills', home: 'Chiefs', picked: 'Bills' });
    const awayOnSideTwo = { ...billsAtChiefs, sides: billsAtChiefs.sides.map((side) => ({ ...side, sideNumber: side.sideNumber === AWAY_SIDE ? HOME_SIDE : AWAY_SIDE })) };

    await submitted(view({ contestId: contest.id, entryId: entry.id, sportEventId: event.id }, { games: [awayOnSideTwo] }));

    expect(textTo(owners[0].id)).toContain('- Bills at Chiefs: Bills');
  });

  it('sends nothing, logging the skip, for a week that is not submitted', async () => {
    const { contest, event, entry } = await entryIn(ContestType.PICK_EM, { name: 'Week 1', sport: Sport.FOOTBALL, startDate: KICKOFF });

    await submitted(view({ contestId: contest.id, entryId: entry.id, sportEventId: event.id }, { submittedAt: null, status: ContestEntryStatus.DRAFT }));

    expect(outbox.rows).toEqual([]);
  });

  it('sends a second receipt when a week is submitted again, and none twice for the same submission', async () => {
    const { contest, event, entry } = await entryIn(ContestType.PICK_EM, { name: 'Week 1', sport: Sport.FOOTBALL, startDate: KICKOFF });
    const base = { contestId: contest.id, entryId: entry.id, sportEventId: event.id };
    const games = [game({ id: 'game-1', away: 'Bills', home: 'Chiefs', picked: 'Chiefs' })];

    await submitted(view(base, { games }));
    await submitted(view(base, { games }));
    await submitted(view(base, { games, submittedAt: new Date('2026-09-11T12:00:00.000Z') }));

    expect(outbox.rows).toHaveLength(4);
  });

  it('lists a bracket\'s last three rounds, the final first, in the sport league\'s words, with the teams the entry\'s own picks put there', async () => {
    const { contest, event, entry, owners } = await entryIn(ContestType.BRACKET, {
      name: 'NCAA Tournament', sport: Sport.BASKETBALL, roundCount: 4, startDate: KICKOFF,
    });
    slotNames = ['First Round', 'Elite Eight', 'Final Four', 'Championship'];

    await submitted(view({ contestId: contest.id, entryId: entry.id, sportEventId: event.id }, {
      contestType: ContestType.BRACKET,
      picksCloseAt: new Date('2026-03-19T16:15:00.000Z'),
      games: [
        game({ id: 'r1', away: 'Duke', home: 'Vermont', picked: 'Duke', roundNumber: 1, kickoff: new Date('2026-03-19T16:15:00.000Z') }),
        game({ id: 'r2-1', away: 'TBD1', home: 'TBD2', predictedAway: 'Duke', predictedHome: 'Alabama', picked: 'Duke', roundNumber: 2, matchNumber: 1 }),
        game({ id: 'r2-2', away: 'TBD3', home: 'TBD4', predictedAway: 'Houston', predictedHome: 'Purdue', picked: 'Houston', roundNumber: 2, matchNumber: 2 }),
        game({ id: 'r3', away: 'TBD5', home: 'TBD6', predictedAway: 'Duke', predictedHome: 'Houston', picked: 'Duke', roundNumber: 3 }),
        game({ id: 'r4', away: 'TBD7', home: 'TBD8', predictedAway: 'Duke', predictedHome: 'Auburn', picked: 'Duke', roundNumber: 4 }),
      ],
    }));

    const text = textTo(owners[0].id);
    expect(text).toContain('NCAA Tournament bracket:');
    expect(text).toContain('- Championship: Duke');
    expect(text).toContain('- Final Four: Duke');
    expect(text).toContain('- Elite Eight: Duke, Houston');
    expect(text).not.toContain('First Round');
    expect(text.indexOf('Championship')).toBeLessThan(text.indexOf('Elite Eight'));
    expect(text).toContain('You can change your bracket until Thu, Mar 19, 2026');
  });

  it('names a bracket pick of a play-in-fed seat by the team that came through it once its play-in is played, and leaves it off while it is unplayed (#3843)', async () => {
    const { contest, event, entry, owners } = await entryIn(ContestType.BRACKET, {
      name: 'NCAA Tournament', sport: Sport.BASKETBALL, roundCount: 2, startDate: KICKOFF,
    });
    slotNames = ['First Round', 'Championship'];
    const bracket = (cameThrough?: string) => view({ contestId: contest.id, entryId: entry.id, sportEventId: event.id }, {
      contestType: ContestType.BRACKET,
      picksCloseAt: new Date('2026-03-19T16:15:00.000Z'),
      games: [
        game({ id: 'r1', away: 'TBD1', home: 'Houston', roundNumber: 1, seatPick: { seasonSeatId: 'seat-16', candidates: ['Howard', 'Wagner'], ...(cameThrough === undefined ? {} : { cameThrough }) } }),
        game({ id: 'r2', away: 'TBD2', home: 'TBD3', predictedAway: 'Duke', predictedHome: 'Auburn', picked: 'Duke', roundNumber: 2 }),
      ],
    });

    await submitted(bracket('Howard'));
    expect(textTo(owners[0].id)).toContain('- First Round: Howard');

    outbox = inMemoryEmailMessages();
    await submitted(bracket());
    expect(textTo(owners[0].id)).not.toContain('First Round');
  });

  it('sends a survivor receipt with the team, its game and when the pick locks', async () => {
    const { contest, event, entry, owners } = await entryIn(ContestType.SURVIVOR, { name: 'Week 3', sport: Sport.FOOTBALL, startDate: KICKOFF });

    await submitted(view({ contestId: contest.id, entryId: entry.id, sportEventId: event.id }, {
      contestType: ContestType.SURVIVOR,
      games: [
        game({ id: 'game-1', away: 'Bears', home: 'Lions', picked: 'Lions' }),
        game({ id: 'game-2', away: 'Bills', home: 'Chiefs' }),
      ],
    }));

    const text = textTo(owners[0].id);
    expect(text).toContain('Week 3 pick:');
    expect(text).toContain('- Lions: Bears at Lions, Sun, Sep 13, 2026');
    expect(text).toContain('You can change your pick until Sun, Sep 13, 2026');
    expect(text).not.toContain('Bills at Chiefs');
  });

  it('logs and resolves, so the submit it follows stands, when the owners\' receipts cannot be queued', async () => {
    const { contest, event, entry } = await entryIn(ContestType.PICK_EM, { name: 'Week 1', sport: Sport.FOOTBALL, startDate: KICKOFF });
    outbox.recordMany = () => Promise.reject(new Error('database unavailable'));

    await expect(submitted(view({ contestId: contest.id, entryId: entry.id, sportEventId: event.id }, {
      games: [game({ id: 'game-1', away: 'Bills', home: 'Chiefs', picked: 'Chiefs' })],
    }))).resolves.toBeUndefined();

    expect(outbox.rows).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'email.entryReceipt.failed' }),
      'Failed to queue an entry receipt',
    );
  });

  it('reads the squad\'s owners in one user read and no membership read, the contest, entry, event and memberships coming from the submit', async () => {
    const { contest, event, entry, owners } = await entryIn(ContestType.PICK_EM, { name: 'Week 1', sport: Sport.FOOTBALL, startDate: KICKOFF });
    const reads = { squadMemberships: world.squadMembershipRepo(), users: world.userRepo() };
    const membershipReads = jest.spyOn(reads.squadMemberships, 'findBySquads');
    const userReads = jest.spyOn(reads.users, 'findByIds');

    await submitted(view({ contestId: contest.id, entryId: entry.id, sportEventId: event.id }, {
      games: [game({ id: 'game-1', away: 'Bills', home: 'Chiefs', picked: 'Chiefs' })],
    }), receipts(reads));

    expect(outbox.rows).toHaveLength(owners.length);
    expect(membershipReads).not.toHaveBeenCalled();
    expect(userReads).toHaveBeenCalledTimes(1);
  });

  describe('squaresDrawn', () => {
    /** The drawn board: rows take the away team's digits, columns the home team's. */
    function drawnBoard(contestId: string, boxes: Array<{ rowIndex: number; columnIndex: number; contestEntryId: string }>): DrawnSquaresBoard {
      return {
        contest: expectDefinedContest(contestId),
        rowTeamName: 'Eagles',
        columnTeamName: 'Chiefs',
        boxes: boxes.map((box) => ({ ...box, entryName: '' })),
        digits: {
          contestId,
          seed: 'seed',
          rowDigits: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9],
          columnDigits: [7, 1, 2, 3, 4, 5, 6, 0, 8, 9],
          drawnByUserId: null,
          drawnAt: SUBMITTED_AT,
        },
      };
    }

    function expectDefinedContest(contestId: string) {
      const contest = world.contests.get(contestId);
      if (!contest) throw new Error('contest missing');
      return contest;
    }

    it('sends every active owner of each entry with a box its boxes\' numbers by team, once, and nothing to an entry without one', async () => {
      const { contest, entry, owners } = await entryIn(ContestType.SQUARES, { name: 'Super Bowl', sport: Sport.FOOTBALL, startDate: KICKOFF });
      const empty = await world.entryRepo().create({ contestId: contest.id, squadId: entry.squadId, nameOf: () => 'Entry 2', contestSeasonSlotIds: world.entrySlotIdsOfContest(contest.id) }, { entriesPerContest: () => null, entriesPerSquad: null });
      if (empty.status !== 'created') throw new Error('entry not created');
      const board = drawnBoard(contest.id, [
        { rowIndex: 0, columnIndex: 0, contestEntryId: entry.id },
        { rowIndex: 1, columnIndex: 7, contestEntryId: entry.id },
      ]);

      await drawn(board);
      await drawn(board);

      expect(outbox.rows.map((row) => row.recipientUserId ?? '').sort((left, right) => left.localeCompare(right)))
        .toEqual(owners.map((owner) => owner.id).sort((left, right) => left.localeCompare(right)));
      const text = textTo(owners[0].id);
      expect(outbox.rows[0].subject).toBe('Your numbers: Office Pool');
      expect(text).toContain('- Box 1: Eagles 0, Chiefs 0');
      expect(text).toContain('- Box 2: Eagles 3, Chiefs 7');
      expect(text).toContain(`Review entry: https://app.example.test/league/OFFICE24/contests/${contest.id}/entries/${entry.id}`);
    });

    it('reads every box holder\'s owners in one membership read and one user read, however many entries hold boxes', async () => {
      const { contest, entry, owners } = await entryIn(ContestType.SQUARES, { name: 'Super Bowl', sport: Sport.FOOTBALL, startDate: KICKOFF });
      const otherSquad = world.addSquad(contest.leagueId, 'Second Squad');
      const otherOwner = world.addUser({ firstName: 'Otto', lastName: 'Owner' });
      world.addMember(contest.leagueId, otherOwner.id);
      world.addSquadMember(otherSquad.id, otherOwner.id);
      const other = await world.entryRepo().create({ contestId: contest.id, squadId: otherSquad.id, nameOf: () => 'Other', contestSeasonSlotIds: world.entrySlotIdsOfContest(contest.id) }, { entriesPerContest: () => null, entriesPerSquad: null });
      if (other.status !== 'created') throw new Error('entry not created');
      const reads = { squadMemberships: world.squadMembershipRepo(), users: world.userRepo() };
      const membershipReads = jest.spyOn(reads.squadMemberships, 'findBySquads');
      const userReads = jest.spyOn(reads.users, 'findByIds');

      await drawn(drawnBoard(contest.id, [
        { rowIndex: 0, columnIndex: 0, contestEntryId: entry.id },
        { rowIndex: 1, columnIndex: 1, contestEntryId: other.entry.id },
      ]), receipts(reads));

      expect(outbox.rows.map((row) => row.recipientUserId ?? '').sort((left, right) => left.localeCompare(right)))
        .toEqual([...owners.map((owner) => owner.id), otherOwner.id].sort((left, right) => left.localeCompare(right)));
      expect(membershipReads).toHaveBeenCalledTimes(1);
      expect(userReads).toHaveBeenCalledTimes(1);
    });

    it('queues every box holder\'s receipts in one outbox write, however many entries hold boxes (#1171)', async () => {
      const { contest, entry, owners } = await entryIn(ContestType.SQUARES, { name: 'Super Bowl', sport: Sport.FOOTBALL, startDate: KICKOFF });
      const otherSquad = world.addSquad(contest.leagueId, 'Second Squad');
      const otherOwner = world.addUser({ firstName: 'Otto', lastName: 'Owner' });
      world.addMember(contest.leagueId, otherOwner.id);
      world.addSquadMember(otherSquad.id, otherOwner.id);
      const other = await world.entryRepo().create({ contestId: contest.id, squadId: otherSquad.id, nameOf: () => 'Other', contestSeasonSlotIds: world.entrySlotIdsOfContest(contest.id) }, { entriesPerContest: () => null, entriesPerSquad: null });
      if (other.status !== 'created') throw new Error('entry not created');
      const writes = jest.spyOn(outbox, 'recordMany');

      await drawn(drawnBoard(contest.id, [
        { rowIndex: 0, columnIndex: 0, contestEntryId: entry.id },
        { rowIndex: 1, columnIndex: 1, contestEntryId: other.entry.id },
      ]));

      expect(writes).toHaveBeenCalledTimes(1);
      expect(writes.mock.calls[0][0]).toHaveLength(owners.length + 1);
    });

    it('names the row and column sides Away and Home while the game\'s teams are not known', async () => {
      const { contest, entry, owners } = await entryIn(ContestType.SQUARES, { name: 'Super Bowl', sport: Sport.FOOTBALL, startDate: KICKOFF });
      const board = { ...drawnBoard(contest.id, [{ rowIndex: 0, columnIndex: 0, contestEntryId: entry.id }]), rowTeamName: null, columnTeamName: null };

      await drawn(board);

      expect(textTo(owners[0].id)).toContain('- Box 1: Away 3, Home 7');
    });

    it('logs and resolves, sending nothing, when the draw is missing from the board', async () => {
      const { contest, entry } = await entryIn(ContestType.SQUARES, { name: 'Super Bowl', sport: Sport.FOOTBALL, startDate: KICKOFF });
      const board = { ...drawnBoard(contest.id, [{ rowIndex: 0, columnIndex: 0, contestEntryId: entry.id }]), digits: null };

      await expect(drawn(board)).resolves.toBeUndefined();

      expect(outbox.rows).toHaveLength(0);
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'email.entryReceipt.skipped' }), expect.any(String));
    });
  });
});
