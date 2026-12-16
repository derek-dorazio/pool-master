import { enumLabel } from '@poolmaster/contract/display-strings';
import { ProviderDocumentDownload, type Sport, sportVocabulary } from '@poolmaster/contract';
import type { SportLeagueSyncDto } from '@/lib/api';
import type { PageLinkTab } from '@/features/shared/ui';
import { upperFirst } from '@/lib/upper-first';
import { isAtOrUnder } from '@/lib/route-paths';

type ManageSectionDefinition = {
  /** The tab's selector suffix. */
  key: string;
  title: string;
  to: string;
  /**
   * Every path the tab stays lit under (#1848). Where two tabs' paths nest, the longest match
   * wins.
   */
  paths: readonly string[];
};

/**
 * Every sport's Manage pages sit under one path (the #599 racing plan Q9.6): its events,
 * their field, tiers and results, its participants and its sport leagues. One copy of each
 * page serves every sport; the page reads the sport's words from its definition. A sport is
 * addressed by its stored URL segment (SportDto.urlSegment), which every DTO that links to one
 * carries.
 */
export const SPORTS_PATH = '/manage/sports';

export function buildSportPath(sportUrlSegment: string) {
  return `${SPORTS_PATH}/${sportUrlSegment}`;
}

function buildSportEventListPath(sportUrlSegment: string) {
  return `${buildSportPath(sportUrlSegment)}/events`;
}

export function buildSportEventPath(sportUrlSegment: string, eventId: string) {
  return `${buildSportEventListPath(sportUrlSegment)}/${eventId}`;
}

/** The event page's Slots tab (#2004), where a root admin sets a slot's status (#2013). */
export function buildSportEventSlotsPath(sportUrlSegment: string, eventId: string) {
  return `${buildSportEventPath(sportUrlSegment, eventId)}/slots`;
}

/** The New test event page (#2004), opening on this sport league. */
export function buildTestEventCreatePath(sportUrlSegment: string, sportLeagueId: string) {
  return `${buildSportEventListPath(sportUrlSegment)}/new?${new URLSearchParams({ sportLeagueId }).toString()}`;
}

/** A sport league's page; the sport's leagues are listed together on the Sports page (#1848). */
export function buildSportLeaguePath(sportUrlSegment: string, sportLeagueId: string) {
  return `${buildSportPath(sportUrlSegment)}/leagues/${sportLeagueId}`;
}

/** The platform's tier and pricing profiles (#1849), the Sports page's second tab. */
export const PROFILES_PATH = `${SPORTS_PATH}/profiles`;

/** The global championship years (#2666), the Sports page's third tab. */
export const CHAMPIONSHIP_YEARS_PATH = `${SPORTS_PATH}/championship-years`;

/**
 * Findings (#3308), the root admin's start page and a top menu item: what needs them, on its Open
 * tab, and what starts soon, on its Starting soon tab.
 */
export const FINDINGS_PATH = '/manage/findings';

/** Every synced slot and Game starting soon, or holding an open start finding (#3067), Findings' Starting soon tab (#3308). */
export const STARTING_SOON_PATH = `${FINDINGS_PATH}/starting-soon`;

/** Every system email and the email settings (#1872). */
export const NOTIFICATIONS_PATH = '/manage/notifications';

/** The providers and the one sync schedule every sport league follows (#1873). */
export const PROVIDERS_PATH = '/manage/providers';

/** Every background job (#1887), the same Activity grid a league's and an event's tabs show. */
export const ACTIVITY_PATH = '/manage/activity';

/** Customers (#1883): every league and every user on the platform, a tab each. */
export const CUSTOMERS_PATH = '/manage/customers';
export const CUSTOMER_LEAGUES_PATH = `${CUSTOMERS_PATH}/leagues`;
export const CUSTOMER_USERS_PATH = `${CUSTOMERS_PATH}/users`;

/** The search parameters that open one league's or one user's dialog on its tab. */
export const CUSTOMER_LEAGUE_PARAM = 'league';
export const CUSTOMER_USER_PARAM = 'user';

/** What each plan costs and what expanding a contest costs on it (#1886). */
export const PRICING_PATH = '/manage/pricing';

/**
 * Manage's top menu, in order (#1848, #3308): Sports · Findings · Activity · Notifications ·
 * Providers · Customers · Plans · Pricing. Load a document sits under Providers.
 */
const MANAGE_SECTION_DEFINITIONS: ManageSectionDefinition[] = [
  { key: 'sports', title: 'Sports', to: SPORTS_PATH, paths: [SPORTS_PATH, '/manage/events', '/manage/content-configuration'] },
  { key: 'findings', title: 'Findings', to: FINDINGS_PATH, paths: [FINDINGS_PATH] },
  { key: 'activity', title: 'Activity', to: ACTIVITY_PATH, paths: [ACTIVITY_PATH] },
  { key: 'notifications', title: 'Notifications', to: NOTIFICATIONS_PATH, paths: [NOTIFICATIONS_PATH] },
  { key: 'providers', title: 'Providers', to: PROVIDERS_PATH, paths: [PROVIDERS_PATH] },
  { key: 'customers', title: 'Customers', to: CUSTOMER_LEAGUES_PATH, paths: [CUSTOMERS_PATH] },
  { key: 'plans', title: 'Plans', to: '/manage/plans', paths: ['/manage/plans'] },
  { key: 'pricing', title: 'Pricing', to: PRICING_PATH, paths: [PRICING_PATH] },
];

/** Where `/manage` itself lands (#3308): Findings, what needs the root admin now. */
export const MANAGE_LANDING_PATH = FINDINGS_PATH;

/** One user, opened in their dialog on Customers › Users (#1883). */
export function buildManageUserPath(userId: string) {
  return `${CUSTOMER_USERS_PATH}?${new URLSearchParams({ [CUSTOMER_USER_PARAM]: userId }).toString()}`;
}

export const PLANS_PATH = '/manage/plans';

/** Where the old sync run history page and its tools lived, before Activity and Providers (#1887). */
export const LEGACY_SYNC_PATH = '/manage/sync';

/** The one screen a provider document is loaded on (#3282). */
export const LOAD_DOCUMENT_PATH = `${PROVIDERS_PATH}/load-document`;
export const LOAD_DOCUMENT_LEAGUE_PARAM = 'sportLeagueId';
export const LOAD_DOCUMENT_KIND_PARAM = 'kind';
export const LOAD_DOCUMENT_EVENT_PARAM = 'sportEventId';

/**
 * The load screen opened from one sync's row. What it names only chooses the last loaded document
 * the screen offers to download: the document loaded states its own league, kind and event. A row
 * the API says that document cannot be fetched from opens the screen naming no sync, so it offers
 * no download.
 */
export function buildLoadDocumentPath(sync: Pick<SportLeagueSyncDto, 'kind' | 'documentDownloads'>, from: { sportLeagueId: string; sportEventId?: string }) {
  if (!sync.documentDownloads.includes(ProviderDocumentDownload.LAST_LOADED)) return LOAD_DOCUMENT_PATH;
  const params = new URLSearchParams({ [LOAD_DOCUMENT_LEAGUE_PARAM]: from.sportLeagueId, [LOAD_DOCUMENT_KIND_PARAM]: sync.kind });
  if (from.sportEventId !== undefined) params.set(LOAD_DOCUMENT_EVENT_PARAM, from.sportEventId);
  return `${LOAD_DOCUMENT_PATH}?${params.toString()}`;
}

/** The page that maps an unmapped participant finding's feed id to a participant of its league. */
export function buildSyncFindingMapParticipantPath(findingId: string) {
  return `${FINDINGS_PATH}/${findingId}/map-participant`;
}

/** The longest of `paths` the page sits at or under; 0 when none. */
function matchLength(pathname: string, paths: readonly string[]): number {
  return Math.max(0, ...paths.filter((path) => isAtOrUnder(pathname, path)).map((path) => path.length));
}

/** What the Findings menu item's count says, on hover. */
export const FINDINGS_COUNT_HINT = 'Findings that need an action';

/**
 * Manage's top tabs; a tool's sub-pages keep its tab lit, the tab with the longest matching path.
 * Findings carries `findingsCount`, the API's count of findings that need an action (#3308),
 * once it has been read.
 */
export function buildManageTabs(pathname: string, findingsCount: number | null = null): PageLinkTab[] {
  const lengths = MANAGE_SECTION_DEFINITIONS.map((section) => matchLength(pathname, section.paths));
  const best = Math.max(...lengths);
  return MANAGE_SECTION_DEFINITIONS.map((section, index) => ({
    isActive: best > 0 && lengths[index] === best,
    label: section.title,
    testId: `root-admin-manage-menu-${section.key}`,
    to: section.to,
    ...(section.key === 'findings' && findingsCount !== null ? { count: findingsCount, countHint: FINDINGS_COUNT_HINT } : {}),
  }));
}

const STATIC_BREADCRUMB_LABELS: Record<string, string> = {
  sports: 'Sports',
  events: 'Events',
  'content-configuration': 'Contest templates',
  activity: 'Activity',
  notifications: 'Notifications',
  leagues: 'Leagues',
  users: 'Users',
  plans: 'Plans',
  'load-document': 'Load a document',
  findings: 'Findings',
  'map-participant': 'Map participant',
  providers: 'Providers',
  field: 'Field',
  tiers: 'Tiers',
  results: 'Results',
  new: 'New',
  edit: 'Edit details',
  schedule: 'Schedule',
  profiles: 'Profiles',
  'championship-years': 'Championship years',
  'starting-soon': 'Starting soon',
};

/** A sport's two lists, labelled in the sport's own words: "Tournaments", "Golfers". */
const SPORT_LIST_LABELS = {
  events: (sport: Sport) => upperFirst(sportVocabulary(sport).event.many),
  participants: (sport: Sport) => upperFirst(sportVocabulary(sport).participant.many),
} as const satisfies Record<string, (sport: Sport) => string>;

function isSportListSegment(segment: string): segment is keyof typeof SPORT_LIST_LABELS {
  return Object.hasOwn(SPORT_LIST_LABELS, segment);
}

/** A sport as an address names it: the platform's sports, as `listSports` gives them. */
export interface SportAddress {
  sport: Sport;
  urlSegment: string;
}

/**
 * The label of the segment at `index` of a path under `/manage`. Under `sports/<sport>/`, the
 * sport, found among `sports` by its URL segment, reads its name and its lists read the sport's
 * words.
 */
export function getManageBreadcrumbLabel(segments: readonly string[], index: number, sports: readonly SportAddress[] = []): string {
  const segment = segments[index];
  const sport = segments[0] === 'sports' ? sports.find((candidate) => candidate.urlSegment === segments[1])?.sport ?? null : null;
  if (sport && index === 1) {
    return enumLabel('Sport', sport);
  }
  if (sport && index === 2 && isSportListSegment(segment)) {
    return SPORT_LIST_LABELS[segment](sport);
  }
  if (sport && index === 2 && segment === 'leagues') {
    return 'Sport leagues';
  }

  const staticLabel = STATIC_BREADCRUMB_LABELS[segment];
  if (staticLabel) {
    return staticLabel;
  }

  const section = MANAGE_SECTION_DEFINITIONS.find(
    (candidate) => candidate.key === segment,
  );
  if (section) {
    return section.title;
  }

  return decodeURIComponent(segment);
}
