import { refuseOtherPollSize } from '@poolmaster/test-data-documents/document-set';

// A provider league's weekly poll size is written once, when it is made (#2165): the sender
// refuses to load a set into a league made with another size, naming both, rather than store no poll.
const league = { code: 'test-ncaamf', name: 'NCAA Men\'s Football', quietAfterMinutes: 110, typicalGameMinutes: 210, statCorrectionHours: 48 };

describe('a set sent to a provider league that already exists', () => {
  it('loads into a league made with the poll size the set states, or with none when the set states none', () => {
    expect(() => refuseOtherPollSize({ pollRankCount: 25 }, { ...league, pollRankCount: 25 })).not.toThrow();
    expect(() => refuseOtherPollSize({ pollRankCount: null }, league)).not.toThrow();
  });

  it('refuses a league made with no poll size, or another, when the set states one, naming both sizes', () => {
    expect(() => refuseOtherPollSize({ pollRankCount: null }, { ...league, pollRankCount: 25 })).toThrow('test-ncaamf has poll size null, but the set states 25');
    expect(() => refuseOtherPollSize({ pollRankCount: 10 }, { ...league, pollRankCount: 25 })).toThrow('has poll size 10, but the set states 25');
  });

  it('refuses a league made with a poll size when the set states none', () => {
    expect(() => refuseOtherPollSize({ pollRankCount: 25 }, league)).toThrow('has poll size 25, but the set states null');
  });
});
