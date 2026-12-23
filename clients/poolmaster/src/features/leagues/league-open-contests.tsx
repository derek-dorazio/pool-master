import { displayString } from '@poolmaster/contract/display-strings';
import type { LeagueOpenContestsDto } from '@/lib/api';
import { DateDisplay } from '@/features/shared/ui';

/** "N open · closes …" for a league, as the leagues list answers it (#3169); nothing when nothing is open. */
export function LeagueOpenContests({ open }: { open: LeagueOpenContestsDto | undefined }) {
  if (open === undefined) return null;
  return (
    <span data-testid="league-open-contests">
      {displayString('page.leagues.leaguesOpenContestCount', { count: open.openCount })}
      {open.closesAt ? <> · {displayString('page.leagues.leaguesOpenContestsClose')} <DateDisplay timeStyle={null} tone="inherit" value={open.closesAt} /></> : null}
    </span>
  );
}
