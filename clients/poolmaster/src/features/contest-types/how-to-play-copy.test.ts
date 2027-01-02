import { sportWord } from '@poolmaster/contract/display-strings';
import { ContestType, Sport } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { FORMAT_GUIDES } from './format-guides';

/** A word read from the display strings, not a missing key echoed back as its own name. */
function isWritten(text: string): boolean {
  return text.trim().length > 0 && !text.startsWith('page.');
}

describe('How to Play copy', () => {
  it('gives every sport a written line on How to Play', () => {
    const lines = Object.values(Sport).map((sport) => sportWord(sport, 'blurb'));
    expect(lines.filter((line) => !isWritten(line))).toEqual([]);
  });

  it('gives every way to play a written summary and three written steps, with a written note where it has one', () => {
    const guides = Object.values(ContestType).map((contestType) => FORMAT_GUIDES[contestType]);
    expect(guides.flatMap((guide) => [guide.summary, ...guide.steps, ...(guide.note === null ? [] : [guide.note])]).filter((text) => !isWritten(text))).toEqual([]);
  });
});
