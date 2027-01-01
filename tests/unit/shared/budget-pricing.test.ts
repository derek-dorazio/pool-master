import { budgetRosterSizes, priceBandSizes, priceFieldInBands } from '@poolmaster/shared/domain';
import { STANDARD_PRICING } from '../../support/budget-pricing';

const field = (size: number) => Array.from({ length: size }, (_, index) => `p-${index + 1}`);
const pricesOf = (size: number, picks: number, profile: Parameters<typeof priceFieldInBands>[0] = STANDARD_PRICING) => priceFieldInBands(profile, field(size), picks).map((row) => row.price);
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const greatestCommonDivisor = (left: number, right: number): number => (right === 0 ? left : greatestCommonDivisor(right, left % right));

describe('priceBandSizes — how many of the field each price band holds (#4428)', () => {
  it.each([
    [14, 3, [3, 4, 7]],
    [68, 4, [8, 13, 19, 28]],
    [20, 5, [2, 2, 3, 5, 8]],
    [156, 6, [8, 11, 17, 25, 38, 57]],
  ])('cuts a field of %i for %i picks into bands of %j, each about half as wide again as the one above', (size, picks, bands) => {
    expect(priceBandSizes(size, picks, STANDARD_PRICING.bandWidthGrowth)).toEqual(bands);
  });

  it('gives every band a row and never more rows than the field has, for every number of picks and any field', () => {
    const wrong = budgetRosterSizes().flatMap((picks) => Array.from({ length: 200 }, (_, index) => index + 1).filter((size) => {
      const bands = priceBandSizes(size, picks, STANDARD_PRICING.bandWidthGrowth);
      return sum(bands) !== size || bands.length !== Math.min(size, picks) || bands.some((band) => band < 1);
    }).map((size) => [picks, size]));

    expect(wrong).toEqual([]);
  });

  it('cuts an empty field into no bands', () => {
    expect(priceBandSizes(0, 3, STANDARD_PRICING.bandWidthGrowth)).toEqual([]);
  });
});

describe('priceFieldInBands — a field already in order, priced for contests of one number of picks (#4428)', () => {
  it('prices a 14-team playoff field for 3 picks from $27,900 down to $8,500', () => {
    expect(pricesOf(14, 3)).toEqual([27_900, 24_100, 20_900, 18_400, 16_500, 14_900, 13_300, 12_300, 11_500, 10_800, 10_200, 9_600, 9_000, 8_500]);
  });

  it.each([
    ['March Madness', 68, 4, 25_700, 4_800],
    ['a race', 20, 5, 22_000, 2_900],
    ['a golf tournament', 156, 6, 22_900, 1_800],
  ])('prices %s, a field of %i for %i picks, from $%i at the top to $%i at the bottom', (_name, size, picks, top, bottom) => {
    const prices = pricesOf(size, picks);

    expect([prices[0], prices[size - 1]]).toEqual([top, bottom]);
  });

  /** Every number of picks with every field at least twice as large, up to 200: below that a field is nearly all favorites and the budget buys most of it. */
  const everyCase = budgetRosterSizes().flatMap((picks) => Array.from({ length: 200 - 2 * picks + 1 }, (_, index) => ({ picks, size: 2 * picks + index, prices: pricesOf(2 * picks + index, picks) })));
  const failing = (holds: (each: { picks: number; prices: number[] }) => boolean) => everyCase.filter((each) => !holds(each)).map(({ picks, size }) => `${picks} picks of ${size}`);

  it('never charges more for a place than for the one above it, whatever the field and number of picks', () => {
    expect(failing(({ prices }) => prices.every((price, place) => place === 0 || price <= (prices[place - 1] ?? 0)))).toEqual([]);
  });

  it('never lets an entry take the favorites: the best picks together cost more than the budget', () => {
    expect(failing(({ prices, picks }) => sum(prices.slice(0, picks)) > STANDARD_PRICING.budget)).toEqual([]);
  });

  it('leaves room for one favorite from three picks up: the dearest place with the cheapest others fits the budget', () => {
    expect(failing(({ prices, picks }) => picks === 2 || sum([prices[0] ?? 0, ...prices.slice(1 - picks)]) <= STANDARD_PRICING.budget)).toEqual([]);
  });

  it('prices every place at a whole number of rounding steps, at least one step', () => {
    expect(failing(({ prices }) => prices.every((price) => price >= 100 && price % 100 === 0))).toEqual([]);
  });

  it.each([[100, 1], [1_000, 5], [5_000, 10], [50_000, 100], [60_000, 100]])('rounds a field\'s prices under a budget of $%i to whole $%i, and to nothing coarser', (budget, step) => {
    const prices = pricesOf(20, 5, { ...STANDARD_PRICING, budget });

    expect(prices.reduce(greatestCommonDivisor)).toBe(step);
  });

  it('rounds to the budget it prices under: whole $10s under $5,000', () => {
    const prices = pricesOf(14, 3, { ...STANDARD_PRICING, budget: 5_000 });

    expect([prices[0], prices[13]]).toEqual([2_790, 850]);
  });

  it('prices by place in the order given, so a withdrawal leaves no gap', () => {
    expect(priceFieldInBands(STANDARD_PRICING, ['p-1', 'p-2', 'p-9'], 3)).toEqual([{ id: 'p-1', price: 24_100 }, { id: 'p-2', price: 15_700 }, { id: 'p-9', price: 10_200 }]);
  });

  it('prices a field smaller than the number of picks as one band each, and an empty field not at all', () => {
    expect(pricesOf(2, 4)).toEqual([30_300, 19_700]);
    expect(pricesOf(0, 3)).toEqual([]);
  });
});
