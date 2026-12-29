/**
 * Which actions a root admin override offers now (#3281, #3349): the one rule, for the override's
 * own read and every action on it (`AdminOverrideActions`) and for the rows of the Findings page
 * (`ProviderSyncFindingService`), so a finding row never offers what the override's read refuses.
 * It holds the whole rule, the championship year that takes no change any more included (#4017); what each action would do is the override read's
 * (`AdminOverrideActions.consequencesOf`). Many overrides are answered in a fixed number of reads,
 * each fact's through its own reads, so a new fact does not compile until it has them.
 */

import type { SlotStartTargetsReads } from '../events/slot-start-targets-reader';
import type { UpcomingStartsReader } from '../ingestion/upcoming-starts-reader';
import type { FrozenPlaces } from '../championship/frozen-places';
import type { AdminOverrideRepository, EventSlotState, StartFindingGameView } from '@poolmaster/shared/db';
import {
  adminOverrideKeyOf,
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideStatus,
  AdminOverrideSubject,
  gameKickoffEnterable,
  kickoffGameOfStartFinding,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  ProviderSyncFindingStatus,
  providerSyncFindingActions,
  slotStartEntryRefusalOf,
  startWatchStateOf,
  type AdminOverrideRecord,
  type AdminOverrideStoredValue,
  type ProviderSyncFinding,
  type StartPrecision,
  type StartWithPrecision,
} from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import type { AdminOverrideAction, StoredFactReadsByFact } from './admin-override-actions';
import { eachFactRead } from './each-fact-read';
import { ADMIN_OVERRIDE_FACT_POLICIES, AdminOverridePolicy } from './fact-policies';

/** One override to answer for: the row, what its fact holds now, and whether its replaced-fill finding is open. */
export interface OverrideOfferInput {
  override: AdminOverrideRecord;
  /** What the fact holds now, in stored form; null for none. Read only for a replaced fill of a fact an admin may correct. */
  value: AdminOverrideStoredValue | null;
  /** Whether its ADMIN_FILL_REPLACED finding is open: a replaced fill offers anything only while it is. */
  fillReplacedOpen: boolean;
  /**
   * The settled slot a change to its value leaves behind, where the caller already read what to
   * answer it by (the override's own read, `AdminOverrideFactState.settledSlot`, by the same rule);
   * otherwise the fact's `settledSlotsOf` answers it, with the other rows of its fact.
   */
  settledSlot?: () => Promise<EventSlotState | null>;
}

/** What one override offers now. */
export interface OverrideOffer {
  /** The actions it offers now, in the order to offer them. */
  actions: AdminOverrideAction[];
  /**
   * Whether a change to its value is refused because the championship year of its event or Season
   * takes no change any more (#4017): it then offers no action that changes the value.
   */
  yearClosed: boolean;
  /** The settled slot a change to its value leaves behind; null where none is, or no offered action changes the value. */
  settledSlot: EventSlotState | null;
}

export interface AdminOverrideOffersDeps {
  overrides: Pick<AdminOverrideRepository, 'findByIds' | 'standingOverridesOf' | 'standingOverridesForGames' | 'standingOverridesOn'>;
  /** The Season slots a start finding may fill a start for (#3498). */
  slotTargets: Pick<SlotStartTargetsReads, 'findTargets'>;
  /** The Games a start finding may fill a kickoff for (#3497). */
  startGames: Pick<UpcomingStartsReader, 'findStartFindingGames'>;
  /** The moment a Game's kickoff entry is judged at, as Upcoming starts judges its rows. */
  now: Clock;
  /** Each fact's reads in stored form, exhaustively. */
  facts: StoredFactReadsByFact;
  /** Which of the overrides' events and Seasons are in a championship year that takes no change any more (#4017). */
  years: Pick<FrozenPlaces, 'findFrozenPlaces'>;
}

/** The Game a start finding's kickoff entry fills (#3497), while it can be filled now. */
export interface FindingKickoffGame {
  id: string;
  sportEventId: string;
  /** Its kickoff now; null when the feed sent none. */
  kickoff: Date | null;
  /** How precise the kickoff is (#3068); null with no kickoff. */
  kickoffPrecision: StartPrecision | null;
  /** The root admin's standing kickoff on it (#3281), which the entry replaces; null for none. */
  kickoffOverrideId: string | null;
}

/** The Season slot a start finding's start entry fills (#3498), while it can be filled now. */
export interface FindingSlotStart {
  seasonSlotId: string;
  /** Its start now; null when the feed sent none. */
  start: StartWithPrecision | null;
  /** The root admin's standing start on it, which the entry replaces; null for none. */
  startOverrideId: string | null;
}

/** What a finding offers now (#3349, #3497, #3498). */
export interface FindingOffer {
  /** The actions, in the order of its kind's. */
  actions: ProviderSyncFindingAction[];
  /** The Game ENTER_KICKOFF fills: set exactly when it is offered. */
  kickoffGame: FindingKickoffGame | null;
  /** The Season slot ENTER_SLOT_START fills: set exactly when it is offered. */
  slotStart: FindingSlotStart | null;
}

/** A finding as its offer reads it. */
export type FindingOfferInput = Pick<ProviderSyncFinding, 'id' | 'kind' | 'status' | 'provider' | 'reason' | 'adminOverride' | 'providerValue'> & {
  sportLeague: Pick<ProviderSyncFinding['sportLeague'], 'id'>;
  sportEvent: Pick<NonNullable<ProviderSyncFinding['sportEvent']>, 'id'> | null;
  seasonSlot: Pick<NonNullable<ProviderSyncFinding['seasonSlot']>, 'id'> | null;
};

/** The actions that change the override's value: refused in a championship year that takes no change any more (#4017). */
export const VALUE_CHANGING_ACTIONS: ReadonlySet<AdminOverrideAction> = new Set([ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.PUT_VALUE_BACK]);

/**
 * The finding actions that change an event, a slot or its results, beside an override's own (#4017):
 * none is offered on a finding of a championship year that takes no change any more, as the write
 * behind each refuses it.
 */
const FINDING_CHANGES: ReadonlySet<ProviderSyncFindingAction> = new Set([ProviderSyncFindingAction.RESETTLE, ProviderSyncFindingAction.COMPLETE_SLOT, ProviderSyncFindingAction.ENTER_KICKOFF, ProviderSyncFindingAction.ENTER_SLOT_START]);

/** Whether a closed override is a fill the feed replaced, which offers Put back or Acknowledge while its finding is open. */
export function isReplacedFill(override: AdminOverrideRecord): override is AdminOverrideRecord & { closedValue: AdminOverrideStoredValue } {
  return override.status === AdminOverrideStatus.CLOSED && override.closeReason === AdminOverrideCloseReason.FEED_STATED && override.closedValue !== null;
}

/** Whether Put back hangs on what the fact holds now: a replaced fill of a fact an admin may correct. */
function asksValue(override: AdminOverrideRecord): boolean {
  return isReplacedFill(override) && ADMIN_OVERRIDE_FACT_POLICIES[override.fact].policy === AdminOverridePolicy.CORRECT;
}

export class AdminOverrideOffers {
  constructor(private readonly deps: AdminOverrideOffersDeps) {}

  /**
   * What each override offers now, by override id, its actions in the order to offer them: a
   * standing override its removal, and keeping while it is an open correction the feed disagrees
   * with; a fill the feed replaced, while its finding is open, Put back (only for a fact an admin
   * may correct, while nothing stands on the value and the value differs) and Acknowledge. An action
   * that changes the value is left out when its championship year takes no change any more (#4017), and Remove
   * where the fact says removing could no longer undo what the entry did (`removalsEndedOf`, #3284). A fixed
   * number of reads however many: the standing overrides of the replaced fills' subjects in one, the
   * settled slots in a few per fact asked, and the championship years in two.
   */
  async offeredOf(rows: readonly OverrideOfferInput[]): Promise<ReadonlyMap<string, OverrideOffer>> {
    const putBackAsked = rows.filter(({ override, value, fillReplacedOpen }) => fillReplacedOpen && asksValue(override) && !this.sameAsReplaced(override, value));
    const standing = putBackAsked.length === 0 ? [] : await this.deps.overrides.standingOverridesOf(putBackAsked.map(({ override }) => adminOverrideKeyOf(override)));
    const isStanding = (override: AdminOverrideRecord) => standing.some((each) => each.fact === override.fact && each.subjectId === override.subjectId);
    const offered = rows.map(({ override, value, fillReplacedOpen, settledSlot }) => ({ override, settledSlot, actions: this.actionsOf(override, value, fillReplacedOpen, isStanding) }));
    // The settled slot of each override offering a change of its value, one fact at a time.
    const changing = offered.filter(({ actions }) => actions.some((action) => VALUE_CHANGING_ACTIONS.has(action)));
    const settled = new Map<string, EventSlotState | null>();
    for (const { override, settledSlot } of changing) if (settledSlot !== undefined) settled.set(override.id, await settledSlot());
    const asked = changing.flatMap(({ override, settledSlot }) => (settledSlot === undefined ? [override] : []));
    for (const [id, slot] of await eachFactRead(asked, (fact, ofFact) => this.deps.facts[fact].settledSlotsOf(ofFact))) settled.set(id, slot);
    const isYearClosed = await this.yearClosedOf(changing.map(({ override }) => override));
    // The overrides whose removal could no longer undo what the entry did (a cancelled game that ended a contest, #3284), one read per fact asked.
    const removing = offered.flatMap(({ override, actions }) => (actions.includes(ProviderSyncFindingAction.REMOVE_OVERRIDE) ? [override] : []));
    const ended = await eachFactRead(removing, async (fact, ofFact) => {
      const ids = await this.deps.facts[fact].removalsEndedOf(ofFact, settled);
      return new Map(ofFact.map(({ id }) => [id, ids.has(id)] as const));
    });
    return new Map(offered.map(({ override, actions }): [string, OverrideOffer] => {
      const settledSlot = settled.get(override.id) ?? null;
      const yearClosed = isYearClosed(override);
      const open = ended.get(override.id) === true ? actions.filter((action) => action !== ProviderSyncFindingAction.REMOVE_OVERRIDE) : actions;
      return [override.id, { actions: yearClosed ? open.filter((action) => !VALUE_CHANGING_ACTIONS.has(action)) : open, yearClosed, settledSlot }];
    }));
  }

  /**
   * Whether each of the overrides is in a championship year that takes no change any more (#4017),
   * read together: by its event, or its Season. A participant's own facts belong to no year.
   */
  private async yearClosedOf(overrides: readonly AdminOverrideRecord[]): Promise<(override: AdminOverrideRecord) => boolean> {
    if (overrides.length === 0) return () => false;
    const frozen = await this.deps.years.findFrozenPlaces({
      sportEventIds: [...new Set(overrides.flatMap(({ where }) => ('sportEventId' in where ? [where.sportEventId] : [])))],
      seasonSlotIds: [],
      sportLeagueSeasonIds: [...new Set(overrides.flatMap(({ where }) => ('sportLeagueSeasonId' in where ? [where.sportLeagueSeasonId] : [])))],
    });
    return ({ where }) => ('sportEventId' in where && frozen.sportEventIds.has(where.sportEventId))
      || ('sportLeagueSeasonId' in where && frozen.sportLeagueSeasonIds.has(where.sportLeagueSeasonId));
  }

  /** The actions the override offers now before its year is asked, in the order to offer them. */
  private actionsOf(override: AdminOverrideRecord, value: AdminOverrideStoredValue | null, fillReplacedOpen: boolean, isStanding: (override: AdminOverrideRecord) => boolean): AdminOverrideAction[] {
    if (override.status !== AdminOverrideStatus.CLOSED) {
      const keeps = override.kind === AdminOverrideKind.CORRECTION && override.status === AdminOverrideStatus.OPEN && override.heldFeedValue !== null;
      return keeps ? [ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.KEEP_OVERRIDE] : [ProviderSyncFindingAction.REMOVE_OVERRIDE];
    }
    if (!isReplacedFill(override) || !fillReplacedOpen) return [];
    const putsBack = asksValue(override) && !this.sameAsReplaced(override, value) && !isStanding(override);
    return putsBack ? [ProviderSyncFindingAction.PUT_VALUE_BACK, ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL] : [ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL];
  }

  /**
   * What each finding offers now, by finding id (#3349, #3497): a finding about an override offers
   * only what the override offers now (`offeredOf`), among the actions of its kind; a start finding
   * offers its kickoff entry only while the Game it names can be filled (`kickoffGamesOf`); every
   * other finding its kind's actions (`providerSyncFindingActions`); and none offers a change of an
   * event or slot whose championship year takes no change any more (`FINDING_CHANGES`, #4017). A
   * fixed number of reads for a whole page: the championship years in two, the overrides in one, their facts' values in one per fact asked, the standing
   * overrides in one, and the start findings' Games in a few.
   */
  async findingOffersOf(findings: readonly FindingOfferInput[]): Promise<ReadonlyMap<string, FindingOffer>> {
    const kickoffGames = await this.kickoffGamesOf(findings);
    const slotStarts = await this.slotStartsOf(findings);
    const overrideActions = await this.overrideFindingActionsOf(findings);
    const isYearClosed = await this.findingYearClosedOf(findings);
    return new Map(findings.map((finding): [string, FindingOffer] => {
      const kickoffGame = kickoffGames.get(finding.id) ?? null;
      const slotStart = slotStarts.get(finding.id) ?? null;
      const actions = (overrideActions.get(finding.id) ?? providerSyncFindingActions(finding))
        .filter((action) => !FINDING_CHANGES.has(action) || !isYearClosed(finding))
        .filter((action) => action !== ProviderSyncFindingAction.ENTER_KICKOFF || kickoffGame !== null)
        .filter((action) => action !== ProviderSyncFindingAction.ENTER_SLOT_START || slotStart !== null);
      return [finding.id, {
        actions,
        kickoffGame: actions.includes(ProviderSyncFindingAction.ENTER_KICKOFF) ? kickoffGame : null,
        slotStart: actions.includes(ProviderSyncFindingAction.ENTER_SLOT_START) ? slotStart : null,
      }];
    }));
  }

  /** Whether the event or slot each finding offering a change of one is about is in a championship year that takes no change any more (#4017), read together. */
  private async findingYearClosedOf(findings: readonly FindingOfferInput[]): Promise<(finding: FindingOfferInput) => boolean> {
    const changing = findings.filter((finding) => providerSyncFindingActions(finding).some((action) => FINDING_CHANGES.has(action)));
    if (changing.length === 0) return () => false;
    const frozen = await this.deps.years.findFrozenPlaces({
      sportEventIds: [...new Set(changing.flatMap(({ sportEvent }) => (sportEvent === null ? [] : [sportEvent.id])))],
      seasonSlotIds: [...new Set(changing.flatMap(({ seasonSlot }) => (seasonSlot === null ? [] : [seasonSlot.id])))],
      sportLeagueSeasonIds: [],
    });
    return ({ sportEvent, seasonSlot }) => (sportEvent !== null && frozen.sportEventIds.has(sportEvent.id)) || (seasonSlot !== null && frozen.seasonSlotIds.has(seasonSlot.id));
  }

  /** The actions of each open finding about an override, by finding id: only what the override offers now, among its kind's. */
  private async overrideFindingActionsOf(findings: readonly FindingOfferInput[]): Promise<ReadonlyMap<string, ProviderSyncFindingAction[]>> {
    const aboutOverrides = findings.filter((finding) => finding.adminOverride !== null && finding.status === ProviderSyncFindingStatus.OPEN);
    if (aboutOverrides.length === 0) return new Map();
    const overrides = await this.deps.overrides.findByIds([...new Set(aboutOverrides.flatMap((finding) => (finding.adminOverride === null ? [] : [finding.adminOverride.id])))]);
    const values = await this.valuesOf(overrides.filter(asksValue));
    const openReplaced = new Set(aboutOverrides.filter((finding) => finding.kind === ProviderSyncFindingKind.ADMIN_FILL_REPLACED).flatMap((finding) => (finding.adminOverride === null ? [] : [finding.adminOverride.id])));
    const offered = await this.offeredOf(overrides.map((override) => ({ override, value: values.get(override.id) ?? null, fillReplacedOpen: openReplaced.has(override.id) })));
    return new Map(aboutOverrides.map((finding): [string, ProviderSyncFindingAction[]] => {
      const offers: readonly ProviderSyncFindingAction[] = finding.adminOverride === null ? [] : offered.get(finding.adminOverride.id)?.actions ?? [];
      return [finding.id, providerSyncFindingActions(finding).filter((action) => offers.includes(action))];
    }));
  }

  /**
   * The Game each start finding's kickoff entry fills, by finding id, where it can be filled now
   * (#3497): the Game the finding names (`kickoffGameOfStartFinding`), judged by the rule Upcoming
   * starts offers its row's entry by (`gameKickoffEnterable`), at one moment for the page.
   */
  private async kickoffGamesOf(findings: readonly FindingOfferInput[]): Promise<ReadonlyMap<string, FindingKickoffGame>> {
    const asked = findings.filter((finding) => providerSyncFindingActions(finding).includes(ProviderSyncFindingAction.ENTER_KICKOFF));
    if (asked.length === 0) return new Map();
    const gamesOf = await this.deps.startGames.findStartFindingGames(asked.map((finding) => ({
      id: finding.id,
      kind: finding.kind,
      sportLeagueId: finding.sportLeague.id,
      sportEventId: finding.sportEvent?.id ?? null,
      seasonSlotId: finding.seasonSlot?.id ?? null,
      providerValue: finding.providerValue,
    })));
    const named = asked.flatMap((finding) => {
      const game = kickoffGameOfStartFinding(gamesOf.get(finding.id) ?? []);
      return game === null ? [] : [{ findingId: finding.id, game }];
    });
    if (named.length === 0) return new Map();
    const standing = await this.deps.overrides.standingOverridesForGames([...new Set(named.map(({ game }) => game.id))], [AdminOverrideFact.GAME_KICKOFF]);
    const entered = new Map(standing.flatMap(({ where, id }) => (where.subject === AdminOverrideSubject.GAME ? [[where.gameId, id] as const] : [])));
    const asOf = this.deps.now();
    return new Map(named.flatMap(({ findingId, game }): [string, FindingKickoffGame][] => {
      const kickoffOverrideId = entered.get(game.id) ?? null;
      return enterableNow(game, kickoffOverrideId, asOf)
        ? [[findingId, { id: game.id, sportEventId: game.sportEventId, kickoff: game.kickoff, kickoffPrecision: game.kickoffPrecision, kickoffOverrideId }]]
        : [];
    }));
  }

  /**
   * The Season slot each start finding's start entry fills, by finding id, where it can be filled
   * now (#3498): the finding's slot, by the one rule the entry refuses by (`slotStartEntryRefusalOf`),
   * so a slot with a Game placed offers the Game's kickoff instead. Two reads for a whole page.
   */
  private async slotStartsOf(findings: readonly FindingOfferInput[]): Promise<ReadonlyMap<string, FindingSlotStart>> {
    const asked = findings.flatMap((finding) => (
      finding.seasonSlot !== null && providerSyncFindingActions(finding).includes(ProviderSyncFindingAction.ENTER_SLOT_START) ? [{ findingId: finding.id, seasonSlotId: finding.seasonSlot.id }] : []
    ));
    if (asked.length === 0) return new Map();
    const seasonSlotIds = [...new Set(asked.map(({ seasonSlotId }) => seasonSlotId))];
    const [targets, standing] = await Promise.all([
      this.deps.slotTargets.findTargets(seasonSlotIds),
      this.deps.overrides.standingOverridesOn(AdminOverrideSubject.SEASON_SLOT, seasonSlotIds),
    ]);
    const entered = new Map(standing.flatMap((fill) => (fill.fact === AdminOverrideFact.SEASON_SLOT_START ? [[fill.where.seasonSlotId, fill.id] as const] : [])));
    const targetOf = new Map(targets.map((target) => [target.seasonSlotId, target] as const));
    return new Map(asked.flatMap(({ findingId, seasonSlotId }): [string, FindingSlotStart][] => {
      const target = targetOf.get(seasonSlotId);
      const startOverrideId = entered.get(seasonSlotId) ?? null;
      if (target === undefined || slotStartEntryRefusalOf({ ...target, startEntered: startOverrideId !== null }) !== null) return [];
      return [[findingId, { seasonSlotId, start: target.start, startOverrideId }]];
    }));
  }

  /** Whether what the fact holds now is the value the fill held: then there is nothing to put back. */
  private sameAsReplaced(override: AdminOverrideRecord, value: AdminOverrideStoredValue | null): boolean {
    if (!isReplacedFill(override) || value === null) return false;
    return this.deps.facts[override.fact].equal(override, override.closedValue, value);
  }

  /** What each override's fact holds now, in stored form, by override id: one read per fact among them. */
  private async valuesOf(overrides: readonly AdminOverrideRecord[]): Promise<ReadonlyMap<string, AdminOverrideStoredValue | null>> {
    return eachFactRead(overrides, (fact, ofFact) => this.deps.facts[fact].readValues(ofFact));
  }
}

/** Whether the Game's kickoff can be entered at `asOf`: where it stands as Upcoming starts judges it, by the one offer rule. */
function enterableNow(game: StartFindingGameView, kickoffOverrideId: string | null, asOf: Date): boolean {
  const state = startWatchStateOf({ start: game.kickoff, startPrecision: game.kickoffPrecision, status: game.status, eventStatus: game.eventStatus }, asOf);
  return gameKickoffEnterable({ state, kickoffEntered: kickoffOverrideId !== null });
}
