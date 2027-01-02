import { pathTo } from '@/features/app-shell/navigation/pages';
import type { EventPageDto, EventPageOfferDto } from '@/lib/api';
import { buildLeagueAdminContestSetupPath, buildLeaguePath } from '@/features/leagues/league-routing';

/**
 * Where an event page's button points (#1008): one page, and the contest setup chosen on it,
 * when one was. The offer's next slot and state are read again on arrival, so a link from an old
 * email starts on the slot that can still take a contest.
 */
export type StartRequest = Pick<EventPageDto, 'sportUrlSegment' | 'urlSegment'> & {
  /** The page's sport league's URL segment; null on a link from before it was in the address (#2466). */
  sportLeagueUrlSegment: string | null;
  /** The contest setup chosen on the page, when one was. */
  templateId: string | null;
};

/** The start of one way to play on an event page, by its contest setup; with none, of the page alone. */
export function startRequestOf(page: Pick<EventPageDto, 'sportUrlSegment' | 'sportLeagueUrlSegment' | 'urlSegment'>, offer: EventPageOfferDto | undefined): StartRequest {
  const { sportUrlSegment, sportLeagueUrlSegment, urlSegment } = page;
  return { sportUrlSegment, sportLeagueUrlSegment, urlSegment, templateId: offer?.template.id ?? null };
}

function startQuery({ sportUrlSegment, sportLeagueUrlSegment, urlSegment, templateId }: StartRequest): string {
  const query = new URLSearchParams({ sport: sportUrlSegment });
  if (sportLeagueUrlSegment) {
    query.set('league', sportLeagueUrlSegment);
  }
  query.set('page', urlSegment);
  if (templateId) {
    query.set('template', templateId);
  }
  return query.toString();
}

/** `/start?sport=football&league=nfl&page=championship-weekend&template=<id>`. */
export function buildStartPath(request: StartRequest): string {
  return `${pathTo('start')}?${startQuery(request)}`;
}

/** The request a `/start` query names, or null when it names no page. */
export function parseStartRequest(search: string | URLSearchParams): StartRequest | null {
  const query = typeof search === 'string' ? new URLSearchParams(search) : search;
  const sportUrlSegment = query.get('sport') ?? '';
  const sportLeagueUrlSegment = query.get('league');
  const urlSegment = query.get('page') ?? '';
  // Whether the named page exists, or could, is the API's answer to the page read (#3162).
  if (sportUrlSegment === '' || urlSegment === '' || sportLeagueUrlSegment === '') {
    return null;
  }
  return { sportUrlSegment, sportLeagueUrlSegment, urlSegment, templateId: query.get('template') };
}

/** The request a return path to `/start` carries, as sign-up holds it; null for any other path. */
export function parseStartReturnPath(path: string): StartRequest | null {
  const [pathname, search = ''] = path.split('?', 2);
  return pathname === pathTo('start') ? parseStartRequest(search) : null;
}

/**
 * Where a commissioner goes in the league they start in: Create contest on the offer's next slot
 * (its event and the slot itself, #2693) when it is open, else the league's home, which says when it opens.
 */
export function buildStartDestination(leagueCode: string, request: StartRequest, offer: EventPageOfferDto | null): string {
  if (offer === null) return buildLeaguePath(leagueCode);
  if (offer.setUpRefusal === null) {
    return buildLeagueAdminContestSetupPath(leagueCode, offer.nextSlot.sportEventId, { templateId: offer.template.id, startingSlotId: offer.nextSlot.seasonSlotId });
  }
  return `${buildLeaguePath(leagueCode)}?${startQuery(request)}`;
}
