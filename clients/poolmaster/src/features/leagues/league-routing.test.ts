import { describe, expect, it } from 'vitest';
import { ContestStatus, LeagueStatus } from '@poolmaster/contract';
import type { LeagueDto } from '@/lib/api';
import {
  buildContestBreadcrumb,
  buildLeagueContestPath,
  buildLeagueContestEntryPath,
  buildLeagueContestEntryLinkPath,
  buildLeagueAdminContestsPath,
  buildLeagueTeamPastContestsPath,
  buildLeagueHistoryPath,
  buildLeagueTeamHomePath,
  getLeagueSelectorOptions,
} from './league-routing';
import { buildLeague } from './test/fixtures';

const leagues: LeagueDto[] = [
  buildLeague({
    id: 'league-active-member',
    leagueCode: 'ACTIVE1',
    name: 'Active Member League',
    memberCount: 12,
    activeContestCount: 2,
    createdAt: '2026-04-10T12:00:00.000Z',
  }),
  buildLeague({
    id: 'league-inactive-member',
    leagueCode: 'INACTIVE1',
    name: 'Inactive Member League',
    status: LeagueStatus.INACTIVE,
    memberCount: 10,
    activeContestCount: 0,
    createdAt: '2026-04-09T12:00:00.000Z',
  }),
  buildLeague({
    id: 'league-inactive-commissioner',
    leagueCode: 'COMMOFF1',
    name: 'Inactive Commissioner League',
    status: LeagueStatus.INACTIVE,
    memberCount: 8,
    activeContestCount: 0,
    createdAt: '2026-04-11T12:00:00.000Z',
  }),
  buildLeague({
    id: 'league-active-commissioner',
    leagueCode: 'COMMON1',
    name: 'Active Commissioner League',
    memberCount: 14,
    activeContestCount: 3,
    createdAt: '2026-04-12T12:00:00.000Z',
  }),
];

describe('pool-master-rop.23: league routing generated DTO fixtures', () => {
  it('shows inactive leagues in the selector only where the API names the viewer a commissioner, in the order the API lists them, never re-sorted by when each was created', () => {
    const commissionerLeagueIds = new Set(['league-inactive-commissioner', 'league-active-commissioner']);

    expect(
      getLeagueSelectorOptions(leagues, commissionerLeagueIds).map((league) => league.leagueCode),
    ).toEqual([
      'ACTIVE1',
      'COMMOFF1',
      'COMMON1',
    ]);
  });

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
