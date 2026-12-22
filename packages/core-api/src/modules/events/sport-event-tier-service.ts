/**
 * SportEventTierService — an event slot's team tier set: its pick tiers and each field row's
 * valuation, its tier placement and its price (plans/124 §4.5/§4.7a). Cross-sport: tiers and
 * prices are pool mechanics, not golf (#203 stage 2, decision 3).
 *
 * A set belongs to an event slot (#2044), never to a contest (plans/124 §4.6). Every template's
 * starting point today is its event's tier-set slot (`chooseTierSetSlot`), so the event-level methods here
 * act on that slot's set, found by `tierSetSlots`, the one resolver every reader goes through.
 * `getEffectiveTiersAndValuations` (and its two one-view shorthands) is the one path every
 * contest-side reader (selections, contest configuration, the entry email) takes.
 * The valuation view reads valuations directly rather than through the tiers, because a
 * valuation can carry a price with no tier (a budget-format contest), and a query that
 * starts from the tiers would never see it.
 *
 * The tier-set slot's set is built while the event is a DRAFT and locks for good when it is released
 * (#431; `isTierSetEditable`, the one lock rule): every write here refuses with 409
 * SPORT_EVENT_TIERS_LOCKED after that, so a saved entry can never be broken by a tier or price
 * moving under it. A participant added to the field after release stays untiered and can't be
 * picked.
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type {
  ParticipantRepository,
  PlatformPricingProfileRepository,
  SportEventParticipantRepository,
  SportEventSlotParticipantValuationRepository,
  SportEventRepository,
  SportEventRoundMatchRepository,
  SportEventSlotTierDefinition,
  SportEventSlotTierRepository,
  TierAssignment,
  PlatformTierProfileRepository,
  PlayerRatingRepository,
  ScopeLocks,
} from '@poolmaster/shared/db';
import {
  findBudgetPricingProblem,
  priceOnBudgetCurve,
  type BudgetPricingValues,
  knockedOutBefore,
  tierSetSlotOf,
  contestPlayerSetSlot,
  contestTierSetSlot,
  isTierSetEditable,
  FieldOrderBasis,
  fieldOrderValue,
  orderField,
  placeByLayout,
  tierCountOf,
  TierProfileType,
  TierSetKind,
  priceFieldOnBudgetCurve,
  slotPricingOf,
  ValuationSource,
  type SlotPricing,
  type SlotTierSettings,
  type SportEvent,
  type SportLeague,
  type SportEventParticipant,
  type SportEventSlotParticipantValuation,
  type SportEventSlotTier,
  type SportEventTierSlot,
  type PlatformPricingProfile,
  type PlatformTierProfile,
  TierSpread,
  SportEventParticipantStatus,
  itemAt,
  hasSlotLeftToStart,
  SportEventStatus,
  AdminOverrideLockScope,
} from '@poolmaster/shared/domain';
import { SportEventError } from './errors';

/** One field row's place in a tier. */
export interface TierPlacement {
  sportEventParticipantId: string;
  participantId: string;
  tierOrderIndex: number | null;
  price: number | null;
}

/** A tier of a slot's set, with the event and the Season slot the set is of (#2044). */
export interface SetTier extends SportEventSlotTier {
  sportEventId: string;
  seasonSlotId: string;
}

/** A tier with the field rows placed in it, in tier order. */
export interface SportEventTierGroup extends SetTier {
  participants: TierPlacement[];
}

/** One field row's effective tier and price; the tier fields and the price are independently nullable. */
/** A price preview (#2107): who the slot's prices would go to, and the best and worst of them. */
export interface PricePreview {
  activeParticipantCount: number;
  bestPrice: number | null;
  worstPrice: number | null;
}

export interface ParticipantValuationView {
  sportEventParticipantId: string;
  participantId: string;
  tierId: string | null;
  tierKey: string | null;
  tierNumber: number | null;
  tierOrderIndex: number | null;
  price: number | null;
}

/** One event's pick values in its set (#3140): each valued field row's tier number and price, and the set's salary cap. */
export interface EventPickValues {
  byRowId: ReadonlyMap<string, { tierNumber: number | null; price: number | null }>;
  salaryCap: number | null;
}

/** What a field sync's tiering did (#1822): made or found already made, kept as an admin edited them, or none because the event has no tiers. */
export type SyncedTiers =
  | { result: 'MADE' | 'UNCHANGED'; basis: FieldOrderBasis; tierCount: number }
  | { result: 'KEPT_AS_EDITED'; untiered: number }
  | { result: 'NO_TIERS' };

/** What a field sync's pricing did (#1822): made or found already made, or kept as an admin edited them. */
export type SyncedPrices =
  | { result: 'MADE' | 'UNCHANGED'; basis: FieldOrderBasis; pricedCount: number; platformPricingProfileId: string }
  | { result: 'KEPT_AS_EDITED'; unpriced: number };

/** What tiering and pricing a synced field did, or why it did neither. */
export type SyncedFieldValuation =
  | { outcome: 'VALUED'; sportEventId: string; tiers: SyncedTiers; prices: SyncedPrices }
  | { outcome: 'SKIPPED'; reason: 'LOCKED' | 'NO_SLOT' | 'NO_FIELD' | 'NO_ORDER' | 'NOTHING_LEFT_TO_START' };

/**
 * Refuses a tier or price change once the slot's set is locked (#431, #2044: `isTierSetEditable`).
 * The field grid's price column goes through this too, so there is one lock rule.
 */
export function assertTierSetEditable(event: SportEvent, slot: Pick<SportEventTierSlot, 'isTierSetSlot' | 'locksAt'>, now: Date): void {
  if (!isTierSetEditable(event, slot, now)) {
    throw new SportEventError(
      slot.isTierSetSlot
        ? `Sport event ${event.id} has been released for contests, so its tiers and prices are locked.`
        : `Sport event ${event.id}'s slot has locked, so its tiers and prices are fixed.`,
      'SPORT_EVENT_TIERS_LOCKED',
      409,
    );
  }
}

/** 409 SPORT_EVENT_HAS_NO_SLOT: an event covering no Season slot has no set to tier or price. */
export function requireTierSetSlot(sportEventId: string, slot: SportEventTierSlot | undefined): SportEventTierSlot {
  if (slot === undefined) {
    throw new SportEventError(
      `Sport event ${sportEventId} covers no Season slot, so it has no tiers or prices to set.`,
      'SPORT_EVENT_HAS_NO_SLOT',
      409,
    );
  }
  return slot;
}

/**
 * Which of an event's sets a read takes (#2044): the slot played in a Season slot (a slot route,
 * its team set or the player set it asks for, #2054), or the one a contest picks from by what it
 * covers (`contestTierSetSlot`). None is the event's tier-set slot.
 */
export type TierSetChoice = { seasonSlotId: string; setKind?: TierSetKind } | { coveredSlotDefinitionIds: readonly string[]; setKind: TierSetKind };

/**
 * The kind of set `choice` reads (#2030): the kind a contest picks from, or the kind a slot route
 * asks for (#2054); else the team (FIELD) set, which the event's tier-set slot holds.
 */
function setKindOf(choice: TierSetChoice | undefined): TierSetKind {
  return choice?.setKind ?? TierSetKind.FIELD;
}

export interface SportEventTierServiceDeps {
  sportEvents: Pick<SportEventRepository, 'findById' | 'findSlotStartTiming'>;
  tiers: SportEventSlotTierRepository;
  valuations: SportEventSlotParticipantValuationRepository;
  /** The event's row lock (#3506), taken first in every unit that writes the event's tier sets or prices. */
  scopeLocks: Pick<ScopeLocks, 'lock'>;
  field: SportEventParticipantRepository;
  /** The event's matches, whose results say who is out before a later slot (#2044). */
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent'>;
  /** The field's names, the order's last tie-break (#1807). */
  participants: Pick<ParticipantRepository, 'findByIds'>;
  /** The players' stored ratings (#2028), read only for a profile that orders by RATING. */
  ratings: Pick<PlayerRatingRepository, 'findFieldRatings'>;
  /** The event's sport league's tier profile (#1844), the layout auto-tiering fills. */
  platformTierProfiles: Pick<PlatformTierProfileRepository, 'findBySportLeague' | 'findById'>;
  /** The event's sport league's pricing profile (#1844), which prices a synced field never priced before. */
  platformPricingProfiles: Pick<PlatformPricingProfileRepository, 'findBySportLeague' | 'findById'>;
  /** The clock a slot's lock is judged passed by (#3078): a locked slot's set is fixed. */
  now: Clock;
  logger?: FastifyBaseLogger;
}

/**
 * Owns a slot's tier set, valuations, tiers and prices; every contest-side reader goes through
 * `getEffectiveTiersAndValuations`.
 */
export class SportEventTierService {
  constructor(private readonly deps: SportEventTierServiceDeps) {}

  /**
   * Each event's tier-set slot (#2044), or the slot `choice` names, with what its set was tiered
   * and priced with: the set every reader and write here acts on. An event covering no slot is
   * left out. A fixed number of reads however many events.
   */
  async tierSetSlots(sportEventIds: readonly string[], choice?: TierSetChoice): Promise<Map<string, SportEventTierSlot>> {
    const slotsByEvent = await this.deps.tiers.findTierSlots(sportEventIds);
    return new Map([...slotsByEvent].flatMap(([sportEventId, slots]): Array<[string, SportEventTierSlot]> => {
      const chosen = chosenSlot(sportEventId, slots, choice);
      return chosen === undefined ? [] : [[sportEventId, chosen]];
    }));
  }

  /**
   * Each event's slots holding a tier set (#2044, `chooseTierSetSlots`), in play order (its
   * tier-set slot is the one `isTierSetSlot` marks, `tierSetSlotOf`), and those holding a player
   * set (#2030, #2054, `holdsPlayerSet`); an event covering no slot has none of either. One read
   * however many events.
   */
  async holdingSlots(sportEventIds: readonly string[]): Promise<Map<string, { field: SportEventTierSlot[]; player: SportEventTierSlot[] }>> {
    const slotsByEvent = await this.deps.tiers.findTierSlots(sportEventIds);
    return new Map([...slotsByEvent].map(([sportEventId, slots]) => [sportEventId, {
      field: slots.filter((slot) => slot.holdsTierSet),
      player: slots.filter((slot) => slot.holdsPlayerSet),
    }]));
  }

  /**
   * Each event's salary cap (#2050): the pricing of the slot `choice` names (`tierSetSlots`), the
   * one place a budget contest's cap is read. It is never copied into a contest's rules, so a
   * cap set again before the set locks is the one every reader sees. An event whose slot is not
   * priced, or that covers none, is left out, as `tierSetSlots` leaves out an event covering no
   * slot. A fixed number of reads however many events.
   */
  async salaryCaps(sportEventIds: readonly string[], choice?: TierSetChoice): Promise<Map<string, number>> {
    const slots = await this.tierSetSlots(sportEventIds, choice);
    return new Map([...slots].flatMap(([sportEventId, slot]): Array<[string, number]> =>
      slot.pricing === null ? [] : [[sportEventId, slot.pricing.salaryCap]]));
  }

  /** The event's tier-set slot (`tierSetSlots`), or undefined when it covers none. */
  async tierSetSlot(sportEventId: string, choice?: TierSetChoice): Promise<SportEventTierSlot | undefined> {
    return (await this.tierSetSlots([sportEventId], choice)).get(sportEventId);
  }

  /** The tiers of the slot's set `choice` names (`tierSetSlot`), in tier order; none when the event covers no slot. */
  async listTiers(sportEventId: string, choice?: TierSetChoice): Promise<SetTier[]> {
    const slot = await this.tierSetSlot(sportEventId, choice);
    return slot === undefined ? [] : setTiers(slot, await this.deps.tiers.findBySlot(slot.id, setKindOf(choice)));
  }


  /**
   * How many of the field each tier of these slots' sets holds, by slot (#2107), largest first:
   * what the picks per tier allowed (`tieredRosterChoices`) and the tier count need. One grouped
   * count of who is placed in the tiers, and one read of the tiers unless the caller has counted
   * them (`tierCounts`), however many slots; the tiers read is the one a contest's reply makes too,
   * remembered for the request. A slot with no tiers has an empty list; an empty tier counts 0.
   */
  async tierSizesOfSlots(slots: readonly SportEventTierSlot[], setKind: TierSetKind, tierCounts?: ReadonlyMap<string, number>): Promise<Map<string, number[]>> {
    const slotIds = slots.map((slot) => slot.id);
    const counted: ReadonlyMap<string, number> = tierCounts ?? await this.deps.tiers.findBySlots(slotIds, setKind)
      .then((tiers) => new Map(slotIds.map((slotId) => [slotId, tiers.filter((tier) => tier.sportEventSlotId === slotId).length])));
    const sizes = await this.tierSizesOfSets([{ setKind, slotIds }], new Map([[setKind, counted]]));
    return sizes.get(setKind) ?? new Map();
  }

  /**
   * `tierSizesOfSlots` for sets of several kinds at once (#2054), with their tiers already counted
   * (`tierCounts`, by set kind then slot): one grouped count of who is placed, however many slots
   * and kinds. By set kind, then slot id.
   */
  async tierSizesOfSets(
    sets: ReadonlyArray<{ setKind: TierSetKind; slotIds: readonly string[] }>,
    tierCounts: ReadonlyMap<TierSetKind, ReadonlyMap<string, number>>,
  ): Promise<Map<TierSetKind, Map<string, number[]>>> {
    const asked = sets.filter((set) => set.slotIds.length > 0);
    const placed = asked.length === 0 ? [] : await this.deps.tiers.countValuations(
      [...new Set(asked.flatMap((set) => set.slotIds))],
      asked.map((set) => set.setKind),
    );
    return new Map(sets.map(({ setKind, slotIds }) => {
      const counted = tierCounts.get(setKind);
      const filledBySlot = new Map<string, number[]>();
      for (const tier of placed) {
        if (tier.setKind !== setKind) continue;
        filledBySlot.set(tier.sportEventSlotId, [...filledBySlot.get(tier.sportEventSlotId) ?? [], tier.count]);
      }
      return [setKind, new Map(slotIds.map((slotId) => {
        const filled = filledBySlot.get(slotId) ?? [];
        const empty = Math.max(0, (counted?.get(slotId) ?? 0) - filled.length);
        return [slotId, [...filled.sort((left, right) => right - left), ...Array.from({ length: empty }, () => 0)]];
      }))];
    }));
  }

  /** Each event's tier sizes (`tierSizesOfSlots`) in the set `choice` names; an event covering no slot is left out. */
  async tierSizes(sportEventIds: readonly string[], choice?: TierSetChoice): Promise<Map<string, number[]>> {
    const slots = await this.tierSetSlots(sportEventIds, choice);
    const sizes = await this.tierSizesOfSlots([...slots.values()], setKindOf(choice));
    return new Map([...slots].map(([sportEventId, slot]) => [sportEventId, sizes.get(slot.id) ?? []]));
  }

  /**
   * New events' default tiers, every event's in one insert (#1253), on each slot holding a set
   * (#2044, `chooseTierSetSlots`): its sport league's tier profile's count (#1844: the College Football Playoff's six,
   * golf's six). A default, fully editable afterwards; the tier count is however many rows exist,
   * not a stored parameter (plans/124 §4.5a). The slots have no tiers yet: an event is created
   * with them. Answers each event's tier-set slot and its tiers as written; an event covering no slot
   * gets none and is left out. The
   * caller has the league, so the profile is one read by its id. 404
   * PLATFORM_TIER_PROFILE_NOT_FOUND for a profile that is gone.
   */
  async createDefaultTiers(
    sportLeague: Pick<SportLeague, 'id' | 'platformTierProfileId'>,
    sportEventIds: readonly string[],
  ): Promise<Map<string, { slot: SportEventTierSlot; holding: SportEventTierSlot[]; tiers: SportEventSlotTierDefinition[] }>> {
    if (sportEventIds.length === 0) return new Map();
    const [profile, slotsByEvent] = await Promise.all([
      this.deps.platformTierProfiles.findById(sportLeague.platformTierProfileId),
      this.deps.tiers.findTierSlots(sportEventIds),
    ]);
    if (!profile) {
      throw new SportEventError(`Tier profile ${sportLeague.platformTierProfileId} of sport league ${sportLeague.id} was not found.`, 'PLATFORM_TIER_PROFILE_NOT_FOUND', 404);
    }
    const tierCount = tierCountOf(profile);
    const tiers = Array.from({ length: tierCount }, (_, index) => ({ tierKey: `tier-${index + 1}`, tierNumber: index + 1 }));
    // Every slot holding a set gets the defaults (`chooseTierSetSlots`), a later one too (#2044).
    const holding = [...slotsByEvent.values()].flat().filter((slot) => slot.holdsTierSet);
    await this.deps.tiers.createMany(holding.flatMap((slot) => tiers.map((tier) => ({ sportEventSlotId: slot.id, ...tier }))));
    const tiersByEvent = new Map(holding.filter((slot) => slot.isTierSetSlot).map((slot) => [
      slot.sportEventId,
      { slot, holding: holding.filter((each) => each.sportEventId === slot.sportEventId), tiers },
    ]));
    this.deps.logger?.info(
      { sportEventIds: [...tiersByEvent.keys()], tierCount, slotCount: holding.length },
      'Created default tiers',
    );
    return tiersByEvent;
  }

  async getEffectiveTiersForSportEvent(sportEventId: string, choice?: TierSetChoice): Promise<SportEventTierGroup[]> {
    return (await this.getEffectiveTiersAndValuations(sportEventId, undefined, choice)).tiers;
  }

  async getEffectiveValuationsForSportEvent(sportEventId: string, choice?: TierSetChoice): Promise<ParticipantValuationView[]> {
    return (await this.getEffectiveTiersAndValuations(sportEventId, undefined, choice)).valuations;
  }

  /**
   * Both effective views from one read of the tiers, the valuations and the field (#1196). A
   * caller that already holds the set's rows (the field, or the player rows of a PLAYER set)
   * passes them in, and they are not read again.
   */
  async getEffectiveTiersAndValuations(
    sportEventId: string,
    field?: readonly SportEventParticipant[],
    choice?: TierSetChoice,
  ): Promise<{ tiers: SportEventTierGroup[]; valuations: ParticipantValuationView[]; salaryCap: number | null }> {
    const slot = await this.tierSetSlot(sportEventId, choice);
    if (slot === undefined) return { tiers: [], valuations: [], salaryCap: null };
    const [slotTiers, valuations, fieldRows] = await Promise.all([
      this.deps.tiers.findBySlot(slot.id, setKindOf(choice)),
      this.deps.valuations.findBySlot(slot.id, setKindOf(choice)),
      field ?? (setKindOf(choice) === TierSetKind.PLAYER ? this.deps.field.findPlayersBySportEvent(sportEventId) : this.deps.field.findBySportEvent(sportEventId)),
    ]);
    const tiers = setTiers(slot, slotTiers);
    const participantIdByEntry = new Map(fieldRows.map((entry) => [entry.id, entry.participantId]));
    const tierById = new Map(tiers.map((tier) => [tier.id, tier]));
    return {
      tiers: tierGroups(tiers, valuations, participantIdByEntry),
      // The set's slot's cap (`salaryCaps`, #2050), from the slot already read.
      salaryCap: slot.pricing?.salaryCap ?? null,
      valuations: valuations.map((valuation) => {
        const tier = valuation.sportEventSlotTierId ? tierById.get(valuation.sportEventSlotTierId) : undefined;
        return {
          sportEventParticipantId: valuation.sportEventParticipantId,
          participantId: participantIdByEntry.get(valuation.sportEventParticipantId) as string,
          tierId: tier?.id ?? null,
          tierKey: tier?.tierKey ?? null,
          tierNumber: tier?.tierNumber ?? null,
          tierOrderIndex: valuation.tierOrderIndex,
          price: valuation.price,
        };
      }),
    };
  }

  /**
   * Each event's effective tiers of the set `choice` names from one read of the slots' tiers, valuations and the
   * events' fields (#1201), keyed by event; an event with no tiers has an empty list.
   */
  async getEffectiveTiersForSportEvents(sportEventIds: readonly string[], choice?: TierSetChoice): Promise<Map<string, SportEventTierGroup[]>> {
    const slots = await this.tierSetSlots(sportEventIds, choice);
    const slotIds = [...slots.values()].map((slot) => slot.id);
    const [tiers, valuations, fieldRows] = await Promise.all([
      this.deps.tiers.findBySlots(slotIds, setKindOf(choice)),
      this.deps.valuations.findBySlots(slotIds, setKindOf(choice)),
      this.setRows(sportEventIds, choice),
    ]);
    const participantIdByEntry = new Map(fieldRows.map((entry) => [entry.id, entry.participantId]));
    return new Map(sportEventIds.map((sportEventId) => {
      const slot = slots.get(sportEventId);
      return [
        sportEventId,
        slot === undefined ? [] : tierGroups(setTiers(slot, tiers.filter((tier) => tier.sportEventSlotId === slot.id)), valuations, participantIdByEntry),
      ];
    }));
  }

  /**
   * Each event's pick values in the set `choice` names (#3140): every valued row's tier number and
   * price, and the set's salary cap, keyed by event; an event with no set is absent. One read of
   * the slots, their tiers and their valuations however many events, and no field read.
   */
  async pickValuesForSportEvents(sportEventIds: readonly string[], choice?: TierSetChoice): Promise<Map<string, EventPickValues>> {
    const slots = await this.tierSetSlots(sportEventIds, choice);
    const slotIds = [...slots.values()].map((slot) => slot.id);
    const [tiers, valuations] = await Promise.all([
      this.deps.tiers.findBySlots(slotIds, setKindOf(choice)),
      this.deps.valuations.findBySlots(slotIds, setKindOf(choice)),
    ]);
    const tierNumberById = new Map(tiers.map((tier) => [tier.id, tier.tierNumber]));
    return new Map([...slots].map(([sportEventId, slot]) => [sportEventId, {
      salaryCap: slot.pricing?.salaryCap ?? null,
      byRowId: new Map(valuations
        .filter((valuation) => valuation.sportEventSlotId === slot.id)
        .map((valuation) => [valuation.sportEventParticipantId, {
          tierNumber: valuation.sportEventSlotTierId === null ? null : tierNumberById.get(valuation.sportEventSlotTierId) ?? null,
          price: valuation.price,
        }])),
    }]));
  }

  /**
   * The rows a set's valuations are of: the events' player rows for a PLAYER set (#2030), whose
   * valuations are never of a field row, and their fields otherwise.
   */
  private setRows(sportEventIds: readonly string[], choice?: TierSetChoice): Promise<SportEventParticipant[]> {
    return setKindOf(choice) === TierSetKind.PLAYER
      ? this.deps.field.findPlayersBySportEvents(sportEventIds)
      : this.deps.field.findBySportEvents(sportEventIds);
  }

  /**
   * Puts the active field in its one order (#1807, `orderField`: odds, then seed, then rank,
   * decided for the whole field, then name), then fills the tiers in tier order by its sport
   * league's tier profile (#1844, `placeInTiers`): each tier but the last takes the profile's size,
   * or the `tierSize` sent, and the last tier takes the rest, or up to its cap, with anyone beyond
   * in no tier. An event whose tier count is not the profile's, or whose field is too small for
   * it, gets the field spread evenly, larger tiers first (22 drivers on four tiers is 6/6/5/5).
   * Recomputed from the current tiers and field every run, and the profile and tier size used are
   * recorded on the event's tier-set slot with the tiers (#2044).
   */
  async autoAssignTiers(input: { sportEventId: string; seasonSlotId?: string; tierSize?: number }): Promise<SportEventTierGroup[]> {
    const { event, slot } = await this.requireEditableSet(input.sportEventId, input.seasonSlotId);
    if (input.tierSize !== undefined && (await this.requirePlatformTierProfile(event)).type === TierProfileType.RANGES) {
      throw new SportEventError(
        `Sport event ${event.id}'s league lays its tiers out by ranges, which have no tier size.`,
        'TIER_SIZE_NOT_FOR_RANGES',
        422,
      );
    }
    await this.placeFieldInTiers(event, slot, input.tierSize);
    return this.getEffectiveTiersForSportEvent(input.sportEventId, { seasonSlotId: slot.seasonSlotId });
  }

  /** `autoAssignTiers`' placement, for a set already checked editable. */
  private async placeFieldInTiers(event: SportEvent, slot: SportEventTierSlot, tierSize?: number): Promise<void> {
    const tiers = await this.deps.tiers.findBySlot(slot.id, TierSetKind.FIELD);
    if (tiers.length === 0) {
      this.deps.logger?.warn({ sportEventId: event.id }, 'Cannot auto-assign tiers — the event has no tiers yet');
      return;
    }
    const [profile, knockedOut] = await Promise.all([this.requirePlatformTierProfile(event), this.knockedOutEntering(event.id, slot)]);
    const order = await this.orderedActiveField(event.id, profile.sources, knockedOut);
    if (order === 'NO_FIELD') {
      this.deps.logger?.warn({ sportEventId: event.id }, 'Cannot auto-assign tiers — the event has no active field participants');
      return;
    }
    const { ordered, source, firstSource } = requireFieldOrder(order, event.id);
    const { placements, tierSettings } = tierPlacements(profile, tiers, ordered, firstSource, source, tierSize);
    const { spread } = tierSettings;
    await this.deps.valuations.assignSlotTiers({ slot, tierSettings, assignments: placements });
    this.deps.logger?.info(
      {
        sportEventId: event.id,
        sportEventSlotId: slot.id,
        source,
        platformTierProfileId: profile.id,
        tierSize: profile.type === TierProfileType.EQUAL_GROUPS && spread !== TierSpread.EVEN ? tierSize ?? profile.tierSize : null,
        spread,
        tierCount: tiers.length,
        assignedCount: placements.filter((placement) => placement.sportEventSlotTierId !== null).length,
      },
      'Auto-assigned tiers',
    );
  }

  /**
   * Replaces the event's tier definitions, its optional override of the tiers it copied from its
   * sport league's tier profile. While no tier was placed by hand, the field is then placed in
   * the new tiers at once, as Auto-assign tiers would, so anyone in a removed tier simply moves.
   * Once any tier was placed by hand (MANUAL, which freezes automatic tiering for the event), the
   * places are kept, and a change that would strand participants on a removed tier is refused
   * (409) unless `reassignOrphansTo` names a tier in the new list.
   */
  async replaceTiers(input: {
    sportEventId: string;
    seasonSlotId?: string;
    tiers: readonly SportEventSlotTierDefinition[];
    reassignOrphansTo?: string;
  }): Promise<SportEventTierGroup[]> {
    const { event, slot } = await this.requireEditableSet(input.sportEventId, input.seasonSlotId);
    const newKeys = new Set(input.tiers.map((tier) => tier.tierKey));
    if (input.reassignOrphansTo && !newKeys.has(input.reassignOrphansTo)) {
      throw new SportEventError(
        `reassignOrphansTo tier "${input.reassignOrphansTo}" is not present in the new tier list.`,
        'REASSIGN_TARGET_TIER_NOT_FOUND',
        422,
      );
    }
    const [existing, counts, valuations] = await Promise.all([
      this.deps.tiers.findBySlot(slot.id, TierSetKind.FIELD),
      this.deps.tiers.countValuations([slot.id], [TierSetKind.FIELD]),
      this.deps.valuations.findBySlot(slot.id, TierSetKind.FIELD),
    ]);
    const placedIn = new Map(counts.map((tier) => [tier.sportEventSlotTierId, tier.count]));
    const placedByHand = valuations.some((valuation) => valuation.tierAssignedSource === ValuationSource.MANUAL);
    const removed = existing.filter((tier) => !newKeys.has(tier.tierKey));
    const orphaned = removed.reduce((sum, tier) => sum + (placedIn.get(tier.id) ?? 0), 0);
    if (placedByHand && orphaned > 0 && !input.reassignOrphansTo) {
      throw new SportEventError(
        `Removing tier(s) ${removed.map((tier) => tier.tierKey).join(', ')} would orphan ${orphaned} assignment(s). Supply reassignOrphansTo to reassign them first.`,
        'TIER_REPLACE_WOULD_ORPHAN_ASSIGNMENTS',
        409,
      );
    }

    await this.deps.tiers.replace(slot.id, input.tiers, placedByHand ? input.reassignOrphansTo : undefined);
    this.deps.logger?.info(
      { sportEventId: input.sportEventId, sportEventSlotId: slot.id, tierCount: input.tiers.length, removedTierCount: removed.length, placedByHand, reassignedCount: placedByHand ? orphaned : 0 },
      'Replaced tier definitions',
    );
    // A second write: should it fail, the new tiers stand with the field partly untiered, which the
    // next Auto-assign tiers or field sync places again.
    if (!placedByHand) await this.placeFieldInTiers(event, slot);

    return this.getEffectiveTiersForSportEvent(input.sportEventId, { seasonSlotId: slot.seasonSlotId });
  }

  /**
   * The drag-and-drop save: the full desired placement, applied all or none so a dropped
   * request never leaves a half-moved field. Always MANUAL.
   */
  async replaceTierAssignments(input: {
    sportEventId: string;
    seasonSlotId?: string;
    assignments: ReadonlyArray<{ sportEventParticipantId: string; tierKey: string; tierOrderIndex: number }>;
  }): Promise<SportEventTierGroup[]> {
    const { slot } = await this.requireEditableSet(input.sportEventId, input.seasonSlotId);
    const [tiers, field] = await Promise.all([
      this.deps.tiers.findBySlot(slot.id, TierSetKind.FIELD),
      this.deps.field.findBySportEvent(input.sportEventId),
    ]);
    const tierIdByKey = new Map(tiers.map((tier) => [tier.tierKey, tier.id]));
    const unknownKeys = [...new Set(input.assignments.map((assignment) => assignment.tierKey))].filter((key) => !tierIdByKey.has(key));
    if (unknownKeys.length > 0) {
      throw new SportEventError(`Unknown tier key(s): ${unknownKeys.join(', ')}.`, 'UNKNOWN_TIER_KEY', 422);
    }
    const onField = new Set(field.map((entry) => entry.id));
    const notOnField = input.assignments.map((assignment) => assignment.sportEventParticipantId).filter((id) => !onField.has(id));
    if (notOnField.length > 0) {
      throw new SportEventError(
        `Not on sport event ${input.sportEventId}'s field: ${notOnField.join(', ')}.`,
        'EVENT_PARTICIPANT_NOT_FOUND',
        404,
      );
    }

    await this.deps.valuations.assignTiers(slot, input.assignments.map((assignment) => ({
      sportEventParticipantId: assignment.sportEventParticipantId,
      sportEventSlotTierId: tierIdByKey.get(assignment.tierKey) as string,
      tierOrderIndex: assignment.tierOrderIndex,
      source: ValuationSource.MANUAL,
    })));

    this.deps.logger?.info(
      { sportEventId: input.sportEventId, sportEventSlotId: slot.id, assignedCount: input.assignments.length },
      'Replaced tier assignments',
    );
    return this.getEffectiveTiersForSportEvent(input.sportEventId, { seasonSlotId: slot.seasonSlotId });
  }

  /**
   * Prices the active field on the budget curve (#93) with `pricing`'s values, in the field's one
   * order, the same auto-assigned tiers use (#1807), and records those values and their profile on
   * the event's tier-set slot (#2044), in one write. A separate, later action from seeding (plans/124
   * §4.7a), repeatable with other values until release. Tiers are untouched. 422
   * PRICING_CONFIG_INVALID when the values contradict each other; 404
   * PLATFORM_PRICING_PROFILE_NOT_FOUND when the profile named is not one.
   */
  /**
   * What pricing the slot's set with `pricing` would charge its best and worst participant
   * (#2107): the price dialog's preview, over the field `autoAssignPrices` prices and on the same
   * curve, so the web app computes no price. Values the write would refuse are refused the same
   * way (422 PRICING_CONFIG_INVALID). Nothing is written, so a locked set may be previewed too.
   */
  async previewPrices(input: { sportEventId: string; seasonSlotId: string; pricing: BudgetPricingValues }): Promise<PricePreview> {
    const { sportEventId, pricing } = input;
    const { slot } = await this.requireSet(sportEventId, input.seasonSlotId);
    const problem = findBudgetPricingProblem(pricing);
    if (problem) {
      throw new SportEventError(problem, 'PRICING_CONFIG_INVALID', 422);
    }
    const fieldSize = (await this.activeField(sportEventId, await this.knockedOutEntering(sportEventId, slot))).length;
    return fieldSize === 0
      ? { activeParticipantCount: 0, bestPrice: null, worstPrice: null }
      : { activeParticipantCount: fieldSize, bestPrice: priceOnBudgetCurve(pricing, 0, fieldSize), worstPrice: priceOnBudgetCurve(pricing, fieldSize - 1, fieldSize) };
  }

  async autoAssignPrices(input: { sportEventId: string; seasonSlotId?: string; pricing: SlotPricing }): Promise<ParticipantValuationView[]> {
    const { sportEventId, pricing } = input;
    const { event, slot } = await this.requireEditableSet(sportEventId, input.seasonSlotId);
    const problem = findBudgetPricingProblem(pricing);
    if (problem) {
      throw new SportEventError(problem, 'PRICING_CONFIG_INVALID', 422);
    }
    const startedFrom = await this.deps.platformPricingProfiles.findById(pricing.platformPricingProfileId);
    if (!startedFrom) {
      throw new SportEventError(`Pricing profile ${pricing.platformPricingProfileId} was not found.`, 'PLATFORM_PRICING_PROFILE_NOT_FOUND', 404);
    }
    const [{ sources }, knockedOut] = await Promise.all([this.requirePlatformPricingProfile(event), this.knockedOutEntering(sportEventId, slot)]);
    const order = await this.orderedActiveField(sportEventId, sources, knockedOut);
    if (order === 'NO_FIELD') {
      this.deps.logger?.warn({ sportEventId }, 'Cannot auto-assign prices — the event has no active field participants');
      return [];
    }
    const { ordered, source } = requireFieldOrder(order, sportEventId);
    const assignments = pricePlacements(ordered, source, pricing);
    await this.deps.valuations.assignSlotPrices({ slot, pricing, assignments });

    this.deps.logger?.info(
      { sportEventId, sportEventSlotId: slot.id, source, platformPricingProfileId: pricing.platformPricingProfileId, salaryCap: pricing.salaryCap, pricedCount: assignments.length },
      'Auto-assigned prices',
    );
    return this.getEffectiveValuationsForSportEvent(sportEventId, { seasonSlotId: slot.seasonSlotId });
  }

  /**
   * Tiers and prices the field a provider sync just wrote (#1822), the way the two auto-assign
   * buttons would: in the field's one order (#1807), on the event's own tiers by its sport league's
   * tier profile (#1844), priced with the values the event's tier-set slot was last priced with, or
   * else its sport league's pricing profile (#2044: the tier-set slot's set, today's only one).
   *
   * An admin's correction is kept: once any field row's tier was placed by hand (MANUAL, the
   * drag-and-drop save), the sync leaves every tier alone, and once any price was typed by hand
   * (the field grid), every price. Pressing an auto-assign button is not a correction: the next
   * sync re-makes from the newer field, with the pricing values that button used; a tier size sent
   * to that button is not kept (the web app sends none), so the sync lays the tiers out as the
   * button does with no size. A bracket replacement of a withdrawn participant places the
   * replacement by hand (MANUAL), so it counts as a correction too. A participant the field gains
   * after a correction stays untiered or unpriced until an admin places them, and the outcome
   * counts them so the run can say so.
   *
   * Released events are locked (#431) and left alone. So is a draft with no slot left to start
   * (`hasSlotLeftToStart`, #3278): no contest can be made on it any more, so nothing would read
   * its tiers or prices (a week a rating window reads, made after the week was played). Nothing
   * is written when the stored tiers or prices already match, so a sync of an unchanged field
   * writes nothing.
   */
  async valueSyncedField(sportEventId: string): Promise<SyncedFieldValuation | { outcome: 'SKIPPED'; reason: 'NO_EVENT' }> {
    // The event's lock first (#3506), then the event, its editable check and the valuations under
    // it, all in the job's one unit of work: a hand placement or a release committed before the
    // lock is read, and one after waits for the write.
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    const event = await this.deps.sportEvents.findById(sportEventId);
    if (!event) return { outcome: 'SKIPPED', reason: 'NO_EVENT' };
    const now = this.deps.now();
    if (event.status === SportEventStatus.DRAFT) {
      const timing = await this.deps.sportEvents.findSlotStartTiming(event.id);
      if (timing !== null && !hasSlotLeftToStart(timing.slots, event, timing.timeZone, now)) return { outcome: 'SKIPPED', reason: 'NOTHING_LEFT_TO_START' };
    }
    const slots = (await this.deps.tiers.findTierSlots([event.id])).get(event.id) ?? [];
    const slot = tierSetSlotOf(slots);
    if (slot === undefined) {
      return { outcome: 'SKIPPED', reason: 'NO_SLOT' };
    }
    // A later slot's set (#2044) is made from the field still in when it starts, so each sync
    // before then makes it again from the field the provider now sends. Only the tier-set slot's
    // outcome is reported: it is the one every event has.
    for (const later of slots.filter((candidate) => candidate.holdsTierSet && !candidate.isTierSetSlot && isTierSetEditable(event, candidate, now))) {
      const outcome = await this.valueSlot(event, later);
      this.deps.logger?.info({ sportEventId: event.id, sportEventSlotId: later.id, outcome: outcome.outcome }, 'Valued a later slot\'s tier set from a synced field');
    }
    if (!isTierSetEditable(event, slot, now)) {
      return { outcome: 'SKIPPED', reason: 'LOCKED' };
    }
    return this.valueSlot(event, slot);
  }

  /** `valueSyncedField` for one slot whose set may change. */
  private async valueSlot(event: SportEvent, slot: SportEventTierSlot): Promise<SyncedFieldValuation> {
    const [platformTierProfile, platformPricingProfile, knockedOut] = await Promise.all([
      this.requirePlatformTierProfile(event),
      this.requirePlatformPricingProfile(event),
      this.knockedOutEntering(event.id, slot),
    ]);
    const pricing = slot.pricing ?? slotPricingOf(platformPricingProfile);
    // Checked before anything is written, so a bad profile never leaves tiers made and prices not.
    const problem = findBudgetPricingProblem(pricing);
    if (problem) {
      throw new SportEventError(problem, 'PRICING_CONFIG_INVALID', 422);
    }
    // Tiers follow the tier profile's sources and prices the pricing profile's. Both start with
    // the same source (a league's two profiles must), so the two orders agree on who is best.
    const [tierOrder, priceOrder, tiers, valuations] = await Promise.all([
      this.orderedActiveField(event.id, platformTierProfile.sources, knockedOut),
      this.orderedActiveField(event.id, platformPricingProfile.sources, knockedOut),
      this.deps.tiers.findBySlot(slot.id, TierSetKind.FIELD),
      this.deps.valuations.findBySlot(slot.id, TierSetKind.FIELD),
    ]);
    if (tierOrder === 'NO_FIELD' || tierOrder === 'NO_ORDER') {
      return { outcome: 'SKIPPED', reason: tierOrder };
    }
    if (priceOrder === 'NO_FIELD' || priceOrder === 'NO_ORDER') {
      return { outcome: 'SKIPPED', reason: priceOrder };
    }
    const { ordered, source, basis } = tierOrder;
    const stored = new Map(valuations.map((valuation) => [valuation.sportEventParticipantId, valuation]));

    let tiersResult: SyncedTiers;
    if (valuations.some((valuation) => valuation.tierAssignedSource === ValuationSource.MANUAL)) {
      // A row placed beyond a capped last tier was placed, so only one never placed is waiting.
      tiersResult = { result: 'KEPT_AS_EDITED', untiered: ordered.filter((entry) => !stored.get(entry.id)?.tierAssignedSource).length };
    } else if (tiers.length === 0) {
      tiersResult = { result: 'NO_TIERS' };
    } else {
      const { placements, tierSettings } = tierPlacements(platformTierProfile, tiers, ordered, tierOrder.firstSource, source);
      const unchanged = tieredWithProfileAlone(slot, platformTierProfile, tierSettings.spread) && placements.every((placement) => {
        const current = stored.get(placement.sportEventParticipantId);
        return (current?.sportEventSlotTierId ?? null) === placement.sportEventSlotTierId
          && current?.tierOrderIndex === placement.tierOrderIndex
          && current.tierAssignedSource === placement.source;
      });
      if (!unchanged) await this.deps.valuations.assignSlotTiers({ slot, tierSettings, assignments: placements });
      tiersResult = { result: unchanged ? 'UNCHANGED' : 'MADE', basis, tierCount: tiers.length };
    }

    let pricesResult: SyncedPrices;
    if (valuations.some((valuation) => valuation.priceAssignedSource === ValuationSource.MANUAL)) {
      pricesResult = { result: 'KEPT_AS_EDITED', unpriced: ordered.filter((entry) => (stored.get(entry.id)?.price ?? null) === null).length };
    } else {
      const assignments = pricePlacements(priceOrder.ordered, priceOrder.source, pricing);
      const unchanged = slot.pricing !== null && assignments.every((assignment) => {
        const current = stored.get(assignment.sportEventParticipantId);
        return current?.price === assignment.price && current.priceAssignedSource === assignment.source;
      });
      if (!unchanged) await this.deps.valuations.assignSlotPrices({ slot, pricing, assignments });
      pricesResult = { result: unchanged ? 'UNCHANGED' : 'MADE', basis: priceOrder.basis, pricedCount: assignments.length, platformPricingProfileId: pricing.platformPricingProfileId };
    }

    this.deps.logger?.info(
      { sportEventId: event.id, sportEventSlotId: slot.id, basis, tiers: tiersResult, prices: pricesResult, fieldSize: ordered.length },
      'Tiered and priced a synced field',
    );
    return { outcome: 'VALUED', sportEventId: event.id, tiers: tiersResult, prices: pricesResult };
  }

  /**
   * The event's active field in its one order (#1807), the order tiers and prices are both filled
   * in, and the source the value that decided it records. NO_FIELD with no active participant;
   * NO_ORDER when none has any of `sources`, the profile's list (#2040, #2160): such a field has no order.
   */
  /**
   * The teams out before `slot` (#2044): those that lost a decided match in one of the event's
   * slots before it in play order (`knockedOutBefore`). None for the event's first slot, so its
   * matches are read only for a later one.
   */
  private async knockedOutEntering(sportEventId: string, slot: SportEventTierSlot): Promise<ReadonlySet<string>> {
    const slots = (await this.deps.tiers.findTierSlots([sportEventId])).get(sportEventId) ?? [];
    const earlier = new Set<string>();
    for (const candidate of slots) {
      if (candidate.id === slot.id) break;
      earlier.add(candidate.seasonSlotId);
    }
    if (earlier.size === 0) return earlier;
    return knockedOutBefore(await this.deps.matches.findBySportEvent(sportEventId), earlier);
  }

  /** The field a slot's set covers: its active rows, less those `knockedOut` before the slot (`knockedOutEntering`). */
  private async activeField(sportEventId: string, knockedOut: ReadonlySet<string>) {
    return (await this.deps.field.findBySportEvent(sportEventId))
      .filter((entry) => entry.status === SportEventParticipantStatus.ACTIVE && !knockedOut.has(entry.id))
      // A full tie keeps this order, so the result never depends on how the rows were read.
      .sort((left, right) => left.participantId.localeCompare(right.participantId));
  }

  /** The slot's field still in (`activeField`), in its one order. */
  private async orderedActiveField(sportEventId: string, sources: readonly FieldOrderBasis[], knockedOut: ReadonlySet<string>): Promise<FieldOrder | 'NO_FIELD' | 'NO_ORDER'> {
    const active = await this.activeField(sportEventId, knockedOut);
    if (active.length === 0) return 'NO_FIELD';
    const participantIds = active.map((entry) => entry.participantId);
    const [participants, ratingOf] = await Promise.all([
      this.deps.participants.findByIds(participantIds),
      sources.includes(FieldOrderBasis.RATING) ? this.deps.ratings.findFieldRatings(sportEventId, participantIds) : new Map<string, number>(),
    ]);
    const nameOf = new Map(participants.map((participant) => [participant.id, participant.name]));
    const order = orderField(active.map((entry) => ({
      entry,
      oddsToWin: entry.oddsToWin,
      seedNumber: entry.seedNumber,
      ranking: entry.ranking,
      // The roster row's stored rating (#2028); nothing here derives it.
      rating: ratingOf.get(entry.participantId) ?? null,
      // Every field row names a participant (a foreign key), so a missing name only ties.
      name: nameOf.get(entry.participantId) ?? '',
    })), sources);
    if (order === null) return 'NO_ORDER';
    const { ordered, decision } = order;
    return { ordered: ordered.map((row) => row.entry), source: SOURCE_BY_BASIS[decision.basis], basis: decision.basis, firstSource: itemAt(sources, 0, 'tier profile source') };
  }

  /** The event's sport league's tier profile; every league names one, so a missing one is a broken reference. */
  private async requirePlatformTierProfile(event: Pick<SportEvent, 'sportLeagueId'>): Promise<PlatformTierProfile> {
    const profile = await this.deps.platformTierProfiles.findBySportLeague(event.sportLeagueId);
    if (!profile) throw new SportEventError(`Sport league ${event.sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    return profile;
  }

  /** The event's sport league's pricing profile; every league names one. */
  private async requirePlatformPricingProfile(event: Pick<SportEvent, 'sportLeagueId'>): Promise<PlatformPricingProfile> {
    const profile = await this.deps.platformPricingProfiles.findBySportLeague(event.sportLeagueId);
    if (!profile) throw new SportEventError(`Sport league ${event.sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    return profile;
  }

  /**
   * The event and the slot whose set a write changes (#2044, `tierSetSlot`): the one played in
   * `seasonSlotId`, or its tier-set slot. 404 EVENT_NOT_FOUND for an unknown event; 404
   * SPORT_EVENT_SLOT_NOT_FOUND for a Season slot it is not played in; 409 SPORT_EVENT_HAS_NO_SLOT
   * when it covers no slot; 409 SLOT_HOLDS_NO_TIER_SET for a slot no tiered or budget template
   * lists (`chooseTierSetSlots`); 409 SPORT_EVENT_TIERS_LOCKED once the set is locked.
   */
  private async requireEditableSet(sportEventId: string, seasonSlotId?: string): Promise<{ event: SportEvent; slot: SportEventTierSlot }> {
    // The event's lock first (#3506): the editable check and every read the write decides on come
    // after it, so a field sync's valuation and a release wait for this write, or it for them.
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    const { event, slot } = await this.requireSet(sportEventId, seasonSlotId);
    try {
      assertTierSetEditable(event, slot, this.deps.now());
    } catch (error) {
      this.deps.logger?.warn({ sportEventId, sportEventSlotId: slot.id, status: event.status }, 'Refused a tier or price change on a locked tier set');
      throw error;
    }
    return { event, slot };
  }

  /** The event and the slot `seasonSlotId` names (else the tier-set slot), refused unless the slot holds a set. */
  private async requireSet(sportEventId: string, seasonSlotId?: string): Promise<{ event: SportEvent; slot: SportEventTierSlot }> {
    const event = await this.deps.sportEvents.findById(sportEventId);
    if (!event) {
      throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    }
    const slot = requireTierSetSlot(sportEventId, await this.tierSetSlot(sportEventId, seasonSlotId === undefined ? undefined : { seasonSlotId }));
    if (!slot.holdsTierSet) {
      throw new SportEventError(
        `No tiered or budget template of sport event ${sportEventId}'s league lists Season slot ${slot.seasonSlotId}, so it holds no tier set.`,
        'SLOT_HOLDS_NO_TIER_SET',
        409,
      );
    }
    return { event, slot };
  }
}

/** What an automatic tier or price records, by the value that decided the field's order (#1807); a player set's too (#2030). */
export const SOURCE_BY_BASIS: Record<FieldOrderBasis, ValuationSource> = {
  [FieldOrderBasis.ODDS]: ValuationSource.AUTO_ODDS,
  [FieldOrderBasis.SEED]: ValuationSource.AUTO_SEED,
  [FieldOrderBasis.RANKING]: ValuationSource.AUTO_RANKING,
  [FieldOrderBasis.RATING]: ValuationSource.AUTO_RATING,
};

/** An event's active field in its one order, and the value that decided it. */
interface FieldOrder {
  ordered: SportEventParticipant[];
  source: ValuationSource;
  basis: FieldOrderBasis;
  /** The profile's first source: the values a RANGES layout's ranges are in (#2160). */
  firstSource: FieldOrderBasis;
}

/** The field's order for an auto-assign button: 409 FIELD_HAS_NO_ORDER when no participant has any of the profile's sources (#2040). */
function requireFieldOrder(order: FieldOrder | 'NO_ORDER', sportEventId: string): FieldOrder {
  if (order === 'NO_ORDER') {
    throw new SportEventError(
      `Sport event ${sportEventId}'s field has none of the values its profile orders by, so it cannot be tiered or priced automatically.`,
      'FIELD_HAS_NO_ORDER',
      409,
    );
  }
  return order;
}

/**
 * Each ordered field row's tier by the tier profile, and the layout as the event records it.
 * EQUAL_GROUPS (`placeInTiers`) fills the tiers in order, none beyond a capped last tier; RANGES
 * (`placeInRanges`) puts each row in the tier whose range holds its value of the profile's first
 * source, so ties stay together, and a row with no such value, or one in no range, is in no tier.
 */
function tierPlacements(
  profile: PlatformTierProfile,
  tiers: readonly SportEventSlotTier[],
  ordered: readonly SportEventParticipant[],
  firstSource: FieldOrderBasis,
  source: ValuationSource,
  requestedTierSize?: number,
): { placements: TierAssignment[]; tierSettings: SlotTierSettings } {
  const { tierIndexes, spread } = placeByLayout(profile, tiers.length, ordered.map((entry) => fieldOrderValue({ ...entry, name: '' }, firstSource)), requestedTierSize);
  return {
    placements: ordered.map((entry, index) => {
      const tierIndex = itemAt(tierIndexes, index, 'tier placement');
      return {
        sportEventParticipantId: entry.id,
        sportEventSlotTierId: tierIndex === null ? null : itemAt(tiers, tierIndex, 'tier').id,
        tierOrderIndex: index + 1,
        source,
      };
    }),
    tierSettings: { platformTierProfileId: profile.id, tierSize: requestedTierSize ?? null, spread },
  };
}

/**
 * Whether the slot records `profile` with no tier size of an admin's (#2044), and the spread this
 * placement used (#1867), the settings a sync tiers with, so a re-run that places the same writes
 * nothing.
 */
function tieredWithProfileAlone(slot: SportEventTierSlot, profile: PlatformTierProfile, spread: TierSpread | null): boolean {
  const layout = slot.tierLayout;
  if (layout === null || layout.platformTierProfileId !== profile.id) return false;
  if (layout.type === TierProfileType.RANGES || profile.type !== TierProfileType.EQUAL_GROUPS) return true;
  if (layout.spread !== spread) return false;
  return spread === TierSpread.EVEN || layout.tierSize === profile.tierSize;
}

/** Each ordered field row's price on the budget curve (#93). */
function pricePlacements(
  ordered: readonly SportEventParticipant[],
  source: ValuationSource,
  pricing: SlotPricing,
): Array<{ sportEventParticipantId: string; price: number; source: ValuationSource }> {
  return priceFieldOnBudgetCurve(pricing, ordered.map((entry) => entry.id))
    .map(({ id, price }) => ({ sportEventParticipantId: id, price, source }));
}

/** The tiers with the field rows placed in each, in tier order; a valuation in no tier given is left out. */
function tierGroups(
  tiers: readonly SetTier[],
  valuations: readonly SportEventSlotParticipantValuation[],
  participantIdByEntry: ReadonlyMap<string, string>,
): SportEventTierGroup[] {
  return tiers.map((tier) => ({
    ...tier,
    participants: valuations
      .filter((valuation) => valuation.sportEventSlotTierId === tier.id)
      .sort((left, right) => (left.tierOrderIndex ?? Number.MAX_SAFE_INTEGER) - (right.tierOrderIndex ?? Number.MAX_SAFE_INTEGER))
      .map((valuation) => ({
        sportEventParticipantId: valuation.sportEventParticipantId,
        participantId: participantIdByEntry.get(valuation.sportEventParticipantId) as string,
        tierOrderIndex: valuation.tierOrderIndex,
        price: valuation.price,
      })),
  }));
}

/** A slot's tiers, with the event and the Season slot the set is of. */
function setTiers(slot: SportEventTierSlot, tiers: readonly SportEventSlotTier[]): SetTier[] {
  return tiers.map((tier) => ({ ...tier, sportEventId: slot.sportEventId, seasonSlotId: slot.seasonSlotId }));
}

/**
 * The slot `choice` names among an event's slots in play order (#2044): the one played in its Season
 * slot (404 SPORT_EVENT_SLOT_NOT_FOUND when the event is not), the one a contest picks from
 * (`contestTierSetSlot`), or with no choice the tier-set slot.
 */
function chosenSlot(sportEventId: string, slots: readonly SportEventTierSlot[], choice: TierSetChoice | undefined): SportEventTierSlot | undefined {
  if (choice === undefined) return tierSetSlotOf(slots);
  if ('coveredSlotDefinitionIds' in choice) {
    return choice.setKind === TierSetKind.PLAYER
      ? contestPlayerSetSlot(slots, choice.coveredSlotDefinitionIds)
      : contestTierSetSlot(slots, choice.coveredSlotDefinitionIds);
  }
  const slot = slots.find((candidate) => candidate.seasonSlotId === choice.seasonSlotId);
  if (slot === undefined) {
    throw new SportEventError(`Sport event ${sportEventId} is not played in Season slot ${choice.seasonSlotId}.`, 'SPORT_EVENT_SLOT_NOT_FOUND', 404);
  }
  return slot;
}
