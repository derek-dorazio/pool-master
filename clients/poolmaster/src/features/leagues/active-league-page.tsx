import type { ReactNode } from 'react';
import { LeagueStatus } from '@poolmaster/contract';
import { Navigate, useParams } from 'react-router';
import type { LeagueDto } from '@/lib/api';
import { buildLeagueAdminPath } from './league-routing';
import { useLeagueContext } from './use-league-context';

/**
 * A commissioner's edit page over the address's league, drawn only while the league is active: an
 * inactive one is read-only, and its settings page, where this sends the viewer, says so. Nothing
 * while there is no league: the guard above the page has already loaded it.
 */
export function ActiveLeaguePage({ children }: { children: (league: LeagueDto) => ReactNode }) {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { league } = useLeagueContext(leagueCode);
  if (!league) {
    return null;
  }
  if (league.status !== LeagueStatus.ACTIVE) {
    return <Navigate replace to={buildLeagueAdminPath(league.leagueCode)} />;
  }
  return children(league);
}
