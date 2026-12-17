import { describe, expect, it } from '@jest/globals';
import { atMostOne, firstAndLastBy, itemAt, onlyOne, soleItem } from '@poolmaster/shared/domain';

describe('list picks — reads from a list that check what they rely on (#3153)', () => {
  it('onlyOne answers the one item, and refuses an empty list and a list of two, naming the list', () => {
    expect(onlyOne(['final'], 'final')).toBe('final');
    expect(() => onlyOne([], 'final')).toThrow('Expected exactly one final, found 0.');
    expect(() => onlyOne(['a', 'b'], 'final')).toThrow('Expected exactly one final, found 2.');
  });

  it('atMostOne answers the one item or nothing, and refuses a list of two the read promised never to hold', () => {
    expect(atMostOne(['week 1'], 'week-one slot')).toBe('week 1');
    expect(atMostOne<string>([], 'week-one slot')).toBeUndefined();
    expect(() => atMostOne(['week 1', 'week 2'], 'week-one slot')).toThrow('Expected at most one week-one slot, found 2.');
  });

  it('soleItem answers the item of a one-item list, and nothing for none or several', () => {
    expect(soleItem([7])).toBe(7);
    expect(soleItem<number>([])).toBeUndefined();
    expect(soleItem([7, 8])).toBeUndefined();
  });

  it('itemAt answers the item at an index the list holds, and refuses one past its end', () => {
    expect(itemAt(['r64', 'r32'], 1, 'round')).toBe('r32');
    expect(() => itemAt(['r64', 'r32'], 2, 'round')).toThrow('Expected a round at 2, found 2 in all.');
  });

  it('firstAndLastBy finds the ends by the items\' own order whatever order the list holds them in, and nothing for an empty list', () => {
    const byWeek = (left: { week: number }, right: { week: number }) => left.week - right.week;
    expect(firstAndLastBy([{ week: 3 }, { week: 1 }, { week: 2 }], byWeek)).toEqual({ first: { week: 1 }, last: { week: 3 } });
    expect(firstAndLastBy([{ week: 4 }], byWeek)).toEqual({ first: { week: 4 }, last: { week: 4 } });
    expect(firstAndLastBy([], byWeek)).toBeUndefined();
  });
});
