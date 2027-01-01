import { Sport } from '@poolmaster/contract';
import { sportWord } from '@poolmaster/contract/display-strings';
import { describe, expect, it } from 'vitest';
import { eventPageCopy, eventPageName } from './event-page-copy';

describe('an event page with no copy of its own', () => {
  it('is called by its address in words, for a sport with other pages and for a sport with none', () => {
    expect(eventPageName({ sportUrlSegment: 'football', urlSegment: 'super-bowl' })).toBe('Super bowl');
    expect(eventPageName({ sportUrlSegment: 'golf', urlSegment: 'the-masters' })).toBe('The masters');
  });

  it('is introduced by its sport\'s How to Play line', () => {
    const copy = eventPageCopy({ sport: Sport.GOLF, sportUrlSegment: 'golf', urlSegment: 'the-masters' });

    expect(copy.name).toBe('The masters');
    expect(copy.hook).toBe(sportWord(Sport.GOLF, 'blurb'));
  });
});
