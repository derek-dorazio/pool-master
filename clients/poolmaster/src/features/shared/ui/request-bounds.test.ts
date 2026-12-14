import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { requestMaxItems, requestMaxLength, requestMinLength, requestNumberRange, requestWholeNumbers } from './request-bounds';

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

  it("reads a string field's shortest allowed text from its schema, and 0 when it sets none", () => {
    expect(requestMinLength(z.string().min(8).max(128))).toBe(8);
    expect(requestMinLength(z.string())).toBe(0);
  });

  it("reads a number field's lowest and highest value, leaving an open end infinite", () => {
    expect(requestNumberRange(z.number().int().min(0).max(1_000_000).describe('cents'))).toEqual({ min: 0, max: 1_000_000 });
    expect(requestNumberRange(z.number())).toEqual({ min: Number.NEGATIVE_INFINITY, max: Number.POSITIVE_INFINITY });
    expect(requestNumberRange(z.number().int().min(1))).toEqual({ min: 1, max: Number.POSITIVE_INFINITY });
  });

  it("reads a list field's most items from its schema, and no limit when it sets none", () => {
    expect(requestMaxItems(z.array(z.string()).max(10).describe('bands'))).toBe(10);
    expect(requestMaxItems(z.array(z.string()).min(1))).toBe(Number.POSITIVE_INFINITY);
  });
});
