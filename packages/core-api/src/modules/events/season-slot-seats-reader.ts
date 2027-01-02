/**
 * A Season slot's seats as a root admin sets them (#2182), and which two teams hold each known match
 * of a slot. The seats, groups and Season teams are the sport catalog's; the event on the slot and
 * its matches the events'; the teams' names and feed ids the participants'; and whether the league's
 * provider sends its seeds, with the groups its values name, the provider data's. This joins them.
 */

import type {
  BracketSeatRepository,
  ProviderDefinitionMappingRepository,
  ProviderSettingsRepository,
  SeasonCompetitionSlot,
  SeasonSeedGroup,
  SlotPlayReader,
  SportLeagueParticipantProviderMappingRepository,
  SportLeagueParticipantRepository,
} from '@poolmaster/shared/db';
import { ProviderPlayoffSeeds, type BracketSeat, type PlayInLink, type ProviderRowRef, type SlotKind } from '@poolmaster/shared/domain';

/** A team of the Season a seat can take, with its Season conference (null: none, #2336). */
export interface SeasonSeatTeam {
  participantId: string;
  name: string;
  conferenceId: string | null;
  /** Its feed id at the league's selected provider, which the provider's seeds name it by; null without one. */
  feedId: string | null;
}

/**
 * A Season slot's seats as a root admin sets them before or after its event exists (#2182, #2053):
 * every seat of its competition this Season (a team holds one of them at most), its competition's
 * seed groups, the Season's teams, and the event on the slot, if one plays it yet.
 */
export interface SeasonSlotBracketSeats {
  seasonSlotId: string;
  sportLeagueId: string;
  /** The slot's kind: only a PLAY_IN slot takes play-in links (10h.2f.2). */
  slotKind: SlotKind;
  /** Every Season slot of the competition that `seats` are on, in play order: what its bracket is built from (#3407), and which kind of slot a play-in link's seat is on. */
  competitionSlots: SeasonCompetitionSlot[];
  /** The event playing the slot, and whether it is still a draft; null while no event plays it. */
  event: { id: string; isDraft: boolean } | null;
  /** The Season competition the slot is in, and its competition: what a seed group's Season name is keyed by (10h.2f). */
  sportLeagueSeasonCompetitionId: string;
  sportLeagueCompetitionId: string;
  seats: BracketSeat[];
  /**
   * The seats whose group the Season sets with the team (10h.3a): their definition seat has a seed
   * and no group (a World Cup third's). Every other seat's group is its definition's.
   */
  seasonGroupSeatIds: ReadonlySet<string>;
  /**
   * Every play-in link of the slot's Season competition in scope (10h.2f.2), and every link into a
   * seat in scope from any slot (#2423): a seat one fills holds no team of its own, nor a second link.
   */
  playInLinks: PlayInLink[];
  /** Every seed group of the slot's competition, in group order, with its name this Season. */
  seedGroups: SeasonSeedGroup[];
  teams: SeasonSeatTeam[];
  /**
   * Whether the league's selected provider sends its playoff seeds (#2182, 10h.2c.4), which a root
   * admin then loads; NOT_SENT for a league with no selected provider.
   */
  providerSeeds: ProviderPlayoffSeeds;
  /** The provider's own id for the Season at the league's selected provider; null while it has none. */
  providerSeasonId: string | null;
  /** The league's selected provider, which a seed load's findings name; null for a league with none. */
  provider: ProviderRowRef | null;
  /**
   * The seed group each of the selected provider's group values names (10h.3a, the feed's "A" to
   * GROUP_A), by value: what a seed the feed sends in a group is seated by. Empty for a league whose
   * seeds have no groups.
   */
  providerGroupValues: ReadonlyMap<string, string>;
  /**
   * The selected provider's group values the league's other competitions map (#3398): the
   * provider's seeds read is league-wide, so a value one of these holds is another competition's
   * group, not one this competition's load leaves unmapped.
   */
  providerGroupValuesOfOtherCompetitions: ReadonlySet<string>;
}

/**
 * One match of a Season slot and the provider's feed ids of the two teams holding it (#2182): a
 * first-round pair of seats both filled, or a stored match whose two sides are set.
 */
export interface BracketMatchHolder {
  seasonSlotId: string;
  teamFeedIds: readonly [string, string];
}

/** What the seats' one writer reads of a Season slot. */
export type SeasonSlotSeatsReads = Pick<SeasonSlotSeatsReader, 'findForSeasonSlot' | 'findMatchHolders'>;

export interface SeasonSlotSeatsReaderDeps {
  bracketSeats: Pick<BracketSeatRepository, 'findForSeasonSlot' | 'findSeatedPairs'>;
  slotPlays: Pick<SlotPlayReader, 'findEventOnSlot' | 'findPairedMatches'>;
  participants: Pick<SportLeagueParticipantRepository, 'findNamesInOrder'>;
  participantMappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findTeamFeedIds'>;
  providerSettings: Pick<ProviderSettingsRepository, 'findPlayoffSeedSource'>;
  definitionMappings: Pick<ProviderDefinitionMappingRepository, 'findSeedGroupValues'>;
}

export class SeasonSlotSeatsReader {
  constructor(private readonly deps: SeasonSlotSeatsReaderDeps) {}

  /**
   * What setting a Season slot's seats needs, its event existing or not (#2053); null for a slot
   * that does not exist. A fixed number of statements however many seats and teams. Called by:
   * `BracketSeatService`.
   * Don't use for: an event's bracket (`EventBracketSeatsReader`).
   */
  async findForSeasonSlot(seasonSlotId: string): Promise<SeasonSlotBracketSeats | null> {
    const event = await this.deps.slotPlays.findEventOnSlot(seasonSlotId);
    const rows = await this.deps.bracketSeats.findForSeasonSlot(seasonSlotId, event?.id ?? null);
    if (rows === null) return null;
    const { teams: places, eventsMapping, ...slot } = rows;
    const teamIds = places.map((team) => team.participantId);
    const [names, feedIds, seedSource, groupValues] = await Promise.all([
      this.deps.participants.findNamesInOrder(teamIds),
      eventsMapping === null ? new Map<string, string>() : this.deps.participantMappings.findTeamFeedIds(teamIds, eventsMapping.sportLeagueProviderMappingId),
      eventsMapping === null ? null : this.deps.providerSettings.findPlayoffSeedSource(eventsMapping.providerLeagueId),
      eventsMapping === null ? [] : this.deps.definitionMappings.findSeedGroupValues(eventsMapping.sportLeagueProviderMappingId),
    ]);
    const conferenceOf = new Map(places.map((team) => [team.participantId, team.conferenceId]));
    const own = groupValues.filter((value) => value.sportLeagueCompetitionId === slot.sportLeagueCompetitionId);
    return {
      ...slot,
      seasonSlotId,
      event: event === null ? null : { id: event.id, isDraft: event.isDraft },
      teams: names.map(({ id, name }) => ({ participantId: id, name, conferenceId: conferenceOf.get(id) ?? null, feedId: feedIds.get(id) ?? null })),
      providerSeeds: seedSource?.playoffSeeds ?? ProviderPlayoffSeeds.NOT_SENT,
      providerSeasonId: eventsMapping?.providerSeasonId ?? null,
      provider: seedSource?.provider ?? null,
      providerGroupValues: new Map(own.map((value) => [value.providerValue, value.seedGroupId])),
      providerGroupValuesOfOtherCompetitions: new Set(groupValues.filter((value) => value.sportLeagueCompetitionId !== slot.sportLeagueCompetitionId).map((value) => value.providerValue)),
    };
  }

  /**
   * Which two teams hold each known match of these Season slots (of the one Season), by the feed ids
   * the provider of the league's selected mapping names them by: the pairs the slots' seats name, and
   * the stored matches whose two sides are set. A match with a team unknown, or one that provider has
   * no id for, is not in the answer. A fixed number of statements; none for no slots. Called by:
   * `BracketSeatService`, placing a feed's game that names no round.
   * Don't use for: a slot's seats (`findForSeasonSlot`).
   */
  async findMatchHolders(sportLeagueSeasonId: string, seasonSlotIds: readonly string[], sportLeagueProviderMappingId: string): Promise<BracketMatchHolder[]> {
    const [seated, stored] = await Promise.all([this.deps.bracketSeats.findSeatedPairs(seasonSlotIds), this.deps.slotPlays.findPairedMatches(sportLeagueSeasonId, seasonSlotIds)]);
    const pairs = [...seated, ...stored];
    const feedIds = await this.deps.participantMappings.findTeamFeedIds([...new Set(pairs.flatMap((pair) => pair.participantIds))], sportLeagueProviderMappingId);
    return pairs.flatMap(({ seasonSlotId, participantIds }) => {
      const [first, second] = [feedIds.get(participantIds[0]), feedIds.get(participantIds[1])];
      return first === undefined || second === undefined ? [] : [{ seasonSlotId, teamFeedIds: [first, second] as const }];
    });
  }
}
