import { displayString } from '@poolmaster/contract/display-strings';
import type { Params } from 'react-router';
import {
  buildLeagueAdminChampionshipsEditPath,
  buildLeagueAdminContestsPath,
  buildLeagueAdminEventEmailsEditPath,
  buildLeagueAdminInvitesPath,
  buildLeagueAdminPath,
  buildLeagueAdminPlanPath,
  buildLeagueAdminTeamsPath,
  buildLeaguePath,
} from '@/features/leagues/league-routing';
import type { NavigationWayBack } from '@/features/shared/ui';
import { routeParam, type MapItem, type NavigationMap } from './navigation-map';

/*
 * Commissioner tools' navigation: what a league's commissioner sees on every tools page. Declared
 * here once; the app shell draws it, and no page passes items or renders navigation.
 *
 * A third level is declared only where a second level page has parts of its own, and never on a
 * member page without a UX review. This map declares none.
 */

/** What the tools' navigation reads from the API: the league context's viewer. */
export type ToolsFacts = {
  /** The league context's `managesLeague`, the server's rule for who may open Commissioner tools. */
  managesLeague: boolean;
};

const TOOLS = '/league/:leagueCode/admin';
const code = (params: Params) => routeParam(params, 'leagueCode');

// Settings' own pages. Championships, Event emails and Plan are the pages Settings opens today, at
// today's addresses; the settings page group re-shapes them, and this row with them.
const SETTINGS_VIEWS: readonly MapItem<ToolsFacts>[] = [
  {
    id: 'general',
    testId: 'commissioner-tools-settings-general',
    label: () => displayString('page.leagues.settingsGeneral'),
    to: (params) => buildLeagueAdminPath(code(params)),
    under: [{ path: TOOLS, end: true }],
  },
  {
    id: 'championships',
    testId: 'commissioner-tools-settings-championships',
    label: () => displayString('page.leagues.settingsChampionships'),
    to: (params) => buildLeagueAdminChampionshipsEditPath(code(params)),
    under: [{ path: `${TOOLS}/championships` }],
  },
  {
    id: 'eventEmails',
    testId: 'commissioner-tools-settings-event-emails',
    label: () => displayString('page.leagues.editEventEventEmails'),
    to: (params) => buildLeagueAdminEventEmailsEditPath(code(params)),
    under: [{ path: `${TOOLS}/event-emails` }],
  },
  {
    id: 'plan',
    testId: 'commissioner-tools-settings-plan',
    label: () => displayString('page.leagues.settingsPlan'),
    to: (params) => buildLeagueAdminPlanPath(code(params)),
    under: [{ path: `${TOOLS}/plan` }],
  },
];

export const TOOLS_MAP: NavigationMap<ToolsFacts> = {
  root: TOOLS,
  label: () => displayString('page.leagues.commissionerToolsCommissionerTools'),
  items: [
    {
      id: 'settings',
      testId: 'commissioner-tools-menu-settings',
      label: () => displayString('page.leagues.toolsSettings'),
      to: (params) => buildLeagueAdminPath(code(params)),
      under: [{ path: TOOLS, end: true }, { path: `${TOOLS}/championships` }, { path: `${TOOLS}/event-emails` }, { path: `${TOOLS}/plan` }],
      second: { label: displayString('page.leagues.toolsSettings'), items: SETTINGS_VIEWS },
    },
    {
      id: 'members',
      testId: 'commissioner-tools-menu-teams',
      label: () => displayString('page.leagues.toolsMembers'),
      to: (params) => buildLeagueAdminTeamsPath(code(params)),
      under: [{ path: `${TOOLS}/teams` }],
    },
    {
      id: 'invites',
      testId: 'commissioner-tools-menu-invites',
      label: () => displayString('page.leagues.toolsInvites'),
      to: (params) => buildLeagueAdminInvitesPath(code(params)),
      under: [{ path: `${TOOLS}/invites` }],
    },
    {
      id: 'contests',
      testId: 'commissioner-tools-menu-contests',
      label: () => displayString('page.leagues.toolsContests'),
      to: (params) => buildLeagueAdminContestsPath(code(params)),
      // Create contest and Contest types open from the Contests page, so Contests stays lit on them.
      under: [{ path: `${TOOLS}/contests` }, { path: `${TOOLS}/contests/new` }, { path: `${TOOLS}/contest-types` }],
    },
  ],
  records: [
    {
      under: 'members',
      page: { path: `${TOOLS}/teams/:teamId` },
      label: displayString('page.leagues.toolsMembers'),
      wayBack: (params) => ({ label: displayString('page.leagues.toolsMembers'), to: buildLeagueAdminTeamsPath(code(params)) }),
      views: [],
    },
    {
      under: 'contests',
      page: { path: `${TOOLS}/contests/:contestId` },
      label: displayString('page.leagues.toolsContests'),
      wayBack: (params) => ({ label: displayString('page.leagues.toolsContests'), to: buildLeagueAdminContestsPath(code(params)) }),
      views: [],
    },
  ],
};

/** The way out of Commissioner tools, first in its bar: back to the league. */
export function toolsExit(leagueCode: string): NavigationWayBack {
  return { label: displayString('page.leagues.menuBarLeague'), testId: 'commissioner-tools-back', to: buildLeaguePath(leagueCode) };
}
