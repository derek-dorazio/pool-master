import { describe, expect, it } from 'vitest';
import { ContestStatus } from '@poolmaster/contract';
import {
  buildContestBreadcrumb,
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

describe('buildContestBreadcrumb', () => {
  it('leads back to League Home, focused on a contest that is not final', () => {
    for (const status of [ContestStatus.DRAFT, ContestStatus.OPEN, ContestStatus.ACTIVE]) {
      expect(buildContestBreadcrumb('BIGDAWGS', { championshipYear: 2026, id: 'c1', status })).toEqual({ href: '/league/BIGDAWGS?focus=c1', label: 'Home' });
    }
  });

  it('leads back to My team\'s Past contests at a final contest\'s championship year, focused on it, however late it went final', () => {
    // An NFL 2025 contest settled with the Super Bowl in February 2026 is still in 2025.
    expect(buildContestBreadcrumb('BIGDAWGS', { championshipYear: 2025, id: 'c1', status: ContestStatus.COMPLETED }))
      .toEqual({ href: '/league/BIGDAWGS/team?past=all&pastYear=2025&focus=c1', label: 'My team' });
  });
});

describe('buildLeagueTeamPastContestsPath', () => {
  it('opens My team\'s full Past contests list, with no year or focus unless given', () => {
    expect(buildLeagueTeamPastContestsPath('BIGDAWGS')).toBe('/league/BIGDAWGS/team?past=all');
  });
});
