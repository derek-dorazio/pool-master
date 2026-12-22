import type { ContestConfigTemplate } from './contest-management-types';
import { PLAYER_PICK_CONTEST_TYPES } from './player-picks';
import type { ProviderSettings } from './provider-settings';
import type { SportLeague } from './sport-catalog-types';

/**
 * Whether a sport league offers the Clutch Card (#2030): its synced provider sends player box
 * scores (`hasPlayerStats`), it names the scoring profile a player's stats are scored by, the
 * rating profile its players are rated by, and the player tier profile its stars are tiered by.
 * A later round's player tier sets are built only from ratings, and ratings skip a league with no
 * rating profile (#2845), so all three are needed. The template list and contest create both read
 * it, so a league that cannot score, rate or tier players never shows the card.
 */
export function offersClutchCard(
  league: Pick<SportLeague, 'platformScoringProfileId' | 'platformRatingProfileId' | 'playerPlatformTierProfileId'>,
  provider: Pick<ProviderSettings, 'hasPlayerStats'> | null,
): boolean {
  return provider?.hasPlayerStats === true
    && league.platformScoringProfileId !== null
    && league.platformRatingProfileId !== null
    && league.playerPlatformTierProfileId !== null;
}

type OfferableTemplate = Pick<ContestConfigTemplate, 'contestType' | 'sportLeagueId'>;

/** The sport leagues of these templates whose offering `offeredTemplates` must know: those of a template picking players (#2030). */
export function playerPickLeagueIds(templates: readonly OfferableTemplate[]): string[] {
  return [...new Set(templates.filter((template) => PLAYER_PICK_CONTEST_TYPES.includes(template.contestType)).map((template) => template.sportLeagueId))];
}

/**
 * The templates a league offers (#2030): every template but one picking players whose league does
 * not offer the Clutch Card (`offersClutchCard`; `offeringLeagueIds`, those of `playerPickLeagueIds`
 * that do). The create flow's offerings and the template list both read it.
 */
export function offeredTemplates<Template extends OfferableTemplate>(templates: readonly Template[], offeringLeagueIds: ReadonlySet<string>): Template[] {
  return templates.filter((template) => !PLAYER_PICK_CONTEST_TYPES.includes(template.contestType) || offeringLeagueIds.has(template.sportLeagueId));
}
