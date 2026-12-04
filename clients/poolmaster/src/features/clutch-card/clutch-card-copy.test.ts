import { describe, expect, it } from 'vitest';
import { FORMAT_GUIDES } from '@/features/contest-types/format-guides';
import { CLUTCH_CARD_COPY } from './clutch-card-copy';

/** The words `ux-rules.md` §13 item 4 and the approved concept keep off the page. */
const BANNED = [/fantasy/i, /\bDFS\b/, /\bbets?\b/i, /\bbetting\b/i, /\bodds\b/i, /\bprops\b/i, /win cash/i, /prizes?/i];

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (typeof value === 'object' && value !== null) return Object.values(value).flatMap(strings);
  return [];
}

describe('Clutch Card page copy', () => {
  it('says none of the banned words anywhere on the page or in its How to Play guide', () => {
    const words = [...strings(CLUTCH_CARD_COPY), ...strings(FORMAT_GUIDES.CLUTCH_CARD)];

    expect(words.length).toBeGreaterThan(20);
    expect(words.filter((text) => BANNED.some((pattern) => pattern.test(text)))).toEqual([]);
  });

  it('holds no number a template or the API decides: the How to Play steps say "your best stars", not how many', () => {
    expect(strings(FORMAT_GUIDES.CLUTCH_CARD).join(' ')).toMatch(/your best stars count/);
    expect(strings(FORMAT_GUIDES.CLUTCH_CARD).join(' ')).not.toMatch(/\d/);
  });
});
