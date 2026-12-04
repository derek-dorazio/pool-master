import { enumLabel, profileWords, type ProfileWords } from '@poolmaster/shared/display-strings';
import type { EventPageDto, EventPageOfferScoringProfileDto } from '@/lib/api';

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
function formulaTerm({ stat, points, perUnits }: EventPageOfferScoringProfileDto['weights'][number]): string {
  const name = enumLabel('SportStat', stat).toLowerCase();
  return `${points === 1 ? '' : `${String(points)} × `}${name}${perUnits === 1 ? '' : ` ÷ ${String(perUnits)}`}`;
}

/** A scoring profile's formula, its weights in the order the API gives them (never sorted or filtered here). */
export function scoringFormula(weights: EventPageOfferScoringProfileDto['weights']): string {
  return weights.map(formulaTerm).join(' + ');
}

/**
 * The card types the pages' Clutch Card offers score by, grouped by scoring profile code, not by
 * sport (#2507 C2): two leagues on one profile share a type, and one sport with two profiles shows
 * two. In the order the pages first name each profile; an offer with no profile adds nothing.
 */
export function clutchCardTypes(pages: readonly EventPageDto[]): ClutchCardType[] {
  const byCode = new Map<string, ClutchCardType>();
  for (const page of pages) {
    for (const offer of page.offers) {
      const profile = offer.scoringProfile;
      if (profile === null) continue;
      const known = byCode.get(profile.code);
      if (known === undefined) {
        byCode.set(profile.code, {
          code: profile.code,
          words: profileWords('scoringProfile', { code: profile.code, name: profile.code }),
          formula: scoringFormula(profile.weights),
          leagueNames: [page.sportLeagueName],
        });
      } else if (!known.leagueNames.includes(page.sportLeagueName)) {
        known.leagueNames.push(page.sportLeagueName);
      }
    }
  }
  return [...byCode.values()];
}
