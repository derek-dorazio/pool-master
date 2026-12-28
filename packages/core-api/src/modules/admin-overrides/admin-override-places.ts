/**
 * Where standing admin overrides are, named (#3283, #3975): an override holds the ids of its place,
 * and each name is asked of the owner of its row, by those ids. The one place a list of overrides
 * is named, whichever overrides it lists.
 */
import type { EventNameReader, NamedLeagueEvent, SeasonSlotName, SportLeagueAddress, SportLeagueParticipantRepository, SportLeagueRepository, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { AdminOverrideSubject, type AdminOverrideLocation, type AdminOverrideNamedLocation, type Sport, type StandingAdminOverride } from '@poolmaster/shared/domain';

/** A standing override with the name its place is shown by (#2644). */
export type NamedAdminOverride<Override extends StandingAdminOverride> = Override & { named: AdminOverrideNamedLocation };

/** A named override with the sport league its place is in, and what a link to one of its events names the sport by. */
export type PlacedAdminOverride<Override extends StandingAdminOverride> = NamedAdminOverride<Override> & {
  sportLeague: { id: string; name: string; sport: Sport; sportUrlSegment: string };
};

export interface AdminOverridePlacesDeps {
  events: Pick<EventNameReader, 'findNamed'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findSeasonNames' | 'findSlotNames'>;
  participants: Pick<SportLeagueParticipantRepository, 'findByIds'>;
  sportLeagues: Pick<SportLeagueRepository, 'findAddresses'>;
}

/** What each owner answered of the places of one list of overrides, by the id of the row. */
interface PlaceFacts {
  events: ReadonlyMap<string, NamedLeagueEvent>;
  seasons: ReadonlyMap<string, string>;
  slots: ReadonlyMap<string, SeasonSlotName>;
  participants: ReadonlyMap<string, string>;
}

export class AdminOverridePlaces {
  constructor(private readonly deps: AdminOverridePlacesDeps) {}

  /**
   * Each override with its place's name, in the order given: one read of each owner a place is in,
   * however many overrides, and none for no overrides.
   */
  async named<Override extends StandingAdminOverride>(overrides: readonly Override[]): Promise<Array<NamedAdminOverride<Override>>> {
    const facts = await this.factsOf(overrides);
    return overrides.map((override) => ({ ...override, named: namedOf(override, facts) }));
  }

  /** Each override with its place's name and sport league, in the order given: `named`, and one read of the leagues. */
  async placed<Override extends StandingAdminOverride>(overrides: readonly Override[]): Promise<Array<PlacedAdminOverride<Override>>> {
    const facts = await this.factsOf(overrides);
    const located = overrides.map((override) => ({ override, sportLeagueId: sportLeagueIdOf(override, facts) }));
    const leagues = await this.deps.sportLeagues.findAddresses(located.map(({ sportLeagueId }) => sportLeagueId));
    return located.map(({ override, sportLeagueId }) => ({ ...override, named: namedOf(override, facts), sportLeague: sportLeagueIn(leagues, override, sportLeagueId) }));
  }

  private async factsOf(overrides: readonly StandingAdminOverride[]): Promise<PlaceFacts> {
    const places = overrides.map(({ where }) => where);
    const participantIds = places.flatMap((where) => (where.subject === AdminOverrideSubject.PARTICIPANT ? [where.participantId] : []));
    const [events, seasons, slots, participants] = await Promise.all([
      this.deps.events.findNamed(places.flatMap((where) => ('sportEventId' in where ? [where.sportEventId] : []))),
      this.deps.seasons.findSeasonNames(places.flatMap((where) => (where.subject === AdminOverrideSubject.SEASON || where.subject === AdminOverrideSubject.SEASON_SLOT ? [where.sportLeagueSeasonId] : []))),
      this.deps.seasons.findSlotNames(places.flatMap((where) => (where.subject === AdminOverrideSubject.SEASON_SLOT ? [where.seasonSlotId] : []))),
      this.deps.participants.findByIds([...new Set(participantIds)]),
    ]);
    return { events, seasons, slots, participants: new Map(participants.map(({ id, name }) => [id, name] as const)) };
  }
}

/** The sport league an override's place is in: its own row's, or its event's. */
function sportLeagueIdOf(override: StandingAdminOverride, facts: PlaceFacts): string {
  const where: AdminOverrideLocation = override.where;
  return 'sportLeagueId' in where ? where.sportLeagueId : found(facts.events, where.sportEventId, override, 'event').sportLeagueId;
}

function sportLeagueIn(leagues: ReadonlyMap<string, SportLeagueAddress>, override: StandingAdminOverride, sportLeagueId: string): PlacedAdminOverride<StandingAdminOverride>['sportLeague'] {
  const { name, sport, sportUrlSegment } = found(leagues, sportLeagueId, override, 'sport league');
  return { id: sportLeagueId, name, sport, sportUrlSegment };
}

/** An override's location with the name its place is shown by (#2644): one case per kind of subject. */
function namedOf(override: StandingAdminOverride, facts: PlaceFacts): AdminOverrideNamedLocation {
  const { where } = override;
  switch (where.subject) {
    case AdminOverrideSubject.GAME:
    case AdminOverrideSubject.GAME_SIDE:
    case AdminOverrideSubject.GAME_PLAYER_STAT:
    case AdminOverrideSubject.FIELD_ROW:
    case AdminOverrideSubject.SLOT_VALUATION:
    case AdminOverrideSubject.EVENT:
      return { ...where, sportEventName: found(facts.events, where.sportEventId, override, 'event').name };
    case AdminOverrideSubject.SEASON:
      return { ...where, sportLeagueSeasonName: found(facts.seasons, where.sportLeagueSeasonId, override, 'Season') };
    case AdminOverrideSubject.SEASON_SLOT:
      return { ...where, sportLeagueSeasonName: found(facts.seasons, where.sportLeagueSeasonId, override, 'Season'), seasonSlot: found(facts.slots, where.seasonSlotId, override, 'Season slot') };
    case AdminOverrideSubject.PARTICIPANT:
      return { ...where, participantName: found(facts.participants, where.participantId, override, 'participant') };
  }
}

/** A row its owner was asked for: one it did not answer is a broken read, never a skip. */
function found<Row>(rows: ReadonlyMap<string, Row>, id: string, override: StandingAdminOverride, kind: string): Row {
  const row = rows.get(id);
  if (row === undefined) throw new Error(`Override ${override.id}'s ${kind} ${id} was not read.`);
  return row;
}
