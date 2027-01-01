import { displayString } from '@poolmaster/contract/display-strings';
import type { LeagueStatus } from '@poolmaster/contract';
import type { LinkProps } from 'react-router';
import type { LeagueDto } from '@/lib/api';
import { actionOf, type LeagueChooserProps } from '@/features/shared/ui';
import { pathTo } from './navigation/pages';

type LeagueChooserFacts = {
  /** The league the address names. */
  activeLeagueCode: string | null;
  /** Which of the leagues the viewer commissions (#202): it travels beside the list, not on each league. */
  commissionerLeagueIds: ReadonlySet<string>;
  /** Every league the viewer can open, offered or not: the one the address names is found here. */
  leagues: readonly LeagueDto[];
  /** The leagues the chooser lists, as the API offers them and in its order (#3169). */
  offeredLeagues: readonly LeagueDto[];
  /** Where the join-by-code form (#3436) and the create form open: the address on screen with the form's param. */
  joinLeague: LinkProps['to'];
  createLeague: LinkProps['to'];
};

/** What a row says under a league's name for its status: nothing for an active one. Read when a chooser is built, so the words are the language's of that moment. */
function quietNoteOf(status: LeagueStatus): string | null {
  const notes: Record<LeagueStatus, string | null> = {
    ACTIVE: null,
    INACTIVE: displayString('page.appShell.leagueSelectorNotCurrentlyActive'),
  };
  return notes[status];
}

/** The app bar's league chooser as data: each league a link to its home, then the two ways into another league. */
export function leagueChooserOf({ activeLeagueCode, commissionerLeagueIds, leagues, offeredLeagues, joinLeague, createLeague }: LeagueChooserFacts): LeagueChooserProps {
  const current = leagues.find((league) => league.leagueCode === activeLeagueCode);
  return {
    current: current ? { name: current.name, iconKey: current.iconKey } : null,
    rows: offeredLeagues.map((league) => ({
      id: league.leagueCode,
      name: league.name,
      to: pathTo('leagueHome', { leagueCode: league.leagueCode }),
      isCurrent: league.leagueCode === activeLeagueCode,
      isCommissioner: commissionerLeagueIds.has(league.id),
      quietNote: quietNoteOf(league.status),
      iconKey: league.iconKey,
    })),
    join: actionOf.goes({ label: displayString('page.appShell.leagueSelectorJoinLeague'), to: joinLeague }),
    create: actionOf.goes({ label: displayString('page.appShell.leagueSelectorCreateLeague'), to: createLeague }),
    testId: 'league-selector',
  };
}
