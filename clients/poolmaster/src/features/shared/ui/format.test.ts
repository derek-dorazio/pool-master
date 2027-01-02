import { describe, expect, it } from 'vitest';
import {
  formatCupPoints,
  formatCupPointsCount,
  formatScoredPoints,
  formatEntryInitials,
  formatMoneyCents,
  formatMoneyTyped,
  formatMoneyTypedWithMark,
  formatNumber,
  formatNumberList,
  formatAndList,
  formatOrdinal,
  formatPlace,
} from './format';

describe('formatAndList', () => {
  it('joins one, two or several items as a sentence list in the viewer\'s language', () => {
    expect(formatAndList(['3rd'], 'en-US')).toBe('3rd');
    expect(formatAndList(['3rd', '5th'], 'en-US')).toBe('3rd and 5th');
    expect(formatAndList(['3rd', '5th', '11th'], 'en-US')).toBe('3rd, 5th, and 11th');
  });
});

describe('formatOrdinal', () => {
  it.each([
    [1, '1st'],
    [2, '2nd'],
    [3, '3rd'],
    [4, '4th'],
    [11, '11th'],
    [12, '12th'],
    [13, '13th'],
    [21, '21st'],
    [22, '22nd'],
    [103, '103rd'],
    [111, '111th'],
  ])('writes place %i as "%s"', (place, expected) => {
    expect(formatOrdinal(place)).toBe(expected);
  });

  it('chooses the ordinal form by the viewer locale\'s ordinal rules', () => {
    expect([formatOrdinal(1, 'en-GB'), formatOrdinal(2, 'en-GB'), formatOrdinal(3, 'en-GB'), formatOrdinal(12, 'en-GB')]).toEqual(['1st', '2nd', '3rd', '12th']);
  });
});

describe('formatPlace', () => {
  it('reads an unshared place as an ordinal', () => {
    expect(formatPlace({ position: 6, tied: false })).toBe('6th');
  });

  it('writes a place the API marks tied as T2', () => {
    expect(formatPlace({ position: 2, tied: true })).toBe('T2');
  });
});

describe('formatNumber', () => {
  it('groups a whole number the way the viewer\'s locale does', () => {
    expect([formatNumber(1000, 'en-US'), formatNumber(1000, 'en-GB'), formatNumber(1000, 'en-DE')]).toEqual(['1,000', '1,000', '1.000']);
  });

  it('writes zero and a negative number', () => {
    expect([formatNumber(0, 'en-US'), formatNumber(-1250, 'en-US')]).toEqual(['0', '-1,250']);
  });
});

describe('formatCupPoints', () => {
  it('reads tenths of a point to one decimal, and whole points without one', () => {
    expect([formatCupPoints(6125, 'en-US'), formatCupPoints(6000, 'en-US'), formatCupPoints(0, 'en-US'), formatCupPoints(12345, 'en-US')])
      .toEqual(['612.5', '600', '0', '1,234.5']);
  });

  it('writes the decimal and the grouping the way the viewer\'s locale does', () => {
    expect(formatCupPoints(12345, 'en-DE')).toBe('1.234,5');
  });

  it('keeps the sign of a negative gap', () => {
    expect(formatCupPoints(-15, 'en-US')).toBe('-1.5');
  });
});

describe('formatScoredPoints', () => {
  it('writes points in short with their own singular, zero as a score, and a dash before there is one', () => {
    expect([1, 12, 0, null].map(formatScoredPoints)).toEqual(['1 pt', '12 pts', '0 pts', '—']);
  });
});

describe('formatCupPointsCount', () => {
  it('says one point in the singular and any other amount in the plural', () => {
    expect([formatCupPointsCount(10, 'en-US'), formatCupPointsCount(15, 'en-US'), formatCupPointsCount(0, 'en-US'), formatCupPointsCount(12345, 'en-DE')])
      .toEqual(['1 point', '1.5 points', '0 points', '1.234,5 points']);
  });
});

describe('formatMoneyTyped', () => {
  it('always writes both digits of cents, with the mark only where the box does not draw its own', () => {
    expect([formatMoneyTyped(0), formatMoneyTyped(2500), formatMoneyTyped(125_050)]).toEqual(['0.00', '25.00', '1,250.50']);
    expect([formatMoneyTypedWithMark(500), formatMoneyTypedWithMark(200_000)]).toEqual(['$5.00', '$2,000.00']);
  });
});

describe('formatMoneyCents', () => {
  it('shows whole dollars without cents, and cents with both digits when there are some', () => {
    expect([formatMoneyCents(4900, 'en-US'), formatMoneyCents(1250, 'en-US'), formatMoneyCents(1205, 'en-US'), formatMoneyCents(0, 'en-US')])
      .toEqual(['$49', '$12.50', '$12.05', '$0']);
  });

  it('marks the price as US dollars for a viewer outside the US', () => {
    expect(formatMoneyCents(4900, 'en-GB')).toBe('US$49');
  });
});

describe('formatNumberList', () => {
  it('joins numbers with commas, never grouping one, so a form box reads the list back the same', () => {
    expect(formatNumberList([1000, 6, 3])).toBe('1000, 6, 3');
    expect(formatNumberList([])).toBe('');
  });
});

describe('formatEntryInitials', () => {
  const codesOf = (...names: string[]) => {
    const codes = formatEntryInitials(names.map((name, index) => ({ id: `entry-${index}`, name })));
    return names.map((_, index) => codes.get(`entry-${index}`));
  };

  it('codes a two-word name by the first letters of its words, a digit counting as a letter', () => {
    expect(codesOf('Big Hitters', 'Sharks 1', 'Derek’s Great Golf Guys')).toEqual(['BH', 'S1', 'DG']);
  });

  it('codes a one-word name by its first two letters', () => {
    expect(codesOf('Mom', 'x')).toEqual(['MO', 'X']);
  });

  it('codes a name with no letters or digits as "?"', () => {
    expect(codesOf('★ ★')).toEqual(['?']);
  });

  it('gives two names sharing a code three letters each, so every box on the board tells them apart', () => {
    expect(codesOf('Big Hitters', 'Bay Hawks', 'Mile High')).toEqual(['BHI', 'BHA', 'MH']);
  });

  it('uses the first letters of three words when two names of three words or more share a code', () => {
    expect(codesOf('Big Hitters Club', 'Bay Hawks')).toEqual(['BHC', 'BHA']);
  });

  it('gives two one-word names sharing a code their first three letters, or first two and last', () => {
    expect(codesOf('Sharks', 'Shamrocks')).toEqual(['SHS', 'SHA']);
  });

  it('numbers the code when the same name is entered twice and its letters run out', () => {
    expect(codesOf('Mo', 'Mo')).toEqual(['MO1', 'MO2']);
  });

  it('gives the same codes whatever order the entries come in', () => {
    const forward = formatEntryInitials([{ id: 'a', name: 'Big Hitters' }, { id: 'b', name: 'Bay Hawks' }, { id: 'c', name: 'Bo Hunt' }]);
    const backward = formatEntryInitials([{ id: 'c', name: 'Bo Hunt' }, { id: 'b', name: 'Bay Hawks' }, { id: 'a', name: 'Big Hitters' }]);
    expect(Object.fromEntries(backward)).toEqual(Object.fromEntries(forward));
  });
});
