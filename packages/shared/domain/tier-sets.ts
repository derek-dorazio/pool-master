import { SeasonSlotStatus, ContestType, SportEventStatus, TemplateCoverageMode, TierSetKind } from '@poolmaster/contract';
import { isEventReleased } from './sport-event-status';
import { isLocked } from './lock-time';
import type { SportEventTierSlot } from './sport-catalog-types';

/**
 * Which tier set a contest of each contest type picks from (#2044, #2030): a tiered roster by tier
 * and a budget pick by price from its slot's FIELD set (teams, or individuals), a Clutch Card one
 * player a tier from its slot's PLAYER set. Null for a type that reads no tiers or prices.
 */
const TIER_SET_KIND_BY_CONTEST_TYPE = {
  [ContestType.TIERED]: TierSetKind.FIELD,
  [ContestType.BUDGET_PICK]: TierSetKind.FIELD,
  [ContestType.RANDOM_DRAW]: null,
  [ContestType.PICK_EM]: null,
  [ContestType.BRACKET]: null,
  [ContestType.SURVIVOR]: null,
  [ContestType.SQUARES]: null,
  [ContestType.CLUTCH_CARD]: TierSetKind.PLAYER,
} as const satisfies Readonly<Record<ContestType, TierSetKind | null>>;

/** The kind of tier set a contest of `contestType` picks from (`TIER_SET_KIND_BY_CONTEST_TYPE`), or null for one that reads none. */
export function tierSetKindOf(contestType: ContestType): TierSetKind | null {
  return TIER_SET_KIND_BY_CONTEST_TYPE[contestType];
}

/**
 * The set a contest of `contestType` covering `coveredSlotDefinitionIds` picks from (#2044, #2030):
 * a Clutch Card's player set, a tiered or budget contest's team set (`tierSetKindOf`). Null for a
 * contest type that picks from no set: its readers read none (#4080).
 */
export function contestSetChoice(contestType: ContestType, coveredSlotDefinitionIds: readonly string[]): { coveredSlotDefinitionIds: readonly string[]; setKind: TierSetKind } | null {
  const setKind = tierSetKindOf(contestType);
  return setKind === null ? null : { coveredSlotDefinitionIds, setKind };
}

/** The contest types whose contests pick from a tier set of `kind`, from `TIER_SET_KIND_BY_CONTEST_TYPE`. */
export function tierSetContestTypes(kind: TierSetKind): ContestType[] {
  return Object.values(ContestType).filter((contestType) => TIER_SET_KIND_BY_CONTEST_TYPE[contestType] === kind);
}

/** The contest types whose templates give a slot a set, of either kind (#2044, #2030). */
export const SET_READING_CONTEST_TYPES: readonly ContestType[] = [...tierSetContestTypes(TierSetKind.FIELD), ...tierSetContestTypes(TierSetKind.PLAYER)];

/**
 * Whether a contest of a template with each coverage may start at any slot the template lists
 * (#2044): ONE_SLOT covers the one slot the commissioner picks, FROM_SLOT a starting slot the
 * commissioner picks and every later one; ALL_LISTED covers every listed slot of one event at
 * once, so it starts only at the first of them, and SEASON every listed slot of the Season, so
 * it starts only at the first too.
 */
const STARTS_AT_EACH_LISTED_SLOT_BY_COVERAGE = {
  [TemplateCoverageMode.ONE_SLOT]: true,
  [TemplateCoverageMode.ALL_LISTED]: false,
  [TemplateCoverageMode.FROM_SLOT]: true,
  [TemplateCoverageMode.SEASON]: false,
} as const satisfies Readonly<Record<TemplateCoverageMode, boolean>>;

/** An active template that lists a slot and picks from one of its tier sets (`tierSetContestTypes`), as the tier-set rules read it. */
export interface TierSetTemplateListing {
  templateId: string;
  coverageMode: TemplateCoverageMode;
}

/**
 * A slot as the tier-set rule reads it: the active tiered or budget templates that list it, and
 * whether a set was built for it, its tiers or prices made from a profile (#2226).
 */
interface TierSetSlotChoice {
  tierSetTemplates: readonly TierSetTemplateListing[];
  storesSet: boolean;
}

/**
 * Which slots, in play order, the listings `templatesOf` reads give a set (#2044): every slot a
 * contest of one of those templates may start at, as its coverage allows
 * (`STARTS_AT_EACH_LISTED_SLOT_BY_COVERAGE`): each listed slot for a template covering one slot or
 * a slot onwards, the first of the event's listed slots for a template covering them all. Empty
 * when none lists any.
 */
function startingSlots<Slot>(slotsInPlayOrder: readonly Slot[], templatesOf: (slot: Slot) => readonly TierSetTemplateListing[]): Slot[] {
  const firstListing = new Map<string, Slot>();
  for (const slot of slotsInPlayOrder) {
    for (const template of templatesOf(slot)) {
      if (!firstListing.has(template.templateId)) firstListing.set(template.templateId, slot);
    }
  }
  return slotsInPlayOrder.filter((slot) => templatesOf(slot).some((template) =>
    STARTS_AT_EACH_LISTED_SLOT_BY_COVERAGE[template.coverageMode] || firstListing.get(template.templateId) === slot));
}

/** The slots the active tiered or budget templates give a FIELD set (`startingSlots`). */
function listedTierSetSlots<Slot extends TierSetSlotChoice>(slotsInPlayOrder: readonly Slot[]): Slot[] {
  return startingSlots(slotsInPlayOrder, (slot) => slot.tierSetTemplates);
}

/** A slot as the player-set rule reads it (#2030): the active templates that pick players from a tier set and list it. */
interface PlayerSetSlotChoice {
  playerSetTemplates: readonly TierSetTemplateListing[];
}

/**
 * Which of an event's slots, in play order, hold a player tier set (#2030): every slot a contest of
 * an active template picking players from a set (`tierSetContestTypes(PLAYER)`) may start at
 * (`startingSlots`). Unlike a FIELD set there is no fallback slot: a player set is built only for a
 * template that reads it. The one rule for which slots hold a player set.
 */
export function choosePlayerSetSlots<Slot extends PlayerSetSlotChoice>(slotsInPlayOrder: readonly Slot[]): Slot[] {
  return startingSlots(slotsInPlayOrder, (slot) => slot.playerSetTemplates);
}

/**
 * The event's tier-set slot, and whether it is a kept one (#2226, #2248). The templates choose the
 * first slot they give a set (`listedTierSetSlots`), or the first slot when they list none. While
 * the chosen slot has no set of its own, a slot whose set was built is kept instead:
 * - on any event, a built slot no template lists now: an admin switching the template off, or
 *   taking the slot off its list, leaves the event its tiers and prices;
 * - on a released event (any status past DRAFT), the first built slot even while it is still
 *   listed: its set was released with the event and is locked (`isTierSetEditable`, #431), so an
 *   admin listing an earlier slot never moves the event to a set nobody released. The earlier slot
 *   holds no set (`chooseTierSetSlots`). A draft moves to the earlier slot, which the next field
 *   sync tiers and prices.
 */
function tierSetChoice<Slot extends TierSetSlotChoice>(slotsInPlayOrder: readonly Slot[], event: { status: SportEventStatus }): { slot: Slot | undefined; kept: boolean; listed: Slot[] } {
  const listed = listedTierSetSlots(slotsInPlayOrder);
  const chosen = listed.at(0) ?? slotsInPlayOrder.at(0);
  const kept = chosen?.storesSet === false
    ? slotsInPlayOrder.find((slot) => slot.storesSet && (isEventReleased(event) || !listed.includes(slot)))
    : undefined;
  return kept === undefined ? { slot: chosen, kept: false, listed } : { slot: kept, kept: true, listed };
}

/**
 * Which of an event's slots, in play order, hold a tier set (#2044): the slots the templates give
 * one (`listedTierSetSlots`), or the first slot alone when they list none. When the event's
 * tier-set slot is a kept one (#2226, #2248), it holds the set and no slot before it does: an
 * earlier slot given one would be valued by the next sync and then taken for the tier-set slot,
 * moving the event's set, released or not (#431). Slots after it the templates list keep theirs.
 * None for an event covering no slot. The one rule for which slots hold a set; `event` is the
 * slots' event, whose status the kept rule reads (`tierSetChoice`).
 */
function chooseTierSetSlots<Slot extends TierSetSlotChoice>(slotsInPlayOrder: readonly Slot[], event: { status: SportEventStatus }): Slot[] {
  const { slot: tierSetSlot, kept, listed } = tierSetChoice(slotsInPlayOrder, event);
  if (tierSetSlot === undefined) return [];
  if (!kept) return listed.length > 0 ? listed : [tierSetSlot];
  const from = slotsInPlayOrder.indexOf(tierSetSlot);
  return slotsInPlayOrder.filter((slot, index) => slot === tierSetSlot || (index > from && listed.includes(slot)));
}

/**
 * Which of an event's slots holds its tier set, the one released with the event (#2044): the first
 * the templates give one, so a league's play-in, which no tiered or budget template covers, is
 * passed over; or a kept built slot (`tierSetChoice`, #2226, #2248). Undefined for an event
 * covering no slot.
 */
function chooseTierSetSlot<Slot extends TierSetSlotChoice>(slotsInPlayOrder: readonly Slot[], event: { status: SportEventStatus }): Slot | undefined {
  return tierSetChoice(slotsInPlayOrder, event).slot;
}

/** An active template that lists a slot, with its contest type, which says the kind of set it picks from. */
export interface SetTemplateListing extends TierSetTemplateListing {
  contestType: ContestType;
}

/** An event slot as the rules for its sets read it (`eventSlotSets`): the templates that list it, and whether a set was built for it. */
interface EventSlotSetFacts {
  /** The active templates that list the slot and pick from a set, of either kind (`SET_READING_CONTEST_TYPES`). */
  templates: readonly SetTemplateListing[];
  storesSet: boolean;
}

/** An event slot with the sets it holds. */
interface EventSlotSets<Slot> {
  slot: Slot;
  holdsTierSet: boolean;
  isTierSetSlot: boolean;
  holdsPlayerSet: boolean;
}

/**
 * One event's slots, in play order (`compareInPlayOrder`), each with the sets it holds
 * (`chooseTierSetSlots`, `chooseTierSetSlot`, `choosePlayerSetSlots`): the one place those rules
 * are asked of an event's slots, by every reader of them.
 */
export function eventSlotSets<Slot extends EventSlotSetFacts>(slotsInPlayOrder: readonly Slot[], event: { status: SportEventStatus }): EventSlotSets<Slot>[] {
  const listingsOf = (slot: Slot, kind: TierSetKind) => slot.templates.filter((template) => tierSetKindOf(template.contestType) === kind);
  const ordered = slotsInPlayOrder.map((slot) => ({ slot, storesSet: slot.storesSet, tierSetTemplates: listingsOf(slot, TierSetKind.FIELD), playerSetTemplates: listingsOf(slot, TierSetKind.PLAYER) }));
  const holding = chooseTierSetSlots(ordered, event);
  const tierSetSlot = chooseTierSetSlot(ordered, event);
  const holdingPlayers = choosePlayerSetSlots(ordered);
  return ordered.map((entry) => ({
    slot: entry.slot,
    holdsTierSet: holding.includes(entry),
    isTierSetSlot: entry === tierSetSlot,
    holdsPlayerSet: holdingPlayers.includes(entry),
  }));
}

/**
 * Whether a slot's set may still change (#431, #2044): the event's tier-set slot only while the
 * event is a draft, since it is released with it; another slot until its lock passes at `now`
 * (#3043, #3078), whatever the feed calls the slot. The one lock rule.
 */
export function isTierSetEditable(event: { status: SportEventStatus }, slot: Pick<SportEventTierSlot, 'isTierSetSlot' | 'locksAt'>, now: Date): boolean {
  return slot.isTierSetSlot ? !isEventReleased(event) : !isLocked(slot, now);
}

/**
 * Whether a slot's set of `setKind` may still change (#2054): a team set by the one lock rule
 * (`isTierSetEditable`); a player set never, since it is built from the players' ratings and kept
 * as it is (#2030), with no hand edit.
 */
export function isSlotSetEditable(event: { status: SportEventStatus }, slot: Pick<SportEventTierSlot, 'isTierSetSlot' | 'locksAt'>, setKind: TierSetKind, now: Date): boolean {
  return setKind === TierSetKind.FIELD && isTierSetEditable(event, slot, now);
}

/** An event's tier-set slot among its slots as `SportEventTierSlot` reads them (#2044); undefined for an event covering none. */
export function tierSetSlotOf<Slot extends Pick<SportEventTierSlot, 'isTierSetSlot'>>(slots: readonly Slot[]): Slot | undefined {
  return slots.find((slot) => slot.isTierSetSlot);
}

/**
 * The slot whose set a contest picks from (#2044): the first of its event's slots, in play order,
 * that holds a set and is one the contest covers (`coveredSlotDefinitionIds`, its slot definitions);
 * the event's tier-set slot for a contest that covers none holding a set; undefined for an event
 * covering no slot. The one rule every contest-side reader goes through.
 */
export function contestTierSetSlot<Slot extends Pick<SportEventTierSlot, 'holdsTierSet' | 'isTierSetSlot' | 'slotDefinitionId'>>(
  slotsInPlayOrder: readonly Slot[],
  coveredSlotDefinitionIds: readonly string[],
): Slot | undefined {
  return slotsInPlayOrder.find((slot) => slot.holdsTierSet && coveredSlotDefinitionIds.includes(slot.slotDefinitionId))
    ?? tierSetSlotOf(slotsInPlayOrder);
}

/**
 * The slot whose player set a contest picks from (#2030): the first slot it covers, in play order,
 * that holds a player set (`holdsPlayerSet`). Undefined when it covers none: unlike a team set,
 * there is no fallback slot.
 */
export function contestPlayerSetSlot<Slot extends Pick<SportEventTierSlot, 'holdsPlayerSet' | 'slotDefinitionId'>>(
  slotsInPlayOrder: readonly Slot[],
  coveredSlotDefinitionIds: readonly string[],
): Slot | undefined {
  return slotsInPlayOrder.find((slot) => slot.holdsPlayerSet && coveredSlotDefinitionIds.includes(slot.slotDefinitionId));
}

/**
 * The salary cap a set is priced against (#2050, #4378), or null while it is not priced or the event
 * has no such set. The one test of "is this set priced": what Create contest refuses a budget
 * contest by, an offering waits by and its preview is refused by.
 */
export function setSalaryCap(slot: Pick<SportEventTierSlot, 'pricing'> | undefined): number | null {
  return slot?.pricing?.salaryCap ?? null;
}

/** The event statuses a player set is built in (#2030): released and not over or cancelled. */
export const PLAYER_SET_EVENT_STATUSES: readonly SportEventStatus[] = [SportEventStatus.SCHEDULED, SportEventStatus.IN_PROGRESS];

/**
 * Which of an event's player-set slots (`holdsPlayerSet`), in play order, are due a player set
 * now (#2030, plan §7, §8): the event is released and still to finish, the slot is not cancelled,
 * its lock has not passed at `now` (#3078) and it has no set yet (`built`, the slots that hold one), and the players' ratings are as of the slot
 * before it. The event's first slot is due on any build, its ratings as of the regular season; a
 * later slot only once the slot just before it has COMPLETED and the league's ratings are as of
 * that slot (`ratedAsOfSeasonSlotId`: null at release, which builds first slots only). So one
 * event's rating run never builds another event's set on ratings that predate its slot before. A
 * set once built is kept as it is, so a slot that holds one is never due again. The one rule for
 * when a player set is built.
 */
export function duePlayerSetSlots<Slot extends Pick<SportEventTierSlot, 'id' | 'seasonSlotId' | 'holdsPlayerSet' | 'seasonSlotStatus' | 'locksAt'>>(
  event: { status: SportEventStatus },
  slotsInPlayOrder: readonly Slot[],
  built: ReadonlySet<string>,
  ratedAsOfSeasonSlotId: string | null,
  now: Date,
): Slot[] {
  if (!PLAYER_SET_EVENT_STATUSES.includes(event.status)) return [];
  const due: Slot[] = [];
  let before: Slot | undefined;
  for (const slot of slotsInPlayOrder) {
    const ratedForIt = before === undefined
      || (before.seasonSlotStatus === SeasonSlotStatus.COMPLETED && before.seasonSlotId === ratedAsOfSeasonSlotId);
    const open = slot.seasonSlotStatus !== SeasonSlotStatus.CANCELLED && !isLocked(slot, now);
    if (slot.holdsPlayerSet && !built.has(slot.id) && open && ratedForIt) due.push(slot);
    before = slot;
  }
  return due;
}

/**
 * A team's value in one slot's team set (#3075): whether its field row there holds a tier, and
 * whether it holds a price. A team with no field row there holds neither.
 */
export interface TeamSetValue {
  participantId: string;
  tiered: boolean;
  priced: boolean;
}

/**
 * One slot's team set as a whole-Season pool reads it (#3075): every team of the slot's Season,
 * and every field row the set has, by its team, whether or not the team is one of the Season's (a
 * team whose conference is unmapped has a field row but no Season-team row).
 */
interface SeasonPoolSet {
  /** The Season's teams, by participant; a team with no row in `rows` holds neither a tier nor a price. */
  seasonTeamIds: readonly string[];
  rows: readonly TeamSetValue[];
}

/** Whether a whole-Season pool can be picked from (`seasonPoolOf`), and the teams that stop it. */
export interface SeasonPool {
  valued: boolean;
  /** Season teams holding no tier (a tiered contest) or no price (a budget contest) in the set. */
  unvaluedParticipantIds: string[];
  /** Teams the set values, so a member could pick, that are not one of the Season's teams. */
  outsideSeasonParticipantIds: string[];
}

/**
 * Whether a whole-Season tiered or budget contest can pick from its set (#3075). Its pool is every
 * team of the Season, so the set it picks from (its first covered slot's) must value exactly those
 * teams: every Season team holds a tier (a tiered contest) or a price (a budget contest), and every
 * row the set values is a Season team's, since a pick is kept as the Season team. A Season holding
 * no teams (a league of players) has an empty pool, not a valued one. Contest creation refuses
 * anything else and the offering leaves it out, both by this one rule. A withdrawn field row keeps
 * its value (#3708), so it counts as valued.
 */
export function seasonPoolOf(set: SeasonPoolSet, contestType: ContestType): SeasonPool {
  const picksByTier = contestType === ContestType.TIERED;
  const holdsValue = (team: TeamSetValue) => (picksByTier ? team.tiered : team.priced);
  const seasonTeamIds = new Set(set.seasonTeamIds);
  const valuedIds = new Set(set.rows.filter(holdsValue).map((row) => row.participantId));
  const unvaluedParticipantIds = set.seasonTeamIds.filter((participantId) => !valuedIds.has(participantId));
  const outsideSeasonParticipantIds = set.rows.filter((row) => holdsValue(row) && !seasonTeamIds.has(row.participantId)).map((row) => row.participantId);
  return {
    valued: set.seasonTeamIds.length > 0 && unvaluedParticipantIds.length === 0 && outsideSeasonParticipantIds.length === 0,
    unvaluedParticipantIds,
    outsideSeasonParticipantIds,
  };
}

/**
 * Whether a contest picks a valued roster from every team of its Season (#3075): a tiered or
 * budget contest covering a whole Season. Its pool rule (`seasonPoolOf`) applies to
 * these alone; a random draw's pool is every Season team too, but a draw needs no value.
 */
export function picksFromSeasonPool(coverageMode: TemplateCoverageMode, contestType: ContestType): boolean {
  return coverageMode === TemplateCoverageMode.SEASON && (contestType === ContestType.TIERED || contestType === ContestType.BUDGET_PICK);
}
