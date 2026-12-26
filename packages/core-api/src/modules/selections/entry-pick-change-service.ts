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
 * seat on its squad, the one event the field row belongs to, and the event's pick sheet (each
 * row's tier and price, no names). Its dependencies name only those reads, so the compiler
 * refuses a whole-field or every-entry read here. The room (`SelectionService`) reads the rest.
 *
 * Use it for: the two pick routes (`PUT` and `DELETE .../picks/:sportEventParticipantId`).
 * Don't use it for: showing the room, submitting an entry or running a draw (`SelectionService`),
 * or a game pick (`PredictionService`).
 */

import type { FastifyBaseLogger } from 'fastify';
import {
  ContestEntryStatus,
  ContestType,
  SquadMembershipStatus,
  contestEntrySlotStatus,
  contestRoundCoverage,
  contestSetChoice,
  entryOnlySlotOf,
  isInField,
  isPredictionContestType,
  type Contest,
  type ContestConfiguration,
  type ContestEntry,
  type RosterContestType,
} from '@poolmaster/shared/domain';
import {
  type SportEventPickTiming,
  rosterPickPoolOf,
  type RosterPickPool,
  type ContestConfigurationRepository,
  type ContestEntryPickRepository,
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
import { areEventPicksOpen, contestEventWindow } from '../contests/entry-window';
import { DomainEventType, type DomainEvents } from '../domain-events';
import type { PickSheetRow, SportEventTierService } from '../events/sport-event-tier-service';
import {
  buildAvailableParticipantIds,
  buildPickHistory,
  buildPriceLookup,
  lineupIssues,
  openFieldOf,
  roomEventIdOf,
  selectionTiersOf,
  takesPicks,
  withSlotStatus,
} from './selection-checks';
import { selectionErrors, type SelectionError } from './selection-errors';
import { getSelectionEngine } from './selection-engines/registry';
import {
  SelectionOutcomeKind,
  SelectionRejectCode,
  type EntryPick,
  type SelectionEngine,
  type SelectionRejection,
} from './selection-engines/selection-engine';
import { buildTierByParticipantId } from './selection-rules';
import type { PickSheetParticipant, SelectionPickResult, SelectionTierConfig } from './types';

/** What a pick change reads, and nothing more (#3973): see the module comment. */
export interface EntryPickChangeServiceDeps {
  contests: Pick<ContestRepository, 'findById'>;
  configurations: Pick<ContestConfigurationRepository, 'findByContest'>;
  /** The one entry the change is on, never the contest's entries, and no squad. */
  entries: Pick<ContestEntryRepository, 'findById'>;
  /** Whether the actor has a seat on that entry's squad, never every squad's memberships. */
  squadMemberships: Pick<SquadMembershipRepository, 'findBySquadAndUser'>;
  /** The one event the field row belongs to: its start times close its pick changes. */
  sportEvents: Pick<SportEventRepository, 'findPickTiming'>;
  /** The field row picked: which event it is in, and nothing more (its status and values are on the sheet). */
  field: Pick<SportEventParticipantRepository, 'findSportEventIdOf'>;
  /** The event's pick sheet: each row's tier and price, the set's tiers and its cap, and no names. */
  tiers: Pick<SportEventTierService, 'getPickSheet'>;
  /** The entry's picks in the event, read once after the write for the answer. */
  picks: Pick<ContestEntryPickRepository, 'findByEntriesWithParticipant'>;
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
  contest: Contest;
  contestType: RosterContestType;
  /** Which table holds the entry's picks (`rosterPickPoolOf`, #3075). */
  pool: RosterPickPool;
  /** The event the field row is in, and the only event the change touches (#713). */
  /** The event the pick is on, as far as its window check reads it. */
  sportEvent: SportEventPickTiming;
  /** The covered slot whose entry rows hold the entry's status (`entryOnlySlotOf`, #2016). */
  entrySlotId: string;
  configuration: ContestConfiguration | null;
  salaryCap: number | null;
  tiers: SelectionTierConfig[];
  /** The event's pick sheet rows: every row of the set, with its tier and price, and no name. */
  selectionParticipants: PickSheetParticipant[];
  entry: ContestEntry;
  engine: SelectionEngine;
  rosterSize: number;
  /** The row picked or unpicked, as the sheet holds it. */
  selectionParticipant: PickSheetParticipant;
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
    const { engine, rosterSize, selectionParticipant } = change;
    const { contestId, entryId, sportEventParticipantId } = input;
    // What `decide` placed, read after the write; a field, so the closure's assignment is seen.
    const placed: { lineupSlot: number | null; replacedPickId: string | null } = { lineupSlot: null, replacedPickId: null };
    const followUps = await this.returnedToDraft(change);
    const result = await this.deps.pickWrites.changeEntryPick({
      entryId,
      pool: change.pool,
      sportEventId: change.sportEvent.id,
      contestSeasonSlotId: change.entrySlotId,
      at: this.deps.now(),
      settle: (state) => this.statusAfterPickChange(change, state),
      jobs: followUps.jobs,
      decide: (picks) => {
        if (picks.some((pick) => pick.sportEventParticipantId === sportEventParticipantId)) return null;
        if (!selectionParticipant.isAvailable) {
          throw selectionErrors.participantUnavailable(sportEventParticipantId, selectionParticipant.status);
        }
        const outcome = engine.evaluate({
          participant: selectionParticipant,
          existingPicks: picks.map(toEntryPick),
          tiers: change.tiers,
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
    return this.afterPickChange(change, result, followUps);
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
    const followUps = await this.returnedToDraft(change);
    const result = await this.deps.pickWrites.changeEntryPick({
      entryId,
      pool: change.pool,
      sportEventId: change.sportEvent.id,
      contestSeasonSlotId: change.entrySlotId,
      at: this.deps.now(),
      settle: (state) => this.statusAfterPickChange(change, state),
      jobs: followUps.jobs,
      decide: (picks) => {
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
    return this.afterPickChange(change, result, followUps);
  }

  /**
   * Everything a pick change checks before it writes, in the contract's order: an unknown entry
   * answers 404 before an unauthenticated caller 401, because which entry was meant is not a
   * secret and a missing one is the more specific complaint; then ownership, the pick window,
   * the roster, and the field row being in the contest's event and on its pick sheet.
   *
   * It reads the field row, the contest, the row's one event (the contest's current one when the
   * contest does not cover the row's, so that row is refused after the entry and actor checks),
   * the configuration, the one entry, the actor's seat on its squad, and the event's pick sheet.
   */
  private async loadPickChange(input: PickChangeInput): Promise<PickChange> {
    const { contestId, entryId, sportEventParticipantId, actorUserId } = input;
    const rowEventId = await this.deps.field.findSportEventIdOf(sportEventParticipantId);
    const contest = await this.deps.contests.findById(contestId);
    if (!contest) throw selectionErrors.contestNotFound(contestId);
    const { contestType } = contest;
    if (contestType === ContestType.SQUARES) throw selectionErrors.contestTakesSquares(contestId);
    if (isPredictionContestType(contestType)) throw selectionErrors.contestTakesGamePicks(contestId);

    const now = this.deps.now();
    // The pick is in the event its field row belongs to (#713); a row from outside the contest
    // reads the contest's current event and is refused below.
    const coveredRowEventId = rowEventId !== null && contest.sportEventIds.includes(rowEventId) ? rowEventId : undefined;
    const sportEventId = roomEventIdOf(contest, { requestedSportEventId: coveredRowEventId, now });
    const sportEvent = sportEventId === undefined ? undefined : await this.deps.sportEvents.findPickTiming(sportEventId);
    const entrySlotId = entryOnlySlotOf(contest);
    if (!sportEvent || entrySlotId === null) throw selectionErrors.contestHasNoEvent(contestId);

    const [configuration, entry] = await Promise.all([
      this.deps.configurations.findByContest(contestId),
      this.deps.entries.findById(entryId),
    ]);
    if (!entry || entry.contestId !== contestId) throw selectionErrors.entryNotFound(entryId, contestId);

    if (!actorUserId) throw selectionErrors.authSessionRequired();

    const [membership, sheet] = await Promise.all([
      this.deps.squadMemberships.findBySquadAndUser(entry.squadId, actorUserId),
      // The set the contest picks from: the first slot it covers holding one (#2044).
      this.deps.tiers.getPickSheet(sportEvent.id, contestSetChoice(contestType, contestRoundCoverage(contest).slotDefinitionIds)),
    ]);
    if (membership?.status !== SquadMembershipStatus.ACTIVE) throw selectionErrors.entryAccessDenied();

    const engine = getSelectionEngine(contestType);
    const tiers = selectionTiersOf(configuration, sheet.tiers);

    // Placing, swapping and unselecting alike: once the contest leaves OPEN its picks are
    // revealed to the league, so a change after that would be made with the others in view;
    // and once the event's start time passes the golfers are playing. A roster contest's window
    // never closes on one Game (only squares does, refused above), so it reads no games.
    const pickWindow = contestEventWindow(contest, configuration?.rules, sportEvent, []);
    if (!areEventPicksOpen(contest, pickWindow, now)) {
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
    const selectionParticipants = sheet.rows.map(toPickSheetParticipant);
    const selectionParticipant = selectionParticipants.find(
      (participant) => participant.sportEventParticipantId === sportEventParticipantId,
    );
    if (!selectionParticipant) {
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
      salaryCap: sheet.salaryCap,
      tiers,
      selectionParticipants,
      entry,
      engine,
      rosterSize,
      selectionParticipant,
    };
  }

  /**
   * After a pick change: the entry's status as the locked change left it, and its picks read
   * once for the answer.
   */
  private async afterPickChange(change: PickChange, result: EntryChangeResult, followUps: JobsForWrite): Promise<SelectionPickResult> {
    if (result.statusChanged) followUps.queued();
    const picks = await this.deps.picks.findByEntriesWithParticipant([change.entry.id], { sportEventId: change.sportEvent.id });
    const entry = result.statusChanged ? withSlotStatus(change.entry, change.entrySlotId, result) : change.entry;
    return pickResult({ ...change, entry }, picks);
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
    state: LockedEntryEvent & { picksChanged: boolean },
  ): ContestEntryStatus | null {
    if (!state.picksChanged || state.status !== ContestEntryStatus.SUBMITTED) return null;
    const { issues } = lineupIssues(change, change.engine, state.picks, change.rosterSize);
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
function pickResult(change: PickChange, picks: readonly ContestEntryPickWithParticipant[]): SelectionPickResult {
  const { engine, rosterSize, entry } = change;
  const priceBySportEventParticipantId = buildPriceLookup(change);
  const held = new Set(picks.map((pick) => pick.sportEventParticipantId));
  const available = buildAvailableParticipantIds(change);
  return {
    contestId: change.contest.id,
    entryId: entry.id,
    sportEventId: change.sportEvent.id,
    entryStatus: contestEntrySlotStatus(entry, change.entrySlotId),
    picks: buildPickHistory({
      picks,
      contestEntryById: new Map([[entry.id, entry]]),
      tierByParticipantId: buildTierByParticipantId(change.tiers),
      priceBySportEventParticipantId,
      engine,
    }),
    lineupSummary: engine.summarizeLineup({
      configuration: change.configuration,
      salaryCap: change.salaryCap,
      rosterSize,
      tiers: change.tiers,
      picks: picks.map((pick) => ({
        participantId: pick.participant.participantId,
        price: priceBySportEventParticipantId.get(pick.sportEventParticipantId),
      })),
      openField: openFieldOf(change, available, held),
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
    case SelectionRejectCode.PRICE_MISSING:
      return selectionErrors.priceMissing(request.participantId);
    case SelectionRejectCode.TIER_MISSING:
      return selectionErrors.tierMissing(request.participantId);
    case SelectionRejectCode.TIER_NOT_FOUND:
      return selectionErrors.tierNotInSet(rejection.tierNumber, request.contestId);
  }
}

/**
 * Why a pick change is refused once picks have closed: a drawn contest's picks are the draw's
 * (#601); otherwise the contest no longer takes picks, or the event has started while it still does.
 */
function lockedSelectionError(contest: Pick<Contest, 'drawnAt' | 'status'>, contestId: string): SelectionError {
  if (contest.drawnAt) return selectionErrors.dealtByDraw(contestId);
  return takesPicks(contest.status)
    ? selectionErrors.selectionLockedByEventStart(contestId)
    : selectionErrors.selectionLocked(contestId, contest.status);
}
