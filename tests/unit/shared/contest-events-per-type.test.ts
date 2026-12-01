import { MAX_EVENTS_BY_CONTEST_TYPE, ContestType, coversOneEvent } from '@poolmaster/shared/domain';

describe('MAX_EVENTS_BY_CONTEST_TYPE', () => {
  it('names an event limit for every contest type, and no type that does not exist', () => {
    expect(Object.keys(MAX_EVENTS_BY_CONTEST_TYPE).sort()).toEqual(Object.values(ContestType).sort());
  });
});

describe('coversOneEvent', () => {
  it.each([ContestType.RANDOM_DRAW, ContestType.BRACKET, ContestType.SQUARES])(
    'holds a %s contest to one event, so its events never change',
    (contestType) => {
      expect(coversOneEvent(contestType)).toBe(true);
    },
  );

  it.each([ContestType.TIERED, ContestType.BUDGET_PICK, ContestType.PICK_EM, ContestType.SURVIVOR])(
    'lets a %s contest cover several events',
    (contestType) => {
      expect(coversOneEvent(contestType)).toBe(false);
    },
  );
});
