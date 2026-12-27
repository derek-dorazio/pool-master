import {
  buildContestEntryUrl,
  buildContestUrl,
  buildCreateContestUrl,
  buildEntryUrl,
  formatStandingPlace,
} from '../../../packages/core-api/src/modules/email';

// The words and links every system email builds from (#845): a Create contest link, and a place as
// a sentence reads it. A reader's name is formatPersonName's (shared domain).

describe('buildCreateContestUrl', () => {
  it('starts Create contest on an event\'s Set up page with its template and slot when given, and on the event list when no event is', () => {
    const base = 'https://app.example.test/league/OFFICE24/admin/contests/new';
    expect(buildCreateContestUrl('https://app.example.test', 'OFFICE24')).toBe(base);
    expect(buildCreateContestUrl('https://app.example.test', 'OFFICE24', { templateId: 't1' })).toBe(`${base}?template=t1`);
    expect(buildCreateContestUrl('https://app.example.test', 'OFFICE24', { templateId: 't1', sportEventId: 'e1', startingSlotId: 's1' })).toBe(`${base}/e1?template=t1&slot=s1`);
    expect(buildCreateContestUrl('https://app.example.test', 'OFFICE24', { sportEventId: 'e1' })).toBe(`${base}/e1`);
  });
});

describe('contest links', () => {
  it('links the contest page, one entry opened on it (?entry=) and the entry\'s pick screen, each id encoded', () => {
    const base = 'https://app.example.test/';
    expect(buildContestUrl(base, 'OFFICE24', 'contest-1')).toBe('https://app.example.test/league/OFFICE24/contests/contest-1');
    expect(buildContestEntryUrl(base, 'OFFICE24', 'contest-1', 'entry 7')).toBe('https://app.example.test/league/OFFICE24/contests/contest-1?entry=entry%207');
    expect(buildEntryUrl(base, 'OFFICE24', 'contest-1', 'entry-7')).toBe('https://app.example.test/league/OFFICE24/contests/contest-1/entries/entry-7');
  });
});

describe('formatStandingPlace', () => {
  it('reads 1st, 2nd, 3rd, 4th, the teens and 21st by their suffixes, and a shared place as its T', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 112].map((position) => formatStandingPlace({ position, tied: false })))
      .toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '112th']);
    expect(formatStandingPlace({ position: 2, tied: true })).toBe('T2');
  });
});
