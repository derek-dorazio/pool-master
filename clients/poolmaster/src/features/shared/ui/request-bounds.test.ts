import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { requestMaxLength, requestWholeNumbers } from './request-bounds';

describe('request schema bounds', () => {
  it("reads a string field's longest allowed text from its schema", () => {
    expect(requestMaxLength(z.string().min(1).max(100))).toBe(100);
  });

  it('gives no limit for a string field the schema leaves unbounded', () => {
    expect(requestMaxLength(z.string())).toBe(Number.POSITIVE_INFINITY);
  });

  it('lists every whole number a number field takes, from its minimum to its maximum', () => {
    expect(requestWholeNumbers(z.number().int().min(1).max(4))).toEqual([1, 2, 3, 4]);
  });

  it('offers no numbers for a field the schema leaves open at either end, rather than inventing a bound', () => {
    expect(requestWholeNumbers(z.number().max(4))).toEqual([]);
    expect(requestWholeNumbers(z.number().min(1))).toEqual([]);
    expect(requestWholeNumbers(z.number().int().max(4))).toEqual([]);
    expect(requestWholeNumbers(z.number().int().min(1))).toEqual([]);
  });
});
