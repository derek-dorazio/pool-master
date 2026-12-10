/**
 * The entry-window rules of a contest of one or more events (#713): when entries can be made,
 * when each event's picks can change, when each event's picks are revealed, and which event a
 * contest's pages open on.
 */
import { withHomeAway, legacyMatch, squaresGameOf } from '../../support/match-sides';
import { ContestStatus, MatchFormat, MatchStatus, PickEmMode, SeasonSlotStatus, ContestType, SportEventStatus, hasSportEventStarted } from '@poolmaster/shared/domain';
import {
  ContestCutoffKind,
  PickWindow,
  areContestEntriesOpen,
  areEventPicksOpen,
  areEventPicksRevealed,
  areMatchPicksOpen,
  areMatchPicksRevealed,
  contestCutoff,
  contestWindowReadsGames,
  cutoffTiming,
  gameWindow,
  hasRoundMatchStarted,
  isContestPickingOver,
  PickWindowScope,
  slotPickWindow,
} from '../../../packages/core-api/src/modules/contests/entry-window';
import { weekRoundSlot } from '../../support/round-slots';

const NOW = new Date('2026-05-10T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

function event(id: string, startOffsetHours: number, status: SportEventStatus = SportEventStatus.SCHEDULED) {
  return { id, status, startDate: new Date(NOW.getTime() + startOffsetHours * HOUR) };
}

const played = event('masters', -30 * 24, SportEventStatus.COMPLETED);
const teedOffLate = event('pga-late-update', -1); // start time passed, status not yet moved on
const inProgressEarly = event('pga-early', 5, SportEventStatus.IN_PROGRESS);
const upcoming = event('us-open', 24);
const later = event('open-championship', 24 * 30);

describe('areContestEntriesOpen — joining, renaming and leaving a contest', () => {
  it('opens entries on an OPEN, undrawn contest none of whose events has started', () => {
    expect(areContestEntriesOpen({ leagueIsActive: true, status: ContestStatus.OPEN }, [upcoming, later], NOW)).toBe(true);
  });

  it('closes entries once any of the contest\'s events has started, though later ones are still to come', () => {
    expect(areContestEntriesOpen({ leagueIsActive: true, status: ContestStatus.OPEN }, [teedOffLate, later], NOW)).toBe(false);
    expect(areContestEntriesOpen({ leagueIsActive: true, status: ContestStatus.OPEN }, [inProgressEarly, later], NOW)).toBe(false);
  });

  it.each([ContestStatus.DRAFT, ContestStatus.ACTIVE, ContestStatus.COMPLETED])(
    'closes entries on a %s contest even before any event starts',
    (status) => {
      expect(areContestEntriesOpen({ leagueIsActive: true, status }, [upcoming], NOW)).toBe(false);
    },
  );

  it('closes entries in an inactive league, which is read-only, though the contest is open and its events are to come', () => {
    expect(areContestEntriesOpen({ leagueIsActive: false, status: ContestStatus.OPEN }, [upcoming, later], NOW)).toBe(false);
  });

  it('closes entries once a random draw has dealt, before the event starts', () => {
    expect(areContestEntriesOpen({ leagueIsActive: true, status: ContestStatus.OPEN, drawnAt: NOW }, [upcoming], NOW)).toBe(false);
  });
});

describe('areEventPicksOpen — changing and submitting one event\'s picks', () => {
  it('takes picks for an event still to start while the contest is OPEN', () => {
    expect(areEventPicksOpen({ leagueIsActive: true, status: ContestStatus.OPEN }, upcoming, NOW)).toBe(true);
  });

  it('still takes picks for a later event on an ACTIVE contest whose first event is being played', () => {
    expect(areEventPicksOpen({ leagueIsActive: true, status: ContestStatus.ACTIVE }, later, NOW)).toBe(true);
  });

  it('closes an event\'s picks at its scheduled start, before its status is moved on', () => {
    expect(areEventPicksOpen({ leagueIsActive: true, status: ContestStatus.ACTIVE }, teedOffLate, NOW)).toBe(false);
  });

  it('closes an event\'s picks once it is marked in progress, before its scheduled start', () => {
    expect(areEventPicksOpen({ leagueIsActive: true, status: ContestStatus.ACTIVE }, inProgressEarly, NOW)).toBe(false);
  });

  it.each([ContestStatus.DRAFT, ContestStatus.COMPLETED])(
    'takes no picks on a %s contest, even for an event still to start',
    (status) => {
      expect(areEventPicksOpen({ leagueIsActive: true, status }, upcoming, NOW)).toBe(false);
    },
  );

  it('takes no picks once a random draw has dealt', () => {
    expect(areEventPicksOpen({ leagueIsActive: true, status: ContestStatus.OPEN, drawnAt: NOW }, upcoming, NOW)).toBe(false);
  });
});

describe('areEventPicksRevealed — who may see one event\'s picks', () => {
  it.each([ContestStatus.DRAFT, ContestStatus.OPEN])(
    'keeps every event\'s picks hidden on a %s contest, even one whose start has passed',
    (status) => {
      expect(areEventPicksRevealed({ status }, teedOffLate, NOW)).toBe(false);
    },
  );

  it('reveals a started event\'s picks on an ACTIVE contest but keeps a later event\'s picks hidden', () => {
    const contest = { status: ContestStatus.ACTIVE };

    expect(areEventPicksRevealed(contest, played, NOW)).toBe(true);
    expect(areEventPicksRevealed(contest, teedOffLate, NOW)).toBe(true);
    expect(areEventPicksRevealed(contest, inProgressEarly, NOW)).toBe(true);
    expect(areEventPicksRevealed(contest, later, NOW)).toBe(false);
  });

  it('reveals every event\'s picks once the contest is COMPLETED, an unplayed one too', () => {
    expect(areEventPicksRevealed({ status: ContestStatus.COMPLETED }, later, NOW)).toBe(true);
  });

  it('reveals a dealt draw\'s picks while the contest is still OPEN', () => {
    expect(areEventPicksRevealed({ status: ContestStatus.OPEN, drawnAt: NOW }, upcoming, NOW)).toBe(true);
  });
});

// A week of pick'em (#716): each game's pick locks, and is revealed, at that game's own kickoff.
function game(kickoffOffsetHours: number | null, status: MatchStatus = MatchStatus.SCHEDULED, roundNumber = 1) {
  return legacyMatch({
    id: `game-${roundNumber}-${kickoffOffsetHours ?? 'untimed'}`,
    roundNumber,
    status,
    scheduledDate: kickoffOffsetHours === null ? null : new Date(NOW.getTime() + kickoffOffsetHours * HOUR),
  });
}

// The week's event started on Thursday's kickoff; its status has not been moved on yet.
const weekUnderway = event('week-6', -2);
const weekAhead = event('week-7', 48);
const thursdayGame = game(-2);
const sundayGame = game(70);

/** Whether a game of the event's opening round has kicked off, where a game's own kickoff rule applies unchanged (`hasRoundMatchStarted`). */
function hasMatchStarted(match: Omit<Parameters<typeof hasRoundMatchStarted>[0], 'id' | 'roundNumber'>, sportEvent: Parameters<typeof hasRoundMatchStarted>[1], now: Date): boolean {
  return hasRoundMatchStarted({ ...match, id: 'opening-round-game', roundNumber: 1 }, sportEvent, 1, now);
}

describe('a game\'s kickoff, in the event\'s opening round', () => {
  it('starts a game at its own scheduled time, not its event\'s start', () => {
    expect(hasMatchStarted(thursdayGame, weekUnderway, NOW)).toBe(true);
    expect(hasMatchStarted(game(3), weekUnderway, NOW)).toBe(false);
  });

  it('falls back to the event\'s start for a game with no scheduled time', () => {
    expect(hasMatchStarted(game(null), weekUnderway, NOW)).toBe(true);
    expect(hasMatchStarted(game(null), weekAhead, NOW)).toBe(false);
  });

  it.each([MatchStatus.IN_PROGRESS, MatchStatus.COMPLETED])(
    'does not start a game the feed calls %s before its posted kickoff: the kickoff alone starts it (#3058)',
    (status) => {
      expect(hasMatchStarted(game(5, status), weekAhead, NOW)).toBe(false);
      expect(hasMatchStarted(game(5, status), weekAhead, new Date(NOW.getTime() + 5 * HOUR))).toBe(true);
    },
  );

  it('starts a game the feed still calls SCHEDULED once its posted kickoff has passed (#3058)', () => {
    expect(hasMatchStarted(game(-1, MatchStatus.SCHEDULED), weekAhead, NOW)).toBe(true);
  });

  it('never starts a cancelled game, before or after its posted kickoff (#3058)', () => {
    expect(hasMatchStarted(game(5, MatchStatus.CANCELLED), weekAhead, NOW)).toBe(false);
    expect(hasMatchStarted(game(-2, MatchStatus.CANCELLED), weekUnderway, NOW)).toBe(false);
  });
});

describe('hasRoundMatchStarted — a game picked round by round', () => {
  it('does not start an untimed game of a later round at its event\'s start, nor when the feed calls it under way: it has no posted kickoff yet (#785, #3058)', () => {
    expect(hasRoundMatchStarted(game(null, MatchStatus.SCHEDULED, 2), weekUnderway, 1, NOW)).toBe(false);
    expect(hasRoundMatchStarted(game(null, MatchStatus.IN_PROGRESS, 2), weekUnderway, 1, NOW)).toBe(false);
  });

  it('starts a timed later-round game at its time, and an untimed opening-round game at its event\'s start', () => {
    expect(hasRoundMatchStarted(game(-1, MatchStatus.SCHEDULED, 2), weekAhead, 1, NOW)).toBe(true);
    expect(hasRoundMatchStarted(game(null), weekUnderway, 1, NOW)).toBe(true);
  });

  it('keeps an untimed later-round game\'s pick open while the event is under way', () => {
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, { leagueIsActive: true, status: ContestStatus.ACTIVE }, weekUnderway, game(null, MatchStatus.SCHEDULED, 2), 1, NOW)).toBe(true);
  });
});

describe('picks in an inactive league', () => {
  it('takes no change to an event\'s picks or a game\'s pick in an inactive league, which is read-only', () => {
    const shut = { leagueIsActive: false, status: ContestStatus.ACTIVE };

    expect(areEventPicksOpen(shut, later, NOW)).toBe(false);
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, shut, weekUnderway, game(null, MatchStatus.SCHEDULED, 2), 1, NOW)).toBe(false);
  });
});

describe('areMatchPicksOpen — changing one game\'s pick', () => {
  const open = { leagueIsActive: true, status: ContestStatus.OPEN };
  const active = { leagueIsActive: true, status: ContestStatus.ACTIVE };

  it('locks a game\'s pick at its own kickoff while a later game of the same week stays open', () => {
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, active, weekUnderway, thursdayGame, 1, NOW)).toBe(false);
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, active, weekUnderway, sundayGame, 1, NOW)).toBe(true);
  });

  it('locks a game with no scheduled time at its event\'s start', () => {
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, active, weekUnderway, game(null), 1, NOW)).toBe(false);
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, open, weekAhead, game(null), 1, NOW)).toBe(true);
  });

  it('keeps a game\'s pick open while the feed calls it under way before its posted kickoff, and locks it at that kickoff (#3058)', () => {
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, open, weekAhead, game(50, MatchStatus.IN_PROGRESS), 1, NOW)).toBe(true);
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, open, weekAhead, game(50, MatchStatus.IN_PROGRESS), 1, new Date(NOW.getTime() + 50 * HOUR))).toBe(false);
  });

  it('takes no pick on a cancelled game, though it never starts (#3058)', () => {
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, active, weekUnderway, game(26, MatchStatus.CANCELLED), 1, NOW)).toBe(false);
  });

  it('keeps a postponed game\'s pick open until its new kickoff while the week is under way, then locks it', () => {
    const postponedToMonday = game(26, MatchStatus.POSTPONED);

    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, active, weekUnderway, postponedToMonday, 1, NOW)).toBe(true);
    expect(areMatchPicksRevealed(PickWindow.UNTIL_MATCH_START, active, weekUnderway, postponedToMonday, 1, NOW)).toBe(false);
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, active, weekUnderway, postponedToMonday, 1, new Date(NOW.getTime() + 26 * HOUR))).toBe(false);
  });

  it('locks a postponed game with no new time yet at its old kickoff, as it was put off after picks closed', () => {
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, active, weekUnderway, game(-2, MatchStatus.POSTPONED), 1, NOW)).toBe(false);
  });

  it.each([SportEventStatus.COMPLETED, SportEventStatus.CANCELLED])(
    'locks every game of a %s event, even one whose kickoff is still to come',
    (status) => {
      expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, active, event('week-6', -2, status), sundayGame, 1, NOW)).toBe(false);
    },
  );

  it.each([ContestStatus.DRAFT, ContestStatus.COMPLETED])(
    'takes no game pick on a %s contest',
    (status) => {
      expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, { leagueIsActive: true, status }, weekAhead, sundayGame, 1, NOW)).toBe(false);
    },
  );

  it('takes no game pick on a drawn contest', () => {
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, { leagueIsActive: true, status: ContestStatus.OPEN, drawnAt: NOW }, weekAhead, sundayGame, 1, NOW)).toBe(false);
  });

  it('under an event-start window, locks every game at the event\'s start whatever its own kickoff', () => {
    expect(areMatchPicksOpen(PickWindow.UNTIL_EVENT_START, active, weekUnderway, sundayGame, 1, NOW))
      .toBe(areEventPicksOpen(active, weekUnderway, NOW));
    expect(areMatchPicksOpen(PickWindow.UNTIL_EVENT_START, active, weekUnderway, sundayGame, 1, NOW)).toBe(false);
    expect(areMatchPicksOpen(PickWindow.UNTIL_EVENT_START, open, weekAhead, game(-1), 1, NOW)).toBe(true);
  });
});

describe('areMatchPicksRevealed — who may see one game\'s pick', () => {
  const active = { status: ContestStatus.ACTIVE };

  it('reveals a game\'s pick at its own kickoff, while a later game\'s pick stays hidden', () => {
    expect(areMatchPicksRevealed(PickWindow.UNTIL_MATCH_START, active, weekUnderway, thursdayGame, 1, NOW)).toBe(true);
    expect(areMatchPicksRevealed(PickWindow.UNTIL_MATCH_START, active, weekUnderway, sundayGame, 1, NOW)).toBe(false);
  });

  it.each([ContestStatus.DRAFT, ContestStatus.OPEN])(
    'reveals no pick on a %s contest, even of a game that has kicked off',
    (status) => {
      expect(areMatchPicksRevealed(PickWindow.UNTIL_MATCH_START, { status }, weekUnderway, thursdayGame, 1, NOW)).toBe(false);
    },
  );

  it('reveals every pick of a COMPLETED contest', () => {
    expect(areMatchPicksRevealed(PickWindow.UNTIL_MATCH_START, { status: ContestStatus.COMPLETED }, weekAhead, sundayGame, 1, NOW)).toBe(true);
  });

  it.each([SportEventStatus.COMPLETED, SportEventStatus.CANCELLED])(
    'reveals every pick of a %s event on a live contest',
    (status) => {
      expect(areMatchPicksRevealed(PickWindow.UNTIL_MATCH_START, active, event('week-6', -2, status), sundayGame, 1, NOW)).toBe(true);
    },
  );

  it('under an event-start window, reveals a game\'s pick with its event\'s, whatever its own kickoff', () => {
    expect(areMatchPicksRevealed(PickWindow.UNTIL_EVENT_START, active, weekUnderway, sundayGame, 1, NOW))
      .toBe(areEventPicksRevealed(active, weekUnderway, NOW));
    expect(areMatchPicksRevealed(PickWindow.UNTIL_EVENT_START, active, weekUnderway, sundayGame, 1, NOW)).toBe(true);
    expect(areMatchPicksRevealed(PickWindow.UNTIL_EVENT_START, active, weekAhead, game(-1), 1, NOW)).toBe(false);
  });
});

describe('contestCutoff — where a contest\'s window closes', () => {
  it('closes every contest but squares at the first Game of the slots it covers, a bracket included', () => {
    const coveredSlots = [{ seasonSlotId: 'playoffs-slot', sportEventId: 'playoffs', status: SeasonSlotStatus.SCHEDULED, startsAt: NOW, isTestData: false }];
    expect(contestCutoff(undefined)).toEqual({ kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots: [] });
    expect(contestCutoff({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }, { coveredSlots })).toEqual({ kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots });
    expect(contestCutoff({ contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE })).toEqual({ kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots: [] });
    expect(contestCutoff({ contestType: ContestType.BRACKET })).toEqual({ kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots: [] });
  });
});

describe('cutoffTiming — a contest\'s window opens and closes at its first covered Game (#2013)', () => {
  const playoffs = event('playoffs', -48, SportEventStatus.IN_PROGRESS);
  const slot = (sportEventId: string, status: SeasonSlotStatus, startOffsetHours: number | null, isTestData = false, seasonSlotId = `${sportEventId}-slot`) => ({
    seasonSlotId, sportEventId, status, isTestData, startsAt: startOffsetHours === null ? null : new Date(NOW.getTime() + startOffsetHours * HOUR),
  });
  const covering = (...coveredSlots: ReturnType<typeof slot>[]) => ({ kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots }) as const;

  it('is still to start for a contest on a later slot of an event already under way, until that slot\'s first game', () => {
    const timing = cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.SCHEDULED, 30)), playoffs, [], NOW);

    expect(timing).toEqual({ status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + 30 * HOUR) });
    expect(areContestEntriesOpen({ leagueIsActive: true, status: ContestStatus.OPEN }, [timing], NOW)).toBe(true);
    expect(areContestEntriesOpen({ leagueIsActive: true, status: ContestStatus.OPEN }, [timing], new Date(NOW.getTime() + 30 * HOUR))).toBe(false);
  });

  it('starts at the earliest posted start of the slots it covers on the event, and not before, though the feed calls one under way early (#3010)', () => {
    expect(cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.SCHEDULED, 50), slot('playoffs', SeasonSlotStatus.SCHEDULED, 30)), playoffs, [], NOW).startDate)
      .toEqual(new Date(NOW.getTime() + 30 * HOUR));
    expect(cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.IN_PROGRESS, 30)), playoffs, [], NOW))
      .toEqual({ status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + 30 * HOUR) });
  });

  it('reads only the slots it covers on this event, and is the event\'s own timing where it covers none', () => {
    expect(cutoffTiming(covering(slot('another-event', SeasonSlotStatus.IN_PROGRESS, -5)), playoffs, [], NOW)).toBe(playoffs);
    expect(cutoffTiming(covering(), playoffs, [], NOW)).toBe(playoffs);
  });

  it('keeps taking entries and picks for a later round not scheduled yet on an event under way, until that round starts, rather than closing at the event\'s start', () => {
    const conferenceFinals = cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.SCHEDULED, null)), playoffs, [], NOW);

    expect(conferenceFinals).toEqual({ status: SportEventStatus.SCHEDULED, startDate: null });
    expect(areContestEntriesOpen({ leagueIsActive: true, status: ContestStatus.OPEN }, [conferenceFinals], NOW)).toBe(true);
    expect(areEventPicksOpen({ leagueIsActive: true, status: ContestStatus.ACTIVE }, conferenceFinals, NOW)).toBe(true);
    // The feed calling the round under way before it has a posted start does not start it (#3010).
    expect(cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.IN_PROGRESS, null)), playoffs, [], NOW)).toEqual({ status: SportEventStatus.SCHEDULED, startDate: null });
  });

  it('stands a test slot, which the sync never schedules, on its event\'s own timing until the event is under way', () => {
    const scheduled = event('playoffs', 48, SportEventStatus.SCHEDULED);
    expect(cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.SCHEDULED, null, true)), scheduled, [], NOW)).toBe(scheduled);
    expect(cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.COMPLETED, -5, true)), scheduled, [], NOW)).toBe(scheduled);
    expect(cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.SCHEDULED, 30)), playoffs, [], NOW).status).toBe(SportEventStatus.SCHEDULED);
  });

  it('keeps a later test round of an event under way open until its own first kickoff, and starts it with its slot, as each round is a week of its own (18.A0, 18.A)', () => {
    // A round's one game: Game 1, whose kickoff is its match's (`gameKickoffOf`).
    const roundGame = (seasonSlotId: string, startOffsetHours: number, status: MatchStatus = MatchStatus.SCHEDULED) => ({
      slot: { seasonSlotId },
      scheduledDate: new Date(NOW.getTime() + startOffsetHours * HOUR),
      games: [{ id: `${seasonSlotId}-game`, gameNumber: 1, status, scheduledDate: null, sideResults: [] }],
    });
    const round2Slot = slot('playoffs', SeasonSlotStatus.SCHEDULED, null, true, 'round-2');
    const matches = [roundGame('round-1', -24, MatchStatus.COMPLETED), roundGame('round-2', 30)];

    const round2 = cutoffTiming(covering(round2Slot), playoffs, matches, NOW);
    expect(round2).toEqual({ status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + 30 * HOUR) });
    expect(areEventPicksOpen({ leagueIsActive: true, status: ContestStatus.ACTIVE }, round2, NOW)).toBe(true);
    // Its first kickoff passing closes it, as a synced slot's start does; its slot started, by its
    // games' results or by hand, starts it (18.A: the slot's status is the one "started" rule).
    expect(areEventPicksOpen({ leagueIsActive: true, status: ContestStatus.ACTIVE }, cutoffTiming(covering(round2Slot), playoffs, [roundGame('round-2', -1, MatchStatus.IN_PROGRESS)], NOW), NOW)).toBe(false);
    expect(cutoffTiming(covering({ ...round2Slot, status: SeasonSlotStatus.IN_PROGRESS }), playoffs, matches, NOW).status).toBe(SportEventStatus.IN_PROGRESS);
    // A caller with no matches to hand keeps the event's timing.
    expect(cutoffTiming(covering(round2Slot), playoffs, [], NOW)).toBe(playoffs);
  });

  it('leaves a cancelled slot out: it neither starts the window nor gives it its start', () => {
    expect(cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.CANCELLED, -5), slot('playoffs', SeasonSlotStatus.SCHEDULED, 30)), playoffs, [], NOW))
      .toEqual({ status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + 30 * HOUR) });
    expect(cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.COMPLETED, -5)), playoffs, [], NOW)).toEqual({ status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() - 5 * HOUR) });
  });

  it('keeps a finished event finished, whatever its slots say', () => {
    const finished = event('playoffs', -48, SportEventStatus.COMPLETED);
    expect(cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.SCHEDULED, 30)), finished, [], NOW)).toBe(finished);
  });
});

describe('contestWindowReadsGames — when a contest\'s window needs its event\'s games', () => {
  const event = (status: SportEventStatus) => ({ id: 'event-1', status, startDate: new Date('2027-03-19T16:00:00.000Z') });
  const slot = (isTestData: boolean) => ({ sportEventId: 'event-1', isTestData });

  it('reads them for a squares contest, and for a test slot once its event is under way; never for a synced slot or a test event not started', () => {
    expect(contestWindowReadsGames({ contestType: ContestType.SQUARES, coveredSlots: [slot(false)] }, event(SportEventStatus.SCHEDULED))).toBe(true);
    expect(contestWindowReadsGames({ contestType: ContestType.TIERED, coveredSlots: [slot(true)] }, event(SportEventStatus.IN_PROGRESS))).toBe(true);
    expect(contestWindowReadsGames({ contestType: ContestType.TIERED, coveredSlots: [slot(true)] }, event(SportEventStatus.SCHEDULED))).toBe(false);
    expect(contestWindowReadsGames({ contestType: ContestType.BRACKET, coveredSlots: [slot(false)] }, event(SportEventStatus.IN_PROGRESS))).toBe(false);
  });
});

describe('cutoffTiming — a squares contest closes at its one game\'s kickoff (#711)', () => {
  const playoffs = event('playoffs', -24 * 14, SportEventStatus.IN_PROGRESS);
  const game = (id: string, startOffsetHours: number | null, status: MatchStatus = MatchStatus.SCHEDULED) => legacyMatch({
    id,
    roundNumber: 4,
    status,
    scheduledDate: startOffsetHours === null ? null : new Date(NOW.getTime() + startOffsetHours * HOUR),
  });
  const SUPER_BOWL = { kind: ContestCutoffKind.GAME_START, sportEventRoundMatchGameId: 'super-bowl-g1' } as const;

  it('closes a squares contest at its game\'s kickoff, and every other contest as before', () => {
    expect(contestCutoff({ contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }, { squaresGame: squaresGameOf('super-bowl') })).toEqual(SUPER_BOWL);
    expect(contestCutoff({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }, { squaresGame: squaresGameOf('super-bowl') })).toEqual({ kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots: [] });
  });

  it('is not yet started, at the game\'s kickoff, while the playoffs are under way and the game is still to play', () => {
    const timing = cutoffTiming(SUPER_BOWL, playoffs, [game('conference', -24, MatchStatus.COMPLETED), game('super-bowl', 6)], NOW);

    expect(timing).toEqual({ status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + 6 * HOUR) });
    expect(areContestEntriesOpen({ leagueIsActive: true, status: ContestStatus.OPEN }, [timing], NOW)).toBe(true);
    expect(areContestEntriesOpen({ leagueIsActive: true, status: ContestStatus.OPEN }, [timing], new Date(NOW.getTime() + 6 * HOUR))).toBe(false);
  });

  it('keeps a squares contest open until a postponed game\'s new kickoff', () => {
    const timing = cutoffTiming(SUPER_BOWL, playoffs, [game('super-bowl', 30, MatchStatus.POSTPONED)], NOW);

    expect(timing).toEqual({ status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + 30 * HOUR) });
    expect(areContestEntriesOpen({ leagueIsActive: true, status: ContestStatus.OPEN }, [timing], NOW)).toBe(true);
  });

  it('keeps a squares contest open, with no close time, on a game postponed past its kickoff until the feed sends a new date', () => {
    const timing = cutoffTiming(SUPER_BOWL, playoffs, [game('super-bowl', -2, MatchStatus.POSTPONED)], NOW);

    expect(timing).toEqual({ status: SportEventStatus.SCHEDULED, startDate: null });
    expect(hasSportEventStarted(timing, NOW)).toBe(false);
    expect(areContestEntriesOpen({ leagueIsActive: true, status: ContestStatus.OPEN }, [timing], NOW)).toBe(true);
  });

  it('still closes a pick\'em game postponed with no new date at its old kickoff, as only a squares game waits for the new date', () => {
    expect(hasMatchStarted(game('super-bowl', -2, MatchStatus.POSTPONED), playoffs, NOW)).toBe(true);
  });

  it('is not started while the feed calls the game under way before its posted kickoff, and starts at that kickoff (#3058)', () => {
    const timing = cutoffTiming(SUPER_BOWL, playoffs, [game('super-bowl', 6, MatchStatus.IN_PROGRESS)], NOW);

    expect(timing).toEqual({ status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + 6 * HOUR) });
    expect(hasSportEventStarted(timing, NOW)).toBe(false);
    expect(hasSportEventStarted(timing, new Date(NOW.getTime() + 6 * HOUR))).toBe(true);
  });

  it('gives a cancelled game\'s squares window no start, so it never starts, before or after its posted kickoff (#3058)', () => {
    for (const offset of [6, -2]) {
      const timing = cutoffTiming(SUPER_BOWL, playoffs, [game('super-bowl', offset, MatchStatus.CANCELLED)], NOW);
      expect(timing).toEqual({ status: SportEventStatus.SCHEDULED, startDate: null });
      expect(hasSportEventStarted(timing, NOW)).toBe(false);
    }
  });

  it('is not started by a quarter\'s score entered before the posted kickoff (#3058)', () => {
    const scored = withHomeAway(game('super-bowl', 6), { periodScores: [{ periodNumber: 1, homeScore: 7, awayScore: 0 }] });

    expect(hasSportEventStarted(cutoffTiming(SUPER_BOWL, playoffs, [scored], NOW), NOW)).toBe(false);
    expect(hasMatchStarted(scored, playoffs, NOW)).toBe(false);
  });

  it('closes a squares contest on a later round\'s Game 1 at its match\'s kickoff, though the Game holds no time of its own and the event began days before (#2923)', () => {
    const final = game('super-bowl', 6);
    const [gameOne] = final.games;
    const undatedGameOne = { ...final, games: [{ ...gameOne, scheduledDate: null }] };

    const timing = cutoffTiming(SUPER_BOWL, playoffs, [undatedGameOne], NOW);

    expect(timing).toEqual({ status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + 6 * HOUR) });
    expect(areContestEntriesOpen({ leagueIsActive: true, status: ContestStatus.OPEN }, [timing], NOW)).toBe(true);
    expect(areContestEntriesOpen({ leagueIsActive: true, status: ContestStatus.OPEN }, [timing], new Date(NOW.getTime() + 6 * HOUR))).toBe(false);
  });

  it('times a squares game by gameWindow: Game 1 at its match\'s kickoff over its own column, a later series game at its own (#2923)', () => {
    const match = { scheduledDate: new Date(NOW.getTime() + 6 * HOUR) };
    const own = new Date(NOW.getTime() + 30 * HOUR);
    const gameOf = (gameNumber: number) => ({ id: `g${String(gameNumber)}`, gameNumber, status: MatchStatus.SCHEDULED, scheduledDate: own, sideResults: [] });

    expect(gameWindow(gameOf(1), match, playoffs, NOW)).toEqual({ status: SportEventStatus.SCHEDULED, startDate: match.scheduledDate });
    expect(gameWindow(gameOf(2), match, playoffs, NOW)).toEqual({ status: SportEventStatus.SCHEDULED, startDate: own });
    expect(gameWindow(gameOf(1), { scheduledDate: null }, playoffs, NOW)).toEqual({ status: SportEventStatus.SCHEDULED, startDate: playoffs.startDate });
  });

  it('times a game with no time of its own at the event\'s start', () => {
    expect(cutoffTiming(SUPER_BOWL, playoffs, [game('super-bowl', null)], NOW).startDate).toEqual(playoffs.startDate);
  });

  it('closes a squares contest on a series\' Game 2 at Game 2\'s kickoff, though Game 1 has been played', () => {
    const series = game('finals', -48, MatchStatus.IN_PROGRESS);
    const [gameOne] = series.games;
    const gameTwo = { ...gameOne, id: 'finals-g2', gameNumber: 2, status: MatchStatus.SCHEDULED, scheduledDate: new Date(NOW.getTime() + 6 * HOUR), sideResults: [] };
    const timing = cutoffTiming({ kind: ContestCutoffKind.GAME_START, sportEventRoundMatchGameId: 'finals-g2' }, playoffs, [{ ...series, games: [{ ...gameOne, status: MatchStatus.COMPLETED }, gameTwo] }], NOW);

    expect(timing).toEqual({ status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + 6 * HOUR) });
  });

  it('keeps a finished event finished, whatever its game says', () => {
    const finished = event('playoffs', -48, SportEventStatus.COMPLETED);
    expect(cutoffTiming(SUPER_BOWL, finished, [game('super-bowl', 6)], NOW)).toBe(finished);
  });
});

describe('slotPickWindow — one covered slot\'s picks open, close and are revealed on their own (#2016)', () => {
  const week = (id: string, startOffsetHours: number | null, status: SeasonSlotStatus = SeasonSlotStatus.SCHEDULED) => ({
    seasonSlotId: `season-${id}`, slotDefinitionId: `def-${id}`, sportEventId: `event-${id}`, status, isTestData: false,
    startsAt: startOffsetHours === null ? null : new Date(NOW.getTime() + startOffsetHours * HOUR),
  });
  const eventOf = (slot: ReturnType<typeof week>, matchFormat: MatchFormat = MatchFormat.HEAD_TO_HEAD) => ({
    id: slot.sportEventId, status: SportEventStatus.SCHEDULED, startDate: slot.startsAt, slotDefinitions: [{ id: slot.slotDefinitionId, matchFormat }],
  });
  const game = (slot: ReturnType<typeof week>, [home, away]: Array<string | null>, status: MatchStatus = MatchStatus.SCHEDULED) => legacyMatch({
    id: `game-${slot.seasonSlotId}-${home ?? 'tbd'}`, status, games: [], slot: { ...weekRoundSlot(), seasonSlotId: slot.seasonSlotId },
    homeSportEventParticipantId: home, awaySportEventParticipantId: away,
  });
  const week6 = week('6', -2);
  const week7 = week('7', 5 * 24);
  const cutoff = { kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots: [week6, week7] } as const;
  const live = { leagueIsActive: true, status: ContestStatus.ACTIVE };

  it('closes week 6 at its first game and reveals it, while week 7 stays open with its picks hidden until its own first game', () => {
    expect(slotPickWindow(live, cutoff, week6, eventOf(week6), [game(week6, ['a', 'b'])], NOW, PickWindowScope.SLOT))
      .toEqual({ closesAt: week6.startsAt, isOpen: false, isRevealed: true, hasClosed: true });
    expect(slotPickWindow(live, cutoff, week7, eventOf(week7), [game(week7, ['c', 'd'])], NOW, PickWindowScope.SLOT))
      .toEqual({ closesAt: week7.startsAt, isOpen: true, isRevealed: false, hasClosed: false });
  });

  it('keeps a slot closed to picks until its matchups are known: no game yet, or a side still waiting on the game before', () => {
    expect(slotPickWindow(live, cutoff, week7, eventOf(week7), [], NOW, PickWindowScope.SLOT).isOpen).toBe(false);
    expect(slotPickWindow(live, cutoff, week7, eventOf(week7), [game(week7, ['c', null])], NOW, PickWindowScope.SLOT).isOpen).toBe(false);
    expect(slotPickWindow(live, cutoff, week7, eventOf(week7), [game(week7, ['c', 'd']), game(week7, ['e', null], MatchStatus.CANCELLED)], NOW, PickWindowScope.SLOT).isOpen).toBe(true);
  });

  it('opens a slot played as a field, a golf round or a race, with no matchups to wait for', () => {
    expect(slotPickWindow(live, cutoff, week7, eventOf(week7, MatchFormat.FIELD), [], NOW, PickWindowScope.SLOT).isOpen).toBe(true);
  });

  it('takes no picks in a contest in Set up or after a draw, and reveals a drawn slot at once', () => {
    expect(slotPickWindow({ leagueIsActive: true, status: ContestStatus.DRAFT }, cutoff, week7, eventOf(week7), [game(week7, ['c', 'd'])], NOW, PickWindowScope.SLOT))
      .toMatchObject({ isOpen: false, isRevealed: false });
    expect(slotPickWindow({ leagueIsActive: true, status: ContestStatus.OPEN, drawnAt: NOW }, cutoff, week7, eventOf(week7), [game(week7, ['c', 'd'])], NOW, PickWindowScope.SLOT))
      .toMatchObject({ isOpen: false, isRevealed: true });
  });

  it('gives a bracket\'s later round the contest\'s one window: closing at its first round\'s first game, not its own', () => {
    const playoffs = { ...eventOf(week6), id: 'playoffs', slotDefinitions: [{ id: week6.slotDefinitionId, matchFormat: MatchFormat.HEAD_TO_HEAD }] };
    const firstRound = { ...week6, sportEventId: 'playoffs', startsAt: new Date(NOW.getTime() + 2 * HOUR) };
    const final = { ...week7, sportEventId: 'playoffs' };
    const bracketCutoff = { kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots: [firstRound, final] } as const;

    expect(slotPickWindow({ leagueIsActive: true, status: ContestStatus.OPEN }, bracketCutoff, firstRound, playoffs, [game(firstRound, ['a', 'b'])], NOW, PickWindowScope.CONTEST))
      .toEqual({ closesAt: firstRound.startsAt, isOpen: true, isRevealed: false, hasClosed: false });
    expect(slotPickWindow({ leagueIsActive: true, status: ContestStatus.OPEN }, bracketCutoff, final, playoffs, [], NOW, PickWindowScope.SLOT).closesAt).toEqual(final.startsAt);
  });

  it('gives a slot no event plays yet no close time, closed to picks and not revealed', () => {
    expect(slotPickWindow(live, cutoff, week7, undefined, [], NOW, PickWindowScope.SLOT)).toEqual({ closesAt: null, isOpen: false, isRevealed: false, hasClosed: false });
  });
});

describe('isContestPickingOver — whether a contest takes picks on any slot still (#2016)', () => {
  const closed = { hasClosed: true };
  const toCome = { hasClosed: false };

  it('is over once every covered slot has closed, and not while one is still to come', () => {
    expect(isContestPickingOver({ status: ContestStatus.ACTIVE }, [closed, closed])).toBe(true);
    expect(isContestPickingOver({ status: ContestStatus.ACTIVE }, [closed, toCome])).toBe(false);
  });

  it('is over for a final contest and once a draw has dealt the picks, and has not begun for a contest in Set up', () => {
    expect(isContestPickingOver({ status: ContestStatus.COMPLETED }, [toCome])).toBe(true);
    expect(isContestPickingOver({ status: ContestStatus.OPEN, drawnAt: NOW }, [toCome])).toBe(true);
    expect(isContestPickingOver({ status: ContestStatus.DRAFT }, [closed])).toBe(false);
  });
});
