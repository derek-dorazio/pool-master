import { displayString } from '@poolmaster/shared/display-strings';
import { Settings } from 'lucide-react';
import { useLocation } from 'react-router';
import { LeagueMenu, LinkButton } from '@/features/shared/ui';
import { buildLeagueMenuItems } from './league-menu-items';
import { buildLeagueAdminPath } from './league-routing';
import { useLeagueContext } from './use-league-context';

/**
 * The league menu under the app bar. Commissioners, and root admins looking at the league,
 * also get the Commissioner tools button; members never see it.
 */
export function LeagueMenuBar({ leagueCode }: { leagueCode: string }) {
  const { pathname } = useLocation();
  // The league context every league page reads: one cache entry, so this adds no request.
  const { viewer } = useLeagueContext(leagueCode);
  // The context says whether the viewer has a squad (#1165), so the menu reads no team list.
  const hasSquad = Boolean(viewer.mySquadId);
  const canOpenCommissionerTools = viewer.isCommissioner || viewer.isRootAdmin;

  return (
    <LeagueMenu
      action={canOpenCommissionerTools ? (
        <LinkButton
          aria-label={displayString('page.leagues.commissionerToolsCommissionerTools')}
          className="max-sm:h-10 max-sm:w-10 max-sm:px-0"
          data-testid="league-menu-commissioner-tools"
          size="sm"
          to={buildLeagueAdminPath(leagueCode)}
          variant="subtle"
        >
          <Settings aria-hidden size={16} />
          {/* A phone shows the gear alone, so the league's own links keep the menu's width. */}
          <span className="hidden sm:inline">{displayString('page.leagues.commissionerToolsCommissionerTools')}</span>
        </LinkButton>
      ) : null}
      aria-label={displayString('page.leagues.menuBarLeague')}
      items={buildLeagueMenuItems(leagueCode, pathname, hasSquad)}
    />
  );
}
