/**
 * EntryPickChangeService — saving one pick on one entry (#1259, #3973): selecting a field row, or
 * unselecting one, and nothing else.
 *
 * **A pick change is one of two explicit calls (#1259).** Selecting places a pick, or *replaces*
 * the entry's newest pick in a tier that is already full; unselecting removes one. Each is
 * idempotent: selecting a held pick or unselecting one not held changes nothing. Each answers
 * with only what changed on the entry, never the whole room.
 *
 * **It reads only what a pick change checks (#3973).** The one entry, whether the actor has a
 * seat on its squad, the one event the field row belongs to, the event's pick sheet (its set's
 * tiers and cap), the picked row by id, and, under the entry's lock, the tier and price of the
 * rows the entry holds; for a budget lineup's answer, only the cheapest rows still open. Nothing
 * it reads grows with the field or the contest's entries, and no name is read but the answer's
 * picks'. Its dependencies name only those reads, so the compiler refuses a whole-field or
 * every-entry read here. The room (`SelectionService`) reads the rest.
 *
 * Use it for: the two pick routes (`PUT` and `DELETE .../picks/:sportEventParticipantId`).
 * Don't use it for: showing the room, submitting an entry or running a draw (`SelectionService`),
 * or a game pick (`PredictionService`).
 */

import type { FastifyBaseLogger } from 'fastify';
import {
  isActiveSquadMembership,
  ContestEntryStatus,
  contestEntrySlotStatus,
  doesContestTakePicks,
  isEntrySubmittedOn,
  contestRoundCoverage,
  contestSetChoice,
  entryOnlySlotOf,
  isInField,
  isRosterContestType,
  rosterSubmitRefusal,
  SelectionRejectCode,
  ParticipantPickRefusal,
  participantPickRefusal,
  ContestEntryMethod,
  pricedRosterSizeOf,
} from '@poolmaster/shared/domain';
import {
  type SportEventRow,
  rosterPickPoolOf,
  type RosterPickPool,
  type ContestConfigurationRepository,
  type ContestEntryPickWithParticipant,
  type ContestEntryRepository,
  type ContestRepository,
  type LockedEntryPick,
  type SportEventParticipantRepository,
  type SportEventRepository,
  type SquadMembershipRepository,
} from '@poolmaster/shared/db';
import type { Clock } from '../../core/clock';
import type { JobsForWrite } from '../background-jobs/background-job-queue';
import type { ContestEntryPickService, EntryChangeResult, LockedEntryEvent } from '../contest-entry-picks';
import { contestEventWindow } from '../contests/entry-window';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { pickSheetTierGroups, type PickSheet, type PickSheetRow, type SportEventTierService } from '../events/sport-event-tier-service';
import {
  buildPickHistory,
  buildPriceLookup,
  lineupIssues,
  lineupPickOf,
  roomEventIdOf,
  selectionTiersOf,
  showsPrice,
  withSlotStatus,
  rosterPicksRefusal,
} from './selection-checks';
import { selectionErrors } from './selection-errors';
import { getSelectionEngine } from './selection-engines/registry';
import { SelectionOutcomeKind, type EntryPick, type SelectionEngine, type SelectionRejection } from './selection-engines/selection-engine';
import { buildTierByParticipantId } from './selection-rules';
import type { PickSheetParticipant, SelectionPickResult, SelectionTierConfig } from './types';
import type { RosterPicks } from '../contest-entry-picks/roster-picks';
import type {
  CodedError,
  Contest,
  ContestWithDraw,
  ContestRosterRules,
  ContestEntry,
  RosterContestType,
} from '@poolmaster/shared/domain';

/** What a pick change reads, and nothing more (#3973): see the module comment. */
export interface EntryPickChangeServiceDeps {
  contests: Pick<ContestRepository, 'findWithDrawById'>;
  configurations: Pick<ContestConfigurationRepository, 'findRosterRulesByContest'>;
  /** The one entry the change is on, never the contest's entries, and no squad. */
  entries: Pick<ContestEntryRepository, 'findById'>;
  /** Whether the actor has a seat on that entry's squad, never every squad's memberships. */
  squadMemberships: Pick<SquadMembershipRepository, 'findBySquadAndUser'>;
  /** The one event the field row belongs to: its start times close its pick changes. */
  sportEvents: Pick<SportEventRepository, 'findRowById'>;
  /** The field row picked: which event it is in, and nothing more (its status and values are on the sheet). */
  field: Pick<SportEventParticipantRepository, 'findSportEventIdOf'>;
  /**
   * The event's pick sheet: the set's tiers and cap, the rows the change checks by id, and a
   * budget's cheapest open rows; never every row, and no names.
   */
  tiers: Pick<SportEventTierService, 'getPickSheet' | 'getPickSheetRows' | 'getCheapestOpenRows'>;
  /** The entry's picks in the event, read once after the write for the answer. */
  picks: Pick<RosterPicks, 'findByEntriesInEvent'>;
  /** The single enforced pick-write path (plans/117 §7.1): locks the entry and writes the change. */
  pickWrites: Pick<ContestEntryPickService, 'changeEntryPick'>;
  /** What follows an entry's status moving (#1969): the follow-up work the domain event map gives it. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

export interface PickChangeInput {
  contestId: string;
  entryId: string;
  /** The field row picked or unpicked, not the canonical participant. */
  sportEventParticipantId: string;
  actorUserId?: string;
}

/** What a pick change has checked and read before it writes. */
interface PickChange {
  contest: ContestWithDraw;
  contestType: RosterContestType;
  /** Which table holds the entry's picks (`rosterPickPoolOf`, #3075). */
  pool: RosterPickPool;
  /** The event the field row is in, and the only event the change touches (#713), as far as its window check reads it. */
  sportEvent: SportEventRow;
  /** The covered slot whose entry rows hold the entry's status (`entryOnlySlotOf`, #2016). */
  entrySlotId: string;
  configuration: ContestRosterRules | null;
  /** The set the contest picks from: its tiers and cap, and which rows are on it. */
  sheet: PickSheet;
  salaryCap: number | null;
  entry: ContestEntry;
  engine: SelectionEngine;
  rosterSize: number;
  /** The row picked or unpicked, as the sheet held it before the entry was locked. */
  selectionParticipant: PickSheetParticipant;
}

/**
 * The rows a pick change judges the lineup by, read under the entry's lock (#3973): the picked
 * row and every row the entry holds, with the tiers placed with just those rows.
 */
interface LockedValues {
  tiers: SelectionTierConfig[];
  selectionParticipants: PickSheetParticipant[];
}

/** Selects and unselects one field row on one entry; picks are written through `ContestEntryPickService`. */
export class EntryPickChangeService {
  constructor(private readonly deps: EntryPickChangeServiceDeps) {}

  /**
   * Selects one field row for an entry (#1259), and answers with only what changed. Selecting a
   * pick the entry already holds changes nothing. A full tier swaps out its newest pick.
   *
   * The guards run in `loadPickChange`'s order, and that order is part of the contract. The
   * engine decides on the entry's picks as they stand under the entry's lock, so two changes to
   * one entry never decide on the same picks.
   */
  async selectPick(input: PickChangeInput): Promise<SelectionPickResult> {
    const change = await this.loadPickChange(input);
    const { engine, rosterSize } = change;
    const { contestId, entryId, sportEventParticipantId } = input;
    // What `decide` placed, read after the write; a field, so the closure's assignment is seen.
    const placed: { lineupSlot: number | null; replacedPickId: string | null } = { lineupSlot: null, replacedPickId: null };
    const locked: { values?: LockedValues } = {};
    const followUps = await this.returnedToDraft(change);
    const result = await this.deps.pickWrites.changeEntryPick({
      entryId,
      pool: change.pool,
      sportEventId: change.sportEvent.id,
      sportLeagueSeasonId: change.sportEvent.sportLeagueSeasonId,
      contestSeasonSlotId: change.entrySlotId,
      at: this.deps.now(),
      settle: (state) => this.statusAfterPickChange(change, lockedValuesOf(locked), state),
      jobs: followUps.jobs,
      decide: async (picks) => {
        const values = await this.readLockedValues(change, picks);
        locked.values = values;
        if (picks.some((pick) => pick.sportEventParticipantId === sportEventParticipantId)) return null;
        const selectionParticipant = values.selectionParticipants.find((row) => row.sportEventParticipantId === sportEventParticipantId)
          ?? change.selectionParticipant;
        const refusal = participantPickRefusal(selectionParticipant, { needsPrice: showsPrice(change.contest.typeDefinition) });
        if (refusal !== null) throw participantRefusedError(refusal, sportEventParticipantId);
        const outcome = engine.evaluate({
          participant: selectionParticipant,
          existingPicks: picks.map(toEntryPick),
          tiers: values.tiers,
          rosterSize,
        });
        if (outcome.kind === SelectionOutcomeKind.REJECT) {
          throw rejectionError(outcome, { contestId, entryId, participantId: sportEventParticipantId, rosterSize });
        }
        // Accept, or replace: a replacement first displaces the pick it takes the place of.
        placed.replacedPickId = outcome.kind === SelectionOutcomeKind.REPLACE ? outcome.replacedPickId : null;
        placed.lineupSlot = outcome.lineupSlot;
        return { removePickId: placed.replacedPickId, add: { sportEventParticipantId, participantId: selectionParticipant.participantId, lineupSlot: outcome.lineupSlot } };
      },
    });

    if (result.picksChanged) {
      this.deps.logger?.info(
        {
          action: 'selection.selectPick.placed',
          data: { contestId, entryId, sportEventParticipantId, ...placed },
        },
        placed.replacedPickId ? 'Replaced a pick in a full tier' : 'Placed a selection',
      );
    }
    return this.afterPickChange(change, result, followUps, lockedValuesOf(locked));
  }

  /**
   * Unselects one field row from an entry (#1259), and answers with only what changed.
   * Unselecting a pick the entry does not hold changes nothing. A golfer who withdrew after
   * being picked can still be removed, or the entry would be stuck holding them.
   */
  async unselectPick(input: PickChangeInput): Promise<SelectionPickResult> {
    const change = await this.loadPickChange(input);
    const { engine, rosterSize } = change;
    const { contestId, entryId, sportEventParticipantId } = input;
    const refusal = engine.refuseUnselect();
    if (refusal) throw rejectionError(refusal, { contestId, entryId, participantId: sportEventParticipantId, rosterSize });

    let removedPickId: string | null = null;
    const locked: { values?: LockedValues } = {};
    const followUps = await this.returnedToDraft(change);
    const result = await this.deps.pickWrites.changeEntryPick({
      entryId,
      pool: change.pool,
      sportEventId: change.sportEvent.id,
      sportLeagueSeasonId: change.sportEvent.sportLeagueSeasonId,
      contestSeasonSlotId: change.entrySlotId,
      at: this.deps.now(),
      settle: (state) => this.statusAfterPickChange(change, lockedValuesOf(locked), state),
      jobs: followUps.jobs,
      decide: async (picks) => {
        locked.values = await this.readLockedValues(change, picks);
        removedPickId = picks.find((pick) => pick.sportEventParticipantId === sportEventParticipantId)?.id ?? null;
        return removedPickId ? { removePickId: removedPickId, add: null } : null;
      },
    });

    if (result.picksChanged) {
      this.deps.logger?.info(
        { action: 'selection.unselectPick.removed', data: { contestId, entryId, sportEventParticipantId, pickId: removedPickId } },
        'Unselected a participant on the entry',
      );
    }
    return this.afterPickChange(change, result, followUps, lockedValuesOf(locked));
  }

  /**
   * Everything a pick change checks before it writes, in the contract's order: an unknown entry
   * answers 404 before an unauthenticated caller 401, because which entry was meant is not a
   * secret and a missing one is the more specific complaint; then ownership, the pick window,
   * the roster, and the field row being in the contest's event and on its pick sheet.
   *
   * It reads the field row's event, the contest, the row's one event (the contest's current one
   * when the contest does not cover the row's, so that row is refused after the entry and actor
   * checks), the configuration, the one entry, the actor's seat on its squad, the event's pick
   * sheet (its set's tiers and cap), and the picked row on it by id.
   */
  private async loadPickChange(input: PickChangeInput): Promise<PickChange> {
    const { contestId, entryId, sportEventParticipantId, actorUserId } = input;
    const rowEventId = await this.deps.field.findSportEventIdOf(sportEventParticipantId);
    const contest = await this.deps.contests.findWithDrawById(contestId);
    if (!contest) throw selectionErrors.contestNotFound(contestId);
    const { typeDefinition } = contest;
    if (typeDefinition.entryMethod === ContestEntryMethod.BOXES) throw selectionErrors.contestTakesSquares(contestId);
    if (!isRosterContestType(typeDefinition)) throw selectionErrors.contestTakesGamePicks(contestId);
    const contestType = typeDefinition.code;

    const now = this.deps.now();
    // The pick is in the event its field row belongs to (#713); a row from outside the contest
    // reads the contest's current event and is refused below.
    const coveredRowEventId = rowEventId !== null && contest.sportEventIds.includes(rowEventId) ? rowEventId : undefined;
    const sportEventId = roomEventIdOf(contest, { requestedSportEventId: coveredRowEventId, now });
    const sportEvent = sportEventId === undefined ? undefined : await this.deps.sportEvents.findRowById(sportEventId);
    const entrySlotId = entryOnlySlotOf(contest);
    if (!sportEvent || entrySlotId === null) throw selectionErrors.contestHasNoEvent(contestId);

    const [configuration, entry] = await Promise.all([
      this.deps.configurations.findRosterRulesByContest(contestId),
      this.deps.entries.findById(entryId),
    ]);
    if (!entry || entry.contestId !== contestId) throw selectionErrors.entryNotFound(entryId, contestId);

    if (!actorUserId) throw selectionErrors.authSessionRequired();

    const [membership, sheet] = await Promise.all([
      this.deps.squadMemberships.findBySquadAndUser(entry.squadId, actorUserId),
      // The set the contest picks from: the first slot it covers holding one (#2044).
      this.deps.tiers.getPickSheet(sportEvent.id, contestSetChoice(typeDefinition, contestRoundCoverage(contest).slotDefinitionIds), pricedRosterSizeOf(configuration?.rules)),
    ]);
    if (!isActiveSquadMembership(membership)) throw selectionErrors.entryAccessDenied();

    const engine = getSelectionEngine(contestType);
    // How many picks the roster holds needs the set's tiers alone, not who is in them.
    const tiers = selectionTiersOf(configuration, pickSheetTierGroups(sheet, []));

    // Placing, swapping and unselecting alike: once the contest leaves OPEN its picks are
    // revealed to the league, so a change after that would be made with the others in view;
    // and once the event's start time passes the golfers are playing. A roster contest's window
    // never closes on one Game (only squares does, refused above), so it reads no games.
    const pickWindow = contestEventWindow(contest, sportEvent, []);
    if (rosterPicksRefusal(contest, pickWindow, { own: true, submitted: isEntrySubmittedOn(entry, entrySlotId) }, now) !== null) {
      this.deps.logger?.warn(
        { action: 'selection.pickChange.locked', data: { contestId, entryId, status: contest.status } },
        'Refused a pick change on a contest that no longer takes picks',
      );
      throw lockedSelectionError(contest, contestId);
    }

    const rosterSize = engine.rosterSize({ configuration, tiers });
    if (rosterSize <= 0) throw selectionErrors.selectionConfigBroken(contestId);

    if (rowEventId !== sportEvent.id) {
      throw selectionErrors.participantNotInEvent(sportEventParticipantId, contestId);
    }
    const pickedRow = (await this.deps.tiers.getPickSheetRows(sheet, [sportEventParticipantId])).at(0);
    if (!pickedRow) {
      throw selectionErrors.participantNotSelectable(sportEventParticipantId, contestId);
    }

    return {
      contest,
      contestType,
      // Where its roster picks live (#3075): its configuration's coverage.
      pool: rosterPickPoolOf(configuration?.coverageMode ?? null),
      sportEvent,
      entrySlotId,
      configuration,
      sheet,
      salaryCap: sheet.salaryCap,
      entry,
      engine,
      rosterSize,
      selectionParticipant: toPickSheetParticipant(pickedRow),
    };
  }

  /**
   * Under the entry's lock (#3973): the picked row and every row the entry holds, with their tier
   * and price on the sheet, read in one statement. Read here, not before the lock, so a pick
   * another change committed while this one waited is judged by its tier and price too.
   */
  private async readLockedValues(change: PickChange, picks: readonly LockedEntryPick[]): Promise<LockedValues> {
    const ids = [...new Set([change.selectionParticipant.sportEventParticipantId, ...picks.map((pick) => pick.sportEventParticipantId)])];
    const rows = await this.deps.tiers.getPickSheetRows(change.sheet, ids);
    return {
      tiers: selectionTiersOf(change.configuration, pickSheetTierGroups(change.sheet, rows)),
      selectionParticipants: rows.map(toPickSheetParticipant),
    };
  }

  /**
   * After a pick change: the entry's status as the locked change left it, and its picks read
   * once for the answer.
   */
  private async afterPickChange(change: PickChange, result: EntryChangeResult, followUps: JobsForWrite, values: LockedValues): Promise<SelectionPickResult> {
    if (result.statusChanged) followUps.queued();
    const picks = await this.deps.picks.findByEntriesInEvent([change.entry.id], change.sportEvent.id, change.pool);
    // The status read under the lock, moved or not: a co-owner's submit may have committed while the change waited.
    const entry = withSlotStatus(change.entry, change.entrySlotId, result);
    // A priced lineup's summary prices its open places at the cheapest rows still open; no other reads any.
    const openPlaces = Math.max(0, change.rosterSize - picks.length);
    const openField = showsPrice(change.contest.typeDefinition) && openPlaces > 0
      ? (await this.deps.tiers.getCheapestOpenRows(change.sheet, picks.map((pick) => pick.sportEventParticipantId), openPlaces)).map(toPickSheetParticipant)
      : [];
    // The one status a pick change moves an entry to is DRAFT (`statusAfterPickChange`), so the answer says so here.
    const returnedToDraft = result.statusChanged && result.status === ContestEntryStatus.DRAFT;
    return { ...pickResult({ ...change, entry }, values, picks, openField), returnedToDraft };
  }

  /**
   * The follow-ups of a pick change sending the entry's submitted lineup back to DRAFT, the one
   * move a pick change makes, for its write to carry (#1969). Collected on every pick change,
   * before the write knows whether the entry moves, so the handlers of
   * `CONTEST_ENTRY_SLOT_STATUS_CHANGED` must stay read-free.
   */
  private returnedToDraft(change: PickChange): Promise<JobsForWrite> {
    return this.deps.domainEvents.collect({
      type: DomainEventType.CONTEST_ENTRY_SLOT_STATUS_CHANGED,
      contestEntrySlot: { contestId: change.contest.id, contestEntryId: change.entry.id, contestSeasonSlotId: change.entrySlotId },
      from: ContestEntryStatus.SUBMITTED,
      to: ContestEntryStatus.DRAFT,
    });
  }

  /**
   * Under the entry's lock, after a pick change on a submitted event: a lineup it could no longer
   * be submitted with goes back to DRAFT (#481), so it stops counting until its owner fixes it
   * and submits again. That is a lineup left short, or a budget lineup a swap took over the cap
   * (#93). A swap within a full tier, or one that stays under the cap, keeps the event
   * submitted. Only the changed event moves (#713). The status is the one read under the lock,
   * so a submit that committed while the change waited is judged too (#1300).
   */
  private statusAfterPickChange(
    change: PickChange,
    values: LockedValues,
    state: LockedEntryEvent & { picksChanged: boolean },
  ): ContestEntryStatus | null {
    if (!state.picksChanged || state.status !== ContestEntryStatus.SUBMITTED) return null;
    const { issues } = lineupIssues({ ...change, ...values }, change.engine, state.picks, change.rosterSize);
    if (issues.length === 0) return null;
    this.deps.logger?.info(
      {
        action: 'selection.pickChange.returnedToDraft',
        data: {
          contestId: change.contest.id,
          entryId: change.entry.id,
          sportEventId: change.sportEvent.id,
          issues: issues.map((issue) => issue.kind),
        },
      },
      'A pick change left a submitted lineup unsubmittable; the entry is a draft again',
    );
    return ContestEntryStatus.DRAFT;
  }
}

/** The entry's picks, its status in the event and its lineup summary: what the room merges in. */
function pickResult(
  change: PickChange,
  values: LockedValues,
  picks: readonly ContestEntryPickWithParticipant[],
  openField: readonly PickSheetParticipant[],
): Omit<SelectionPickResult, 'returnedToDraft'> {
  const { engine, rosterSize, entry } = change;
  const entryStatus = contestEntrySlotStatus(entry, change.entrySlotId);
  const priceBySportEventParticipantId = buildPriceLookup(values);
  return {
    contestId: change.contest.id,
    entryId: entry.id,
    sportEventId: change.sportEvent.id,
    entryStatus,
    // The change was accepted, so the entry takes changes.
    submitRefusal: rosterSubmitRefusal({
      takesChanges: true,
      submitted: entryStatus === ContestEntryStatus.SUBMITTED,
      issues: lineupIssues({ ...change, ...values }, engine, picks.map(lineupPickOf), rosterSize).issues,
    }),
    picks: buildPickHistory({
      picks,
      contestEntryById: new Map([[entry.id, entry]]),
      tierByParticipantId: buildTierByParticipantId(values.tiers),
      priceBySportEventParticipantId,
      engine,
    }),
    lineupSummary: engine.summarizeLineup({
      configuration: change.configuration,
      salaryCap: change.salaryCap,
      rosterSize,
      tiers: values.tiers,
      picks: picks.map((pick) => ({
        participantId: pick.participant.participantId,
        price: priceBySportEventParticipantId.get(pick.sportEventParticipantId),
      })),
      openField,
    }),
  };
}

/** A pick sheet row as the engines take it: selectable exactly while its field entry is active. */
function toPickSheetParticipant(row: PickSheetRow): PickSheetParticipant {
  return {
    sportEventParticipantId: row.sportEventParticipantId,
    participantId: row.participantId,
    status: row.status,
    price: row.price ?? undefined,
    tierNumber: row.tierNumber,
    isAvailable: isInField(row),
  };
}

/** The rows `decide` read under the entry's lock; `decide` runs on every change before `settle` and the answer. */
function lockedValuesOf(locked: { values?: LockedValues }): LockedValues {
  if (locked.values === undefined) throw new Error('A pick change read no values under the entry lock');
  return locked.values;
}

/** The shape an engine reasons over: a pick's id, whom it points at, and its place. */
function toEntryPick(pick: LockedEntryPick): EntryPick {
  return { id: pick.id, participantId: pick.participantId, lineupSlot: pick.lineupSlot ?? undefined };
}

/**
 * The contract error an engine's rejection answers with, one case per reject code; a tier the
 * set does not have is a fault (a 500).
 */
function rejectionError(
  rejection: SelectionRejection,
  request: { contestId: string; entryId: string; participantId: string; rosterSize: number },
): Error {
  switch (rejection.code) {
    case SelectionRejectCode.DEALT_BY_DRAW:
      return selectionErrors.dealtByDraw(request.contestId);
    case SelectionRejectCode.ENTRY_COMPLETE:
      return selectionErrors.entryComplete(request.entryId, request.rosterSize);
    case SelectionRejectCode.TIER_MISSING:
      return selectionErrors.tierMissing(request.participantId);
    case SelectionRejectCode.TIER_NOT_FOUND:
      return selectionErrors.tierNotInSet(rejection.tierNumber, request.contestId);
  }
}

/** The error a pick of a participant who cannot be picked answers with. */
function participantRefusedError(refusal: ParticipantPickRefusal, sportEventParticipantId: string): CodedError {
  return refusal === ParticipantPickRefusal.NO_PRICE
    ? selectionErrors.priceMissing(sportEventParticipantId)
    : selectionErrors.participantUnavailable(sportEventParticipantId, refusal);
}

/**
 * Why a pick change is refused once picks have closed: a drawn contest's picks are the draw's
 * (#601); otherwise the contest no longer takes picks, or the event has started while it still does.
 */
function lockedSelectionError(contest: Pick<Contest, 'drawnAt' | 'status'>, contestId: string): CodedError {
  if (contest.drawnAt) return selectionErrors.dealtByDraw(contestId);
  return doesContestTakePicks(contest.status)
    ? selectionErrors.selectionLockedByEventStart(contestId)
    : selectionErrors.selectionLocked(contestId, contest.status);
}
