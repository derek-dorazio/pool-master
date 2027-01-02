import { ContestType } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { buildHowToPlayFormatPath, howToPlayFormatAnchor } from './event-page-paths';

describe('buildHowToPlayFormatPath', () => {
  it('opens How to Play at the contest\'s sport, by its URL segment, on its way to play', () => {
    expect(buildHowToPlayFormatPath('horse-racing', ContestType.TIERED)).toBe('/how-to-play?sport=horse-racing&format=TIERED#how-to-play-tiered');
  });

  it('opens How to Play on its way to play across every sport for a contest with no sport', () => {
    expect(buildHowToPlayFormatPath(null, ContestType.PICK_EM)).toBe('/how-to-play?format=PICK_EM#how-to-play-pick-em');
  });
});

describe('howToPlayFormatAnchor', () => {
  it('names a way to play\'s tile in lower case with dashes, so the link can scroll to it', () => {
    expect(howToPlayFormatAnchor(ContestType.PICK_EM)).toBe('how-to-play-pick-em');
  });
});
