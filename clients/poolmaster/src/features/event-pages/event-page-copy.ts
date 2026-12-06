import { displayString } from '@poolmaster/shared/display-strings';
import { formatContestTypeName, type EventPageAddress } from '@poolmaster/shared/domain';
import type { EventPageDto, EventPageOfferDto } from '@/lib/api';
import { SPORT_BLURBS } from '@/features/contest-types/sport-blurbs';

/** One way to play as its card tells it: the contest type, a line on how it plays, a few facts. */
export interface EventPageOfferCopy {
  contestTypeName: string;
  line: string;
  facts: readonly string[];
  /** When a NOT_YET offer opens, in words: "when the four teams are set". */
  opensWhen: string;
}

/** An event page's words (#1007): copy lives in the web app, keyed by the page's stored URL segments. */
export interface EventPageCopy {
  name: string;
  /** Over the name: what the event is, "NFL conference championships". */
  eyebrow: string;
  /** The hook line under the name, repeated by the page's ads and tiles. */
  hook: string;
  /** When picks close, beside the date: "Picks close at the first kickoff". */
  picksClose: string;
  /** The real league the footer says the page is not affiliated with. */
  leagueName: string;
  /** Each offer's card, by its template's key. */
  offers: Readonly<Record<string, EventPageOfferCopy>>;
}

/** The buttons the event pages repeat, so each reads the same wherever it appears. */
export const EVENT_PAGE_ACTIONS = {
  get start() {
    return displayString('page.eventPages.actionStart');
  },
  get seeEveryWayToPlay() {
    return displayString('page.eventPages.actionSeeEveryWayToPlay');
  },
} as const;

/**
 * Every event page's copy, by its sport's URL segment, its sport league's, then its own, as the
 * page's address spells them (#2466). A page with no entry falls back to its sport's How to Play line, and an offer with none
 * to its template's own name and description.
 */
export const EVENT_PAGE_COPY: Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, EventPageCopy>>>>>> = {
  football: {
    nfl: {
      'championship-weekend': {
        get name() {
          return displayString('page.eventPages.copyFootballNflChampionshipWeekendName');
        },
        get eyebrow() {
          return displayString('page.eventPages.copyFootballNflChampionshipWeekendEyebrow');
        },
        get hook() {
          return displayString('page.eventPages.copyFootballNflChampionshipWeekendHook');
        },
        get picksClose() {
          return displayString('page.eventPages.copyFootballNflChampionshipWeekendPicksClose');
        },
        get leagueName() {
          return displayString('page.eventPages.copyFootballNflChampionshipWeekendLeagueName');
        },
        offers: {
          'nfl-bracket-doubling': {
            get contestTypeName() {
              return displayString('page.eventPages.copyFootballNflChampionshipWeekendOffersNflBracketDoublingContestTypeName');
            },
            get line() {
              return displayString('page.eventPages.copyFootballNflChampionshipWeekendOffersNflBracketDoublingLine');
            },
            get facts() {
              return [displayString('page.eventPages.copyFootballNflChampionshipWeekendOffersNflBracketDoublingFacts1'), displayString('page.eventPages.copyFootballNflChampionshipWeekendOffersNflBracketDoublingFacts2')] as const;
            },
            get opensWhen() {
              return displayString('page.eventPages.copyFootballNflChampionshipWeekendOffersNflBracketDoublingOpensWhen');
            },
          },
          'nfl-squares': {
            get contestTypeName() {
              return displayString('page.eventPages.copyFootballNflChampionshipWeekendOffersNflSquaresContestTypeName');
            },
            get line() {
              return displayString('page.eventPages.copyFootballNflChampionshipWeekendOffersNflSquaresLine');
            },
            get facts() {
              return [displayString('page.eventPages.copyFootballNflChampionshipWeekendOffersNflSquaresFacts1'), displayString('page.eventPages.copyFootballNflChampionshipWeekendOffersNflSquaresFacts2')] as const;
            },
            get opensWhen() {
              return displayString('page.eventPages.copyFootballNflChampionshipWeekendOffersNflSquaresOpensWhen');
            },
          },
          'nfl-clutch-card-conference-finals': {
            get contestTypeName() {
              return displayString('page.eventPages.copyFootballNflChampionshipWeekendOffersNflClutchCardConferenceFinalsContestTypeName');
            },
            get line() {
              return displayString('page.eventPages.copyFootballNflChampionshipWeekendOffersNflClutchCardConferenceFinalsLine');
            },
            get facts() {
              return [displayString('page.eventPages.copyFootballNflChampionshipWeekendOffersNflClutchCardConferenceFinalsFacts1'), displayString('page.eventPages.copyFootballNflChampionshipWeekendOffersNflClutchCardConferenceFinalsFacts2')] as const;
            },
            get opensWhen() {
              return displayString('page.eventPages.copyFootballNflChampionshipWeekendOffersNflClutchCardConferenceFinalsOpensWhen');
            },
          },
        },
      },
    },
  },
};

/** What a page with no copy entry is called: its URL segment in words, "Championship weekend". */
function nameFromUrlSegment(urlSegment: string): string {
  const words = urlSegment.replaceAll('-', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The copy for a page at a sport and page URL segment. The page's segment is unique site-wide
 * (#2414), so it is found under whichever of the sport's leagues holds it: a `/start` query
 * names no league.
 */
function copyEntryAt(address: Pick<EventPageAddress, 'sportUrlSegment' | 'urlSegment'>): EventPageCopy | undefined {
  if (!Object.hasOwn(EVENT_PAGE_COPY, address.sportUrlSegment)) return undefined;
  return Object.values(EVENT_PAGE_COPY[address.sportUrlSegment])
    .find((leaguePages) => Object.hasOwn(leaguePages, address.urlSegment))?.[address.urlSegment];
}

/** What a page at an address is called, before the page itself is read: sign-up's banner. */
export function eventPageName(address: Pick<EventPageAddress, 'sportUrlSegment' | 'urlSegment'>): string {
  return copyEntryAt(address)?.name ?? nameFromUrlSegment(address.urlSegment);
}

export function eventPageCopy(page: Pick<EventPageDto, 'sport' | 'sportUrlSegment' | 'urlSegment'>): EventPageCopy {
  return copyEntryAt(page) ?? {
    name: nameFromUrlSegment(page.urlSegment),
    eyebrow: '',
    hook: SPORT_BLURBS[page.sport],
    picksClose: displayString('page.eventPages.fallbackPicksClose'),
    leagueName: displayString('page.eventPages.fallbackLeagueName'),
    offers: {},
  };
}

export function eventPageOfferCopy(copy: EventPageCopy, offer: EventPageOfferDto): EventPageOfferCopy {
  return copy.offers[offer.template.templateKey] ?? {
    contestTypeName: formatContestTypeName(offer.template.contestType),
    line: offer.template.description,
    facts: [],
    opensWhen: displayString('page.eventPages.fallbackOpensWhen'),
  };
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** What an offer's next slot is shown dated by when it has no date yet: never its event's start. */
export const SLOT_DATE_TO_BE_SET = displayString('page.eventPages.dateToBeSet');

/**
 * When an offer's next slot starts, from now, as a Coming up card says it: "In 3 weeks",
 * "Tomorrow"; "Under way" once the API says it has started, and "Date to be set" while it has no date.
 */
export function formatStartsIn(slot: Pick<EventPageOfferDto['nextSlot'], 'startDate' | 'hasStarted'>, now: Date): string {
  if (slot.hasStarted) return displayString('page.eventPages.startsUnderWay');
  if (slot.startDate === null) return SLOT_DATE_TO_BE_SET;
  const days = Math.ceil((new Date(slot.startDate).getTime() - now.getTime()) / MS_PER_DAY);
  // Its date has come and no game has started yet: a window's first day, or a late feed.
  if (days <= 0) return displayString('page.eventPages.startsSoon');
  if (days === 1) return displayString('page.eventPages.startsTomorrow');
  if (days < 14) return displayString('page.eventPages.startsInDays', { count: days });
  return displayString('page.eventPages.startsInWeeks', { count: Math.round(days / 7) });
}
