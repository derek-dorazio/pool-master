import { legacyMatch } from '../../support/match-sides';
import { buildCoveredSlot } from '../../factories';
import { expectDefined } from '../../support/expect-defined';
import {
  ContestEntryStatus,
  MatchStatus,
  ContestType,
  PredictionVoidReason,
  SportEventStatus,
  type SportEvent,
  type SportEventRoundMatch,
} from '@poolmaster/shared/domain';
import type { ContestEntrySeasonPrediction, ContestEntryWithSquad } from '@poolmaster/shared/db';
import {
  loadSurvivorSeason,
  loadSurvivorWeeks,
  type SurvivorStandingsReadDeps,
} from '../../../packages/core-api/src/modules/contests/survivor-standings';

// The survivor season read straight from its ports (#785): how events become weeks, and how
// entries are ranked when the season holds an event with no games yet, or picks no week has.

const NOW = new Date('2026-09-20T00:00:00.000Z');

/** The contest's row for a week's one Season slot (#2016): where an entry's status for the week sits. */
const slotOfWeek = (sportEventId: string) => `contest-slot-season-slot-${sportEventId}`;

/** A survivor contest covering each week's one Season slot. */
function survivorContest(sportEventIds: string[]) {
  return {
    id: 'survivor',
    contestType: ContestType.SURVIVOR,
    sportEventIds,
    coveredSlots: sportEventIds.map((sportEventId) => buildCoveredSlot({ seasonSlotId: `season-slot-${sportEventId}`, sportEventId })),
  };
}

function week(id: string, startDate: Date, overrides: Partial<SportEvent> = {}): SportEvent {
  return { id, name: id, startDate, status: SportEventStatus.SCHEDULED, roundCount: 0, sport: 'FOOTBALL', ...overrides } as SportEvent;
}

/** A game of the week's one Season slot. */
function game(id: string, sportEventId: string, roundNumber = 1): SportEventRoundMatch {
  const slot = legacyMatch({ id, sportEventId }).slot;
  return legacyMatch({ id, sportEventId, roundNumber, slot: { ...slot, seasonSlotId: `season-slot-${sportEventId}` }, status: MatchStatus.SCHEDULED, scheduledDate: null, homeSportEventParticipantId: `${id}-home`, awaySportEventParticipantId: `${id}-away`, winnerSide: null });
}

function entry(id: string, entryNumber: number, submittedFor: string[]): ContestEntryWithSquad {
  return {
    id, contestId: 'survivor', squadId: `squad-${id}`, squadName: `Squad ${id}`, entryNumber, name: `Entry ${id}`,
    slots: submittedFor.map((sportEventId) => ({ contestSeasonSlotId: slotOfWeek(sportEventId), status: ContestEntryStatus.SUBMITTED })),
    createdAt: NOW, updatedAt: NOW,
  };
}

function deps(events: SportEvent[], matches: SportEventRoundMatch[], entries: ContestEntryWithSquad[] = [], predictions: ContestEntrySeasonPrediction[] = []): SurvivorStandingsReadDeps {
  return {
    sportEvents: { findByIds: async (ids) => events.filter((event) => ids.includes(event.id)) },
    matches: { findBySportEvents: async (ids) => matches.filter((match) => ids.includes(match.sportEventId)) },
    entries: { findByContestWithSquad: async () => entries },
    predictions: { findByEntriesAndEvents: async () => predictions },
  };
}

describe('loadSurvivorWeeks', () => {
  it('makes each covered slot a week in the contest\'s play order with its own slot\'s games, named by its event, and gives a slot with no games yet a week of round 1 (#2016)', async () => {
    const kickoff = new Date('2026-09-27T17:00:00.000Z');
    const weeks = await loadSurvivorWeeks(
      deps([week('week-b', kickoff), week('week-a', kickoff)], [game('g1', 'week-a')]),
      survivorContest(['week-b', 'week-a']),
      NOW,
    );

    expect(weeks.map((each) => [each.weekNumber, each.contestSeasonSlotId, each.roundNumber, each.name, each.roundOfEvent, each.games.length])).toEqual([
      [1, slotOfWeek('week-b'), 1, 'week-b', false, 0],
      [2, slotOfWeek('week-a'), 1, 'week-a', false, 1],
    ]);
  });

  it('leaves out a covered slot no event plays yet, which is no week so far', async () => {
    const contest = survivorContest(['week-a']);
    const weeks = await loadSurvivorWeeks(
      deps([week('week-a', NOW)], [game('g1', 'week-a')]),
      { ...contest, coveredSlots: [...contest.coveredSlots, buildCoveredSlot({ seasonSlotId: 'season-slot-wild-card', sportEventId: null })] },
      NOW,
    );

    expect(weeks.map((each) => each.contestSeasonSlotId)).toEqual([slotOfWeek('week-a')]);
  });
  it('starts each week at its own slot\'s stored lock, whatever its event\'s start or status (#3078)', async () => {
    const playIn = { ...game('play-in', 'playoffs', 1), slot: { ...game('play-in', 'playoffs', 1).slot, seasonSlotId: 'season-slot-play-in' } };
    const roundOf16 = game('r16', 'playoffs', 2);
    const underWay = week('playoffs', new Date(NOW.getTime() - 14 * 86_400_000), { status: SportEventStatus.IN_PROGRESS });
    const contest = {
      ...survivorContest(['playoffs']),
      coveredSlots: [
        buildCoveredSlot({ seasonSlotId: 'season-slot-play-in', sportEventId: 'playoffs', locksAt: new Date(NOW.getTime() - 60_000) }),
        buildCoveredSlot({ seasonSlotId: 'season-slot-playoffs', sportEventId: 'playoffs', locksAt: new Date(NOW.getTime() + 60_000) }),
      ],
    };

    const weeks = await loadSurvivorWeeks(deps([underWay], [playIn, roundOf16]), contest, NOW);

    expect(weeks.map((each) => [each.roundNumber, each.started])).toEqual([[1, true], [2, false]]);
  });

  it('does not start a week whose slot has no lock yet, and starts every week of a finished event', async () => {
    const noLock = { ...survivorContest(['playoffs']), coveredSlots: [buildCoveredSlot({ seasonSlotId: 'season-slot-playoffs', sportEventId: 'playoffs', locksAt: null })] };

    const [ahead] = await loadSurvivorWeeks(deps([week('playoffs', NOW, { status: SportEventStatus.IN_PROGRESS })], [game('r16', 'playoffs', 2)]), noLock, NOW);
    const [finished] = await loadSurvivorWeeks(deps([week('playoffs', NOW, { status: SportEventStatus.COMPLETED })], [game('r16', 'playoffs', 2)]), noLock, NOW);

    expect([ahead.started, finished.started]).toEqual([false, true]);
  });
});

/** A survivor entry's team pick of a week's game, standing unless voided, picked at NOW. */
function seasonPick(pick: Pick<ContestEntrySeasonPrediction, 'id' | 'contestEntryId' | 'sportEventRoundMatchId' | 'sportEventId' | 'sportEventParticipantId' | 'participantId'> & Partial<ContestEntrySeasonPrediction>): ContestEntrySeasonPrediction {
  return { fedSeasonSeatId: null, confidence: null, pickedAt: NOW, void: null, createdAt: NOW, updatedAt: NOW, ...pick };
}

describe('loadSurvivorSeason', () => {
  it('runs an entry with no picks through the season, and leaves out a pick on a game no week has', async () => {
    const started = week('week-1', new Date('2026-09-13T17:00:00.000Z'), { status: SportEventStatus.IN_PROGRESS });
    const stray = seasonPick({
      id: 'stray', contestEntryId: 'picker', sportEventRoundMatchId: 'not-a-week-game', sportEventId: 'week-1',
      sportEventParticipantId: 'g1-home', participantId: 'p1',
    });

    const season = await loadSurvivorSeason(
      deps([started], [game('g1', 'week-1')], [entry('idle', 1, ['week-1']), entry('picker', 2, ['week-1'])], [stray]),
      survivorContest(['week-1']),
      NOW,
      1,
    );

    expect(season.entries.map((standing) => [standing.entry.id, standing.picks.size, standing.displayPosition])).toEqual([
      ['idle', 0, 'T1'],
      ['picker', 0, 'T1'],
    ]);
  });

  it.each([
    ['before', ['voided', 'standing']],
    ['after', ['standing', 'voided']],
  ] as const)('keeps an entry\'s standing pick of a week, not its voided one, whether the voided pick is read %s it', async (_label, order) => {
    const started = week('week-1', new Date('2026-09-13T17:00:00.000Z'), { status: SportEventStatus.IN_PROGRESS });
    const picks: Record<'voided' | 'standing', ContestEntrySeasonPrediction> = {
      voided: seasonPick({
        id: 'voided', contestEntryId: 'picker', sportEventRoundMatchId: 'g1', sportEventId: 'week-1',
        sportEventParticipantId: 'g1-home', participantId: 'postponed-team',
        void: { at: NOW, reason: PredictionVoidReason.GAME_POSTPONED },
      }),
      standing: seasonPick({
        id: 'standing', contestEntryId: 'picker', sportEventRoundMatchId: 'g2', sportEventId: 'week-1',
        sportEventParticipantId: 'g2-home', participantId: 'played-team',
      }),
    };

    const season = await loadSurvivorSeason(
      deps([started], [game('g1', 'week-1'), game('g2', 'week-1')], [entry('picker', 1, ['week-1'])], order.map((key) => picks[key])),
      survivorContest(['week-1']),
      NOW,
      1,
    );

    expect([...expectDefined(season.entries[0]).picks.values()].map((pick) => pick.participantId)).toEqual(['played-team']);
  });
});
