/** Which of a cup's contests it counts next, and which cup a sport league's name alone opens. */
import { CupContestCount, CupName, nextContestToCount, sportLeagueDefaultCupIds } from '@poolmaster/shared/domain';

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
