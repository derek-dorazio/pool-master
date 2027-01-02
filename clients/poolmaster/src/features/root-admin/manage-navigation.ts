import { fillPath, FORWARDS, pathTo } from '@/features/app-shell/navigation/pages';
import type { SportLeagueSyncDto } from '@/lib/api';

/**
 * Every sport's Manage pages sit under one path (the #599 racing plan Q9.6): its events,
 * their field, tiers and results, its participants and its sport leagues. One copy of each
 * page serves every sport; the page reads the sport's words from its definition. A sport is
 * addressed by its stored URL segment (SportDto.urlSegment), which every DTO that links to one
 * carries.
 */
export const SPORTS_PATH = pathTo('manageSports');

export function buildSportPath(sportUrlSegment: string) {
  return fillPath(FORWARDS.manageSportStart.path, { sport: sportUrlSegment });
}

export function buildSportEventPath(sportUrlSegment: string, eventId: string) {
  return fillPath(FORWARDS.manageEventStart.path, { sport: sportUrlSegment, eventId });
}

/** The event page's Slots tab (#2004), where a root admin sets a slot's status (#2013). */
export function buildSportEventSlotsPath(sportUrlSegment: string, eventId: string) {
  return pathTo('manageEventSlots', { sport: sportUrlSegment, eventId });
}

/** A sport league's page; the sport's leagues are listed together on the Sports page (#1848). */
export function buildSportLeaguePath(sportUrlSegment: string, sportLeagueId: string) {
  return fillPath(FORWARDS.manageLeagueStart.path, { sport: sportUrlSegment, leagueId: sportLeagueId });
}

/**
 * Findings (#3308), the root admin's start page and a top menu item: what needs them, on its Open
 * tab, and what starts soon, on its Starting soon tab.
 */
export const FINDINGS_PATH = pathTo('manageFindings');

/** Every background job (#1887), the same Activity grid a league's and an event's tabs show. */
export const ACTIVITY_PATH = pathTo('manageActivity');

/** Customers (#1883): every league and every user on the platform, a tab each. */
export const CUSTOMER_LEAGUES_PATH = pathTo('manageCustomerLeagues');
const CUSTOMER_USERS_PATH = pathTo('manageCustomerUsers');

/** The search parameters that open one league's and one user's row, as their `ListPage` names them (`<urlKey>-row`). */
const CUSTOMER_LEAGUE_PARAM = 'leagues-row';
const CUSTOMER_USER_PARAM = 'users-row';

/** Where `/manage` itself lands (#3308): Findings, what needs the root admin now. */
export const MANAGE_LANDING_PATH = FINDINGS_PATH;

/** One league, opened in its form on Customers › Leagues (#1883). */
export function buildCustomerLeaguePath(leagueId: string) {
  return `${CUSTOMER_LEAGUES_PATH}?${new URLSearchParams({ [CUSTOMER_LEAGUE_PARAM]: leagueId }).toString()}`;
}

/** One user, opened in their form on Customers › Users (#1883). */
export function buildManageUserPath(userId: string) {
  return `${CUSTOMER_USERS_PATH}?${new URLSearchParams({ [CUSTOMER_USER_PARAM]: userId }).toString()}`;
}


/** The one screen a provider document is loaded on (#3282). */
export const LOAD_DOCUMENT_PATH = pathTo('manageLoadDocument');
export const LOAD_DOCUMENT_LEAGUE_PARAM = 'sportLeagueId';
export const LOAD_DOCUMENT_KIND_PARAM = 'kind';
export const LOAD_DOCUMENT_EVENT_PARAM = 'sportEventId';
export const LOAD_DOCUMENT_DOWNLOAD_PARAM = 'download';

/**
 * The load screen opened from one sync's row. What it names only chooses the document the screen
 * offers to download (the last one loaded, or a sample while nothing is loaded): the document
 * loaded states its own league, kind and event. A row the API offers no download for opens the
 * screen naming no sync, so it offers none.
 */
export function buildLoadDocumentPath(sync: Pick<SportLeagueSyncDto, 'kind' | 'documentDownloads'>, from: { sportLeagueId: string; sportEventId?: string }) {
  const download = sync.documentDownloads.at(0);
  if (download === undefined) return LOAD_DOCUMENT_PATH;
  const params = new URLSearchParams({ [LOAD_DOCUMENT_LEAGUE_PARAM]: from.sportLeagueId, [LOAD_DOCUMENT_KIND_PARAM]: sync.kind, [LOAD_DOCUMENT_DOWNLOAD_PARAM]: download });
  if (from.sportEventId !== undefined) params.set(LOAD_DOCUMENT_EVENT_PARAM, from.sportEventId);
  return `${LOAD_DOCUMENT_PATH}?${params.toString()}`;
}

/** The page that maps an unmapped participant finding's feed id to a participant of its league. */
export function buildSyncFindingMapParticipantPath(findingId: string) {
  return pathTo('manageMapFindingParticipant', { findingId });
}

/** What the Findings menu item's count says, on hover. */
export const FINDINGS_COUNT_HINT = 'Findings that need an action';
