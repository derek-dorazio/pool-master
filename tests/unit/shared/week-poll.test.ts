import { ProviderSeasonType, SeasonSlotStatus, SlotKind, SlotProviderMatchType, pollRanksToStore, slotTakesPoll, weekPollPlan, weeksMissingPoll, type ProviderPlace, type WeekPollAsk } from '@poolmaster/shared/domain';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';

const weekPlace = (week: number): ProviderPlace => ({ matchType: SlotProviderMatchType.SEASON_PLACE, seasonType: ProviderSeasonType.WHOLE_SEASON, place: week });

function week(seasonSlotId: string, overrides: Partial<Parameters<typeof weekPollPlan>[0][number]> = {}): Parameters<typeof weekPollPlan>[0][number] {
  return {
    seasonSlotId,
    kindDefinition: kindDefinitionOf(SlotKind.WEEK),
    status: SeasonSlotStatus.SCHEDULED,
    sportEventId: `event-${seasonSlotId}`,
    datedByGames: true,
    providerPlace: weekPlace(6),
    startsAt: new Date('2025-10-04T16:00:00Z'),
    ...overrides,
  };
}

describe('which weeks the events sync asks a poll for', () => {
  it('asks for a scheduled week with its games placed and no stored poll, by the place its provider names it by', () => {
    const plan = weekPollPlan([week('w6')], new Set(), 25, new Set());

    expect(plan.ask).toEqual([{ seasonSlotId: 'w6', sportEventId: 'event-w6', place: weekPlace(6), startsAt: new Date('2025-10-04T16:00:00Z'), firstGameStart: new Date('2025-10-04T16:00:00Z'), filled: false }]);
    expect(plan.notWaitingSeasonSlotIds).toEqual([]);
  });

  it('asks for no week of a league whose provider league ranks no poll', () => {
    expect(weekPollPlan([week('w6')], new Set(), null, new Set())).toEqual({ ask: [], notWaitingSeasonSlotIds: [] });
  });

  it('asks for no slot that is not a week, such as a bowl slot', () => {
    expect(weekPollPlan([week('bowls', { kindDefinition: kindDefinitionOf(SlotKind.TOURNAMENT) })], new Set(), 25, new Set())).toEqual({ ask: [], notWaitingSeasonSlotIds: [] });
  });

  it('no longer asks for a week that holds a stored poll, which is not waiting', () => {
    expect(weekPollPlan([week('w6')], new Set(['w6']), 25, new Set())).toEqual({ ask: [], notWaitingSeasonSlotIds: ['w6'] });
  });

  it.each([SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED])('no longer asks for a week that is %s, which is not waiting', (status) => {
    expect(weekPollPlan([week('w6', { status })], new Set(), 25, new Set())).toEqual({ ask: [], notWaitingSeasonSlotIds: ['w6'] });
  });

  it('asks for a week with no event, or with no Games placed yet, giving it no first game start, so its poll is stored by the run that makes its event and is not yet missing (#2165)', () => {
    const plan = weekPollPlan([week('no-event', { sportEventId: null }), week('no-games', { datedByGames: false })], new Set(), 25, new Set());

    expect(plan.ask.map((each) => [each.seasonSlotId, each.firstGameStart])).toEqual([['no-event', null], ['no-games', null]]);
  });

  it('asks for a scheduled week whose stored poll is a root admin\'s fill, marked filled and not waiting, so the feed\'s poll is decided against the fill (#3898)', () => {
    const plan = weekPollPlan([week('w6')], new Set(['w6']), 25, new Set(['w6']));

    expect(plan.ask.map((each) => [each.seasonSlotId, each.filled])).toEqual([['w6', true]]);
    expect(plan.notWaitingSeasonSlotIds).toEqual(['w6']);
  });

  it('no longer asks for a filled week once it is under way, which is not waiting (#3898)', () => {
    expect(weekPollPlan([week('w6', { status: SeasonSlotStatus.IN_PROGRESS })], new Set(['w6']), 25, new Set(['w6']))).toEqual({ ask: [], notWaitingSeasonSlotIds: ['w6'] });
  });

  it('asks for the weeks in their Season slots\' start order', () => {
    const plan = weekPollPlan([week('w7', { startsAt: new Date('2025-10-11T16:00:00Z') }), week('w6')], new Set(), 25, new Set());

    expect(plan.ask.map((each) => each.seasonSlotId)).toEqual(['w6', 'w7']);
  });

  it('asks for a week once though it is listed twice', () => {
    expect(weekPollPlan([week('w6'), week('w6')], new Set(), 25, new Set()).ask).toHaveLength(1);
  });

  it('takes a poll for a week of a league whose provider league ranks one, and for nothing else', () => {
    expect(slotTakesPoll(kindDefinitionOf(SlotKind.WEEK), 25)).toBe(true);
    expect(slotTakesPoll(kindDefinitionOf(SlotKind.WEEK), null)).toBe(false);
    expect(slotTakesPoll(kindDefinitionOf(SlotKind.TOURNAMENT), 25)).toBe(false);
  });
});

describe('which waiting weeks count as missing their poll', () => {
  const waiting = (firstGameStart: string | null, filled = false): WeekPollAsk => ({ seasonSlotId: 'w6', sportEventId: 'e6', place: weekPlace(6), startsAt: new Date('2025-10-04T16:00:00Z'), firstGameStart: firstGameStart === null ? null : new Date(firstGameStart), filled });

  it('counts a week whose first game is within a day as missing its poll', () => {
    expect(weeksMissingPoll([waiting('2025-10-04T16:00:00Z')], new Date('2025-10-03T17:00:00Z'))).toHaveLength(1);
  });

  it('does not count a week whose poll a root admin filled as missing, though its first game is within a day (#3898)', () => {
    expect(weeksMissingPoll([waiting('2025-10-04T16:00:00Z', true)], new Date('2025-10-03T17:00:00Z'))).toEqual([]);
  });

  it('does not count a week whose first game is more than a day away, or that has no game placed yet', () => {
    expect(weeksMissingPoll([waiting('2025-10-04T16:00:00Z'), waiting(null)], new Date('2025-10-03T15:00:00Z'))).toEqual([]);
  });
});

describe('which ranks of a published poll are stored', () => {
  it('stores the ranks within the league\'s poll size and leaves out teams listed past it', () => {
    const ranks = [{ externalId: '1', rank: 1 }, { externalId: '2', rank: 25 }, { externalId: '3', rank: 26 }];

    expect(pollRanksToStore(ranks, 25)).toEqual([{ externalId: '1', rank: 1 }, { externalId: '2', rank: 25 }]);
  });

  it('keeps teams tied on a rank, each with the shared rank', () => {
    expect(pollRanksToStore([{ externalId: '1', rank: 24 }, { externalId: '2', rank: 24 }], 25)).toHaveLength(2);
  });
});
