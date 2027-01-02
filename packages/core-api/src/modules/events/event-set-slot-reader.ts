/**
 * Which of an event's slots hold a tier set, and what each set was tiered and priced with (#2044):
 * joined from the events owner's slots, the sport catalog's Season slots, the contest setups that
 * list them and the tier profiles (#3975). The one join of the four, so every reader of an event's
 * sets reads the same one; the rule itself is `eventSlotSets`.
 */

import type { PlatformTierProfileRepository, SetChoiceSeasonSlot, SetTemplateReader, SportEventSetSlot, SportEventSlotTierRepository, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { compareInPlayOrder, contestPlayerSetSlot, type ContestSetSlot, contestTierSetSlot, eventSlotSets, slotTierLayoutOf, soleItem, TierSetKind, type SportEventPickSetSlot, type SportEventShownTierSlot, type SportEventTierSlot, type SportLeagueSeasonSlot } from '@poolmaster/shared/domain';

/** What a reader of an event's set slots takes. */
export type EventSetSlotReads = Pick<EventSetSlotReader, 'findTierSlots' | 'findShownTierSlots' | 'findReleaseTierSlots' | 'findContestSetSlots' | 'findSetSlotOfEach'>;

/** The set a contest picks from by what it covers (`contestSetChoice`): `contestTierSetSlot`'s or `contestPlayerSetSlot`'s slot. */
export interface ContestSetChoice { coveredSlotDefinitionIds: readonly string[]; setKind: TierSetKind }

/** A contest asking which slot's set it picks from: its event, and what it chooses by. */
export interface ContestSetAsk extends ContestSetChoice { sportEventId: string }

/** A budget contest asking for the prices of the set it picks from: those for its number of picks (#4428). */
export interface ContestPriceAsk extends ContestSetAsk { rosterSize: number }

/** The event's own team set, its tier-set slot's, before any contest covers a slot. */
export const OWN_TEAM_SET: ContestSetChoice = { coveredSlotDefinitionIds: [], setKind: TierSetKind.FIELD };

export interface EventSetSlotReaderDeps {
  slots: Pick<SportEventSlotTierRepository, 'findSetSlots'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findSetChoiceSlots'>;
  templates: SetTemplateReader;
  tierProfiles: Pick<PlatformTierProfileRepository, 'findLayoutsByIds'>;
}

/** An event slot beside its Season slot. */
interface PlayedSlot {
  row: SportEventSetSlot;
  seasonSlot: Omit<SetChoiceSeasonSlot, 'place'>;
}

/** The same, with the sets it holds. */
interface ReadSetSlot extends PlayedSlot {
  pickSet: SportEventPickSetSlot;
}

export class EventSetSlotReader {
  constructor(private readonly deps: EventSetSlotReaderDeps) {}

  /**
   * Each event's slots as a write to their tier sets reads them (#2044), in play order with the
   * tier-set slot marked, for each id asked about (empty where none), in three reads however many
   * events. For tiering, pricing and locking a set.
   * Don't use for: showing the layout a set was tiered with (`findShownTierSlots`), choosing the
   * set a contest picks from (`findContestSetSlots`), one Season slot's event slot
   * (`SportEventSlotTierRepository.findSlotId`), or finding the slots due a player set
   * (`SportEventRepository.findPlayerSetDue`).
   */
  async findTierSlots(sportEventIds: readonly string[]): Promise<Map<string, SportEventTierSlot[]>> {
    const slotsByEvent = await this.read(sportEventIds);
    return new Map([...slotsByEvent].map(([sportEventId, slots]) => [sportEventId, slots.map(tierSlotOf)]));
  }

  /**
   * Each event's slots as its summary shows their sets, each with the layout it was tiered with.
   * Takes the events' Season slots, in play order, which the summary has read, so they are not
   * read again: three reads however many events.
   * Don't use for: a write to a set or its lock (`findTierSlots`), or a release, which shows no
   * layout (`findReleaseTierSlots`).
   */
  async findShownTierSlots(seasonSlotsByEvent: ReadonlyMap<string, readonly SportLeagueSeasonSlot[]>): Promise<Map<string, SportEventShownTierSlot[]>> {
    const slotsByEvent = await this.readOver(seasonSlotsByEvent);
    const profileIds = [...slotsByEvent.values()].flat().flatMap(({ row }) => (row.tierSettings === null ? [] : [row.tierSettings.platformTierProfileId]));
    const layoutById = new Map((await this.deps.tierProfiles.findLayoutsByIds([...new Set(profileIds)])).map((layout) => [layout.id, layout]));
    return new Map([...slotsByEvent].map(([sportEventId, slots]) => [sportEventId, slots.map(({ row, seasonSlot, pickSet }) => ({
      ...pickSet,
      seasonSlotStatus: seasonSlot.status,
      locksAt: seasonSlot.locksAt,
      tierLayout: row.tierSettings === null
        ? null
        : slotTierLayoutOf(requireOf(layoutById, row.tierSettings.platformTierProfileId, 'tier profile'), row.ownGroups, row.tierSettings.spread),
    }))]));
  }

  /**
   * One event's slots as its release checks read their sets: which slot is the tier-set slot,
   * what it was priced with and its lock. Takes the event's Season slots, in play order, which the
   * release has read: two reads.
   * Don't use for: an event's summary, which shows each layout (`findShownTierSlots`), or a write
   * to a set (`findTierSlots`).
   */
  async findReleaseTierSlots(sportEventId: string, seasonSlots: readonly SportLeagueSeasonSlot[]): Promise<SportEventTierSlot[]> {
    return ((await this.readOver(new Map([[sportEventId, seasonSlots]]))).get(sportEventId) ?? []).map(tierSlotOf);
  }

  /**
   * Each event's slot whose set a contest picks from (#2044), as `choice` names it; an event with
   * no such slot is left out. The reads are `findSetSlotOfEach`'s.
   * Don't use for: contests that choose differently (`findSetSlotOfEach`).
   */
  async findContestSetSlots(sportEventIds: readonly string[], choice: ContestSetChoice): Promise<Map<string, ContestSetSlot>> {
    const chosen = await this.findSetSlotOfEach(sportEventIds.map((sportEventId) => ({ sportEventId, ...choice })));
    return new Map(chosen.flatMap((slot): Array<[string, ContestSetSlot]> => (slot === undefined ? [] : [[slot.sportEventId, slot]])));
  }

  /**
   * The slot whose set each contest asked about picks from (#2044), in the order asked, undefined
   * where its event has no such slot. An event played in one slot has its team set there whatever
   * lists it (`contestTierSetSlot`), so its Season slot and templates are not asked for: one read
   * when that decides every ask, three otherwise, however many asks.
   * Don't use for: one choice made on several events (`findContestSetSlots`).
   */
  async findSetSlotOfEach(asks: readonly ContestSetAsk[]): Promise<Array<ContestSetSlot | undefined>> {
    const rowsByEvent = await this.deps.slots.findSetSlots([...new Set(asks.map((ask) => ask.sportEventId))]);
    const soleSetOf = (ask: ContestSetAsk) => (ask.setKind === TierSetKind.FIELD ? soleItem(rowsByEvent.get(ask.sportEventId) ?? []) : undefined);
    const undecided = new Set(asks.filter((ask) => soleSetOf(ask) === undefined).map((ask) => ask.sportEventId));
    const slotsByEvent = await this.setsOf(new Map([...rowsByEvent].filter(([sportEventId]) => undecided.has(sportEventId))));
    return asks.map((ask) => {
      const slots = (slotsByEvent.get(ask.sportEventId) ?? []).map(({ pickSet }) => pickSet);
      const chosen = soleSetOf(ask) ?? (ask.setKind === TierSetKind.PLAYER
        ? contestPlayerSetSlot(slots, ask.coveredSlotDefinitionIds)
        : contestTierSetSlot(slots, ask.coveredSlotDefinitionIds));
      return chosen === undefined ? undefined : { id: chosen.id, sportEventId: ask.sportEventId, seasonSlotId: chosen.seasonSlotId, salaryCap: chosen.salaryCap };
    });
  }

  /** The events' slots with the sets they hold, on the Season slots the caller has read. */
  private async readOver(seasonSlotsByEvent: ReadonlyMap<string, readonly SportLeagueSeasonSlot[]>) {
    const rowsByEvent = await this.deps.slots.findSetSlots([...seasonSlotsByEvent.keys()]);
    return this.withSets(new Map([...seasonSlotsByEvent].map(([sportEventId, seasonSlots]) => {
      const rowOfSeasonSlot = new Map((rowsByEvent.get(sportEventId) ?? []).map((row) => [row.seasonSlotId, row]));
      return [sportEventId, seasonSlots.map((seasonSlot) => ({ seasonSlot, row: requireOf(rowOfSeasonSlot, seasonSlot.id, 'event slot of Season slot') }))];
    })));
  }

  /** The events' slots with the sets they hold, their Season slots read here. */
  private async read(sportEventIds: readonly string[]): Promise<Map<string, ReadSetSlot[]>> {
    return this.setsOf(await this.deps.slots.findSetSlots(sportEventIds));
  }

  /** These event slots, by event, with the sets they hold. */
  private async setsOf(rowsByEvent: ReadonlyMap<string, readonly SportEventSetSlot[]>): Promise<Map<string, ReadSetSlot[]>> {
    const seasonSlots = await this.deps.seasons.findSetChoiceSlots([...rowsByEvent.values()].flat().map((row) => row.seasonSlotId));
    return this.withSets(new Map([...rowsByEvent].map(([sportEventId, rows]) => [sportEventId, rows
      .map((row) => ({ row, seasonSlot: requireOf(seasonSlots, row.seasonSlotId, 'Season slot') }))
      .sort((left, right) => compareInPlayOrder(left.seasonSlot.place, right.seasonSlot.place))])));
  }

  /** Each event's slots, in play order, with the sets the templates that list them give each (`eventSlotSets`). */
  private async withSets(slotsByEvent: ReadonlyMap<string, readonly PlayedSlot[]>): Promise<Map<string, ReadSetSlot[]>> {
    const listings = await this.deps.templates.findListings([...new Set([...slotsByEvent.values()].flat().map(({ seasonSlot }) => seasonSlot.slotDefinitionId))]);
    return new Map([...slotsByEvent].map(([sportEventId, slots]) => {
      // Every slot carries its one event's status; an event covering no slot has none to choose.
      const [status] = new Set(slots.map(({ row }) => row.eventStatus));
      if (status === undefined) return [sportEventId, []];
      const facts = slots.map(({ row, seasonSlot }) => ({ row, seasonSlot, templates: listings.get(seasonSlot.slotDefinitionId) ?? [], storesSet: row.tierSettings !== null || row.salaryCap !== null }));
      return [sportEventId, eventSlotSets(facts, { status }).map(({ slot: { row, seasonSlot }, ...sets }) => ({
        row,
        seasonSlot,
        pickSet: { id: row.id, sportEventId, seasonSlotId: row.seasonSlotId, slotDefinitionId: seasonSlot.slotDefinitionId, ...sets, salaryCap: row.salaryCap },
      }))];
    }));
  }
}

/** An event slot as a write to its set, or a release, reads it. */
function tierSlotOf({ row, seasonSlot, pickSet }: ReadSetSlot): SportEventTierSlot {
  return { ...pickSet, seasonSlotStatus: seasonSlot.status, locksAt: seasonSlot.locksAt, tierSettings: row.tierSettings, ownGroups: row.ownGroups };
}

/** A row the event slot's own key names, so it is always there: its absence is a broken read, not a slot with no set. */
function requireOf<Row>(rows: ReadonlyMap<string, Row>, id: string, what: string): Row {
  const row = rows.get(id);
  if (row === undefined) throw new Error(`The ${what} ${id} an event slot names was not found.`);
  return row;
}
