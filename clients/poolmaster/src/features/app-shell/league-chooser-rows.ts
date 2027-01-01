import { displayString } from '@poolmaster/contract/display-strings';
import { LeagueStatus } from '@poolmaster/contract';
import type { LinkProps } from 'react-router';
import type { LeagueDto } from '@/lib/api';
import { actionOf, type LeagueChooserProps } from '@/features/shared/ui';
import { pathTo } from './navigation/pages';

type LeagueChooserFacts = {
  /** The league the address names. */
  activeLeagueCode: string | null;
  /** Which of the leagues the viewer commissions (#202): it travels beside the list, not on each league. */
  commissionerLeagueIds: ReadonlySet<string>;
  /** The leagues the chooser lists, as the API offers them and in its order (#3169). */
  offeredLeagues: readonly LeagueDto[];
  /** Where the join-by-code form (#3436) and the create form open: the address on screen with the form's param. */
  joinLeague: LinkProps['to'];
  createLeague: LinkProps['to'];
};

/** The app bar's league chooser as data: each league a link to its home, then the two ways into another league. */
export function leagueChooserOf({ activeLeagueCode, commissionerLeagueIds, offeredLeagues, joinLeague, createLeague }: LeagueChooserFacts): LeagueChooserProps {
  return {
    rows: offeredLeagues.map((league) => ({
      id: league.leagueCode,
      name: league.name,
      to: pathTo('leagueHome', { leagueCode: league.leagueCode }),
      isCurrent: league.leagueCode === activeLeagueCode,
      isCommissioner: commissionerLeagueIds.has(league.id),
      isActive: league.status === LeagueStatus.ACTIVE,
      iconKey: league.iconKey,
    })),
    join: actionOf.goes({ label: displayString('page.appShell.leagueSelectorJoinLeague'), to: joinLeague }),
    create: actionOf.goes({ label: displayString('page.appShell.leagueSelectorCreateLeague'), to: createLeague }),
    testId: 'league-selector',
  };
}
