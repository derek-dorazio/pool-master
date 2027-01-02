import { z } from 'zod';
import {
  ContestEntryStatus,
  contestEntrySlotStatus,
  extendRules,
  isUrlSegment,
  URL_SEGMENT_PATTERN,
} from '@poolmaster/shared/domain';
import { UpdateContestEntryRequestSchema } from '../../../packages/shared/dto';

// Small shared rules web and API both lean on (#1477): each one's answer for the input it was
// written for and for the input it turns away.

describe('URL_SEGMENT_PATTERN', () => {
  it('accepts lower case words and digits joined by single dashes and refuses capitals, doubled dashes, an end dash and an empty segment', () => {
    expect(URL_SEGMENT_PATTERN.test('championship-weekend')).toBe(true);
    expect(URL_SEGMENT_PATTERN.test('Championship-Weekend')).toBe(false);
    expect(URL_SEGMENT_PATTERN.test('championship--weekend')).toBe(false);
    expect(URL_SEGMENT_PATTERN.test('weekend-')).toBe(false);
    expect(URL_SEGMENT_PATTERN.test('')).toBe(false);
    expect(URL_SEGMENT_PATTERN.test('formula-1')).toBe(true);
  });
});

describe('isUrlSegment', () => {
  it('says typed text has the shape of a stored segment, and that text with a capital, a space or a control character has not', () => {
    expect(['formula-1', 'Formula-1', 'formula 1', 'formula\u00001'].map(isUrlSegment)).toEqual([true, false, false, false]);
  });
});

describe('extendRules', () => {
  it('keeps the rules description on the extended schema, and adds none to rules that had none', () => {
    const described = extendRules(z.object({ a: z.number() }).describe('Rules A.'), { b: z.string() });
    const plain = extendRules(z.object({ a: z.number() }), { b: z.string() });

    expect(described.description).toBe('Rules A.');
    expect(plain.description).toBeUndefined();
    expect(plain.parse({ a: 1, b: 'x' })).toEqual({ a: 1, b: 'x' });
  });
});

describe('contestEntrySlotStatus', () => {
  it('reads the entry status for the slot, and DRAFT for a slot the entry has no row for', () => {
    const entry = { slots: [{ contestSeasonSlotId: 'week-1-slot', status: ContestEntryStatus.SUBMITTED }] };

    expect(contestEntrySlotStatus(entry, 'week-1-slot')).toBe(ContestEntryStatus.SUBMITTED);
    expect(contestEntrySlotStatus(entry, 'week-2-slot')).toBe(ContestEntryStatus.DRAFT);
  });
});

describe('UpdateContestEntryRequestSchema', () => {
  it('accepts a name alone or a tiebreaker alone, and refuses a body that changes neither', () => {
    expect(UpdateContestEntryRequestSchema.safeParse({ name: 'Eagles' }).success).toBe(true);
    expect(UpdateContestEntryRequestSchema.safeParse({ tiebreakerValue: -8 }).success).toBe(true);

    const neither = UpdateContestEntryRequestSchema.safeParse({});
    expect(neither.success).toBe(false);
    expect(neither.error?.issues[0]?.message).toBe('At least one contest entry field must be provided.');
  });
});
