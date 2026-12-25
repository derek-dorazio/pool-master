import { ProviderSyncKind } from '@poolmaster/contract';
import type { ContestConfigTemplate } from './contest-management-types';
import { PLAYER_PICK_CONTEST_TYPES } from './player-picks';
import { syncProviderOf, type SportLeague, type SportLeagueProviderMapping, type SportLeagueSyncKindProvider } from './sport-catalog-types';

/** The sync whose provider's player stats the Clutch Card reads (`offersClutchCard`): the league's box scores. */
export const CLUTCH_CARD_STATS_SYNC = ProviderSyncKind.BOX_SCORES;

/** The sync whose provider lists the players a Clutch Card picks from (`offersClutchCard`, #3878): the league's roster. */
export const CLUTCH_CARD_ROSTER_SYNC = ProviderSyncKind.ROSTER;

/** The syncs `offersClutchCard` reads: a change of either's provider can take the card away. */
export const CLUTCH_CARD_SYNCS: readonly ProviderSyncKind[] = [CLUTCH_CARD_ROSTER_SYNC, CLUTCH_CARD_STATS_SYNC];

/**
 * How many of the Clutch Cards a change would strand are named, by name, in the change's preview
 * and its refusal (#3557); the answer also says how many there are in all. A sport league can have
 * a Clutch Card in every league that plays it, so the list is bounded.
 */
export const STRANDED_CLUTCH_CARDS_NAMED = 20;

/** The league columns `offersClutchCard` reads: an edit naming none of them cannot change the offer. */
export const CLUTCH_CARD_PROFILE_COLUMNS = ['platformScoringProfileId', 'platformRatingProfileId', 'playerPlatformTierProfileId'] as const;

export type ClutchCardProfiles = Pick<SportLeague, (typeof CLUTCH_CARD_PROFILE_COLUMNS)[number]>;

/** What of a provider mapping a Clutch Card sync is judged by: its provider's player stats, and whether its provider league lists players. */
export type ClutchCardSyncMapping = Pick<SportLeagueProviderMapping, 'providerHasPlayerStats' | 'providerLeagueListsPlayers'>;

/** What of a sport league its Clutch Card offer is judged by: its profiles, and the providers its roster and box scores syncs read. */
export type ClutchCardLeague = ClutchCardProfiles & { syncProviders: readonly SportLeagueSyncKindProvider<ClutchCardSyncMapping>[] };

/**
 * Whether a sport league offers the Clutch Card (#2030, #3878): its roster sync reads a provider
 * league that lists players (`listsPlayers`), so there are players to pick; its box scores sync
 * reads a provider that sends player box scores (`hasPlayerStats`); and it names the scoring
 * profile a player's stats are scored by, the rating profile its players are rated by, and the
 * player tier profile its stars are tiered by. A later round's player tier sets are built only from
 * ratings, and ratings skip a league with no rating profile (#2845), so all three are needed. The
 * template list and contest create both read it, so a league that cannot list, score, rate or tier
 * players never shows the card.
 */
export function offersClutchCard(league: ClutchCardLeague): boolean {
  return syncProviderOf(league, CLUTCH_CARD_ROSTER_SYNC)?.providerLeagueListsPlayers === true
    && syncProviderOf(league, CLUTCH_CARD_STATS_SYNC)?.providerHasPlayerStats === true
    && league.platformScoringProfileId !== null
    && league.platformRatingProfileId !== null
    && league.playerPlatformTierProfileId !== null;
}

/** A change of the provider one of a league's syncs reads: the mapping it reads after (null: none). */
export interface ClutchCardSyncChange {
  syncKind: ProviderSyncKind;
  mapping: ClutchCardSyncMapping | null;
}

/**
 * Whether a change of a sport league takes the Clutch Card away (#3520, #3536, #3878): the league
 * offers it now and would not after, judged by `offersClutchCard` on the league as it would become.
 * The change edits its profiles, or names the mapping some of its syncs read after it (or that the
 * mapping a sync reads now would answer otherwise: its provider's player stats turned off), or
 * both; what it leaves out stays as it is. A league that did not offer it before may be repaired
 * one step at a time.
 */
export function changeTakesClutchCardAway(
  league: ClutchCardLeague,
  change: { profiles?: Partial<ClutchCardProfiles>; syncs?: readonly ClutchCardSyncChange[] },
): boolean {
  const edit = change.profiles ?? {};
  const syncs = change.syncs ?? [];
  const changed = new Set(syncs.map((sync) => sync.syncKind));
  const after: ClutchCardLeague = {
    platformScoringProfileId: edit.platformScoringProfileId === undefined ? league.platformScoringProfileId : edit.platformScoringProfileId,
    platformRatingProfileId: edit.platformRatingProfileId === undefined ? league.platformRatingProfileId : edit.platformRatingProfileId,
    playerPlatformTierProfileId: edit.playerPlatformTierProfileId === undefined ? league.playerPlatformTierProfileId : edit.playerPlatformTierProfileId,
    syncProviders: [
      ...league.syncProviders.filter((row) => !changed.has(row.syncKind)),
      ...syncs.flatMap(({ syncKind, mapping }) => (mapping === null ? [] : [{ syncKind, mapping }])),
    ],
  };
  return offersClutchCard(league) && !offersClutchCard(after);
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
