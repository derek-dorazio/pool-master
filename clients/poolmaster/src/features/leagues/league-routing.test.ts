import { describe, expect, it } from 'vitest';
import {
  buildLeagueContestPath,
  buildLeagueContestEntryPath,
  buildLeagueContestEntryLinkPath,
  buildLeagueAdminContestsPath,
  buildLeagueTeamPastContestsPath,
  buildLeagueHistoryPath,
  buildLeagueTeamHomePath,
} from './league-routing';


describe('pool-master-rop.23: league routing generated DTO fixtures', () => {

  it('pool-master-rop.23: builds canonical league-scoped paths for the reorganized IA', () => {
    expect(buildLeagueTeamHomePath('BIGDOGS', 'team-1')).toBe(
      '/league/BIGDOGS/teams/team-1',
    );
    expect(buildLeagueHistoryPath('BIGDOGS')).toBe('/league/BIGDOGS/history');
    expect(buildLeagueAdminContestsPath('BIGDOGS')).toBe(
      '/league/BIGDOGS/admin/contests',
    );
    expect(buildLeagueContestPath('BIGDOGS', 'contest-9')).toBe(
      '/league/BIGDOGS/contests/contest-9',
    );
    expect(buildLeagueContestEntryPath('BIGDOGS', 'contest-9', 'entry-2')).toBe(
      '/league/BIGDOGS/contests/contest-9/entries/entry-2',
    );
  });
});

describe('buildLeagueContestPath', () => {
  it('gives a contest one address whatever its status, with no separate leaderboard address', () => {
    expect(buildLeagueContestPath('BIGDAWGS', 'c1')).toBe('/league/BIGDAWGS/contests/c1');
  });
});

describe('buildLeagueContestEntryLinkPath', () => {
  it('opens one entry on its contest\'s page with ?entry=, the id encoded', () => {
    expect(buildLeagueContestEntryLinkPath('BIGDAWGS', 'c1', 'entry 7')).toBe('/league/BIGDAWGS/contests/c1?entry=entry%207');
  });
});

describe('buildLeagueTeamPastContestsPath', () => {
  it('opens My team\'s full Past contests list, with no year or focus unless given', () => {
    expect(buildLeagueTeamPastContestsPath('BIGDAWGS')).toBe('/league/BIGDAWGS/team?past=all');
  });
});
