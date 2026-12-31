import type { Params } from 'react-router';
import { EVENT_PAGE_TABS } from '@/features/root-admin/event-page-context';
import { LEAGUE_PAGE_TABS } from '@/features/root-admin/league-page-context';
import {
  ACTIVITY_PATH,
  buildSportEventPath,
  buildSportLeaguePath,
  CHAMPIONSHIP_YEARS_PATH,
  CUSTOMER_LEAGUES_PATH,
  CUSTOMER_USERS_PATH,
  CUSTOMERS_PATH,
  FINDINGS_COUNT_HINT,
  FINDINGS_PATH,
  NOTIFICATIONS_PATH,
  PLANS_PATH,
  PRICING_PATH,
  PROFILES_PATH,
  PROVIDERS_PATH,
  SPORTS_PATH,
  STARTING_SOON_PATH,
} from '@/features/root-admin/manage-navigation';
import { getEventOptions } from '@/lib/api';
import { recordWithRead, routeParam, type MapItem, type NavigationMap } from './navigation-map';

/*
 * Manage's navigation: what a root admin sees on every Manage page. Declared here once; the app
 * shell draws it, and no page passes items or renders navigation.
 *
 * A third level is declared only where a second level page has parts of its own, and never on a
 * member page without a UX review. This map declares none.
 */

/** What Manage's navigation reads from the API. */
export type ManageFacts = {
  /** The API's count of findings that need an action (`countProviderSyncFindings`); null until read. */
  findingsCount: number | null;
};

const MANAGE = '/manage';
const SPORT = `${SPORTS_PATH}/:sport`;
const LEAGUE_PAGE = `${SPORT}/leagues/:leagueId`;
const EVENT_PAGE = `${SPORT}/events/:eventId`;
const sportOf = (params: Params) => routeParam(params, 'sport');

const findingsCount = (facts: ManageFacts) => (facts.findingsCount === null ? undefined : { value: facts.findingsCount, hint: FINDINGS_COUNT_HINT });

/** The bar item whose count the shell reads again when one of its pages opens. */
export const MANAGE_FINDINGS_ITEM = 'findings';

/** A page at one fixed address: a view that is its whole path. */
function page(id: string, testId: string, label: string, path: string, under: MapItem<ManageFacts>['under'] = [{ path }]): MapItem<ManageFacts> {
  return { id, testId, label: () => label, to: () => path, under };
}

export const MANAGE_MAP: NavigationMap<ManageFacts> = {
  root: MANAGE,
  label: () => 'Manage',
  items: [
    {
      ...page(MANAGE_FINDINGS_ITEM, 'root-admin-manage-menu-findings', 'Findings', FINDINGS_PATH),
      count: findingsCount,
      second: {
        label: 'Findings views',
        items: [
          // The same count as the bar's Findings: what Open lists.
          { ...page('open', 'root-admin-findings-tab-open', 'Open', FINDINGS_PATH, [{ path: FINDINGS_PATH, end: true }]), count: findingsCount },
          page('startingSoon', 'root-admin-findings-tab-starting-soon', 'Starting soon', STARTING_SOON_PATH),
        ],
      },
    },
    {
      ...page('sports', 'root-admin-manage-menu-sports', 'Sports', SPORTS_PATH),
      second: {
        label: 'Sports views',
        items: [
          page('leagues', 'root-admin-sports-tab-leagues', 'Sport leagues', SPORTS_PATH, [{ path: SPORTS_PATH, end: true }]),
          page('profiles', 'root-admin-sports-tab-profiles', 'Profiles', PROFILES_PATH),
          page('championshipYears', 'root-admin-sports-tab-championship-years', 'Championship years', CHAMPIONSHIP_YEARS_PATH),
        ],
      },
    },
    {
      ...page('customers', 'root-admin-manage-menu-customers', 'Customers', CUSTOMER_LEAGUES_PATH, [{ path: CUSTOMERS_PATH }]),
      second: {
        label: 'Customers views',
        items: [
          page('leagues', 'root-admin-customers-tab-leagues', 'Leagues', CUSTOMER_LEAGUES_PATH),
          page('users', 'root-admin-customers-tab-users', 'Users', CUSTOMER_USERS_PATH),
        ],
      },
    },
    {
      // Settings opens on its first page; each of its five keeps its own address.
      ...page('settings', 'root-admin-manage-menu-settings', 'Settings', PROVIDERS_PATH, [
        { path: PROVIDERS_PATH }, { path: NOTIFICATIONS_PATH }, { path: PLANS_PATH }, { path: PRICING_PATH }, { path: ACTIVITY_PATH },
      ]),
      second: {
        label: 'Settings views',
        items: [
          page('providers', 'root-admin-manage-menu-providers', 'Providers', PROVIDERS_PATH),
          page('notifications', 'root-admin-manage-menu-notifications', 'Notifications', NOTIFICATIONS_PATH),
          page('plans', 'root-admin-manage-menu-plans', 'Plans', PLANS_PATH),
          page('pricing', 'root-admin-manage-menu-pricing', 'Pricing', PRICING_PATH),
          page('activity', 'root-admin-manage-menu-activity', 'Activity', ACTIVITY_PATH),
        ],
      },
    },
  ],
  records: [
    {
      under: MANAGE_FINDINGS_ITEM,
      // Mapping a finding's participant opens from the finding's row on Open.
      page: { path: `${FINDINGS_PATH}/:findingId/map-participant` },
      label: 'Findings',
      wayBack: () => ({ label: 'Findings', to: FINDINGS_PATH }),
      views: [],
    },
    {
      // Load a document opens from a provider's or a sync's row, so it goes back to Providers.
      under: 'settings',
      page: { path: `${PROVIDERS_PATH}/load-document` },
      label: 'Providers',
      wayBack: () => ({ label: 'Providers', to: PROVIDERS_PATH }),
      views: [],
    },
    {
      under: 'sports',
      page: { path: LEAGUE_PAGE },
      label: 'League views',
      wayBack: () => ({ label: 'Sports', to: SPORTS_PATH }),
      views: LEAGUE_PAGE_TABS.map((tab) => ({
        id: tab.segment,
        testId: `root-admin-league-tab-${tab.segment}`,
        label: () => tab.label,
        to: (params) => `${buildSportLeaguePath(sportOf(params), routeParam(params, 'leagueId'))}/${tab.segment}`,
        under: [{ path: `${LEAGUE_PAGE}/${tab.segment}` }],
      })),
    },
    recordWithRead({
      under: 'sports',
      page: { path: EVENT_PAGE },
      label: 'Event views',
      // An event's list is its sport league's Events view, and the address does not name the league, so the way back reads the event, which names its league.
      read: (params) => getEventOptions({ path: { eventId: routeParam(params, 'eventId') } }),
      wayBack: (params, _facts, read) => {
        if (read.answer !== undefined) return { label: `${read.answer.event.sportLeagueName} events`, to: `${buildSportLeaguePath(sportOf(params), read.answer.event.sportLeagueId)}/events` };
        // An event that cannot be read still has a way out: Sports, where every league is listed.
        return read.failed ? { label: 'Sports', to: SPORTS_PATH } : null;
      },
      views: EVENT_PAGE_TABS.map((tab) => ({
        id: tab.segment,
        testId: `root-admin-event-tab-${tab.segment}`,
        label: () => tab.label,
        to: (params) => `${buildSportEventPath(sportOf(params), routeParam(params, 'eventId'))}/${tab.segment}`,
        under: [{ path: `${EVENT_PAGE}/${tab.segment}` }],
      })),
    }),
  ],
};
