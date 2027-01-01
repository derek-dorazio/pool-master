import { SeasonSlotStatus, SlotWindowStatus } from '@poolmaster/shared/domain';
import { type SeasonSlotRow, toRoundSlot, toSeasonSlot } from '../../../packages/core-api/src/adapters/season-slot-select';
import { slotKindDefinitions } from '../../support/slot-kind-definitions';

const STARTS = new Date('2027-01-10T18:00:00.000Z');
const ENDS = new Date('2027-01-11T04:00:00.000Z');

function row(overrides: Partial<SeasonSlotRow> = {}): SeasonSlotRow {
  return {
    id: 'season-slot-1',
    sportLeagueCompetitionSlotId: 'definition-1',
    startsAt: STARTS,
    endsAt: ENDS,
    status: SeasonSlotStatus.COMPLETED,
    statusSetAt: new Date('2027-01-11T05:00:00.000Z'),
    seriesFormat: 'SINGLE_GAME',
    seriesGames: 1,
    pairing: 'FIXED',
    isTestData: false,
    label: null,
    windowStartsAt: null,
    windowEndsAt: null,
    windowStatus: null,
    definition: { key: 'WILD_CARD', slotKind: 'ROUND', weekNumber: null, name: 'Wild Card', canEndTied: false, isNeutralSite: false, squaresEligible: true, periodUnit: 'QUARTER', periodCount: 4 },
    ...overrides,
  } as SeasonSlotRow;
}

describe('a Season slot row read from the database', () => {
  it('keeps when a root admin set its status, and names its definition by id rather than carrying the definition\'s game rules', () => {
    const slot = toSeasonSlot(row());

    expect(slot).toMatchObject({ id: 'season-slot-1', slotDefinitionId: 'definition-1', status: SeasonSlotStatus.COMPLETED, statusSetAt: new Date('2027-01-11T05:00:00.000Z'), key: 'WILD_CARD', name: 'Wild Card' });
    expect(slot).not.toHaveProperty('canEndTied');
    expect(slot).not.toHaveProperty('periodUnit');
  });

  it('has a contest window only when all three window columns are set, and none when any is missing', () => {
    expect(toSeasonSlot(row({ windowStartsAt: STARTS, windowEndsAt: ENDS, windowStatus: SlotWindowStatus.CONFIRMED })).window)
      .toEqual({ startsAt: STARTS, endsAt: ENDS, status: SlotWindowStatus.CONFIRMED });
    expect(toSeasonSlot(row()).window).toBeNull();
    expect(toSeasonSlot(row({ windowStartsAt: STARTS })).window).toBeNull();
    expect(toSeasonSlot(row({ windowStartsAt: STARTS, windowEndsAt: ENDS })).window).toBeNull();
  });

  it('gives a round its slot with the definition\'s game rules, and no tiebreaker match until one is chosen', () => {
    expect(toRoundSlot({ seasonSlot: { ...row(), sportLeagueSeasonCompetitionId: 'season-competition-1' }, tiebreakerGame: null }, slotKindDefinitions)).toMatchObject({ seasonSlotId: 'season-slot-1', canEndTied: false, squaresEligible: true, tiebreakerMatchId: null });
    expect(toRoundSlot({ seasonSlot: { ...row(), sportLeagueSeasonCompetitionId: 'season-competition-1' }, tiebreakerGame: { sportEventRoundMatchId: 'match-9' } }, slotKindDefinitions).tiebreakerMatchId).toBe('match-9');
  });
});
