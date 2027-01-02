import { displayString } from '@poolmaster/contract/display-strings';
import { getEventOptions } from '@/lib/api';
import { recordWithRead, routeParam, type Menu } from './menu';

/*
 * Manage's menu: what a root admin sees on every Manage page. Declared here once; the app shell
 * draws it, and no page passes items or renders navigation.
 *
 * A third level is declared only where a second level page has parts of its own, and never on a
 * member page without a UX review. This menu declares none.
 */

/** The group whose count the shell reads again when one of its pages opens. */
export const MANAGE_FINDINGS_GROUP = 'findings';

export const MANAGE_MENU: Menu = {
  name: 'page.menus.manage',
  entries: [
    {
      id: MANAGE_FINDINGS_GROUP,
      heading: 'page.menus.manageFindings',
      testId: 'root-admin-manage-menu-findings',
      count: 'findingsNeedingAction',
      label: 'page.menus.manageFindingsViews',
      items: [
        // The same count as the bar's Findings: what Open lists.
        { page: 'manageFindings', testId: 'root-admin-findings-tab-open', count: 'findingsNeedingAction' },
        { page: 'manageStartingSoon', testId: 'root-admin-findings-tab-starting-soon' },
      ],
    },
    {
      id: 'sports',
      heading: 'page.menus.manageSports',
      testId: 'root-admin-manage-menu-sports',
      label: 'page.menus.manageSportsViews',
      items: [
        // A participant's old link is on its way to a league's page, under Sports.
        { page: 'manageSports', testId: 'root-admin-sports-tab-leagues', alsoLitBy: ['manageParticipantLink'] },
        { page: 'manageProfiles', testId: 'root-admin-sports-tab-profiles' },
        { page: 'manageChampionshipYears', testId: 'root-admin-sports-tab-championship-years' },
      ],
    },
    {
      id: 'customers',
      heading: 'page.menus.manageCustomers',
      testId: 'root-admin-manage-menu-customers',
      label: 'page.menus.manageCustomersViews',
      items: [
        { page: 'manageCustomerLeagues', testId: 'root-admin-customers-tab-leagues' },
        { page: 'manageCustomerUsers', testId: 'root-admin-customers-tab-users' },
      ],
    },
    {
      // Settings opens on its first page; each of its five keeps its own address.
      id: 'settings',
      heading: 'page.menus.manageSettings',
      testId: 'root-admin-manage-menu-settings',
      label: 'page.menus.manageSettingsViews',
      items: [
        { page: 'manageProviders', testId: 'root-admin-manage-menu-providers' },
        { page: 'manageNotifications', testId: 'root-admin-manage-menu-notifications', alsoLitBy: ['manageEmailSettings'] },
        { page: 'managePlans', testId: 'root-admin-manage-menu-plans' },
        { page: 'managePricing', testId: 'root-admin-manage-menu-pricing' },
        { page: 'manageActivity', testId: 'root-admin-manage-menu-activity' },
      ],
    },
  ],
  records: [
    // Mapping a finding's participant opens from the finding's row on Open.
    { pages: ['manageMapFindingParticipant'], lights: MANAGE_FINDINGS_GROUP, wayBack: () => ({ page: 'manageFindings' }) },
    // Load a document opens from a provider's or a sync's row, so it goes back to Providers.
    { pages: ['manageLoadDocument'], lights: 'settings', wayBack: () => ({ page: 'manageProviders' }) },
    {
      pages: ['manageLeagueEvents', 'manageLeagueParticipants', 'manageLeagueSeason', 'manageLeagueDefinitions', 'manageLeagueContestTemplates', 'manageLeagueActivity'],
      lights: 'sports',
      label: 'page.menus.manageLeagueViews',
      wayBack: () => ({ page: 'manageSports' }),
      views: [
        { page: 'manageLeagueEvents', testId: 'root-admin-league-tab-events' },
        { page: 'manageLeagueParticipants', testId: 'root-admin-league-tab-participants' },
        { page: 'manageLeagueSeason', testId: 'root-admin-league-tab-season' },
        { page: 'manageLeagueDefinitions', testId: 'root-admin-league-tab-definitions' },
        { page: 'manageLeagueContestTemplates', testId: 'root-admin-league-tab-contest-templates' },
        { page: 'manageLeagueActivity', testId: 'root-admin-league-tab-activity' },
      ],
    },
    recordWithRead({
      pages: ['manageEventField', 'manageEventSlots', 'manageEventRounds', 'manageEventContests', 'manageEventActivity', 'manageEventSettings'],
      lights: 'sports',
      label: 'page.menus.manageEventViews',
      // An event's list is its sport league's Events view, and the address does not name the
      // league, so the way back reads the event, which names its league.
      read: (params) => getEventOptions({ path: { eventId: routeParam(params, 'eventId') } }),
      wayBack: (_params, read) => {
        if (read.answer === undefined) {
          // An event that cannot be read still has a way out: Sports, where every league is listed.
          return read.failed ? { page: 'manageSports' } : null;
        }
        const { event } = read.answer;
        return { page: 'manageLeagueEvents', params: { leagueId: event.sportLeagueId }, name: displayString('page.appShell.navigationEventsOf', { league: event.sportLeagueName }) };
      },
      name: (answer) => answer.event.name,
      views: [
        { page: 'manageEventField', testId: 'root-admin-event-tab-field' },
        { page: 'manageEventSlots', testId: 'root-admin-event-tab-slots' },
        { page: 'manageEventRounds', testId: 'root-admin-event-tab-rounds' },
        { page: 'manageEventContests', testId: 'root-admin-event-tab-contests' },
        { page: 'manageEventActivity', testId: 'root-admin-event-tab-activity' },
        { page: 'manageEventSettings', testId: 'root-admin-event-tab-settings' },
      ],
    }),
  ],
};
