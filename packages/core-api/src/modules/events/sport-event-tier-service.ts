/**
 * SportEventTierService — an event slot's team tier set: its pick tiers and each field row's
 * valuation, its tier placement and its price (plans/124 §4.5/§4.7a). Cross-sport: tiers and
 * prices are pool mechanics, not golf (#203 stage 2, decision 3).
 *
 * A set belongs to an event slot (#2044), never to a contest (plans/124 §4.6). Every template's
 * starting point today is its event's tier-set slot (`eventSlotSets`), so the event-level methods here
 * act on that slot's set, found by `tierSetSlots`, the one resolver every reader goes through.
 * Each contest-side reader asks its own question of the set: the pick room's `roomPickSet`, a
 * setup preview's `previewPickSet`, a pick change's `getPickSheet`, contest management's
 * `getEffectiveTiersForSportEvents`, a rules sentence's `countTiersOfSet` and `salaryCaps`.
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

import { OWN_TEAM_SET, type ContestSetAsk, type ContestSetChoice, type EventSetSlotReads } from './event-set-slot-reader';
import { EventFieldVersions } from './event-derivations';
import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type {
  AdminOverrideRepository,
  SportLeagueParticipantRepository,
  PlatformPricingProfileRepository,
  SportEventParticipantRepository,
  BracketSeatRepository,
  SportEventSlotParticipantValuationRepository,
  SportEventRepository,
  SportEventSlotTierDefinition,
  SportEventSlotTierRepository,
  TierAssignment,
  PlatformTierProfileRepository,
  PickSheetFieldRow,
  PickSheetScope,
  SportEventRow,
} from '@poolmaster/shared/db';
import type { FieldRatingsReads } from './field-ratings-reader';
import type { EventGamesReads } from './event-games-reader';
import {
  findBudgetPricingProblem,
  priceOnBudgetCurve,
  type BudgetPricingValues,
  tierSetSlotOf,
  seasonPoolOf,
  type SeasonPool,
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
  type SportEventParticipantStatus,
  type SportEventSlotParticipantValuation,
  type SportEventSlotTier,
  type ContestSetSlot,
  setSalaryCap,
  slotTierLayoutOf,
  type SportEventShownTierSlot,
  type SportEventTierSlot,
  type SportLeagueSeasonSlot,
  type StandingAdminOverride,
  type PlatformPricingProfile,
  type PlatformTierProfile,
  TierSpread,
  isInField,
  itemAt,
  hasSlotLeftToStart,
  SportEventStatus,
  AdminOverrideCloseReason,
  AdminOverrideFact,
  FactCalculation,
  type AdminFactSource,
  type ContestType,
} from '@poolmaster/shared/domain';
import { notInFieldError, SportEventError } from './errors';
import { decideAdminEntry, type AdminEntryDecision, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../admin-overrides/fact-policies';
import { standingOverridesToWrite } from '../admin-overrides/scope-locks';
import type { OverrideFindings } from '../ingestion/findings/override-findings';
import { handFactSourceOf } from './admin-entry-source';
import { VALUATION_FACTS, ValuationOverrides } from './valuation-overrides';
import { requireYearOpen, type ChampionshipYearFrozenRead } from '../championship/year-open';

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

/** One row of a pick sheet (`getPickSheetRows`, #3973): what a pick change checks about a field row, and no name. */
export interface PickSheetRow {
  sportEventParticipantId: string;
  participantId: string;
  status: SportEventParticipantStatus;
  /** Its tier in the set; both null while untiered. */
  sportEventSlotTierId: string | null;
  tierNumber: number | null;
  price: number | null;
}

/**
 * The set a pick change is judged against (`getPickSheet`, #3973): which rows it is of, the set's
 * tiers (with no rows placed in them) and its salary cap. Its rows are read by id
 * (`getPickSheetRows`), never all at once.
 */
export interface PickSheet {
  scope: PickSheetScope;
  tiers: SetTier[];
  salaryCap: number | null;
}

/**
 * A set as a roster is picked from it (`roomPickSet`, `previewPickSet`): its tiers with the rows
 * placed in them, every valued row's tier and price, and the slot's salary cap, null while unpriced.
 */
export interface PickSet {
  tiers: SportEventTierGroup[];
  valuations: ParticipantValuationView[];
  salaryCap: number | null;
}

/** No set: nothing tiered, nothing valued, no cap. */
const NO_PICK_SET: PickSet = { tiers: [], valuations: [], salaryCap: null };

/** A price preview (#2107): who the slot's prices would go to, and the best and worst of them. */
export interface PricePreview {
  activeParticipantCount: number;
  bestPrice: number | null;
  worstPrice: number | null;
}

/** One field row's effective tier and price; the tier fields and the price are independently nullable. */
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

/** What a field sync's tiering did (#1822): made or found already made, with how many rows a hand placement held (#3287), or none because the event has no tiers. */
export type SyncedTiers =
  | { result: 'MADE' | 'UNCHANGED'; basis: FieldOrderBasis; tierCount: number; heldByHand: number }
  | { result: 'NO_TIERS' };

/** What a field sync's pricing did (#1822): made or found already made; a hand-set price holds either way (#3287). */
export type SyncedPrices = { result: 'MADE' | 'UNCHANGED'; basis: FieldOrderBasis; pricedCount: number; platformPricingProfileId: string; heldByHand: number };

/** What tiering and pricing a synced field did, or why it did neither. */
export type SyncedFieldValuation =
  | { outcome: 'VALUED'; sportEventId: string; tiers: SyncedTiers; prices: SyncedPrices }
  | { outcome: 'SKIPPED'; reason: 'LOCKED' | 'NO_SLOT' | 'NO_FIELD' | 'NO_ORDER' | 'NOTHING_LEFT_TO_START' };

/**
 * Refuses a tier or price change once the slot's set is locked (#431, #2044: `isTierSetEditable`).
 * The field grid's price column goes through this too, so there is one lock rule.
 */
export function assertTierSetEditable(event: SportEventRow, slot: Pick<SportEventTierSlot, 'isTierSetSlot' | 'locksAt'>, now: Date): void {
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

/** The set of the slot played in a Season slot (#2044), as a slot route names it: its team set, or the player set it asks for (#2054). */
export interface SlotSetChoice { seasonSlotId: string; setKind?: TierSetKind }

/** A whole-Season tiered or budget contest as its pool is checked (#3075): its event, what it covers, its type. */
export interface SeasonPoolRequest {
  sportEventId: string;
  coveredSlotDefinitionIds: readonly string[];
  contestType: ContestType;
}

/**
 * Whether a whole-Season tiered or budget contest's pool is exactly the teams of its Season
 * (#3075, `seasonPoolOf`), with the teams that stop it named, for the refusal's log.
 */
export type SeasonPoolValue = SeasonPool;

/** The set a contest picks from, as Create contest's Set up reads it (`SportEventTierService.contestSets`, #4378). */
export interface ContestSet {
  /** How many each of its tiers holds, largest first: empty while it has no tiers, 0 for a tier with nobody in it. */
  tierSizes: number[];
  /** Whether it is priced, so a budget contest has a salary cap to pick under. */
  isPriced: boolean;
}

/** What a whole-Season pool is checked from (`seasonPoolValues`). */
export interface SeasonPoolReads {
  setSlots: Pick<EventSetSlotReads, 'findSetSlotOfEach'>;
  valuations: Pick<SportEventSlotParticipantValuationRepository, 'findSeasonPoolRows'>;
  seasonTeams: Pick<BracketSeatRepository, 'findSeasonTeamParticipantIds'>;
}

/**
 * For each whole-Season tiered or budget contest asked about (#3075), whether its pool can be
 * picked from (`seasonPoolOf`) in the team set of the slot the contest picks from
 * (`contestTierSetSlot`, its first covered slot holding one): every Season team valued there, and
 * every valued row a Season team's. An event holding no such set is not valued. Each answer
 * carries its request; a fixed number of reads however many: the events' slots, the chosen slots'
 * sets and their Seasons' teams. The one answer contest creation and the offerings both read.
 */
export async function seasonPoolValues<Request extends SeasonPoolRequest>(
  reads: SeasonPoolReads,
  requests: readonly Request[],
): Promise<Array<SeasonPoolValue & { request: Request }>> {
  if (requests.length === 0) return [];
  const slots = await reads.setSlots.findSetSlotOfEach(requests.map(({ sportEventId, coveredSlotDefinitionIds }) => ({ sportEventId, coveredSlotDefinitionIds, setKind: TierSetKind.FIELD })));
  const chosen = requests.map((request, index) => ({ request, slot: slots[index] }));
  const sets = await reads.valuations.findSeasonPoolRows([...new Set(chosen.flatMap(({ slot }) => (slot === undefined ? [] : [slot.id])))]);
  const teamsBySeason = await reads.seasonTeams.findSeasonTeamParticipantIds([...new Set([...sets.values()].map((set) => set.sportLeagueSeasonId))]);
  return chosen.map(({ request, slot }) => {
    const set = slot === undefined ? undefined : sets.get(slot.id);
    // No set to pick from: the pool holds no value at all.
    if (set === undefined) return { request, valued: false, unvaluedParticipantIds: [], outsideSeasonParticipantIds: [] };
    return { request, ...seasonPoolOf({ seasonTeamIds: teamsBySeason.get(set.sportLeagueSeasonId) ?? [], rows: set.rows }, request.contestType) };
  });
}

export interface SportEventTierServiceDeps {
  /** Whether the row's championship year takes no change any more (#4017): each root admin write here is refused then (`requireYearOpen`). */
  years: ChampionshipYearFrozenRead;
  /** Its events, their field versions, which every valuation write moves (#3688), and how many tiers a set has (#3988). */
  sportEvents: Pick<SportEventRepository, 'findRowById' | 'findSlotStartTiming' | 'findHandEntryState' | 'markFieldChanged' | 'countTiers'>;
  tiers: Pick<SportEventSlotTierRepository, 'countValuations' | 'createMany' | 'findByKeys' | 'findBySlot' | 'findBySlots' | 'findSlotId' | 'replace'>;
  /** Which of an event's slots hold a set, and what each was tiered and priced with (#3993). */
  setSlots: EventSetSlotReads;
  valuations: Pick<SportEventSlotParticipantValuationRepository, 'assignSlotPrices' | 'assignSlotTiers' | 'assignTiers' | 'findBySlot' | 'findBySlots' | 'findIdsOfRows' | 'findLastPlaces' | 'findPickValuesOfRows' | 'findSeasonPoolRows'>;
  /** The teams of a Season, which a whole-Season pool must hold exactly (#3075). */
  seasonTeams: SeasonPoolReads['seasonTeams'];
  /** The event's row lock (#3506), taken first in every unit that writes the event's tier sets or prices. */
  eventRows: Pick<SportEventRepository, 'lockForWrite'>;
  field: Pick<SportEventParticipantRepository, 'findBySportEvent' | 'findBySportEvents' | 'findCheapestOpenRows' | 'findPickSheetRows' | 'findPlayersBySportEvents' | 'updateMany'>;
  /** The event's games, which say who is out before a later slot (#2044). */
  eventGames: Pick<EventGamesReads, 'knockedOutBefore'>;
  /** The field's names, the order's last tie-break (#1807). */
  participants: Pick<SportLeagueParticipantRepository, 'findByIds'>;
  /** The players' stored ratings (#2028), read only for a profile that orders by RATING. */
  ratings: FieldRatingsReads;
  /** The event's sport league's tier profile (#1844), the layout auto-tiering fills. */
  platformTierProfiles: Pick<PlatformTierProfileRepository, 'findBySportLeague' | 'findById'>;
  /** The event's sport league's pricing profile (#1844), which prices a synced field never priced before. */
  platformPricingProfiles: Pick<PlatformPricingProfileRepository, 'findBySportLeague' | 'exists'>;
  /** The clock a slot's lock is judged passed by (#3078): a locked slot's set is fixed. */
  now: Clock;
  /**
   * A root admin's hand-placed tiers and hand-set prices (#3287): read standing under the event's
   * lock before the calculation writes, and closed when a tier replace drops their tier.
   */
  overrides: Pick<AdminOverrideRepository, 'standingOverridesToWrite' | 'standingTierPlacementsIn' | 'closeManyByAdmin'>;
  /** Records a hand placement's override beside its value, in the same unit of work. */
  entries: Pick<AdminOverrideEntries, 'lockFor' | 'recordMany'>;
  /** The findings about overrides the calculation met: a hand placement it differs from, a closed one. */
  overrideFindings: Pick<OverrideFindings, 'raiseOverrideFlags' | 'resolveOfClosedOverrides'>;
  logger?: FastifyBaseLogger;
}

/** Owns a slot's tier set, valuations, tiers and prices, and every read of them. */
export class SportEventTierService {
  /** The field step (#3688): each valuation write here gives its event a new field version, in its unit of work. */
  private readonly fieldVersions: EventFieldVersions;

  constructor(private readonly deps: SportEventTierServiceDeps) {
    this.fieldVersions = new EventFieldVersions({ sportEvents: deps.sportEvents });
  }

  /**
   * Each event's slot whose set a contest picks from (#2044), as `choice` names it, with what the
   * set was priced with. An event with no such slot is left out. A fixed number of reads however
   * many events.
   * Don't use for: a budget's cap (`salaryCaps`), the slots holding any set (`holdingSlots`), or a
   * slot route's Season slot (`requirePlayedInSlot`).
   */
  async tierSetSlots(sportEventIds: readonly string[], choice: ContestSetChoice | null): Promise<Map<string, ContestSetSlot>> {
    return choice === null ? new Map() : this.deps.setSlots.findContestSetSlots(sportEventIds, choice);
  }

  /** Whether each whole-Season tiered or budget contest's pool is valued (`seasonPoolValues`, #3075). */
  seasonPoolValues<Request extends SeasonPoolRequest>(requests: readonly Request[]): Promise<Array<SeasonPoolValue & { request: Request }>> {
    return seasonPoolValues(this.deps, requests);
  }

  /**
   * Each event's slots holding a tier set (#2044, `eventSlotSets`), in play order (its
   * tier-set slot is the one `isTierSetSlot` marks, `tierSetSlotOf`), and those holding a player
   * set (#2030, #2054, `holdsPlayerSet`); an event covering no slot has none of either. Takes the
   * events' Season slots, which the summary asking has read (`EventSetSlotReader.findShownTierSlots`).
   */
  async holdingSlots(seasonSlotsByEvent: ReadonlyMap<string, readonly SportLeagueSeasonSlot[]>): Promise<Map<string, { field: SportEventShownTierSlot[]; player: SportEventShownTierSlot[] }>> {
    const slotsByEvent = await this.deps.setSlots.findShownTierSlots(seasonSlotsByEvent);
    return new Map([...slotsByEvent].map(([sportEventId, slots]) => [sportEventId, {
      field: slots.filter((slot) => slot.holdsTierSet),
      player: slots.filter((slot) => slot.holdsPlayerSet),
    }]));
  }

  /** The event's tier-set slot (#2044) as its release checks read it (`EventSetSlotReader.findReleaseTierSlots`), null for one covering no slot. */
  async releaseSetSlot(sportEventId: string, seasonSlots: readonly SportLeagueSeasonSlot[]): Promise<SportEventTierSlot | null> {
    return tierSetSlotOf(await this.deps.setSlots.findReleaseTierSlots(sportEventId, seasonSlots)) ?? null;
  }

  /**
   * Each event's salary cap (#2050) in the set a contest picks from: the pricing of the slot
   * `choice` names, the one place a budget contest's cap is read, for its rules sentence, its
   * settings and its coverage check. It is never copied into a contest's rules, so a cap set again
   * before the set locks is the one every reader sees. An event whose slot is not priced, or that
   * covers none, is left out. A fixed number of reads however many events.
   * Don't use for: contests that choose differently (`salaryCapOfEach`), or a room or a pick change, whose set already carries its cap (`roomPickSet`, `getPickSheet`).
   */
  async salaryCaps(sportEventIds: readonly string[], choice: ContestSetChoice | null): Promise<Map<string, number>> {
    const slots = await this.tierSetSlots(sportEventIds, choice);
    return new Map([...slots].flatMap(([sportEventId, slot]): Array<[string, number]> => {
      const salaryCap = setSalaryCap(slot);
      return salaryCap === null ? [] : [[sportEventId, salaryCap]];
    }));
  }

  /**
   * The salary cap of the set each contest asked about picks from (`setSalaryCap`), in the order
   * asked, null where it is not priced: what a budget contest's rules are checked against. The
   * slots' read alone (`EventSetSlotReader.findSetSlotOfEach`), however many asks and however
   * differently they choose (#4416).
   * Don't use for: one choice made on several events (`salaryCaps`).
   */
  async salaryCapOfEach(asks: readonly ContestSetAsk[]): Promise<Array<number | null>> {
    const slots = asks.length === 0 ? [] : await this.deps.setSlots.findSetSlotOfEach(asks);
    return slots.map(setSalaryCap);
  }

  /** The one event's slot whose set a contest picks from (`tierSetSlots`), or undefined when it covers none. */
  private async contestSetSlot(sportEventId: string, choice: ContestSetChoice | null): Promise<ContestSetSlot | undefined> {
    return (await this.tierSetSlots([sportEventId], choice)).get(sportEventId);
  }

  /**
   * The event slot of the Season slot a slot route names (#3988), asked of the database by the two
   * ids. 404 SPORT_EVENT_SLOT_NOT_FOUND when the event is not played in it.
   * Don't use for: a write to the slot's set, whose own check also refuses a slot that is locked or
   * holds no set (`requireEditableSet`).
   */
  async requirePlayedInSlot(sportEventId: string, seasonSlotId: string): Promise<string> {
    const slotId = await this.deps.tiers.findSlotId(sportEventId, seasonSlotId);
    if (slotId === null) throw notPlayedInSlot(sportEventId, seasonSlotId);
    return slotId;
  }

  /**
   * The tier definitions of the set `choice` names, in tier order, for the root admin's tier list
   * routes. 404 SPORT_EVENT_SLOT_NOT_FOUND for a Season slot the event is not played in.
   * Don't use for: counting tiers (`countTiersOfSet`), checking that the event is played in the
   * slot (`requirePlayedInSlot`), or who is placed in the tiers (`getEffectiveTiersForSportEvents`).
   */
  async listTiers(sportEventId: string, choice: SlotSetChoice): Promise<SetTier[]> {
    const { seasonSlotId, setKind = TierSetKind.FIELD } = choice;
    const slotId = await this.requirePlayedInSlot(sportEventId, seasonSlotId);
    return setTiers({ sportEventId, seasonSlotId }, await this.deps.tiers.findBySlot(slotId, setKind));
  }

  /**
   * How many tiers the set a contest picks from has (#3988): what its rules sentence says and how
   * many picks a draft's reminder counts to. A count in the database, never the tier rows; 0 when
   * the event covers no such slot or its set has no tiers.
   * Don't use for: the tiers themselves (`listTiers`), or how many are placed in each (`tierSizes`).
   */
  async countTiersOfSet(sportEventId: string, choice: ContestSetChoice | null): Promise<number> {
    if (choice === null) return 0;
    return itemAt(await this.countTiersOfSets([{ sportEventId, choice }]), 0, 'tier count');
  }

  /**
   * `countTiersOfSet` for several contests' sets at once (#4159), one count per ask in the order
   * given: the settled lineup boards of a cup's contests, built together. The slots' read
   * (`EventSetSlotReader.findSetSlotOfEach`) and one count, however many asks.
   * Don't use for: one contest's set (`countTiersOfSet`).
   */
  async countTiersOfSets(asks: readonly { sportEventId: string; choice: ContestSetChoice }[]): Promise<number[]> {
    const slots = await this.deps.setSlots.findSetSlotOfEach(asks.map(({ sportEventId, choice }) => ({ sportEventId, ...choice })));
    const chosen = asks.map(({ choice }, index) => ({ setKind: choice.setKind, slot: slots.at(index) }));
    const slotIds = [...new Set(chosen.flatMap(({ slot }) => (slot === undefined ? [] : [slot.id])))];
    if (slotIds.length === 0) return asks.map(() => 0);
    const counts = await this.deps.sportEvents.countTiers(slotIds, [...new Set(chosen.map(({ setKind }) => setKind))]);
    return chosen.map(({ setKind, slot }) => (slot === undefined ? 0 : counts.get(setKind)?.get(slot.id) ?? 0));
  }

  /**
   * The set each contest asked about picks from, each answer carrying its ask (#4378): how many each of its
   * tiers holds, and whether it is priced; no tiers and not priced where the event has no such set.
   * The slots' read (`EventSetSlotReader.findSetSlotOfEach`), one count of the tiers and one of who
   * is placed in them, however many asks, and none for no ask.
   * Use for: Create contest's Set up, where several setups on one event pick from different sets.
   * Don't use for: a contest's own tiers (`tierSizes`) or cap (`salaryCaps`), or who is in a tier
   * (`roomPickSet`).
   */
  async contestSets<Ask extends ContestSetAsk>(asks: readonly Ask[]): Promise<Array<ContestSet & { ask: Ask }>> {
    if (asks.length === 0) return [];
    const { chosen, sets } = await this.setsPickedFrom(asks);
    const slotIds = [...new Set(sets.flatMap((set) => set.slotIds))];
    const sizes = await this.tierSizesOfSets(sets, slotIds.length === 0 ? new Map() : await this.deps.sportEvents.countTiers(slotIds, sets.map(({ setKind }) => setKind)));
    return chosen.map(({ ask, setKind, slot }) => ({
      ask,
      tierSizes: slot === undefined ? [] : sizes.get(setKind)?.get(slot.id) ?? [],
      isPriced: setSalaryCap(slot) !== null,
    }));
  }

  /** The slot whose set each contest asked about picks from, and those slots by set kind, each once. */
  private async setsPickedFrom<Ask extends ContestSetAsk>(asks: readonly Ask[]) {
    const slots = await this.deps.setSlots.findSetSlotOfEach(asks);
    const chosen = asks.map((ask, index) => ({ ask, setKind: ask.setKind, slot: slots.at(index) }));
    const sets = [...new Set(asks.map(({ setKind }) => setKind))].map((kind) => ({
      setKind: kind,
      slotIds: [...new Set(chosen.flatMap(({ setKind, slot }) => (slot === undefined || setKind !== kind ? [] : [slot.id])))],
    }));
    return { chosen, sets };
  }

  /**
   * How many of the field each tier of these slots' sets holds (#2107, #2054), largest first: what
   * the picks per tier allowed (`tieredRosterChoices`) and the tier count need. The caller has
   * counted the tiers (`tierCounts`, by set kind then slot), so it is one grouped count of who is
   * placed, however many slots and kinds. By set kind, then slot id. A slot with no tiers has an
   * empty list; an empty tier counts 0.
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

  /**
   * The tier sizes of the set each contest asked about picks from, largest first, in the order asked:
   * what its picks per tier are checked against. None where the event has no such set. The slots'
   * read, the tiers of each kind of set asked about (the read a contest's reply makes too,
   * remembered for the request) and one count of who is placed, however many asks and however
   * differently they choose their slots (#4416).
   * Don't use for: setups whose tiers the reply does not read, or whether a set is priced (`contestSets`).
   */
  async tierSizes(asks: readonly ContestSetAsk[]): Promise<number[][]> {
    if (asks.length === 0) return [];
    const { chosen, sets } = await this.setsPickedFrom(asks);
    const tierCounts = new Map(await Promise.all([this.tierCountsOf(TierSetKind.FIELD, sets), this.tierCountsOf(TierSetKind.PLAYER, sets)]));
    const sizes = await this.tierSizesOfSets(sets, tierCounts);
    return chosen.map(({ setKind, slot }) => (slot === undefined ? [] : sizes.get(setKind)?.get(slot.id) ?? []));
  }

  /** How many tiers each of the slots' sets of the kind holds, from the tiers a contest's reply reads too; no read when none is asked about. */
  private async tierCountsOf(kind: TierSetKind, sets: ReadonlyArray<{ setKind: TierSetKind; slotIds: readonly string[] }>): Promise<[TierSetKind, ReadonlyMap<string, number>]> {
    const slotIds = sets.find(({ setKind }) => setKind === kind)?.slotIds ?? [];
    const tiers = slotIds.length === 0 ? [] : await this.deps.tiers.findBySlots(slotIds, kind);
    return [kind, new Map(slotIds.map((slotId) => [slotId, tiers.filter((tier) => tier.sportEventSlotId === slotId).length]))];
  }

  /**
   * New events' default tiers, every event's in one insert (#1253), on each slot holding a set
   * (#2044, `eventSlotSets`): its sport league's tier profile's count (#1844: the College Football Playoff's six,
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
      this.deps.setSlots.findTierSlots(sportEventIds),
    ]);
    if (!profile) {
      throw new SportEventError(`Tier profile ${sportLeague.platformTierProfileId} of sport league ${sportLeague.id} was not found.`, 'PLATFORM_TIER_PROFILE_NOT_FOUND', 404);
    }
    const tierCount = tierCountOf(profile);
    const tiers = Array.from({ length: tierCount }, (_, index) => ({ tierKey: `tier-${index + 1}`, tierNumber: index + 1 }));
    // Every slot holding a set gets the defaults (`eventSlotSets`), a later one too (#2044).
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

  /**
   * The set a contest's pick room shows (#2044, #2030): the tiers of the slot `choice` names with
   * who is placed in each, every valued row's tier and price, and the salary cap. `field` is the
   * set's rows, which the room has already read (the event's player rows for a PLAYER set, its
   * field otherwise), so they are not read again (#1196). A contest that picks from no set
   * (`contestSetChoice` answers null, a random draw's) has no tiers, values or cap, and reads none.
   * Don't use for: a setup's preview (`previewPickSet`), a pick change (`getPickSheet`), several
   * events' tiers (`getEffectiveTiersForSportEvents`), or the cap alone (`salaryCaps`).
   */
  async roomPickSet(sportEventId: string, field: readonly SportEventParticipant[], choice: ContestSetChoice | null): Promise<PickSet> {
    if (choice === null) return NO_PICK_SET;
    return this.pickSetOf(await this.contestSetSlot(sportEventId, choice), choice.setKind, field);
  }

  /**
   * The set a roster setup's preview shows before its contest exists (#1612), so nothing is covered
   * yet: `roomPickSet`'s answer for the event's own tier-set slot's team set. `field` is the
   * event's field, already read.
   * Don't use for: a contest's room (`roomPickSet`), which picks from the first slot it covers.
   */
  async previewPickSet(sportEventId: string, field: readonly SportEventParticipant[]): Promise<PickSet> {
    return this.pickSetOf(await this.contestSetSlot(sportEventId, OWN_TEAM_SET), TierSetKind.FIELD, field);
  }

  /** The slot's set of `setKind` as a roster is picked from it: one read each of its tiers and its valuations. */
  private async pickSetOf(slot: ContestSetSlot | undefined, setKind: TierSetKind, field: readonly SportEventParticipant[]): Promise<PickSet> {
    if (slot === undefined) return NO_PICK_SET;
    const [slotTiers, valuations] = await Promise.all([
      this.deps.tiers.findBySlot(slot.id, setKind),
      this.deps.valuations.findBySlot(slot.id, setKind),
    ]);
    const tiers = setTiers(slot, slotTiers);
    const participantIdByEntry = new Map(field.map((entry) => [entry.id, entry.participantId]));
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
   * The set a pick change is judged against (#3973): the slot's set `choice` names, its tiers and
   * its salary cap, and which rows are on it (the event's player rows for a PLAYER set, its team
   * rows otherwise). No row is read here: a pick change reads the rows it checks by id
   * (`getPickSheetRows`). Two statements however large the field: the event's slots and the set's
   * tiers. An event holding no set, and a contest that picks from none, answer no tiers and no cap.
   * Use it for: `EntryPickChangeService`'s select and unselect, and nothing else.
   * Don't use it for: the selection room (`roomPickSet`) or a pick preview (`previewPickSet`),
   * which show the field by name, or anything shown on a screen.
   */
  async getPickSheet(sportEventId: string, choice: ContestSetChoice | null): Promise<PickSheet> {
    const slot = await this.contestSetSlot(sportEventId, choice);
    // A contest that picks from no set is judged against the event's own field rows, untiered.
    const setKind = choice?.setKind ?? TierSetKind.FIELD;
    const slotTiers = slot === undefined ? [] : await this.deps.tiers.findBySlot(slot.id, setKind);
    return {
      scope: { sportEventId, setKind, sportEventSlotId: slot?.id ?? null },
      tiers: slot === undefined ? [] : setTiers(slot, slotTiers),
      salaryCap: slot?.pricing?.salaryCap ?? null,
    };
  }

  /**
   * The named rows of a pick sheet (#3973), each with its tier and price in the set; an id that is
   * not a row of the sheet is left out. One statement, growing with the ids asked, never the field.
   * Use it for: a pick change's picked row, and the rows its entry holds read under the entry's lock.
   * Don't use it for: a budget's cheapest open places (`getCheapestOpenRows`), or the room.
   */
  async getPickSheetRows(sheet: PickSheet, ids: readonly string[]): Promise<PickSheetRow[]> {
    return pickSheetRows(sheet, await this.deps.field.findPickSheetRows({ ...sheet.scope, ids }));
  }

  /**
   * The cheapest rows of a pick sheet still open to an entry (#3973): in the field, priced, not
   * among `excludingIds`, cheapest first, at most `limit`. What a budget lineup's cheapest fill of
   * its `limit` open places reads. One statement; none for a sheet with no set or no open place.
   * Use it for: a budget pick change's lineup summary.
   * Don't use it for: the rows a pick change checks (`getPickSheetRows`), or the room's field.
   */
  async getCheapestOpenRows(sheet: PickSheet, excludingIds: readonly string[], limit: number): Promise<PickSheetRow[]> {
    return pickSheetRows(sheet, await this.deps.field.findCheapestOpenRows({ ...sheet.scope, excludingIds, limit }));
  }

  /**
   * Each event's tiers, with who is placed in each, in the set a contest picks from: what contest
   * management shows a tiered contest inherits (#1201). One read of the slots' tiers, valuations
   * and the events' fields however many events, keyed by event; an event with no tiers has an
   * empty list.
   * Don't use for: a pick room (`roomPickSet`), or how many tiers there are (`countTiersOfSet`).
   */
  async getEffectiveTiersForSportEvents(sportEventIds: readonly string[], choice: ContestSetChoice | null): Promise<Map<string, SportEventTierGroup[]>> {
    if (choice === null) return new Map(sportEventIds.map((sportEventId) => [sportEventId, []]));
    const slots = await this.tierSetSlots(sportEventIds, choice);
    const slotIds = [...slots.values()].map((slot) => slot.id);
    const [tiers, valuations, fieldRows] = await Promise.all([
      this.deps.tiers.findBySlots(slotIds, choice.setKind),
      this.deps.valuations.findBySlots(slotIds, choice.setKind),
      this.setRows(sportEventIds, choice.setKind),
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
   * Don't use for: one entry's few picks in one event (`pickValuesOfRows`).
   */
  async pickValuesForSportEvents(sportEventIds: readonly string[], choice: ContestSetChoice | null): Promise<Map<string, EventPickValues>> {
    if (choice === null) return new Map();
    const slots = await this.tierSetSlots(sportEventIds, choice);
    const slotIds = [...slots.values()].map((slot) => slot.id);
    const [tiers, valuations] = await Promise.all([
      this.deps.tiers.findBySlots(slotIds, choice.setKind),
      this.deps.valuations.findBySlots(slotIds, choice.setKind),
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
   * The pick values of one entry's picked rows in one event (#4096), with the set's salary cap: what
   * its opened leaderboard row shows beside each pick. Null for an event with no set. Reads the
   * named rows' values and no other's.
   * Don't use for: every valued row of an event (`pickValuesForSportEvents`).
   */
  async pickValuesOfRows(sportEventId: string, choice: ContestSetChoice | null, sportEventParticipantIds: readonly string[]): Promise<EventPickValues | null> {
    if (choice === null) return null;
    const slot = await this.contestSetSlot(sportEventId, choice);
    if (slot === undefined) return null;
    const values = await this.deps.valuations.findPickValuesOfRows(slot.id, choice.setKind, sportEventParticipantIds);
    return {
      salaryCap: slot.pricing?.salaryCap ?? null,
      byRowId: new Map(values.map(({ sportEventParticipantId, tierNumber, price }) => [sportEventParticipantId, { tierNumber, price }])),
    };
  }

  /**
   * The rows a set's valuations are of: the events' player rows for a PLAYER set (#2030), whose
   * valuations are never of a field row, and their fields otherwise.
   */
  private setRows(sportEventIds: readonly string[], setKind: TierSetKind): Promise<SportEventParticipant[]> {
    return setKind === TierSetKind.PLAYER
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
  async autoAssignTiers(input: { sportEventId: string; seasonSlotId?: string; tierSize?: number }): Promise<void> {
    const { event, slot, standing } = await this.requireEditableSetWithOverrides(input.sportEventId, input.seasonSlotId);
    const profile = await this.requirePlatformTierProfile(event);
    if (input.tierSize !== undefined && profile.type === TierProfileType.RANGES) {
      throw new SportEventError(
        `Sport event ${event.id}'s league lays its tiers out by ranges, which have no tier size.`,
        'TIER_SIZE_NOT_FOR_RANGES',
        422,
      );
    }
    const field = await this.deps.field.findBySportEvent(event.id);
    if (await this.placeFieldInTiers(event, slot, field, standing, { unordered: 'REFUSE', tierSize: input.tierSize, profile })) await this.fieldVersions.record([slot.sportEventId]);
  }

  /**
   * `autoAssignTiers`' placement, for a set already checked editable. `unordered` says what a field
   * with none of the profile's order values does: the button refuses it (409), while a tier list
   * save, which only places again what it can, leaves the field as it is. `standing`: the event's
   * standing tier and price overrides, read under its lock as the write began. `profile`: the
   * tier profile of the event's league, which the caller reads.
   */
  private async placeFieldInTiers(event: SportEventRow, slot: SportEventTierSlot, field: readonly SportEventParticipant[], standing: readonly StandingAdminOverride[], options: { unordered: 'REFUSE' | 'LEAVE'; tierSize?: number; profile: PlatformTierProfile }): Promise<boolean> {
    const { tierSize, profile } = options;
    const tiers = await this.deps.tiers.findBySlot(slot.id, TierSetKind.FIELD);
    if (tiers.length === 0) {
      this.deps.logger?.warn({ sportEventId: event.id }, 'Cannot auto-assign tiers — the event has no tiers yet');
      return false;
    }
    const knockedOut = await this.knockedOutEntering(event.id, slot);
    const order = await this.orderedActiveField(event.id, field, profile.sources, knockedOut);
    if (order === 'NO_FIELD') {
      this.deps.logger?.warn({ sportEventId: event.id }, 'Cannot auto-assign tiers — the event has no active field participants');
      return false;
    }
    if (order === 'NO_ORDER' && options.unordered === 'LEAVE') {
      this.deps.logger?.warn({ sportEventId: event.id }, 'Cannot auto-assign tiers — the field has none of the values its profile orders by');
      return false;
    }
    const { ordered, source, firstSource } = requireFieldOrder(order, event.id);
    const { placements: calculated, tierSettings } = tierPlacements(profile, tiers, ordered, firstSource, source, tierSize);
    const { spread } = tierSettings;
    // A hand-placed row keeps its tier and place (#3287); every other row takes the calculation's.
    const overrides = await this.valuationOverridesOf(slot, standing, tiers);
    const placements = overrides.tierPlacements(calculated);
    await this.deps.valuations.assignSlotTiers({ slot, tierSettings, assignments: placements, write: overrides.writeOf(FactCalculation.FIELD_TIERING, this.deps.now()) });
    await this.reportOverrides(event, overrides);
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
    return true;
  }

  /**
   * What replacing the slot's tiers with `tiers` does to the hand placements (#3287, #3300): each
   * row a root admin placed in a tier the new list drops, by row, which the replace returns to the
   * tiering calculation. Read before the replace, so its confirm says what it drops. Nothing is
   * written, so a locked set may be read too.
   */
  async replaceTiersConsequence(input: { sportEventId: string; seasonSlotId?: string; tierKeys: readonly string[] }): Promise<DroppedHandPlacement[]> {
    const { slot } = await this.requireSet(input.sportEventId, input.seasonSlotId);
    return (await this.droppedHandPlacements(slot, input.tierKeys)).map(({ dropped }) => dropped);
  }

  /**
   * Replaces the event's tier definitions, its optional override of the tiers it copied from its
   * sport league's tier profile, and places the field in the new tiers at once, as Auto-assign
   * tiers would (#3287). A hand placement in a tier the new list keeps holds; one in a tier it
   * drops closes in the admin's name (`replaceTiersConsequence` says which), and its row is placed
   * by the calculation with the rest.
   */
  async replaceTiers(input: {
    sportEventId: string;
    seasonSlotId?: string;
    tiers: readonly SportEventSlotTierDefinition[];
    admin: { userId: string };
  }): Promise<void> {
    const { event, slot, standing } = await this.requireEditableSetWithOverrides(input.sportEventId, input.seasonSlotId);
    const dropped = await this.droppedHandPlacements(slot, input.tiers.map((tier) => tier.tierKey));
    // A save that ends no hand placement closes nothing and resolves nothing.
    if (dropped.length > 0) {
      const at = this.deps.now();
      await this.deps.overrides.closeManyByAdmin(dropped.map(({ overrideId, dropped: { tierKey } }) => ({
        overrideId,
        close: { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: input.admin.userId, closedAt: at, closedValue: TIER.toStored(tierKey) },
      })));
      await this.deps.overrideFindings.resolveOfClosedOverrides(dropped.map(({ overrideId }) => overrideId));
    }
    await this.deps.tiers.replace(slot.id, input.tiers);
    // The new tiers, any closed hand placement and the placing below move the field once.
    await this.fieldVersions.record([slot.sportEventId]);
    this.deps.logger?.info(
      { sportEventId: input.sportEventId, sportEventSlotId: slot.id, tierCount: input.tiers.length, droppedHandPlacements: dropped.length },
      'Replaced tier definitions',
    );
    // A second write: should it fail, the new tiers stand with the field partly untiered, which the
    // next Auto-assign tiers or field sync places again. A field with no order is left as it is.
    const closed = new Set(dropped.map(({ overrideId }) => overrideId));
    const field = await this.deps.field.findBySportEvent(event.id);
    await this.placeFieldInTiers(event, slot, field, standing.filter((override) => !closed.has(override.id)), { unordered: 'LEAVE', profile: await this.requirePlatformTierProfile(event) });
  }

  /** The standing hand placements of the slot's set in a tier `tierKeys` no longer names, each with its override: one read. */
  private async droppedHandPlacements(slot: SportEventTierSlot, tierKeys: readonly string[]): Promise<Array<{ overrideId: string; dropped: DroppedHandPlacement }>> {
    const kept = new Set(tierKeys);
    // Read without a lock, so the preview reads it too: the replace holds the event's lock already.
    const placements = await this.deps.overrides.standingTierPlacementsIn(slot.sportEventId, slot.id);
    return placements.flatMap(({ overrideId, sportEventParticipantId, tierKey }) => (kept.has(tierKey) ? [] : [{ overrideId, dropped: { sportEventParticipantId, tierKey } }]));
  }

  /**
   * The drag-and-drop save: the full desired placement, applied all or none so a dropped request
   * never leaves a half-moved field. Each row it moves to another tier is a hand placement
   * (#3287): an `AdminOverride` on the row's valuation, with the save's one note, holds it against
   * the tiering calculation until it agrees or the override is removed. A row left in its tier is
   * not an entry, whatever its place. On an event that is not a test event a save that moves a row
   * needs a note (422 ADMIN_OVERRIDE_NOTE_REQUIRED).
   */
  async replaceTierAssignments(input: {
    sportEventId: string;
    seasonSlotId?: string;
    assignments: ReadonlyArray<{ sportEventParticipantId: string; tierKey: string; tierOrderIndex: number }>;
    admin: { userId: string; note: string | null };
  }): Promise<void> {
    const lock = await this.deps.entries.lockFor(VALUATION_FACTS, { sportEventId: input.sportEventId });
    const { slot } = await this.requireEditableSet(input.sportEventId, input.seasonSlotId);
    const [tiers, field, valuations] = await Promise.all([
      this.deps.tiers.findBySlot(slot.id, TierSetKind.FIELD),
      this.deps.field.findBySportEvent(input.sportEventId),
      this.deps.valuations.findBySlot(slot.id, TierSetKind.FIELD),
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
        `Not on sport event ${input.sportEventId}'s field: ${notOnField.map((id) => id).join(', ')}.`,
        'EVENT_PARTICIPANT_NOT_FOUND',
        404,
      );
    }
    const keyOf = new Map(tiers.map((tier) => [tier.id, tier.tierKey]));
    const storedKeyOf = new Map(valuations.map((valuation) => [valuation.sportEventParticipantId, valuation.sportEventSlotTierId === null ? null : keyOf.get(valuation.sportEventSlotTierId) ?? null]));
    // Only a row moved to another tier is an entry: one left in its tier is skipped, not refused.
    const moved = input.assignments.filter((assignment) => storedKeyOf.get(assignment.sportEventParticipantId) !== assignment.tierKey);
    // A row out of the field keeps the tier it held when it left; it is moved by no one (#3708).
    const outOfField = new Set(field.filter((entry) => !isInField(entry)).map((entry) => entry.id));
    const movedOut = moved.filter((assignment) => outOfField.has(assignment.sportEventParticipantId)).map((assignment) => assignment.sportEventParticipantId);
    if (movedOut.length > 0) throw notInFieldError(input.sportEventId, movedOut);
    const source = moved.length === 0 ? null : await this.handSourceOf(input.sportEventId, input.admin, 'Moving a participant to another tier needs a note saying why.');
    const entered = source === null ? [] : await this.decideTierEntries(slot, moved, storedKeyOf, valuations);

    await this.deps.valuations.assignTiers(slot, input.assignments.map((assignment) => ({
      sportEventParticipantId: assignment.sportEventParticipantId,
      sportEventSlotTierId: tierIdByKey.get(assignment.tierKey) as string,
      tierOrderIndex: assignment.tierOrderIndex,
    })));
    await this.fieldVersions.record([slot.sportEventId]);
    if (source !== null && entered.length > 0) {
      // A row placed for the first time has its valuation only now: the overrides are keyed by it.
      const valuationIdOf = await this.deps.valuations.findIdsOfRows(slot.id, TierSetKind.FIELD, entered.map(({ sportEventParticipantId }) => sportEventParticipantId));
      await this.deps.entries.recordMany(lock, entered.map(({ sportEventParticipantId, decision }) => ({
        subject: { fact: AdminOverrideFact.SLOT_VALUATION_TIER, subjectId: requireValuationId(valuationIdOf, sportEventParticipantId) },
        decision,
      })), source, this.deps.now());
    }

    this.deps.logger?.info(
      { sportEventId: input.sportEventId, sportEventSlotId: slot.id, assignedCount: input.assignments.length, placedByHand: entered.length },
      'Replaced tier assignments',
    );
  }

  /** Each moved row's hand placement, decided as an admin's entry against the override that stands on it. */
  private async decideTierEntries(
    slot: SportEventTierSlot,
    moved: ReadonlyArray<{ sportEventParticipantId: string; tierKey: string }>,
    storedKeyOf: ReadonlyMap<string, string | null>,
    valuations: readonly SportEventSlotParticipantValuation[],
  ): Promise<Array<{ sportEventParticipantId: string; decision: Extract<AdminEntryDecision, { refused: null }> }>> {
    const standing = await standingOverridesToWrite(this.deps.overrides, [AdminOverrideFact.SLOT_VALUATION_TIER], { sportEventId: slot.sportEventId });
    const valuationIdOf = new Map(valuations.map((valuation) => [valuation.sportEventParticipantId, valuation.id]));
    return moved.map(({ sportEventParticipantId, tierKey }) => {
      const valuationId = valuationIdOf.get(sportEventParticipantId);
      const decision = decideAdminEntry(TIER, standing.find((override) => override.subjectId === valuationId) ?? null, storedKeyOf.get(sportEventParticipantId) ?? null, tierKey, null);
      // A moved row's tier differs from the one it holds, and an admin may always place a row.
      if (decision.refused !== null) throw new Error(`Field row ${sportEventParticipantId}'s move to tier ${tierKey} was refused as ${decision.refused}.`);
      return { sportEventParticipantId, decision };
    });
  }

  /** Who writes a hand placement: the root admin with their note (422 without one), on every event (#3870). */
  private handSourceOf(sportEventId: string, admin: { userId: string; note: string | null }, noNoteMessage: string): Promise<AdminFactSource> {
    return handFactSourceOf(this.deps.sportEvents, sportEventId, admin, noNoteMessage);
  }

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
    const [field, knockedOut] = await Promise.all([this.deps.field.findBySportEvent(sportEventId), this.knockedOutEntering(sportEventId, slot)]);
    const fieldSize = this.activeField(field, knockedOut).length;
    return fieldSize === 0
      ? { activeParticipantCount: 0, bestPrice: null, worstPrice: null }
      : { activeParticipantCount: fieldSize, bestPrice: priceOnBudgetCurve(pricing, 0, fieldSize), worstPrice: priceOnBudgetCurve(pricing, fieldSize - 1, fieldSize) };
  }

  /**
   * Prices the active field on the budget curve (#93) with `pricing`'s values, in the field's one
   * order, the same auto-assigned tiers use (#1807), and records those values and their profile on
   * the event's tier-set slot (#2044), in one write. A separate, later action from seeding (plans/124
   * §4.7a), repeatable with other values until release. Tiers are untouched. 422
   * PRICING_CONFIG_INVALID when the values contradict each other; 404
   * PLATFORM_PRICING_PROFILE_NOT_FOUND when the profile named is not one.
   */
  async autoAssignPrices(input: { sportEventId: string; seasonSlotId?: string; pricing: SlotPricing }): Promise<void> {
    const { sportEventId, pricing } = input;
    const { event, slot, standing } = await this.requireEditableSetWithOverrides(sportEventId, input.seasonSlotId);
    const problem = findBudgetPricingProblem(pricing);
    if (problem) {
      throw new SportEventError(problem, 'PRICING_CONFIG_INVALID', 422);
    }
    if (!(await this.deps.platformPricingProfiles.exists(pricing.platformPricingProfileId))) {
      throw new SportEventError(`Pricing profile ${pricing.platformPricingProfileId} was not found.`, 'PLATFORM_PRICING_PROFILE_NOT_FOUND', 404);
    }
    const [{ sources }, knockedOut] = await Promise.all([this.requirePlatformPricingProfile(event), this.knockedOutEntering(sportEventId, slot)]);
    const field = await this.deps.field.findBySportEvent(sportEventId);
    const order = await this.orderedActiveField(sportEventId, field, sources, knockedOut);
    if (order === 'NO_FIELD') {
      this.deps.logger?.warn({ sportEventId }, 'Cannot auto-assign prices — the event has no active field participants');
      return;
    }
    const { ordered, source } = requireFieldOrder(order, sportEventId);
    // A hand-set price holds (#3287); every other row takes the calculation's.
    // A price is decided without the set's tiers.
    const overrides = await this.valuationOverridesOf(slot, standing, []);
    const assignments = overrides.pricePlacements(pricePlacements(ordered, source, pricing));
    await this.deps.valuations.assignSlotPrices({ slot, pricing, assignments, write: overrides.writeOf(FactCalculation.FIELD_PRICING, this.deps.now()) });
    await this.fieldVersions.record([slot.sportEventId]);
    await this.reportOverrides(event, overrides);

    this.deps.logger?.info(
      { sportEventId, sportEventSlotId: slot.id, source, platformPricingProfileId: pricing.platformPricingProfileId, salaryCap: pricing.salaryCap, pricedCount: assignments.length },
      'Auto-assigned prices',
    );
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
    await this.deps.eventRows.lockForWrite([sportEventId]);
    const event = await this.deps.sportEvents.findRowById(sportEventId);
    if (!event) return { outcome: 'SKIPPED', reason: 'NO_EVENT' };
    const now = this.deps.now();
    if (event.status === SportEventStatus.DRAFT) {
      const timing = await this.deps.sportEvents.findSlotStartTiming(event.id);
      if (timing !== null && !hasSlotLeftToStart(timing.slots, { ...event, kindSyncProviders: timing.kindSyncProviders }, timing.timeZone, now)) return { outcome: 'SKIPPED', reason: 'NOTHING_LEFT_TO_START' };
    }
    const slots = (await this.deps.setSlots.findTierSlots([event.id])).get(event.id) ?? [];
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
  private async valueSlot(event: SportEventRow, slot: SportEventTierSlot): Promise<SyncedFieldValuation> {
    const now = this.deps.now();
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
    const field = await this.deps.field.findBySportEvent(event.id);
    const [tierOrder, priceOrder, tiers, valuations, standing] = await Promise.all([
      this.orderedActiveField(event.id, field, platformTierProfile.sources, knockedOut),
      this.orderedActiveField(event.id, field, platformPricingProfile.sources, knockedOut),
      this.deps.tiers.findBySlot(slot.id, TierSetKind.FIELD),
      this.deps.valuations.findBySlot(slot.id, TierSetKind.FIELD),
      // Read under the event's lock, which `valueSyncedField` took first.
      standingOverridesToWrite(this.deps.overrides, VALUATION_FACTS, { sportEventId: event.id }),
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
    if (tiers.length === 0) {
      tiersResult = { result: 'NO_TIERS' };
    } else {
      // A hand-placed row keeps its tier (#3287): the calculation is decided against its override, row by row.
      const tierOverrides = new ValuationOverrides(standing, valuations, tiers);
      const { placements: calculated, tierSettings } = tierPlacements(platformTierProfile, tiers, ordered, tierOrder.firstSource, source);
      const placements = tierOverrides.tierPlacements(calculated);
      const unchanged = tieredWithProfileAlone(slot, platformTierProfile, tierSettings.spread) && tierOverrides.effects.length === 0 && placements.every((placement) => {
        const current = stored.get(placement.sportEventParticipantId);
        return (current?.sportEventSlotTierId ?? null) === placement.sportEventSlotTierId
          && current?.tierOrderIndex === placement.tierOrderIndex
          && current.tierAssignedSource === placement.source;
      });
      if (!unchanged) {
        await this.deps.valuations.assignSlotTiers({ slot, tierSettings, assignments: placements, write: tierOverrides.writeOf(FactCalculation.FIELD_TIERING, now) });
        await this.fieldVersions.record([slot.sportEventId]);
      }
      await this.reportOverrides(event, tierOverrides);
      tiersResult = { result: unchanged ? 'UNCHANGED' : 'MADE', basis, tierCount: tiers.length, heldByHand: calculated.length - placements.length };
    }

    // A hand-set price holds the same way.
    const priceOverrides = new ValuationOverrides(standing, valuations, tiers);
    const calculatedPrices = pricePlacements(priceOrder.ordered, priceOrder.source, pricing);
    const assignments = priceOverrides.pricePlacements(calculatedPrices);
    const pricesUnchanged = slot.pricing !== null && priceOverrides.effects.length === 0 && assignments.every((assignment) => {
      const current = stored.get(assignment.sportEventParticipantId);
      return current?.price === assignment.price && current.priceAssignedSource === assignment.source;
    });
    if (!pricesUnchanged) {
      await this.deps.valuations.assignSlotPrices({ slot, pricing, assignments, write: priceOverrides.writeOf(FactCalculation.FIELD_PRICING, now) });
      await this.fieldVersions.record([slot.sportEventId]);
    }
    await this.reportOverrides(event, priceOverrides);
    const pricesResult: SyncedPrices = { result: pricesUnchanged ? 'UNCHANGED' : 'MADE', basis: priceOrder.basis, pricedCount: assignments.length, platformPricingProfileId: pricing.platformPricingProfileId, heldByHand: calculatedPrices.length - assignments.length };

    this.deps.logger?.info(
      { sportEventId: event.id, sportEventSlotId: slot.id, basis, tiers: tiersResult, prices: pricesResult, fieldSize: ordered.length },
      'Tiered and priced a synced field',
    );
    return { outcome: 'VALUED', sportEventId: event.id, tiers: tiersResult, prices: pricesResult };
  }

  /**
   * Calculates one row's tier or price again (#3287): what follows the removal of the override that
   * held it by hand, in the removal's unit of work and under the event's lock it took. The tier is
   * the one the tiering calculation places the row in with the layout the set was last tiered
   * with, the price the one the pricing calculation gives it with the set's pricing; only this row
   * is written. A row the calculation does not place (out of the active field, or a field with no
   * order) keeps the value it holds.
   */
  async recalculateValuation(where: ValuationAt, fact: ValuationFact, at: Date): Promise<void> {
    const { event, slot } = await this.requireSet(where.sportEventId, where.seasonSlotId);
    await this.recalculateRow(event, slot, where, fact, at);
    // The removal closed a hand value the field shows, so the field moves whether or not the
    // calculation placed the row (#3688): a row it leaves keeps its value but no longer by hand.
    await this.fieldVersions.record([slot.sportEventId]);
  }

  /** The tier size the slot's set was last tiered with: the one it records, else its profile's own; none for ranges, an even spread or a set never tiered. */
  private async recordedTierSize(settings: SlotTierSettings | null, leagueProfile: PlatformTierProfile): Promise<number | undefined> {
    if (settings === null) return undefined;
    const profile = settings.platformTierProfileId === leagueProfile.id ? leagueProfile : await this.deps.platformTierProfiles.findById(settings.platformTierProfileId);
    if (profile === null) return undefined;
    const layout = slotTierLayoutOf(profile, settings.tierSize, settings.spread);
    return layout.type === TierProfileType.EQUAL_GROUPS ? layout.tierSize ?? undefined : undefined;
  }

  /** `recalculateValuation`'s write: the row's calculated tier or price, or nothing when the calculation does not place it. */
  private async recalculateRow(event: SportEventRow, slot: SportEventTierSlot, where: ValuationAt, fact: ValuationFact, at: Date): Promise<void> {
    const [knockedOut, field] = await Promise.all([this.knockedOutEntering(event.id, slot), this.deps.field.findBySportEvent(event.id)]);
    const write = { source: { kind: 'SYSTEM', calculation: CALCULATION_OF[fact] }, at, overrideEffects: [] } as const;
    if (fact === AdminOverrideFact.SLOT_VALUATION_TIER) {
      const [profile, tiers] = await Promise.all([this.requirePlatformTierProfile(event), this.deps.tiers.findBySlot(slot.id, TierSetKind.FIELD)]);
      const order = await this.orderedActiveField(event.id, field, profile.sources, knockedOut);
      if (order === 'NO_FIELD' || order === 'NO_ORDER' || tiers.length === 0) return;
      const tierSize = await this.recordedTierSize(slot.tierSettings, profile);
      const { placements, tierSettings } = tierPlacements(profile, tiers, order.ordered, order.firstSource, order.source, tierSize);
      const placement = placements.find((each) => each.sportEventParticipantId === where.sportEventParticipantId);
      if (placement !== undefined) await this.deps.valuations.assignSlotTiers({ slot, tierSettings, assignments: [placement], write });
      return;
    }
    const pricingProfile = await this.requirePlatformPricingProfile(event);
    const pricing = slot.pricing ?? slotPricingOf(pricingProfile);
    const order = await this.orderedActiveField(event.id, field, pricingProfile.sources, knockedOut);
    if (order === 'NO_FIELD' || order === 'NO_ORDER') return;
    const assignment = pricePlacements(order.ordered, order.source, pricing).find((each) => each.sportEventParticipantId === where.sportEventParticipantId);
    if (assignment !== undefined) await this.deps.valuations.assignSlotPrices({ slot, pricing, assignments: [assignment], write });
  }

  /**
   * Writes one row's tier or price by hand (#3287): an override action's write of the value it
   * holds (a replaced fill's value put back). A tier puts the row last in it. Clearing a value by
   * hand is not one: a removed override calculates it again.
   */
  async writeValuationByHand(where: ValuationAt, fact: ValuationFact, value: string | number): Promise<void> {
    const { slot } = await this.requireSet(where.sportEventId, where.seasonSlotId);
    if (fact === AdminOverrideFact.SLOT_VALUATION_PRICE) {
      if (typeof value !== 'number') throw new Error(`A price written by hand was ${value}, not a number.`);
      await this.deps.field.updateMany({ enterableFacts: null, entries: [{ id: where.sportEventParticipantId, updates: {}, valuation: { slot, price: value } }] });
      await this.fieldVersions.record([slot.sportEventId]);
      return;
    }
    const [tier] = await this.deps.tiers.findByKeys(slot.id, TierSetKind.FIELD, [String(value)]);
    if (tier === undefined) throw new SportEventError(`Tier ${String(value)} is not one of the slot's tiers.`, 'UNKNOWN_TIER_KEY', 422);
    const last = (await this.deps.valuations.findLastPlaces([tier.id], [where.sportEventParticipantId])).get(tier.id) ?? 0;
    await this.deps.valuations.assignTiers(slot, [{ sportEventParticipantId: where.sportEventParticipantId, sportEventSlotTierId: tier.id, tierOrderIndex: last + 1 }]);
    await this.fieldVersions.record([slot.sportEventId]);
  }

  /**
   * The event's standing tier and price overrides, read under its lock, against which one
   * calculated write is decided (#3287). The set's rows are read only when an override stands: with
   * none, every calculated value is written and nothing is compared.
   */
  private async valuationOverridesOf(slot: SportEventTierSlot, standing: readonly StandingAdminOverride[], tiers: readonly SportEventSlotTier[]): Promise<ValuationOverrides> {
    const valuations = standing.length === 0 ? [] : await this.deps.valuations.findBySlot(slot.id, TierSetKind.FIELD);
    return new ValuationOverrides(standing, valuations, tiers);
  }

  /** After a calculated write: the hand placements it differs from raise their warning, and those it closed resolve theirs. */
  private async reportOverrides(event: Pick<SportEvent, 'id' | 'sportLeagueId'>, overrides: ValuationOverrides): Promise<void> {
    await this.deps.overrideFindings.raiseOverrideFlags({ sportLeagueId: event.sportLeagueId, sportEventId: event.id, flags: overrides.flags });
    const closed = overrides.closedOverrideIds();
    if (closed.length > 0) await this.deps.overrideFindings.resolveOfClosedOverrides(closed);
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
    const slots = (await this.deps.setSlots.findTierSlots([sportEventId])).get(sportEventId) ?? [];
    const earlier = new Set<string>();
    for (const candidate of slots) {
      if (candidate.id === slot.id) break;
      earlier.add(candidate.seasonSlotId);
    }
    if (earlier.size === 0) return earlier;
    return this.deps.eventGames.knockedOutBefore(sportEventId, earlier);
  }

  /** The field a slot's set covers: its active rows, less those `knockedOut` before the slot (`knockedOutEntering`). */
  private activeField(field: readonly SportEventParticipant[], knockedOut: ReadonlySet<string>): SportEventParticipant[] {
    return field
      .filter((entry) => isInField(entry) && !knockedOut.has(entry.id))
      // A full tie keeps this order, so the result never depends on how the rows were read.
      .sort((left, right) => left.participantId.localeCompare(right.participantId));
  }

  /** The slot's field still in (`activeField`), in its one order. */
  private async orderedActiveField(sportEventId: string, field: readonly SportEventParticipant[], sources: readonly FieldOrderBasis[], knockedOut: ReadonlySet<string>): Promise<FieldOrder | 'NO_FIELD' | 'NO_ORDER'> {
    const active = this.activeField(field, knockedOut);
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
   * The event and the slot whose set a write changes (#2044): the one played in
   * `seasonSlotId`, or its tier-set slot. 404 EVENT_NOT_FOUND for an unknown event; 404
   * SPORT_EVENT_SLOT_NOT_FOUND for a Season slot it is not played in; 409 SPORT_EVENT_HAS_NO_SLOT
   * when it covers no slot; 409 SLOT_HOLDS_NO_TIER_SET for a slot no tiered or budget template
   * lists (`eventSlotSets`); 409 SPORT_EVENT_TIERS_LOCKED once the set is locked.
   */
  private async requireEditableSet(sportEventId: string, seasonSlotId?: string): Promise<{ event: SportEventRow; slot: SportEventTierSlot }> {
    // The event's lock first (#3506): the editable check and every read the write decides on come
    // after it, so a field sync's valuation and a release wait for this write, or it for them.
    await this.deps.eventRows.lockForWrite([sportEventId]);
    return this.requireEditable(sportEventId, seasonSlotId);
  }

  /**
   * `requireEditableSet` for a write the calculation decides (#3287): the event's lock is taken by
   * the read of its standing tier and price overrides, which the write is decided against.
   */
  private async requireEditableSetWithOverrides(sportEventId: string, seasonSlotId?: string): Promise<{ event: SportEventRow; slot: SportEventTierSlot; standing: StandingAdminOverride[] }> {
    const standing = await standingOverridesToWrite(this.deps.overrides, VALUATION_FACTS, { sportEventId });
    return { ...(await this.requireEditable(sportEventId, seasonSlotId)), standing };
  }

  /** The set's editable check, under the event's lock. 409 CHAMPIONSHIP_YEAR_CLOSED once its championship year is closing or settled (#4017). */
  private async requireEditable(sportEventId: string, seasonSlotId?: string): Promise<{ event: SportEventRow; slot: SportEventTierSlot }> {
    const { event, slot } = await this.requireSet(sportEventId, seasonSlotId);
    await requireYearOpen(this.deps.years, { sportEventId });
    try {
      assertTierSetEditable(event, slot, this.deps.now());
    } catch (error) {
      this.deps.logger?.warn({ sportEventId, sportEventSlotId: slot.id, status: event.status }, 'Refused a tier or price change on a locked tier set');
      throw error;
    }
    return { event, slot };
  }

  /** The event and the slot `seasonSlotId` names (else the tier-set slot), refused unless the slot holds a set. */
  private async requireSet(sportEventId: string, seasonSlotId?: string): Promise<{ event: SportEventRow; slot: SportEventTierSlot }> {
    const event = await this.deps.sportEvents.findRowById(sportEventId);
    if (!event) {
      throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    }
    const slots = (await this.deps.setSlots.findTierSlots([sportEventId])).get(sportEventId) ?? [];
    const named = seasonSlotId === undefined ? tierSetSlotOf(slots) : slots.find((candidate) => candidate.seasonSlotId === seasonSlotId);
    if (named === undefined && seasonSlotId !== undefined) throw notPlayedInSlot(sportEventId, seasonSlotId);
    const slot = requireTierSetSlot(sportEventId, named);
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

const TIER = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.SLOT_VALUATION_TIER];

/** A fact of a row's valuation in a slot's set: its tier or its price (#3287). */
export type ValuationFact = typeof AdminOverrideFact.SLOT_VALUATION_TIER | typeof AdminOverrideFact.SLOT_VALUATION_PRICE;

/** Where a valuation fact is: the row, and the Season slot whose set it is in. */
export interface ValuationAt {
  sportEventId: string;
  sportEventParticipantId: string;
  seasonSlotId: string;
}

/** The calculation that writes each valuation fact. */
const CALCULATION_OF = {
  [AdminOverrideFact.SLOT_VALUATION_TIER]: FactCalculation.FIELD_TIERING,
  [AdminOverrideFact.SLOT_VALUATION_PRICE]: FactCalculation.FIELD_PRICING,
} as const satisfies { readonly [Fact in ValuationFact]: FactCalculation };

/** A hand placement a tier replace drops (#3287): the row, and the tier it was placed in. */
export interface DroppedHandPlacement {
  sportEventParticipantId: string;
  tierKey: string;
}

/** The valuation a row was just written to: the write made it, so a miss is a broken write. */
function requireValuationId(valuationIdOf: ReadonlyMap<string, string>, sportEventParticipantId: string): string {
  const id = valuationIdOf.get(sportEventParticipantId);
  if (id === undefined) throw new Error(`Field row ${sportEventParticipantId} has no valuation after its tier was written.`);
  return id;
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
  if (slot.tierSettings === null || slot.tierSettings.platformTierProfileId !== profile.id) return false;
  const layout = slotTierLayoutOf(profile, slot.tierSettings.tierSize, slot.tierSettings.spread);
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

/** A pick sheet's rows as read, each with its tier's number in the sheet's set. */
function pickSheetRows(sheet: PickSheet, rows: readonly PickSheetFieldRow[]): PickSheetRow[] {
  const tierNumberById = new Map(sheet.tiers.map((tier) => [tier.id, tier.tierNumber]));
  return rows.map((row) => {
    const tierId = row.valuation?.sportEventSlotTierId ?? null;
    return {
      sportEventParticipantId: row.id,
      participantId: row.participantId,
      status: row.status,
      sportEventSlotTierId: tierId,
      tierNumber: tierId === null ? null : tierNumberById.get(tierId) ?? null,
      price: row.valuation?.price ?? null,
    };
  });
}

/**
 * A pick sheet's tiers with `rows` placed in them (#3973): only the rows a pick change has read,
 * which is all a tier rule asks of them (which tier each of those rows is in).
 */
export function pickSheetTierGroups(sheet: PickSheet, rows: readonly PickSheetRow[]): SportEventTierGroup[] {
  return sheet.tiers.map((tier) => ({
    ...tier,
    participants: rows
      .filter((row) => row.sportEventSlotTierId === tier.id)
      .map((row) => ({ sportEventParticipantId: row.sportEventParticipantId, participantId: row.participantId, tierOrderIndex: null, price: row.price })),
  }));
}

/** The tiers with the field rows placed in each, in tier order; a valuation in no tier given is left out. */
function tierGroups(
  tiers: readonly SetTier[],
  valuations: readonly Pick<SportEventSlotParticipantValuation, 'sportEventParticipantId' | 'sportEventSlotTierId' | 'tierOrderIndex' | 'price'>[],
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
function setTiers(slot: Pick<SportEventTierSlot, 'sportEventId' | 'seasonSlotId'>, tiers: readonly SportEventSlotTier[]): SetTier[] {
  return tiers.map((tier) => ({ ...tier, sportEventId: slot.sportEventId, seasonSlotId: slot.seasonSlotId }));
}

/** 404 SPORT_EVENT_SLOT_NOT_FOUND: the event is not played in the Season slot named. */
function notPlayedInSlot(sportEventId: string, seasonSlotId: string): SportEventError {
  return new SportEventError(`Sport event ${sportEventId} is not played in Season slot ${seasonSlotId}.`, 'SPORT_EVENT_SLOT_NOT_FOUND', 404);
}
