import { enumLabel, profileWords, type ProfileWords } from '@poolmaster/contract/display-strings';
import type { EventPageDto, EventPageOfferDto, EventPageScoringProfileDto } from '@/lib/api';
import type { StartRequest } from '@/features/event-pages/start-path';

/** One Clutch Card type on the page (#2507): a scoring profile, its formula and the leagues that use it. */
export interface ClutchCardType {
  code: string;
  words: ProfileWords;
  /** "4 × passing touchdowns + receptions + passing yards ÷ 25", from the profile's weights in their order. */
  formula: string;
  /** The sport leagues whose offers score by it, as the pages name them, in the calendar's order. */
  leagueNames: string[];
}

/**
 * One weight as the formula reads it: the stat's name, times its points when more than 1, divided
 * by its units when more than 1. The numbers are the API's; only the words are the web's.
 */
function formulaTerm({ stat, points, perUnits }: EventPageScoringProfileDto['weights'][number]): string {
  const name = enumLabel('SportStat', stat).toLowerCase();
  return `${points === 1 ? '' : `${String(points)} × `}${name}${perUnits === 1 ? '' : ` ÷ ${String(perUnits)}`}`;
}

/** A scoring profile's formula, its weights in the order the API gives them (never sorted or filtered here). */
function scoringFormula(weights: EventPageScoringProfileDto['weights']): string {
  return weights.map(formulaTerm).join(' + ');
}

/** The card types of the API's scoring profiles, each as the page shows it, in the API's order. */
export function clutchCardTypes(profiles: readonly EventPageScoringProfileDto[]): ClutchCardType[] {
  return profiles.map(({ code, weights, sportLeagueNames }) => ({
    code,
    words: profileWords('scoringProfile', { code, name: code }),
    formula: scoringFormula(weights),
    leagueNames: sportLeagueNames,
  }));
}

/** A calendar page with one of its Clutch Card offers: the API lists only those offers, and only pages with one. */
export interface CalendarEntry {
  page: EventPageDto;
  offer: EventPageOfferDto;
}

export function calendarEntries(pages: readonly EventPageDto[]): CalendarEntry[] {
  return pages.flatMap((page) => page.offers.map((offer) => ({ page, offer })));
}

export function startRequest({ page, offer }: CalendarEntry): StartRequest {
  return { sportUrlSegment: page.sportUrlSegment, sportLeagueUrlSegment: page.sportLeagueUrlSegment, urlSegment: page.urlSegment, templateId: offer.template.id };
}
