/**
 * The entry-window rules of a contest of one or more events (#713): when entries can be made,
 * when each event's picks can change, when each event's picks are revealed, and which event a
 * contest's pages open on.
 */
import { squaresGameOf } from '../../support/match-sides';
import { LeagueStatus, ContestStatus, MatchFormat, SeasonSlotStatus, ContestType, SportEventStatus, hasSportEventStarted, PickWindowScope, SlotPicksRefusal } from '@poolmaster/shared/domain';
import {
  ContestCutoffKind,
  PickWindow,
  areContestEntriesOpen,
  areEventPicksOpen,
  areEventPicksRevealed, picksRevealOf,
  areMatchPicksOpen,
  areMatchPicksRevealed,
  contestCutoff,
  contestOpeningGames,
  cutoffTiming,
  isContestPickingOver,
  hasGameToLock,
  lockedOnlyPick,
  slotPicksClosed,
  slotPicksRefusal,
  slotPicksRefusalOverWindows,
  slotPickWindow,
  type EventTiming,
} from '../../../packages/core-api/src/modules/contests/entry-window';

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
    expect(areContestEntriesOpen({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: undefined }, [upcoming, later], NOW)).toBe(true);
  });

  it('closes entries once any of the contest\'s events has started, though later ones are still to come', () => {
    expect(areContestEntriesOpen({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: undefined }, [teedOffLate, later], NOW)).toBe(false);
    expect(areContestEntriesOpen({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: undefined }, [inProgressEarly, later], NOW)).toBe(false);
  });

  it.each([ContestStatus.DRAFT, ContestStatus.ACTIVE, ContestStatus.COMPLETED])(
    'closes entries on a %s contest even before any event starts',
    (status) => {
      expect(areContestEntriesOpen({ leagueStatus: LeagueStatus.ACTIVE, status, drawnAt: undefined }, [upcoming], NOW)).toBe(false);
    },
  );

  it('closes entries in an inactive league, which is read-only, though the contest is open and its events are to come', () => {
    expect(areContestEntriesOpen({ leagueStatus: LeagueStatus.INACTIVE, status: ContestStatus.OPEN, drawnAt: undefined }, [upcoming, later], NOW)).toBe(false);
  });

  it('closes entries once a random draw has dealt, before the event starts', () => {
    expect(areContestEntriesOpen({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: NOW }, [upcoming], NOW)).toBe(false);
  });
});

describe('areEventPicksOpen — changing and submitting one event\'s picks', () => {
  it('takes picks for an event still to start while the contest is OPEN', () => {
    expect(areEventPicksOpen({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: undefined }, upcoming, NOW)).toBe(true);
  });

  it('still takes picks for a later event on an ACTIVE contest whose first event is being played', () => {
    expect(areEventPicksOpen({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.ACTIVE, drawnAt: undefined }, later, NOW)).toBe(true);
  });

  it('closes an event\'s picks at its scheduled start, before its status is moved on', () => {
    expect(areEventPicksOpen({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.ACTIVE, drawnAt: undefined }, teedOffLate, NOW)).toBe(false);
  });

  it('closes an event\'s picks once it is marked in progress, before its scheduled start', () => {
    expect(areEventPicksOpen({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.ACTIVE, drawnAt: undefined }, inProgressEarly, NOW)).toBe(false);
  });

  it.each([ContestStatus.DRAFT, ContestStatus.COMPLETED])(
    'takes no picks on a %s contest, even for an event still to start',
    (status) => {
      expect(areEventPicksOpen({ leagueStatus: LeagueStatus.ACTIVE, status, drawnAt: undefined }, upcoming, NOW)).toBe(false);
    },
  );

  it('takes no picks once a random draw has dealt', () => {
    expect(areEventPicksOpen({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: NOW }, upcoming, NOW)).toBe(false);
  });
});

describe('areEventPicksRevealed — who may see one event\'s picks', () => {
  it.each([ContestStatus.DRAFT, ContestStatus.OPEN])(
    'keeps every event\'s picks hidden on a %s contest, even one whose start has passed',
    (status) => {
      expect(areEventPicksRevealed({ status, drawnAt: undefined }, teedOffLate, NOW)).toBe(false);
    },
  );

  it('reveals a window\'s picks on an ACTIVE contest once its lock passes, and keeps a later window\'s and one the feed calls under way before its lock hidden (#3706)', () => {
    const contest = { status: ContestStatus.ACTIVE, drawnAt: undefined };

    expect(areEventPicksRevealed(contest, played, NOW)).toBe(true);
    expect(areEventPicksRevealed(contest, teedOffLate, NOW)).toBe(true);
    expect(areEventPicksRevealed(contest, inProgressEarly, NOW)).toBe(false);
    expect(areEventPicksRevealed(contest, later, NOW)).toBe(false);
  });

  it('says when a hidden window is revealed: at its lock, and at no time once revealed or while it has no lock (#3706)', () => {
    const contest = { status: ContestStatus.ACTIVE, drawnAt: undefined };

    expect(picksRevealOf(contest, later, NOW)).toEqual({ revealed: false, revealsAt: later.startDate });
    expect(picksRevealOf({ status: ContestStatus.OPEN, drawnAt: undefined }, upcoming, NOW)).toEqual({ revealed: false, revealsAt: upcoming.startDate });
    expect(picksRevealOf(contest, teedOffLate, NOW)).toEqual({ revealed: true, revealsAt: null });
    expect(picksRevealOf(contest, { status: SportEventStatus.SCHEDULED, startDate: null }, NOW)).toEqual({ revealed: false, revealsAt: null });
  });

  it('reveals every event\'s picks once the contest is COMPLETED, an unplayed one too', () => {
    expect(areEventPicksRevealed({ status: ContestStatus.COMPLETED, drawnAt: undefined }, later, NOW)).toBe(true);
  });

  it('reveals a dealt draw\'s picks while the contest is still OPEN', () => {
    expect(areEventPicksRevealed({ status: ContestStatus.OPEN, drawnAt: NOW }, upcoming, NOW)).toBe(true);
  });
});

// A week of pick'em (#716): each game's pick locks, and is revealed, at that game's own lock
// (#3078): its Game 1's stored lock, never its kickoff or its feed status.
function game(lockOffsetHours: number | null) {
  return { games: [{ gameNumber: 1, locksAt: lockOffsetHours === null ? null : new Date(NOW.getTime() + lockOffsetHours * HOUR) }] };
}

// The week's event started on Thursday's kickoff; its status has not been moved on yet.
const weekUnderway = event('week-6', -2);
const weekAhead = event('week-7', 48);
const thursdayGame = game(-2);
const sundayGame = game(70);

describe('a game picked game by game locks at its Game 1\'s lock (#3078)', () => {
  const active = { leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.ACTIVE, drawnAt: undefined };
  const opens = (match: Parameters<typeof areMatchPicksOpen>[3]) => areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, active, weekUnderway, match, NOW);

  it('locks at the stored lock, and not before', () => {
    expect(opens(thursdayGame)).toBe(false);
    expect(opens(game(0))).toBe(false);
    expect(opens(sundayGame)).toBe(true);
  });

  it('reads Game 1\'s lock, not a later series game\'s', () => {
    const series = { games: [{ gameNumber: 2, locksAt: new Date(NOW.getTime() - HOUR) }, { gameNumber: 1, locksAt: new Date(NOW.getTime() + HOUR) }] };
    expect(opens(series)).toBe(true);
  });
});

describe('picks in an inactive league', () => {
  it('takes no change to an event\'s picks or a game\'s pick in an inactive league, which is read-only', () => {
    const shut = { leagueStatus: LeagueStatus.INACTIVE, status: ContestStatus.ACTIVE, drawnAt: undefined };

    expect(areEventPicksOpen(shut, later, NOW)).toBe(false);
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, shut, weekUnderway, sundayGame, NOW)).toBe(false);
  });
});

describe('areMatchPicksOpen — changing one game\'s pick', () => {
  const open = { leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: undefined };
  const active = { leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.ACTIVE, drawnAt: undefined };

  it('locks a game\'s pick at its own lock while a later game of the same week stays open', () => {
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, active, weekUnderway, thursdayGame, NOW)).toBe(false);
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, active, weekUnderway, sundayGame, NOW)).toBe(true);
  });

  it('takes no pick on a game with no lock yet, a later round\'s game not yet timed', () => {
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, open, weekAhead, game(null), NOW)).toBe(false);
  });

  it('keeps a game open until its lock however early the event started', () => {
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, active, inProgressEarly, game(26), NOW)).toBe(true);
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, active, inProgressEarly, game(26), new Date(NOW.getTime() + 26 * HOUR))).toBe(false);
  });

  it.each([SportEventStatus.COMPLETED, SportEventStatus.CANCELLED])(
    'locks every game of a %s event, even one whose lock is still to come',
    (status) => {
      expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, active, event('week-6', -2, status), sundayGame, NOW)).toBe(false);
    },
  );

  it.each([ContestStatus.DRAFT, ContestStatus.COMPLETED])(
    'takes no game pick on a %s contest',
    (status) => {
      expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, { leagueStatus: LeagueStatus.ACTIVE, status, drawnAt: undefined }, weekAhead, sundayGame, NOW)).toBe(false);
    },
  );

  it('takes no game pick on a drawn contest', () => {
    expect(areMatchPicksOpen(PickWindow.UNTIL_MATCH_START, { leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: NOW }, weekAhead, sundayGame, NOW)).toBe(false);
  });

  it('under an event-start window, locks every game at the event\'s window whatever its own lock', () => {
    expect(areMatchPicksOpen(PickWindow.UNTIL_EVENT_START, active, weekUnderway, sundayGame, NOW))
      .toBe(areEventPicksOpen(active, weekUnderway, NOW));
    expect(areMatchPicksOpen(PickWindow.UNTIL_EVENT_START, active, weekUnderway, sundayGame, NOW)).toBe(false);
    expect(areMatchPicksOpen(PickWindow.UNTIL_EVENT_START, open, weekAhead, game(-1), NOW)).toBe(true);
  });
});

describe('areMatchPicksRevealed — who may see one game\'s pick', () => {
  const active = { status: ContestStatus.ACTIVE, drawnAt: undefined };

  it('reveals a game\'s pick at its own lock, while a later game\'s pick stays hidden', () => {
    expect(areMatchPicksRevealed(PickWindow.UNTIL_MATCH_START, active, weekUnderway, thursdayGame, NOW)).toBe(true);
    expect(areMatchPicksRevealed(PickWindow.UNTIL_MATCH_START, active, weekUnderway, sundayGame, NOW)).toBe(false);
  });

  it.each([ContestStatus.DRAFT, ContestStatus.OPEN])(
    'reveals no pick on a %s contest, even of a game that has locked',
    (status) => {
      expect(areMatchPicksRevealed(PickWindow.UNTIL_MATCH_START, { status, drawnAt: undefined }, weekUnderway, thursdayGame, NOW)).toBe(false);
    },
  );

  it('reveals every pick of a COMPLETED contest', () => {
    expect(areMatchPicksRevealed(PickWindow.UNTIL_MATCH_START, { status: ContestStatus.COMPLETED, drawnAt: undefined }, weekAhead, sundayGame, NOW)).toBe(true);
  });

  it.each([SportEventStatus.COMPLETED, SportEventStatus.CANCELLED])(
    'reveals every pick of a %s event on a live contest',
    (status) => {
      expect(areMatchPicksRevealed(PickWindow.UNTIL_MATCH_START, active, event('week-6', -2, status), sundayGame, NOW)).toBe(true);
    },
  );

  it('under an event-start window, reveals a game\'s pick with its event\'s, whatever its own lock', () => {
    expect(areMatchPicksRevealed(PickWindow.UNTIL_EVENT_START, active, weekUnderway, sundayGame, NOW))
      .toBe(areEventPicksRevealed(active, weekUnderway, NOW));
    expect(areMatchPicksRevealed(PickWindow.UNTIL_EVENT_START, active, weekUnderway, sundayGame, NOW)).toBe(true);
    expect(areMatchPicksRevealed(PickWindow.UNTIL_EVENT_START, active, weekAhead, game(-1), NOW)).toBe(false);
  });
});

describe('contestCutoff — where a contest\'s window closes', () => {
  it('closes every contest but squares at the first lock of the slots it covers, a bracket included', () => {
    const coveredSlots = [{ seasonSlotId: 'playoffs-slot', sportEventId: 'playoffs', status: SeasonSlotStatus.SCHEDULED, locksAt: NOW }];
    const notMade = { squaresGame: undefined, coveredSlots: [] };
    expect(contestCutoff(undefined, notMade)).toEqual({ kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots: [] });
    expect(contestCutoff({ contestType: ContestType.TIERED }, { squaresGame: undefined, coveredSlots })).toEqual({ kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots });
    expect(contestCutoff({ contestType: ContestType.PICK_EM }, notMade)).toEqual({ kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots: [] });
    expect(contestCutoff({ contestType: ContestType.BRACKET }, notMade)).toEqual({ kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots: [] });
  });
});

describe('cutoffTiming — a contest\'s window closes at its covered slots\' stored lock (#3078)', () => {
  const playoffs = event('playoffs', -48, SportEventStatus.IN_PROGRESS);
  const slot = (sportEventId: string, status: SeasonSlotStatus, lockOffsetHours: number | null, seasonSlotId = `${sportEventId}-slot`) => ({
    seasonSlotId, sportEventId, status, locksAt: lockOffsetHours === null ? null : new Date(NOW.getTime() + lockOffsetHours * HOUR),
  });
  const covering = (...coveredSlots: ReturnType<typeof slot>[]) => ({ kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots }) as const;

  it('is still to start for a contest on a later slot of an event already under way, until that slot\'s lock', () => {
    const timing = cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.SCHEDULED, 30)), playoffs, []);

    expect(timing).toEqual({ status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + 30 * HOUR) });
    expect(areContestEntriesOpen({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: undefined }, [timing], NOW)).toBe(true);
    expect(areContestEntriesOpen({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: undefined }, [timing], new Date(NOW.getTime() + 30 * HOUR))).toBe(false);
  });

  it('closes at the earliest lock of the slots it covers on the event, and not before, whatever the feed calls the slot', () => {
    expect(cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.SCHEDULED, 50), slot('playoffs', SeasonSlotStatus.SCHEDULED, 30)), playoffs, []).startDate)
      .toEqual(new Date(NOW.getTime() + 30 * HOUR));
    expect(cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.IN_PROGRESS, 30)), playoffs, []))
      .toEqual({ status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + 30 * HOUR) });
  });

  it('reads only the slots it covers on this event, and is the event\'s own timing where it covers none', () => {
    expect(cutoffTiming(covering(slot('another-event', SeasonSlotStatus.IN_PROGRESS, -5)), playoffs, [])).toBe(playoffs);
    expect(cutoffTiming(covering(), playoffs, [])).toBe(playoffs);
  });

  it('takes no entries or picks on a slot with no lock yet, whatever the feed says of it', () => {
    const conferenceFinals = cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.SCHEDULED, null)), playoffs, []);

    expect(conferenceFinals).toEqual({ status: SportEventStatus.SCHEDULED, startDate: null });
    expect(areContestEntriesOpen({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: undefined }, [conferenceFinals], NOW)).toBe(false);
    expect(areEventPicksOpen({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.ACTIVE, drawnAt: undefined }, conferenceFinals, NOW)).toBe(false);
    expect(hasSportEventStarted(conferenceFinals, NOW)).toBe(false);
    expect(cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.IN_PROGRESS, null)), playoffs, [])).toEqual({ status: SportEventStatus.SCHEDULED, startDate: null });
  });

  it('leaves a cancelled slot out: it neither closes the window nor gives it its lock', () => {
    expect(cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.CANCELLED, -5), slot('playoffs', SeasonSlotStatus.SCHEDULED, 30)), playoffs, []))
      .toEqual({ status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + 30 * HOUR) });
    expect(cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.COMPLETED, -5)), playoffs, [])).toEqual({ status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() - 5 * HOUR) });
  });

  it('keeps a finished event finished, whatever its slots say', () => {
    const finished = event('playoffs', -48, SportEventStatus.COMPLETED);
    expect(cutoffTiming(covering(slot('playoffs', SeasonSlotStatus.SCHEDULED, 30)), finished, [])).toBe(finished);
  });
});

describe('cutoffTiming — a squares contest closes at its one Game\'s stored lock (#711, #3078)', () => {
  const playoffs = event('playoffs', -24 * 14, SportEventStatus.IN_PROGRESS);
  const locksOf = (id: string, ...games: Array<{ gameNumber: number; lockOffsetHours: number | null }>) => games.map(({ gameNumber, lockOffsetHours }) => ({
    id: `${id}-g${String(gameNumber)}`, sportEventId: playoffs.id, locksAt: lockOffsetHours === null ? null : new Date(NOW.getTime() + lockOffsetHours * HOUR),
  }));
  const SUPER_BOWL = { kind: ContestCutoffKind.GAME_START, sportEventRoundMatchGameId: 'super-bowl-g1' } as const;

  it('closes a squares contest at its Game\'s lock, and every other contest at its covered slots\'', () => {
    expect(contestCutoff({ contestType: ContestType.SQUARES }, { squaresGame: squaresGameOf('super-bowl'), coveredSlots: [] })).toEqual(SUPER_BOWL);
    expect(contestCutoff({ contestType: ContestType.TIERED }, { squaresGame: squaresGameOf('super-bowl'), coveredSlots: [] })).toEqual({ kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots: [] });
  });

  it('is not yet started while the playoffs are under way and the Game\'s lock is ahead, and closes at it', () => {
    const timing = cutoffTiming(SUPER_BOWL, playoffs, [...locksOf('conference', { gameNumber: 1, lockOffsetHours: -24 }), ...locksOf('super-bowl', { gameNumber: 1, lockOffsetHours: 6 })]);

    expect(timing).toEqual({ status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + 6 * HOUR) });
    expect(areContestEntriesOpen({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: undefined }, [timing], NOW)).toBe(true);
    expect(areContestEntriesOpen({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: undefined }, [timing], new Date(NOW.getTime() + 6 * HOUR))).toBe(false);
  });

  it('takes no claims on a Game with no lock yet', () => {
    const timing = cutoffTiming(SUPER_BOWL, playoffs, locksOf('super-bowl', { gameNumber: 1, lockOffsetHours: null }));

    expect(timing).toEqual({ status: SportEventStatus.SCHEDULED, startDate: null });
    expect(areContestEntriesOpen({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: undefined }, [timing], NOW)).toBe(false);
  });

  it('closes a squares contest on a series\' Game 2 at Game 2\'s own lock, though Game 1 has locked', () => {
    const timing = cutoffTiming({ kind: ContestCutoffKind.GAME_START, sportEventRoundMatchGameId: 'finals-g2' }, playoffs, locksOf('finals', { gameNumber: 1, lockOffsetHours: -48 }, { gameNumber: 2, lockOffsetHours: 6 }));

    expect(timing).toEqual({ status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + 6 * HOUR) });
  });

  it('keeps a finished event finished, whatever its Game says', () => {
    const finished = event('playoffs', -48, SportEventStatus.COMPLETED);
    expect(cutoffTiming(SUPER_BOWL, finished, locksOf('super-bowl', { gameNumber: 1, lockOffsetHours: 6 }))).toBe(finished);
  });
});

describe('slotPickWindow — one covered slot\'s picks open, close and are revealed on their own (#2016)', () => {
  const week = (id: string, lockOffsetHours: number | null, status: SeasonSlotStatus = SeasonSlotStatus.SCHEDULED) => ({
    seasonSlotId: `season-${id}`, slotDefinitionId: `def-${id}`, sportEventId: `event-${id}`, status,
    locksAt: lockOffsetHours === null ? null : new Date(NOW.getTime() + lockOffsetHours * HOUR),
  });
  const eventOf = (slot: ReturnType<typeof week>, matchFormat: MatchFormat = MatchFormat.HEAD_TO_HEAD) => ({
    id: slot.sportEventId, status: SportEventStatus.SCHEDULED, startDate: slot.locksAt, slotDefinitions: [{ id: slot.slotDefinitionId, matchFormat }],
  });
  /** What the event games reader answers when these slots' matchups are known. */
  const knownFor = (...slots: Array<ReturnType<typeof week>>) => new Set(slots.map((slot) => slot.seasonSlotId));
  const NONE_KNOWN = new Set<string>();
  const week6 = week('6', -2);
  const week7 = week('7', 5 * 24);
  const cutoff = { kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots: [week6, week7] } as const;
  const live = { leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.ACTIVE, drawnAt: undefined };

  it('closes week 6 at its first game and reveals it, while week 7 stays open with its picks hidden until its own first game', () => {
    expect(slotPickWindow(live, cutoff, week6, eventOf(week6), knownFor(week6), [], NOW, PickWindowScope.SLOT))
      .toEqual({ closesAt: week6.locksAt, isOpen: false, isRevealed: true, hasClosed: true });
    expect(slotPickWindow(live, cutoff, week7, eventOf(week7), knownFor(week7), [], NOW, PickWindowScope.SLOT))
      .toEqual({ closesAt: week7.locksAt, isOpen: true, isRevealed: false, hasClosed: false });
  });

  it('keeps a slot closed to picks until its matchups are known, whatever another slot\'s are', () => {
    expect(slotPickWindow(live, cutoff, week7, eventOf(week7), NONE_KNOWN, [], NOW, PickWindowScope.SLOT).isOpen).toBe(false);
    expect(slotPickWindow(live, cutoff, week7, eventOf(week7), knownFor(week6), [], NOW, PickWindowScope.SLOT).isOpen).toBe(false);
    expect(slotPickWindow(live, cutoff, week7, eventOf(week7), knownFor(week7), [], NOW, PickWindowScope.SLOT).isOpen).toBe(true);
  });

  it('opens a slot played as a field, a golf round or a race, with no matchups to wait for', () => {
    expect(slotPickWindow(live, cutoff, week7, eventOf(week7, MatchFormat.FIELD), NONE_KNOWN, [], NOW, PickWindowScope.SLOT).isOpen).toBe(true);
  });

  it('takes no picks in a contest in Set up or after a draw, and reveals a drawn slot at once', () => {
    expect(slotPickWindow({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.DRAFT, drawnAt: undefined }, cutoff, week7, eventOf(week7), knownFor(week7), [], NOW, PickWindowScope.SLOT))
      .toMatchObject({ isOpen: false, isRevealed: false });
    expect(slotPickWindow({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: NOW }, cutoff, week7, eventOf(week7), knownFor(week7), [], NOW, PickWindowScope.SLOT))
      .toMatchObject({ isOpen: false, isRevealed: true });
  });

  it('gives a bracket\'s later round the contest\'s one window: closing at its first round\'s first game, not its own', () => {
    const playoffs = { ...eventOf(week6), id: 'playoffs', slotDefinitions: [{ id: week6.slotDefinitionId, matchFormat: MatchFormat.HEAD_TO_HEAD }] };
    const firstRound = { ...week6, sportEventId: 'playoffs', locksAt: new Date(NOW.getTime() + 2 * HOUR) };
    const final = { ...week7, sportEventId: 'playoffs' };
    const bracketCutoff = { kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots: [firstRound, final] } as const;

    expect(slotPickWindow({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: undefined }, bracketCutoff, firstRound, playoffs, knownFor(firstRound), [], NOW, PickWindowScope.CONTEST))
      .toEqual({ closesAt: firstRound.locksAt, isOpen: true, isRevealed: false, hasClosed: false });
    expect(slotPickWindow({ leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.OPEN, drawnAt: undefined }, bracketCutoff, final, playoffs, NONE_KNOWN, [], NOW, PickWindowScope.SLOT).closesAt).toEqual(final.locksAt);
  });

  it('gives a slot no event plays yet no close time, closed to picks and not revealed', () => {
    expect(slotPickWindow(live, cutoff, week7, undefined, NONE_KNOWN, [], NOW, PickWindowScope.SLOT)).toEqual({ closesAt: null, isOpen: false, isRevealed: false, hasClosed: false });
  });
});

describe('isContestPickingOver — whether a contest takes picks on any slot still (#2016)', () => {
  const closed = { allLocked: true };
  const toCome = { allLocked: false };

  it('is over once every covered slot has closed, and not while one is still to come', () => {
    expect(isContestPickingOver({ status: ContestStatus.ACTIVE, drawnAt: undefined }, [closed, closed])).toBe(true);
    expect(isContestPickingOver({ status: ContestStatus.ACTIVE, drawnAt: undefined }, [closed, toCome])).toBe(false);
  });

  it('is over for a final contest and once a draw has dealt the picks, and has not begun for a contest in Set up', () => {
    expect(isContestPickingOver({ status: ContestStatus.COMPLETED, drawnAt: undefined }, [toCome])).toBe(true);
    expect(isContestPickingOver({ status: ContestStatus.OPEN, drawnAt: NOW }, [toCome])).toBe(true);
    expect(isContestPickingOver({ status: ContestStatus.DRAFT, drawnAt: undefined }, [closed])).toBe(false);
  });
});

describe('slotPicksRefusal — why an entry\'s picks on a slot cannot change (#4110)', () => {
  const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR);
  const contest = { leagueStatus: LeagueStatus.ACTIVE, status: ContestStatus.ACTIVE, drawnAt: undefined };
  const together = { pickWindow: PickWindow.UNTIL_EVENT_START };
  const gameByGame = (gameToLock: boolean) => ({ pickWindow: PickWindow.UNTIL_MATCH_START, gameToLock });
  const entry = { own: true, submitted: true, out: false, onlyPickLocked: false };
  const undated = { id: 'playoffs', status: SportEventStatus.SCHEDULED, startDate: null };

  it.each([
    ['its first lock is to come', upcoming, together],
    ['its first lock is to come, its games locking one by one', upcoming, gameByGame(true)],
    ['its first game has locked and its last has not', teedOffLate, gameByGame(true)],
  ])('gives no reason, so the picks can change, when %s', (_state, window, close) => {
    expect(slotPicksRefusal(contest, window, close, entry, NOW)).toBeNull();
    expect(slotPicksRefusal(contest, window, close, null, NOW)).toBeNull();
  });

  it.each([
    ['another team\'s entry', SlotPicksRefusal.NOT_OWN_ENTRY, {}, upcoming, { ...entry, own: false }],
    ['an inactive league', SlotPicksRefusal.LEAGUE_READ_ONLY, { leagueStatus: LeagueStatus.INACTIVE }, upcoming, entry],
    ['a contest in Set up', SlotPicksRefusal.CONTEST_NOT_PICKING, { status: ContestStatus.DRAFT }, upcoming, entry],
    ['a final contest', SlotPicksRefusal.CONTEST_NOT_PICKING, { status: ContestStatus.COMPLETED }, upcoming, entry],
    ['a drawn contest', SlotPicksRefusal.DRAWN, { drawnAt: NOW }, upcoming, entry],
    ['an entry out in an earlier slot', SlotPicksRefusal.ENTRY_OUT, {}, upcoming, { ...entry, out: true }],
    ['an entry still a draft at the first lock', SlotPicksRefusal.NOT_SUBMITTED_IN_TIME, {}, teedOffLate, { ...entry, submitted: false }],
    ['an entry whose one pick is on a locked game', SlotPicksRefusal.PICK_LOCKED, {}, teedOffLate, { ...entry, onlyPickLocked: true }],
  ])('refuses %s, though the slot still has a game to lock', (_state, refusal, changes, window, asked) => {
    expect(slotPicksRefusal({ ...contest, ...changes }, window, gameByGame(true), asked, NOW)).toBe(refusal);
  });

  it('refuses a slot by its own lock, whoever\'s the entry: all picks together at the first lock, or each game\'s at its own until the last', () => {
    expect(slotPicksRefusal(contest, teedOffLate, together, entry, NOW)).toBe(SlotPicksRefusal.LOCKED);
    expect(slotPicksRefusal(contest, teedOffLate, gameByGame(false), entry, NOW)).toBe(SlotPicksRefusal.LOCKED);
    expect(slotPicksRefusal(contest, undated, together, null, NOW)).toBe(SlotPicksRefusal.NO_LOCK_YET);
  });

  it.each([
    ['another team\'s entry before the league being inactive', SlotPicksRefusal.NOT_OWN_ENTRY, { leagueStatus: LeagueStatus.INACTIVE }, upcoming, { ...entry, own: false }],
    ['an inactive league before the contest being final', SlotPicksRefusal.LEAGUE_READ_ONLY, { leagueStatus: LeagueStatus.INACTIVE, status: ContestStatus.COMPLETED }, upcoming, entry],
    ['a final contest before its draw', SlotPicksRefusal.CONTEST_NOT_PICKING, { status: ContestStatus.COMPLETED, drawnAt: NOW }, upcoming, entry],
    ['a draw before the entry being out', SlotPicksRefusal.DRAWN, { drawnAt: NOW }, upcoming, { ...entry, out: true }],
    ['an entry that is out before the slot having no lock yet', SlotPicksRefusal.ENTRY_OUT, {}, undated, { ...entry, out: true }],
    ['an entry that is out before its never having submitted the slot', SlotPicksRefusal.ENTRY_OUT, {}, teedOffLate, { ...entry, out: true, submitted: false }],
    ['a slot with no lock yet, not one left unsubmitted', SlotPicksRefusal.NO_LOCK_YET, {}, undated, { ...entry, submitted: false }],
    ['a slot left unsubmitted before its lock', SlotPicksRefusal.NOT_SUBMITTED_IN_TIME, {}, teedOffLate, { ...entry, submitted: false }],
    ['a slot\'s lock before its one pick\'s', SlotPicksRefusal.LOCKED, {}, teedOffLate, { ...entry, onlyPickLocked: true }],
  ])('gives %s, where both hold (#4153)', (_state, refusal, changes, window, asked) => {
    expect(slotPicksRefusal({ ...contest, ...changes }, window, together, asked, NOW)).toBe(refusal);
  });

  it('answers a slot picked on several events by all of them: open while one is, then no lock yet before one that has locked, whichever comes first (#4153)', () => {
    const over = (...windows: EventTiming[]) => slotPicksRefusalOverWindows(contest, windows, together, entry, NOW);
    expect([over(teedOffLate, upcoming), over(upcoming, teedOffLate)]).toEqual([null, null]);
    expect([over(teedOffLate, undated), over(undated, teedOffLate)]).toEqual([SlotPicksRefusal.NO_LOCK_YET, SlotPicksRefusal.NO_LOCK_YET]);
    expect(over(teedOffLate, played)).toBe(SlotPicksRefusal.LOCKED);
    expect(over()).toBe(SlotPicksRefusal.NO_LOCK_YET);
  });

  it('closes a slot whose games lock one by one when its event is finished, and when it has locked with no game left to play, and calls one with no game timed not yet open', () => {
    expect(slotPicksClosed(played, gameByGame(true), NOW)).toBe(SlotPicksRefusal.LOCKED);
    expect(slotPicksClosed(teedOffLate, gameByGame(false), NOW)).toBe(SlotPicksRefusal.LOCKED);
    expect(slotPicksClosed(undated, gameByGame(false), NOW)).toBe(SlotPicksRefusal.NO_LOCK_YET);
    expect(slotPicksClosed(teedOffLate, gameByGame(true), NOW)).toBeNull();
  });

  it('has a game to lock while one of its games locks later, and none once each has locked or where none has a lock', () => {
    const game = (locksAt: Date | null) => ({ games: [{ gameNumber: 1, locksAt }] });
    expect(hasGameToLock([game(at(-2)), game(null), game(at(1))], NOW)).toBe(true);
    expect(hasGameToLock([game(at(-2)), game(NOW)], NOW)).toBe(false);
    expect(hasGameToLock([game(null)], NOW)).toBe(false);
  });

  it('holds a slot\'s one pick once its game locks, and not one on a game still to lock or on one no longer the slot\'s to pick', () => {
    const game = (id: string, locksAt: Date) => ({ id, games: [{ gameNumber: 1, locksAt }] });
    const games = [game('locked', at(-1)), game('later', at(1))];
    const pick = (sportEventRoundMatchId: string) => ({ sportEventRoundMatchId, team: 'Bills' });
    expect(lockedOnlyPick(contest, teedOffLate, games, [pick('locked')], NOW)).toEqual(pick('locked'));
    expect(lockedOnlyPick(contest, teedOffLate, games, [pick('later')], NOW)).toBeNull();
    expect(lockedOnlyPick(contest, teedOffLate, games, [pick('cancelled')], NOW)).toBeNull();
  });
});

describe('contestOpeningGames — the games a contest closed at, whose feed status its page shows (#3440)', () => {
  const LOCKED = new Date(NOW.getTime() - HOUR);
  const slot = (seasonSlotId: string, locksAt: Date | null, status: SeasonSlotStatus = SeasonSlotStatus.SCHEDULED, sportEventId = 'week-1') => ({ seasonSlotId, sportEventId, status, locksAt });
  const openingOf = (coveredSlots: ReturnType<typeof slot>[], locksAt: Date | null = LOCKED) =>
    contestOpeningGames({ kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots }, coveredSlots, 'week-1', locksAt, NOW);

  it('names that lock and the slots of the event asked about that hold it, leaving out one locking later and another event\'s', () => {
    const slots = [slot('east', LOCKED), slot('west', LOCKED), slot('final', new Date(NOW.getTime() + HOUR)), slot('elsewhere', LOCKED, SeasonSlotStatus.SCHEDULED, 'week-2')];

    expect(openingOf(slots)).toEqual({ kind: ContestCutoffKind.FIRST_COVERED_GAME, sportEventId: 'week-1', seasonSlotIds: ['east', 'west'], locksAt: LOCKED });
  });

  it('names nothing before the lock, at a contest with no lock, or once the slot it closed at is over or called off, so a later week never brings the first week\'s game back', () => {
    const upcomingLock = new Date(NOW.getTime() + HOUR);

    expect(openingOf([slot('week', upcomingLock)], upcomingLock)).toBeNull();
    expect(openingOf([slot('week', null)], null)).toBeNull();
    for (const status of [SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED]) {
      expect(openingOf([slot('week', LOCKED, status), slot('next-week', new Date(NOW.getTime() - 1))])).toBeNull();
    }
  });

  it('names a squares contest\'s own Game, whatever lock its slot holds, until that slot is over', () => {
    const squares = { kind: ContestCutoffKind.GAME_START, sportEventRoundMatchGameId: 'title-g1' } as const;
    const earlier = new Date(LOCKED.getTime() - HOUR);

    expect(contestOpeningGames(squares, [slot('title', earlier)], 'week-1', LOCKED, NOW)).toEqual(squares);
    expect(contestOpeningGames(squares, [slot('title', earlier, SeasonSlotStatus.COMPLETED)], 'week-1', LOCKED, NOW)).toBeNull();
  });
});
