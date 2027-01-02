/** Which of a cup's contests it counts next, which cup a sport league's name alone opens, and which contests would crown a crowned cup differently now. */
import { contestsCrowningDifferently, CupContestCount, CupName, nextContestToCount, sportLeagueDefaultCupIds } from '@poolmaster/shared/domain';

describe('the contest a cup counts next', () => {
  const nextOf = (...counts: CupContestCount[]) => nextContestToCount(counts.map((count, index) => ({ id: index, count })))?.id ?? null;

  it('is the first one live, even with an open one listed before it', () => {
    expect(nextOf(CupContestCount.COUNTED, CupContestCount.OPEN, CupContestCount.LIVE, CupContestCount.LIVE)).toBe(2);
  });

  it('is the first one open when none is live, and none when every contest is final', () => {
    expect(nextOf(CupContestCount.NO_RESULT, CupContestCount.OPEN, CupContestCount.OPEN)).toBe(1);
    expect(nextOf(CupContestCount.COUNTED, CupContestCount.NO_RESULT)).toBeNull();
  });
});

describe('the cup a sport league\'s name alone opens', () => {
  it('is its Season Cup wherever it is listed, else the first of its cups, one for each sport league', () => {
    expect([...sportLeagueDefaultCupIds([
      { id: 'golf-majors', sportLeagueId: 'golf', nameKind: CupName.MAJORS },
      { id: 'golf-season', sportLeagueId: 'golf', nameKind: CupName.SEASON },
      { id: 'nfl-clutch', sportLeagueId: 'nfl', nameKind: CupName.CLUTCH },
      { id: 'nfl-margin', sportLeagueId: 'nfl', nameKind: CupName.MARGIN },
    ])]).toEqual(['golf-season', 'nfl-clutch']);
  });
});

describe('the contests that would crown a crowned cup differently now (#4542)', () => {
  const eagles = { squadId: 'eagles', place: 1, tiedCount: 1, points: 1000 };
  const hawks = { squadId: 'hawks', place: 2, tiedCount: 1, points: 800 };
  const saved = [{ contestId: 'masters', rankedEntryCount: 2, finishes: [eagles, hawks] }, { contestId: 'open', rankedEntryCount: 0, finishes: [] }];

  it('are none when the same results are read in another order', () => {
    expect(contestsCrowningDifferently(saved, [{ contestId: 'open', rankedEntryCount: 0, finishes: [] }, { contestId: 'masters', rankedEntryCount: 2, finishes: [hawks, eagles] }])).toEqual([]);
  });

  it('name a contest whose ranked entries alone changed', () => {
    expect(contestsCrowningDifferently(saved, [{ ...saved[0], rankedEntryCount: 3 }, saved[1]])).toEqual(['masters']);
  });
});
