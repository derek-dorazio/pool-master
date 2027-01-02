import { describe, expect, it } from 'vitest';
import { entryStatusLine } from './entry-status-line';

describe('entryStatusLine', () => {
  it('says an open entry that is not submitted when to submit by, and a submitted one until when it can change', () => {
    expect(entryStatusLine({ closes: 'Thu 8:15 PM', isOpen: true, status: 'DRAFT' })).toBe('Not submitted · submit by Thu 8:15 PM');
    expect(entryStatusLine({ closes: 'Thu 8:15 PM', isOpen: true, status: 'SUBMITTED' })).toBe('Submitted · change until Thu 8:15 PM');
  });

  it('says how a submitted entry locks where its picks lock one game at a time, on the line', () => {
    const locks = 'each pick locks at its kickoff';
    expect(entryStatusLine({ closes: 'Thu 8:15 PM', isOpen: true, locks, status: 'SUBMITTED' })).toBe('Submitted · each pick locks at its kickoff');
    expect(entryStatusLine({ closes: 'Thu 8:15 PM', isOpen: true, locks, status: 'DRAFT' })).toBe('Not submitted · submit by Thu 8:15 PM');
  });

  it('says only the status once picks have closed', () => {
    expect(entryStatusLine({ closes: 'Thu 8:15 PM', isOpen: false, status: 'SUBMITTED' })).toBe('Submitted');
    expect(entryStatusLine({ closes: 'Thu 8:15 PM', isOpen: false, status: 'DRAFT' })).toBe('Not submitted');
  });
});
