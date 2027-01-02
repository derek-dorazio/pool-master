import { describe, expect, it } from 'vitest';
import {
  buildPodium,
  championshipContestsPath,
  describeChampionshipStanding,
  describeContestResult,
  describeContestResultFilter,
  describeHistoryChampions,
  describeHistoryCup,
  historyYearsOnShow,
  historyYearTitle,
  parseContestResultFilter,
} from './championship-view';
import { buildChampionshipStanding, buildContestResult, buildRunningChampionship } from './test/fixtures';

describe('describeChampionshipStanding', () => {
  it('names the leader, the gap to 2nd and the contests to go while the year runs', () => {
    expect(describeChampionshipStanding(buildRunningChampionship(), 'en-US')).toBe('Birdie Bandits leads by 15 points with 2 contests to go.');
  });

  it('leaves off the contests to go once none is open or live', () => {
    expect(describeChampionshipStanding(buildRunningChampionship({ contestsToGo: 0 }), 'en-US')).toBe('Birdie Bandits leads by 15 points.');
  });

  it('says one contest, not "1 contests", is to go', () => {
    expect(describeChampionshipStanding(buildRunningChampionship({ contestsToGo: 1 }), 'en-US')).toBe('Birdie Bandits leads by 15 points with 1 contest to go.');
  });

  it('says a lead of exactly one point in the singular', () => {
    const championship = buildRunningChampionship({
      contestsToGo: 0,
      standings: [
        buildChampionshipStanding({ squadId: 'a', squadName: 'Aces', position: 1, points: 110, podiumPlace: 'FIRST', leadMargin: 10 }),
        buildChampionshipStanding({ squadId: 'b', squadName: 'Birdies', position: 2, points: 100, podiumPlace: 'SECOND' }),
      ],
    });
    expect(describeChampionshipStanding(championship, 'en-US')).toBe('Aces leads by 1 point.');
  });

  it('names every squad sharing the lead', () => {
    const championship = buildRunningChampionship({
      contestsToGo: 0,
      standings: [
        buildChampionshipStanding({ squadId: 'a', squadName: 'Aces', position: 1, points: 100, podiumPlace: 'FIRST' }),
        buildChampionshipStanding({ squadId: 'b', squadName: 'Birdies', position: 1, points: 100, podiumPlace: 'FIRST' }),
      ],
    });
    expect(describeChampionshipStanding(championship, 'en-US')).toBe('Aces and Birdies share the lead.');
  });

  it('names a leader with no margin to state, ahead only on a tie-break or with nobody behind, without one', () => {
    for (const leadMargin of [0, null]) {
      const championship = buildRunningChampionship({ contestsToGo: 0, standings: [buildChampionshipStanding({ squadName: 'Aces', position: 1, points: 100, podiumPlace: 'FIRST', leadMargin })] });
      expect(describeChampionshipStanding(championship, 'en-US')).toBe('Aces leads.');
    }
  });

  it('says nothing once the year is over with a winner, whom the winners banner names', () => {
    expect(describeChampionshipStanding(buildRunningChampionship({ isOver: true }), 'en-US')).toBeNull();
  });

  it('says a year that ended with nothing counted had no contest', () => {
    const championship = buildRunningChampionship({ isOver: true, standings: [buildChampionshipStanding()] });
    expect(describeChampionshipStanding(championship, 'en-US')).toBe('No contest counted in 2026.');
  });
});

describe('buildPodium', () => {
  it('puts each of the top three places on its step, leaving off squads still at 0', () => {
    const steps = buildPodium([
      { squadId: 'a', squadName: 'Aces', position: 1, points: 300 },
      { squadId: 'b', squadName: 'Birdies', position: 2, points: 200 },
      { squadId: 'c', squadName: 'Chips', position: 3, points: 0 },
    ]);
    expect(steps.map((step) => [step.place, step.squads.map((squad) => squad.squadName)])).toEqual([
      [1, ['Aces']],
      [2, ['Birdies']],
    ]);
  });
});

describe('parseContestResultFilter', () => {
  const standings = buildRunningChampionship().standings;

  it('reads a squad in the standings and a place from 1st to 10th from the link', () => {
    expect(parseContestResultFilter(new URLSearchParams('squad=team-1&place=10'), standings, 10)).toEqual({ squadId: 'team-1', squadName: 'Casey Crushers', place: 10 });
    expect(parseContestResultFilter(new URLSearchParams('squad=team-1'), standings, 10)).toEqual({ squadId: 'team-1', squadName: 'Casey Crushers', place: null });
  });

  it('drops a place outside the matrix or not a whole number, keeping the squad', () => {
    expect(parseContestResultFilter(new URLSearchParams('squad=team-1&place=11'), standings, 10)).toEqual({ squadId: 'team-1', squadName: 'Casey Crushers', place: null });
    expect(parseContestResultFilter(new URLSearchParams('squad=team-1&place=1.5'), standings, 10)).toEqual({ squadId: 'team-1', squadName: 'Casey Crushers', place: null });
  });

  it('ignores a squad not in the standings, and a place without a squad', () => {
    expect(parseContestResultFilter(new URLSearchParams('squad=team-9&place=1'), standings, 10)).toBeNull();
    expect(parseContestResultFilter(new URLSearchParams('place=1'), standings, 10)).toBeNull();
  });
});

describe('championshipContestsPath', () => {
  it('opens the year narrowed to a squad\'s finishes in one place, or to all it played', () => {
    const year = { leagueCode: 'BIGDAWGS', year: 2026 };
    expect(championshipContestsPath(year, { squadId: 'team-1', place: 2 })).toBe('/league/BIGDAWGS/championships/2026?squad=team-1&place=2');
    expect(championshipContestsPath(year, { squadId: 'team-1', place: null })).toBe('/league/BIGDAWGS/championships/2026?squad=team-1');
  });
});

describe('describeContestResultFilter', () => {
  it('heads the year\'s contests, a squad\'s, and one cell\'s', () => {
    expect(describeContestResultFilter(null, 2026)).toBe('Contests in 2026');
    expect(describeContestResultFilter({ squadName: 'Casey Crushers', place: null }, 2026)).toBe('Contests Casey Crushers played in 2026');
    expect(describeContestResultFilter({ squadName: 'Casey Crushers', place: 3 }, 2026)).toBe('Contests Casey Crushers finished 3rd in 2026');
  });
});

describe('describeContestResult', () => {
  it('names co-winners and the entries for a counted contest, with no badge', () => {
    const contest = buildContestResult({ winners: [
      { squadId: 'team-2', squadName: 'Birdie Bandits', squadIconKey: 'CAPTAIN_SMILE_SUNSET' },
      { squadId: 'team-1', squadName: 'Casey Crushers', squadIconKey: 'CAPTAIN_SMILE_FIELD' },
    ] });

    expect(describeContestResult(contest, 'en-US')).toEqual({ badge: null, note: 'Won by Birdie Bandits and Casey Crushers · 12 entries' });
  });

  it('marks a not-counted contest while still naming its winner, and says why one has no result', () => {
    expect(describeContestResult(buildContestResult({ count: 'NOT_COUNTED' }), 'en-US')).toEqual({ badge: 'NOT_COUNTED', note: 'Won by Birdie Bandits · 12 entries' });
    expect(describeContestResult(buildContestResult({ count: 'NO_RESULT', winners: [], rankedEntryCount: 0 }), 'en-US'))
      .toEqual({ badge: 'NO_RESULT', note: 'Every event was cancelled, so nobody placed' });
  });

  it('marks a squares contest as not in the Championship with its entry count alone, leaving its winners to its own page', () => {
    expect(describeContestResult(buildContestResult({ count: 'NOT_IN_CHAMPIONSHIP', contestType: 'SQUARES', winners: [] }), 'en-US'))
      .toEqual({ badge: 'NOT_IN_CHAMPIONSHIP', note: '12 entries' });
  });
});

describe('All years lines', () => {
  const bandits = { squadId: 'team-2', squadName: 'Birdie Bandits', squadIconKey: 'CAPTAIN_SMILE_SUNSET' as const };
  const crushers = { squadId: 'team-1', squadName: 'Casey Crushers', squadIconKey: 'CAPTAIN_SMILE_FIELD' as const };
  const cup = { cupId: 'cup-1', sportLeagueId: 'sl-1', name: '2025 NFL Cup', status: 'CROWNED' as const, contestsCounted: 2, winners: [bandits] };

  it('heads the running year "so far" and a year that is over by its number', () => {
    expect(historyYearTitle({ year: 2026, isOver: false })).toBe('2026 so far');
    expect(historyYearTitle({ year: 2025, isOver: true })).toBe('2025');
  });

  it('names the champion or co-champions of a year over, the leaders of the running one, and says when nothing counted', () => {
    expect(describeHistoryChampions({ year: 2025, isOver: true, champions: [bandits], cups: [] }, 'en-US')).toBe('Champion: Birdie Bandits');
    expect(describeHistoryChampions({ year: 2025, isOver: true, champions: [bandits, crushers], cups: [] }, 'en-US')).toBe('Champions: Birdie Bandits and Casey Crushers');
    expect(describeHistoryChampions({ year: 2026, isOver: false, champions: [bandits, crushers], cups: [] }, 'en-US')).toBe('Birdie Bandits and Casey Crushers lead');
    expect(describeHistoryChampions({ year: 2026, isOver: false, champions: [], cups: [] }, 'en-US')).toBe('No championship contest counted');
  });

  it('names a crowned cup\'s winner and an open cup\'s leader, or that nobody leads yet', () => {
    expect(describeHistoryCup(cup, 'en-US')).toBe('Won by Birdie Bandits');
    expect(describeHistoryCup({ ...cup, status: 'OPEN' }, 'en-US')).toBe('Birdie Bandits leads');
    expect(describeHistoryCup({ ...cup, status: 'OPEN', winners: [] }, 'en-US')).toBe('Nobody leads yet');
  });

  it('skips a year with no champion and no cup the API shows, and keeps every other year as the API sent it', () => {
    const years = historyYearsOnShow([
      { year: 2027, isOver: false, champions: [], cups: [] },
      { year: 2026, isOver: false, champions: [bandits], cups: [] },
      { year: 2025, isOver: true, champions: [], cups: [cup] },
    ]);
    expect(years.map((row) => [row.year, row.cups.map((shown) => shown.cupId)])).toEqual([[2026, []], [2025, ['cup-1']]]);
  });
});
