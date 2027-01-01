import type { Menu } from './menu';

/*
 * Commissioner tools' menu: what a league's commissioner sees on every tools page. Declared here
 * once; the app shell draws it, and no page passes items or renders navigation.
 *
 * A third level is declared only where a second level page has parts of its own, and never on a
 * member page without a UX review. This menu declares none.
 */
export const TOOLS_MENU: Menu = {
  name: 'page.menus.tools',
  entries: [
    {
      // Settings' own pages. Championships, Event emails and Plan are the pages Settings opens
      // today; the settings page group re-shapes them, and this group with them.
      id: 'settings',
      heading: 'page.menus.toolsSettings',
      testId: 'commissioner-tools-menu-settings',
      label: 'page.menus.toolsSettings',
      items: [
        { page: 'leagueSettings', testId: 'commissioner-tools-settings-general' },
        { page: 'championshipSettings', testId: 'commissioner-tools-settings-championships' },
        { page: 'eventEmails', testId: 'commissioner-tools-settings-event-emails' },
        { page: 'leaguePlan', testId: 'commissioner-tools-settings-plan', alsoLitBy: ['leaguePlanEditLink'] },
      ],
    },
    { page: 'manageTeams', testId: 'commissioner-tools-menu-teams' },
    { page: 'invites', testId: 'commissioner-tools-menu-invites' },
    // Create contest and Contest types open from the Contests page, so Contests stays lit on them.
    { page: 'manageContests', testId: 'commissioner-tools-menu-contests', alsoLitBy: ['createContest', 'setUpContest', 'contestTypes'] },
  ],
  records: [
    { pages: ['manageTeam', 'manageTeamEdit'], lights: 'manageTeams', wayBack: () => ({ page: 'manageTeams' }) },
    { pages: ['manageContest', 'editContest'], lights: 'manageContests', wayBack: () => ({ page: 'manageContests' }) },
  ],
  // The way out of Commissioner tools: back to the league.
  exit: { opens: 'leagueHome', name: 'page.menus.league', testId: 'commissioner-tools-back' },
};
