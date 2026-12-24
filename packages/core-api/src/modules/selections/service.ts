/**
 * SelectionService — the selection room's two operations, their rules, guards, ordering and side
 * effects (#324, `docs/LAYERS.md` §2.4).
 *
 * Before this, all of it lived in `routes.ts`: fifteen module-private functions and thirteen
 * direct Prisma calls, with the submission path's ten validation rules interleaved with the
 * writes that depend on them. The rules were never wrong — they are more thorough than the
 * `engine/` classes #323 deleted — they were just unreachable from anywhere but an HTTP
 * request, so the only way to test a selection rule was to send one.
 *
 * **A pick change is one of two explicit calls (#1259).** Selecting places a pick, or *replaces*
 * the entry's newest pick in a tier that is already full; unselecting removes one. Each is
 * idempotent: selecting a held pick or unselecting one not held changes nothing. Each answers
 * with only what changed on the entry, never the whole room. (The old toggle, where re-sending a
 * held pick removed it, is gone: a double tap could undo itself.)
 *
 * **This is the shared handler; the per-type rules are engines (#198).** Auth, the pick
 * window, participant-in-event, availability, exclusivity and persistence are the same for
 * every contest type and live here. What differs (roster size, what a selection does to the
 * entry, lineup completeness, a pick's round) is a `SelectionEngine`, looked up by the
 * contest's `ContestType`; every type has one. An engine's `evaluate` returns
 * which outcome applies, and this service performs it.
 *
 * Dependencies arrive as an **options object**. `docs/LAYERS.md` §5 records why: the services
 * with twelve, nine and seven positional constructor parameters could not be safely
 * converted, and the attempt landed "a Prisma mock in a logger slot".
 */

import { managesLeague } from '../leagues/league-manager';
import type { Clock } from '../../core/clock';
import { tierLabel } from '@poolmaster/shared/display-strings';
import { randomBytes } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import {
  ContestEntryStatus,
  ContestStatus,
  ContestType,
  allowsSeasonCoverage,
  contestEntrySlotStatus,
  contestEntrySlotTiebreaker,
  entryOnlySlotOf,
  eventOfCoveredSlot,
  contestRoundCoverage,
  isPredictionContestType,
  type BudgetContestRules,
  type ContestEntry,
  type Participant,
  type SportEvent,
  type SportEventParticipant,
  type TieredContestRules,
  currentCoveredSlot,
  contestSetChoice,
  tierSetKindOf,
  TierSetKind,
  isPicksByTierRules,
  hasSportEventStarted,
  LineupValue,
} from '@poolmaster/shared/domain';
import { RosterPickPool, rosterPickPoolOf } from '@poolmaster/shared/db';
import type {
  BracketSeatRepository,
  ContestConfigurationRepository,
  ContestEntryPickRepository,
  ContestEntryPickWithParticipant,
  ContestEntryRepository,
  ContestRepository,
  LeagueMembershipRepository,
  LockedEntryPick,
  PendingDrawReceipts,
  SportEventParticipantRepository,
  ParticipantRepository,
  SportEventRepository,
  SportEventRoundMatchRepository,
  SquadMembershipRepository,
} from '@poolmaster/shared/db';
import {
  ContestDrawAlreadyRunError,
  ContestDrawEntriesChangedError,
  type ContestEntryPickService,
  type EntryChangeResult,
  type LockedEntryEvent,
} from '../contest-entry-picks';
import type { ContestService, EntrySubmittedReceiptInput } from '../contests/service';
import { areEventPicksOpen, areEventPicksRevealed, contestEventWindow } from '../contests/entry-window';
import { lineupValueShown } from '../contests/entry-lineup';
import type { SportEventTierGroup, SportEventTierService, TierSetChoice } from '../events/sport-event-tier-service';
import { selectionErrors, type SelectionError } from './selection-errors';
import {
  buildSelectionTiers,
  buildEntryUserIdMap,
  buildSelectionParticipants,
  buildTierByParticipantId,
  buildValuationLookup,
  mapContestStatusToSelectionStatus,
  randomDrawField,
} from './selection-rules';
import { getSelectionEngine } from './selection-engines/registry';
import { dealRandomDraw } from './selection-engines/random-draw';
import {
  SelectionOutcomeKind,
  SelectionRejectCode,
  type EngineRules,
  type EntryPick,
  type SelectionEngine,
  type SelectionRejection,
} from './selection-engines/selection-engine';
import {
  LineupIssueKind,
  type LineupIssue,
  type LineupPreview,
  type SelectionContext,
  type SelectionEntry,
  type PickHistoryRow,
  type SelectionView,
  type SelectionGroup,
  type SelectionParticipant,
  type SelectionPickResult,
  type SelectionTierConfig,
} from './types';
import { errorMessage } from '../../core/error-message';
import type { JobsForWrite } from '../background-jobs/background-job-queue';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { isLeagueReadOnly } from '../leagues/league-read-only';

export interface SelectionServiceDeps {
  contests: ContestRepository;
  configurations: ContestConfigurationRepository;
  entries: ContestEntryRepository;
  /** Only ever read for the actor's own row, to answer whether they manage the league (#2894). */
  memberships: LeagueMembershipRepository;
  squadMemberships: SquadMembershipRepository;
  field: SportEventParticipantRepository;
  participants: ParticipantRepository;
  /** Read-only by design (#247); the two pick writes below go through `pickWrites`. */
  picks: ContestEntryPickRepository;
  /**
   * The single enforced pick-write path (plans/117 §7.1): `changeEntryPick` locks the entry,
   * reads its picks and writes the change in one transaction, and `recordDraw` deals a random
   * draw.
   */
  pickWrites: ContestEntryPickService;
  tiers: SportEventTierService;
  /**
   * Sends the "Entry submitted" confirmation once an entry is submitted (#481). Optional so the
   * room can be built without mail; the contests module owns the email.
   */
  entryReceipts?: Pick<ContestService, 'sendEntrySubmittedEmails'>;
  /** Read for the contest's events' start times, the cutoff for each event's pick changes. */
  sportEvents: Pick<SportEventRepository, 'findByIds'>;
  /** An event's games: a test slot's pick window runs on them once its event is under way (#2615). */
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent'>;
  now: Clock;
  /** A Season's teams: what the draw of a contest covering a whole Season deals (#2971). */
  seasonTeams: Pick<BracketSeatRepository, 'findSeasonTeamIds'>;
  /** The seed a random draw shuffles by (#601); a fresh random one per draw unless given. */
  drawSeed?: () => string;
  /** What follows an entry's status moving (#1969): the follow-up work the domain event map gives it. */
  domainEvents: Pick<DomainEvents, 'collect' | 'collectAll'>;
  logger?: FastifyBaseLogger;
}

export interface GetSelectionStateInput {
  contestId: string;
  /**
   * The entry whose selections to show; defaults to the actor's own entry. Another team's
   * entry is honoured only once the event's picks are revealed.
   */
  selectedEntryId?: string;
  /** The contest event to show (#713); defaults to its next event not yet started, else its last. */
  sportEventId?: string;
  actorUserId?: string;
  /** Root admins see a DRAFT contest's room, as they see the contest itself (#117). */
  actorIsRootAdmin?: boolean;
}

/** A roster setup's pick preview (#1612): its event, its unsaved rules and the trial picks. */
export interface PreviewLineupInput {
  sportEventId: string;
  rules: TieredContestRules | BudgetContestRules;
  /** The field rows tapped so far, as an entry's picks. */
  sportEventParticipantIds: readonly string[];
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
  context: SelectionContext;
  engine: SelectionEngine;
  entry: SelectionContext['entries'][number];
  rosterSize: number;
  selectionParticipant: SelectionParticipant;
}

/**
 * What the automatic Sweepstakes draw did (#2700): drew it; found it drawn already; found it
 * closed (no longer an open Sweepstakes taking picks) or not yet due; found no entry to deal; or
 * found a field too small to deal every entry, with the event, for the job's finding.
 */
export type SweepstakesAutoDrawOutcome =
  | { outcome: 'alreadyDrawn' | 'closed' | 'notDue' | 'noEntries' }
  /** Drawn: the event is named so a SWEEPSTAKES_CANNOT_DRAW raised by an earlier sweep resolves. */
  | { outcome: 'drawn'; sportEvent: SportEvent }
  | { outcome: 'fieldTooSmall'; sportEvent: SportEvent; fieldSize: number; entryCount: number; picksPerEntry: number };

export interface RunDrawInput {
  contestId: string;
  /** The commissioner running the draw; the route's gate has already checked them. */
  actorUserId?: string;
}

export interface SubmitEntryInput {
  contestId: string;
  entryId: string;
  /** The entry slot submitted (#2016): its event's lineup ("submit your Masters picks"). */
  contestSeasonSlotId: string;
  actorUserId?: string;
}

/**
 * Owns the selection room's two operations and their rules; picks are written through
 * `ContestEntryPickService`.
 */
export class SelectionService {
  constructor(private readonly deps: SelectionServiceDeps) {}

  /**
   * A roster setup's pick screen before the contest is saved (#1612): the event's field grouped as
   * the setup's rules group it, with the commissioner's trial picks marked and summarised. It reads
   * the event, its field and its tiers the way the room does, and writes nothing. A budget setup
   * picks under the event's salary cap, so an event never priced answers 409
   * CONTEST_EVENT_NOT_PRICED; a trial pick outside the event's field answers 400.
   */
  async previewLineup(input: PreviewLineupInput): Promise<LineupPreview> {
    const sportEvent = (await this.deps.sportEvents.findByIds([input.sportEventId])).at(0);
    if (!sportEvent) throw selectionErrors.sportEventNotFound(input.sportEventId);
    const { rules } = input;
    const field = await this.deps.field.findBySportEvent(sportEvent.id);
    const { selectionParticipants, tierGroups, salaryCap } = await this.readEventField(sportEvent, field);
    // A budget setup picks under the cap of the set it reads, so an event never priced has none to preview under.
    if (rules.contestType === ContestType.BUDGET_PICK && salaryCap === null) throw selectionErrors.eventNotPriced(sportEvent.id);
    const configuration: EngineRules = { rules };
    const participantByRowId = new Map(selectionParticipants.map((row) => [row.sportEventParticipantId, row]));
    const picked = input.sportEventParticipantIds.map((rowId) => {
      const row = participantByRowId.get(rowId);
      if (!row) throw selectionErrors.previewPickNotInEvent(rowId, sportEvent.id);
      return row;
    });

    const engine = getSelectionEngine(rules.contestType);
    const tiers = selectionTiersOf(configuration, tierGroups);
    const rosterSize = engine.rosterSize({ configuration, tiers });
    const pickedIds = new Set(picked.map((row) => row.sportEventParticipantId));
    const lineup = {
      configuration,
      salaryCap,
      rosterSize,
      tiers,
      picks: picked.map((row) => ({ participantId: row.participantId, price: row.price })),
    };
    const available = buildAvailableParticipantIds({ selectionParticipants });

    return {
      sportEventId: sportEvent.id,
      contestType: rules.contestType,
      rosterSize,
      selectionGroups: buildSelectionGroups({ contestType: rules.contestType, tiers, selectionParticipants }, engine, rosterSize, pickedIds),
      pickCount: picked.length,
      isComplete: rosterSize > 0 && engine.findLineupIssues(lineup).length === 0,
      lineupSummary: engine.summarizeLineup({
        ...lineup,
        openField: openFieldOf({ selectionParticipants }, available, pickedIds),
      }),
    };
  }

  /**
   * The selection room as the actor should see it. 404 for an unknown contest, and for a DRAFT
   * one to anyone but its league's commissioners and root admins, the answer the contest read
   * gives (#117).
   */
  async getSelectionState(input: GetSelectionStateInput): Promise<SelectionView> {
    const context = await this.loadContext(input.contestId, input.sportEventId);

    if (
      context.contest.status === ContestStatus.DRAFT
      && !(await this.canSeeDraftContest(context.contest.leagueId, input))
    ) {
      this.deps.logger?.warn(
        { action: 'selection.getSelectionState.draftHidden', data: { contestId: input.contestId } },
        'Hid a draft contest\'s room from a member',
      );
      throw selectionErrors.contestNotFound(input.contestId);
    }

    const engine = getSelectionEngine(context.contestType);

    return this.buildRoomView({
      context,
      engine,
      selectedEntryId: input.selectedEntryId,
      actorUserId: input.actorUserId,
    });
  }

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
    const { context, engine, rosterSize, selectionParticipant } = change;
    const { contestId, entryId, sportEventParticipantId } = input;
    // What `decide` placed, read after the write; a field, so the closure's assignment is seen.
    const placed: { lineupSlot: number | null; replacedPickId: string | null } = { lineupSlot: null, replacedPickId: null };
    const followUps = await this.returnedToDraft(change);
    const result = await this.deps.pickWrites.changeEntryPick({
      entryId,
      pool: context.pool,
      sportEventId: context.sportEvent.id,
      contestSeasonSlotId: context.entrySlotId,
      at: this.now(),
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
          tiers: context.tiers,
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
    const { context, engine, rosterSize } = change;
    const { contestId, entryId, sportEventParticipantId } = input;
    const refusal = engine.refuseUnselect();
    if (refusal) throw rejectionError(refusal, { contestId, entryId, participantId: sportEventParticipantId, rosterSize });

    let removedPickId: string | null = null;
    const followUps = await this.returnedToDraft(change);
    const result = await this.deps.pickWrites.changeEntryPick({
      entryId,
      pool: context.pool,
      sportEventId: context.sportEvent.id,
      contestSeasonSlotId: context.entrySlotId,
      at: this.now(),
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
   * the roster, and the field row being in the contest's event.
   */
  private async loadPickChange(input: PickChangeInput): Promise<PickChange> {
    const { contestId, entryId, sportEventParticipantId, actorUserId } = input;
    // The pick is in the event its field row belongs to (#713); a row from outside the contest
    // is refused below, after the entry and actor checks.
    const fieldRow = await this.deps.field.findById(sportEventParticipantId);
    const context = await this.loadContext(contestId, fieldRow?.sportEventId, { fallBackToCurrent: true });

    const entry = context.entries.find((candidate) => candidate.id === entryId);
    if (!entry) throw selectionErrors.entryNotFound(entryId, contestId);

    if (!actorUserId) throw selectionErrors.authSessionRequired();

    const ownsEntry = context.squadMemberships.some(
      (membership) => membership.squadId === entry.squadId && membership.userId === actorUserId,
    );
    if (!ownsEntry) throw selectionErrors.entryAccessDenied();

    const engine = getSelectionEngine(context.contestType);

    // Placing, swapping and unselecting alike: once the contest leaves OPEN its picks are
    // revealed to the league, so a change after that would be made with the others in view;
    // and once the event's start time passes the golfers are playing.
    if (!context.acceptsPicks) {
      this.deps.logger?.warn(
        { action: 'selection.pickChange.locked', data: { contestId, entryId, status: context.contest.status } },
        'Refused a pick change on a contest that no longer takes picks',
      );
      throw lockedSelectionError(context, contestId);
    }

    const rosterSize = engine.rosterSize({ configuration: context.configuration, tiers: context.tiers });
    if (rosterSize <= 0) throw selectionErrors.selectionConfigBroken(contestId);

    if (!fieldRow || fieldRow.sportEventId !== context.sportEvent.id) {
      throw selectionErrors.participantNotInEvent(sportEventParticipantId, contestId);
    }
    const selectionParticipant = context.selectionParticipants.find(
      (participant) => participant.sportEventParticipantId === sportEventParticipantId,
    );
    if (!selectionParticipant) {
      throw selectionErrors.participantNotSelectable(sportEventParticipantId, contestId);
    }

    return { context, engine, entry, rosterSize, selectionParticipant };
  }

  /**
   * After a pick change: the entry's status as the locked change left it, and its picks read
   * once for the answer.
   */
  private async afterPickChange(change: PickChange, result: EntryChangeResult, followUps: JobsForWrite): Promise<SelectionPickResult> {
    if (result.statusChanged) followUps.queued();
    const picks = await this.findEventPicks(change.context, [change.entry.id]);
    const context = result.statusChanged
      ? withEntry(change.context, withSlotStatus(change.entry, change.context.entrySlotId, result))
      : change.context;
    return this.pickResult({ ...change, context }, picks);
  }

  /**
   * The follow-ups of a pick change sending the entry's submitted lineup back to DRAFT, the one
   * move a pick change makes, for its write to carry (#1969). Collected on every pick change,
   * before the write knows whether the entry moves, so the handlers of
   * `CONTEST_ENTRY_SLOT_STATUS_CHANGED` must stay read-free.
   */
  private returnedToDraft(change: PickChange): Promise<JobsForWrite> {
    return this.entryStatusChanged(change.context.contest.id, change.entry.id, change.context.entrySlotId, ContestEntryStatus.SUBMITTED, ContestEntryStatus.DRAFT);
  }

  /** The follow-ups of one entry's row for a slot moving `from` → `to`, from the domain event map. */
  private entryStatusChanged(contestId: string, entryId: string, contestSeasonSlotId: string, from: ContestEntryStatus, to: ContestEntryStatus): Promise<JobsForWrite> {
    return this.deps.domainEvents.collect(this.entryStatusEvent(contestId, entryId, contestSeasonSlotId, from, to));
  }

  private entryStatusEvent(contestId: string, contestEntryId: string, contestSeasonSlotId: string, from: ContestEntryStatus, to: ContestEntryStatus) {
    return { type: DomainEventType.CONTEST_ENTRY_SLOT_STATUS_CHANGED, contestEntrySlot: { contestId, contestEntryId, contestSeasonSlotId }, from, to } as const;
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
    const { issues } = lineupIssues(change.context, change.engine, state.picks, change.rosterSize);
    if (issues.length === 0) return null;
    this.deps.logger?.info(
      {
        action: 'selection.pickChange.returnedToDraft',
        data: {
          contestId: change.context.contest.id,
          entryId: change.entry.id,
          sportEventId: change.context.sportEvent.id,
          issues: issues.map((issue) => issue.kind),
        },
      },
      'A pick change left a submitted lineup unsubmittable; the entry is a draft again',
    );
    return ContestEntryStatus.DRAFT;
  }

  /** The entry's picks, its status in the event and its lineup summary: what the room merges in. */
  private pickResult(change: PickChange, picks: readonly ContestEntryPickWithParticipant[]): SelectionPickResult {
    const { context, engine, rosterSize } = change;
    const entryId = change.entry.id;
    const entry = context.entries.find((candidate) => candidate.id === entryId) ?? change.entry;
    const priceBySportEventParticipantId = buildPriceLookup(context);
    const held = new Set(picks.map((pick) => pick.sportEventParticipantId));
    const available = buildAvailableParticipantIds(context);
    return {
      contestId: context.contest.id,
      entryId,
      sportEventId: context.sportEvent.id,
      entryStatus: contestEntrySlotStatus(entry, context.entrySlotId),
      picks: this.buildPickHistory({
        picks,
        contestEntryById: new Map([[entry.id, entry]]),
        tierByParticipantId: buildTierByParticipantId(context.tiers),
        priceBySportEventParticipantId,
        engine,
      }),
      lineupSummary: engine.summarizeLineup({
        configuration: context.configuration,
        salaryCap: context.salaryCap,
        rosterSize,
        tiers: context.tiers,
        picks: picks.map((pick) => ({
          participantId: pick.participant.participantId,
          price: priceBySportEventParticipantId.get(pick.sportEventParticipantId),
        })),
        openField: openFieldOf(context, available, held),
      }),
    };
  }

  /**
   * Submit an entry (#481): its owner declares the lineup final, and from then on it counts on
   * the leaderboard, in standings and at settlement. Refused unless the lineup is complete.
   *
   * The guards are a pick change's, in the same order, because they protect the same thing:
   * an unknown entry answers 404 before an unauthenticated caller 401, then ownership, the
   * contest type, and the window picks change in. Submitting an entry that is already
   * submitted changes nothing and answers with the room.
   */
  async submitEntry(input: SubmitEntryInput): Promise<SelectionView> {
    const { contestId, entryId, contestSeasonSlotId, actorUserId } = input;
    const context = await this.loadContext(contestId, undefined, { entrySlotId: contestSeasonSlotId });

    const entry = context.entries.find((candidate) => candidate.id === entryId);
    if (!entry) throw selectionErrors.entryNotFound(entryId, contestId);

    if (!actorUserId) throw selectionErrors.authSessionRequired();

    const ownsEntry = context.squadMemberships.some(
      (membership) => membership.squadId === entry.squadId && membership.userId === actorUserId,
    );
    if (!ownsEntry) throw selectionErrors.entryAccessDenied();

    const engine = getSelectionEngine(context.contestType);

    if (!context.acceptsPicks) {
      this.deps.logger?.warn(
        { action: 'selection.submitEntry.locked', data: { contestId, entryId, status: context.contest.status } },
        'Refused to submit an entry on a contest that no longer takes picks',
      );
      throw context.contest.drawnAt
        ? selectionErrors.dealtByDraw(contestId)
        : takesPicks(context.contest.status)
          ? selectionErrors.submitLockedByEventStart(contestId)
          : selectionErrors.submitLocked(contestId, context.contest.status);
    }

    const rosterSize = engine.rosterSize({ configuration: context.configuration, tiers: context.tiers });
    if (rosterSize <= 0) throw selectionErrors.selectionConfigBroken(contestId);

    // A submit moves the entry from DRAFT to SUBMITTED, so its follow-ups are collected before the
    // write and written with it only if the entry moves (#1969).
    const followUps = await this.entryStatusChanged(contestId, entryId, context.entrySlotId, ContestEntryStatus.DRAFT, ContestEntryStatus.SUBMITTED);
    // The lineup is judged under the entry's lock, so a pick change in flight finishes first and
    // the lineup it leaves is the one judged (#1300).
    const result = await this.deps.pickWrites.settleEntryEvent({
      entryId,
      pool: context.pool,
      sportEventId: context.sportEvent.id,
      contestSeasonSlotId: context.entrySlotId,
      at: this.now(),
      jobs: followUps.jobs,
      settle: ({ picks: lineup, status }) => {
        const { issues, pickCount } = lineupIssues(context, engine, lineup, rosterSize);
        // An incomplete lineup is the first thing to fix, so it is reported ahead of the budget.
        const tierShort = issues.find((issue) => issue.kind === LineupIssueKind.TIER_SHORT);
        if (tierShort || issues.some((issue) => issue.kind === LineupIssueKind.ROSTER_SHORT)) {
          const shortfall = { pickCount, rosterSize, shortTierNames: tierShort?.tierNames ?? [] };
          this.deps.logger?.warn(
            { action: 'selection.submitEntry.incomplete', data: { contestId, entryId, ...shortfall } },
            'Refused to submit an entry with an incomplete lineup',
          );
          throw selectionErrors.lineupIncomplete(entryId, shortfall);
        }
        const overBudget = issues.find((issue) => issue.kind === LineupIssueKind.OVER_BUDGET);
        if (overBudget) {
          this.deps.logger?.warn(
            { action: 'selection.submitEntry.overBudget', data: { contestId, entryId, spent: overBudget.spent, salaryCap: overBudget.salaryCap } },
            'Refused to submit an entry whose picks cost more than the salary cap',
          );
          throw selectionErrors.overBudget(entryId, overBudget.spent, overBudget.salaryCap);
        }
        return status === ContestEntryStatus.SUBMITTED ? null : ContestEntryStatus.SUBMITTED;
      },
    });

    // The event's picks are read once more, for every entry: the receipt and the room use them (#1254).
    const picks = await this.findEventPicks(context, context.entries.map((candidate) => candidate.id));
    let submittedContext = context;
    if (result.statusChanged) {
      followUps.queued();
      submittedContext = withEntry(context, withSlotStatus(entry, context.entrySlotId, result));
      this.deps.logger?.info(
        { action: 'selection.submitEntry.submitted', data: { contestId, entryId, sportEventId: context.sportEvent.id } },
        'Submitted a contest entry\'s picks for one event',
      );
      // The picks are already submitted, so a receipt that cannot be queued is logged and never fails the submit.
      try {
        await this.deps.entryReceipts?.sendEntrySubmittedEmails(receiptInput(submittedContext, [entryId], picks));
      } catch (error) {
        this.deps.logger?.error(
          { action: 'selection.submitEntry.receiptFailed', data: { contestId, entryId, error: errorMessage(error) } },
          'Failed to queue a submitted entry\'s receipt',
        );
      }
    }

    return this.buildRoomView({ context: submittedContext, engine, selectedEntryId: entryId, actorUserId, picks });
  }

  /**
   * Runs a random-draw contest's draw (#601): deals every entry its picks, submits every entry,
   * and closes entries, then answers with the room. The commissioner's explicit release action;
   * one still undrawn as its cutoff comes is drawn the same way by the automatic draw
   * (`drawWhenDue`, #2700). Final: there is no undo and no redraw.
   *
   * Refused unless the contest is a random draw, not yet drawn, OPEN, before its event's start,
   * with at least one entry, and with an available field that can deal every entry
   * `picksPerEntry`. Withdrawn golfers are not dealt.
   */
  async runDraw(input: RunDrawInput): Promise<SelectionView> {
    const { contestId, actorUserId } = input;
    const context = await this.loadContext(contestId, undefined, { onEntrySlotEvent: true });

    const refusal = randomDrawRefusal(context);
    if (refusal) throw refusal;

    const engine = getSelectionEngine(context.contestType);
    const dealt = await this.recordDraw(context, actorUserId ?? null);
    switch (dealt.outcome) {
      case 'alreadyDrawn':
        throw selectionErrors.drawAlreadyRun(contestId);
      case 'fieldTooSmall':
        throw selectionErrors.drawFieldTooSmall(contestId, dealt.fieldSize, context.entries.length, dealt.picksPerEntry);
      case 'drawn':
        break;
    }
    // The draw changed only what `recordDraw` wrote: the contest is drawn and every entry
    // submitted at the draw's time (#1196). The receipts are not sent here: the draw is marked as
    // owing them, and the next receipts sweep sends them (#1171, `sendDrawReceipts`).
    const drawnContext = withDraw(context, dealt.drawnAt, this.now());
    const picks = await this.findEventPicks(drawnContext, context.entries.map((entry) => entry.id));

    return this.buildRoomView({ context: drawnContext, engine, actorUserId, picks });
  }

  /**
   * The automatic draw (#2700): draws a Sweepstakes still undrawn once its lock passes (#3078), by the draw a commissioner's `runDraw` makes, with no one as its drawer.
   * The contest is read again here, so one drawn meanwhile by its commissioner, closed, or whose
   * cutoff moved later draws nothing. One the field cannot deal answers `fieldTooSmall` with its
   * event, for the job to raise a finding.
   */
  async drawWhenDue(contestId: string): Promise<SweepstakesAutoDrawOutcome> {
    const context = await this.loadContext(contestId, undefined, { onEntrySlotEvent: true });
    // The draw route's own rule (`randomDrawRefusal`): one drawn already, or no longer an open
    // Sweepstakes taking picks, draws nothing; one with no entry is reported once it is due.
    const refusal = randomDrawRefusal(context);
    if (refusal?.code === 'CONTEST_DRAW_ALREADY_RUN') return { outcome: 'alreadyDrawn' };
    // The automatic draw runs at the contest's lock (#3078), the moment its picks close: the closed
    // window that refuses a commissioner's draw is the one this draw waits for. An inactive league's
    // contest is never drawn for it (#2692).
    // At the lock the go-live job can take the contest live first: a live one undrawn is still dealt.
    const liveUndrawn = refusal?.code === 'CONTEST_DRAW_NOT_OPEN' && context.contest.status === ContestStatus.ACTIVE;
    const waitsForLock = refusal === null || liveUndrawn || refusal.code === 'CONTEST_EVENT_ALREADY_STARTED' || refusal.code === 'CONTEST_DRAW_NO_ENTRIES';
    if (!waitsForLock || isLeagueReadOnly({ status: context.contest.leagueStatus })) return { outcome: 'closed' };
    // The contest's window on its event (`contestEventWindow`): its covered slot's lock, never the event's start.
    if (!hasSportEventStarted(context.pickWindow, this.now())) return { outcome: 'notDue' };
    if (context.entries.length === 0) return { outcome: 'noEntries' };
    const dealt = await this.recordDraw(context, null);
    if (dealt.outcome === 'fieldTooSmall') {
      return { outcome: 'fieldTooSmall', sportEvent: context.sportEvent, fieldSize: dealt.fieldSize, entryCount: context.entries.length, picksPerEntry: dealt.picksPerEntry };
    }
    return dealt.outcome === 'drawn' ? { outcome: 'drawn', sportEvent: context.sportEvent } : { outcome: dealt.outcome };
  }

  /**
   * Deals and records a random draw (#601) by `drawnByUserId`, or by no one for the automatic draw:
   * every entry its picks, every entry submitted. A field too small to deal every entry
   * `picksPerEntry` records nothing; a draw another caller recorded first answers alreadyDrawn.
   *
   * What is dealt follows the contest's coverage (#2971), read through its one reader: a contest
   * covering a whole Season deals the Season's teams, each entry's team for every covered slot, and
   * any other deals the available field of its one event.
   */
  private async recordDraw(
    context: SelectionContext,
    drawnByUserId: string | null,
  ): Promise<{ outcome: 'drawn'; drawnAt: Date } | { outcome: 'alreadyDrawn' } | { outcome: 'fieldTooSmall'; fieldSize: number; picksPerEntry: number }> {
    const contestId = context.contest.id;
    const engine = getSelectionEngine(context.contestType);
    const picksPerEntry = engine.rosterSize({ configuration: context.configuration, tiers: context.tiers });
    if (picksPerEntry <= 0) throw selectionErrors.selectionConfigBroken(contestId);

    const { pool } = context;
    const fieldIds = pool === RosterPickPool.SEASON_TEAMS
      ? await this.deps.seasonTeams.findSeasonTeamIds(context.contest.sportLeagueSeasonId)
      : [...buildAvailableParticipantIds(context)];
    if (fieldIds.length < context.entries.length * picksPerEntry) {
      this.deps.logger?.warn(
        {
          action: 'selection.runDraw.fieldTooSmall',
          data: { contestId, fieldSize: fieldIds.length, entryCount: context.entries.length, picksPerEntry, automatic: drawnByUserId === null },
        },
        'Refused a draw the field cannot deal',
      );
      return { outcome: 'fieldTooSmall', fieldSize: fieldIds.length, picksPerEntry };
    }

    const seed = this.deps.drawSeed?.() ?? randomBytes(16).toString('hex');
    const deal = dealRandomDraw({
      seed,
      poolIds: fieldIds,
      entryIds: context.entries.map((entry) => entry.id),
      picksPerEntry,
    });

    // The draw submits every entry, so each entry's move to SUBMITTED is written with it (#1969).
    const followUps = await this.deps.domainEvents.collectAll(context.entries
      .map((entry) => ({ entryId: entry.id, from: contestEntrySlotStatus(entry, context.entrySlotId) }))
      .filter(({ from }) => from !== ContestEntryStatus.SUBMITTED)
      .map(({ entryId, from }) => this.entryStatusEvent(contestId, entryId, context.entrySlotId, from, ContestEntryStatus.SUBMITTED)));
    let drawnAt: Date;
    try {
      ({ drawnAt } = await this.deps.pickWrites.recordDraw({
        contestId,
        seed,
        pool,
        fieldOrder: deal.fieldOrder,
        entryOrder: deal.entryOrder,
        drawnByUserId,
        sportEventId: context.sportEvent.id,
        entries: deal.entries,
        jobs: followUps.jobs,
      }));
    } catch (error) {
      if (error instanceof ContestDrawAlreadyRunError) return { outcome: 'alreadyDrawn' };
      if (error instanceof ContestDrawEntriesChangedError) throw selectionErrors.drawEntriesChanged(contestId);
      throw error;
    }
    followUps.queued();

    this.deps.logger?.info(
      {
        action: 'selection.runDraw.drawn',
        data: { contestId, entryCount: context.entries.length, picksPerEntry, fieldSize: fieldIds.length, automatic: drawnByUserId === null },
      },
      'Ran a random draw',
    );
    return { outcome: 'drawn', drawnAt };
  }

  /**
   * Queues every entry of a drawn sweepstakes contest its receipt of the dealt picks (#867), for
   * the receipts sweep once the draw has marked them owed (#1171). The contest's room context is
   * read once, the entries' picks in one read, and the receipts go to the outbox in one batch, so
   * the reads do not grow with the entries. The event is the one the draw dealt, as it recorded
   * it, even when the sweep runs after it started. A failure is thrown, so the sweep tries again.
   */
  async sendDrawReceipts(pending: PendingDrawReceipts): Promise<void> {
    const context = await this.loadContext(pending.contestId, pending.sportEventId);
    const entryIds = context.entries.map((entry) => entry.id);
    const picks = await this.findEventPicks(context, entryIds);
    await this.deps.entryReceipts?.sendEntrySubmittedEmails(receiptInput(context, entryIds, picks));
  }

  /** The entries' picks in the context's event (#713): a lineup is one event's picks. */
  private findEventPicks(
    context: SelectionContext,
    entryIds: readonly string[],
  ): Promise<ContestEntryPickWithParticipant[]> {
    return this.deps.picks.findByEntriesWithParticipant(entryIds, { sportEventId: context.sportEvent.id });
  }

  /** A DRAFT contest is its league's active commissioners' alone, and root admins' (#117). */
  private async canSeeDraftContest(leagueId: string, input: GetSelectionStateInput): Promise<boolean> {
    const viewer = { isRootAdmin: input.actorIsRootAdmin === true };
    if (viewer.isRootAdmin || !input.actorUserId) return managesLeague(viewer, null);
    return managesLeague(viewer, await this.deps.memberships.findByLeagueAndUser(leagueId, input.actorUserId));
  }

  private now(): Date {
    return this.deps.now();
  }

  /**
   * Everything one operation reads about a contest and one of its events (#713): the event
   * named, else the contest's next event not yet started, else its last. An event the contest
   * does not cover answers 404, unless `fallBackToCurrent` (a pick names its event through its
   * field row, which is refused with its own error). Three parallel reads, then the squad
   * memberships, the field's participants and the event's tiers and valuations, which need the
   * entries and the field first. The field is read once and handed to the tier read (#1196).
   */
  private async loadContext(
    contestId: string,
    requestedSportEventId?: string,
    options?: { fallBackToCurrent?: boolean; entrySlotId?: string; onEntrySlotEvent?: boolean },
  ): Promise<SelectionContext> {
    const contest = await this.deps.contests.findById(contestId);
    if (!contest) throw selectionErrors.contestNotFound(contestId);
    const { contestType } = contest;
    if (contestType === ContestType.SQUARES) {
      throw selectionErrors.contestTakesSquares(contestId);
    }
    if (isPredictionContestType(contestType)) {
      throw selectionErrors.contestTakesGamePicks(contestId);
    }

    const now = this.now();
    const eventsById = new Map(
      (await this.deps.sportEvents.findByIds(contest.sportEventIds)).map((event) => [event.id, event]),
    );
    // A roster contest's entries have one row (#2016): an entry slot named must be it, and it is
    // picked on its own slot's event.
    const entrySlotId = entryOnlySlotOf(contest);
    if (options?.entrySlotId !== undefined && options.entrySlotId !== entrySlotId) {
      throw selectionErrors.slotNotInContest(options.entrySlotId, contestId);
    }
    // A draw is made on the entry slot's event (#2971): the one event of most contests, and the
    // first of one covering a whole Season, whose later slots are current once its first has locked.
    const namedSlotId = options?.entrySlotId ?? (options?.onEntrySlotEvent ? entrySlotId ?? undefined : undefined);
    const slotEventId = namedSlotId === undefined ? null : eventOfCoveredSlot(contest, namedSlotId);
    const requestedEventId = slotEventId ?? requestedSportEventId;
    const requested = requestedEventId === undefined ? undefined : eventsById.get(requestedEventId);
    if (requestedSportEventId !== undefined && !requested && !options?.fallBackToCurrent) {
      throw selectionErrors.eventNotInContest(requestedSportEventId, contestId);
    }
    // With none named, the event of the slot the contest's pages open on (#2014).
    const currentSlotEventId = currentCoveredSlot(contest.coveredSlots, now)?.sportEventId;
    const sportEvent = requested ?? (currentSlotEventId ? eventsById.get(currentSlotEventId) : undefined);
    if (!sportEvent || entrySlotId === null) {
      throw selectionErrors.contestHasNoEvent(contestId);
    }

    const sportEventId = sportEvent.id;
    // The window reads the event's games only where it closes at one Game's lock: a squares grid's.
    const windowReadsGames = contest.contestType === ContestType.SQUARES && contest.squaresGame !== undefined;
    const [configuration, entries, eventField, matches, seatedTeams, coverageMode] = await Promise.all([
      this.deps.configurations.findByContest(contestId),
      this.deps.entries.findByContest(contestId),
      // A contest picking players picks from the event's player rows, which the field leaves out (#2030).
      tierSetKindOf(contest.contestType) === TierSetKind.PLAYER ? this.deps.field.findPlayersBySportEvent(sportEventId) : this.deps.field.findBySportEvent(sportEventId),
      windowReadsGames ? this.deps.matches.findBySportEvent(sportEventId) : Promise.resolve([]),
      // A random draw on a seated event deals only its seated teams (#2971).
      contest.contestType === ContestType.RANDOM_DRAW ? this.deps.field.findSeatedTeams(sportEventId) : Promise.resolve(null),
      // Where its roster picks live (#3075): read only for a type that may cover a whole Season.
      allowsSeasonCoverage(contestType) ? this.deps.contests.findCoverageMode(contestId) : Promise.resolve(null),
    ]);
    const field = randomDrawField(eventField, seatedTeams);
    // The contest's own window on the event (#2615): its covered slots', not the event's start, so
    // a play-in under way does not lock a contest on the rounds after it.
    const pickWindow = contestEventWindow(contest, configuration?.rules, sportEvent, matches);

    const squadIds = Array.from(new Set(entries.map((entry) => entry.squadId)));
    const [squadMemberships, { selectionParticipants, tierGroups, valuations, salaryCap }] = await Promise.all([
      this.deps.squadMemberships.findBySquads(squadIds),
      // The set the contest picks from: the first slot it covers holding one (#2044).
      this.readEventField(sportEvent, field, contestSetChoice(contest.contestType, contestRoundCoverage(contest).slotDefinitionIds)),
    ]);

    return {
      contest,
      contestType,
      pool: rosterPickPoolOf(coverageMode),
      sportEvent,
      entrySlotId,
      configuration,
      salaryCap,
      entries,
      squadMemberships,
      valuations,
      tiers: selectionTiersOf(configuration, tierGroups),
      pickWindow,
      // One rule for every pick change: see contests/entry-window.
      acceptsPicks: areEventPicksOpen(contest, pickWindow, now),
      picksRevealed: areEventPicksRevealed(contest, pickWindow, now),
      selectionParticipants,
    };
  }

  /**
   * An event's field as members pick from it: each row with its participant, price and ranking,
   * and the set's tiers and valuations (`choice`: a contest's, else the event's tier-set slot's,
   * #2044). The room and a setup's preview both read it here, in
   * two parallel batches whatever the field's size; the field is read once and handed in (#1196).
   */
  private async readEventField(sportEvent: SportEvent, field: readonly SportEventParticipant[], choice?: TierSetChoice) {
    const [participants, { tiers: tierGroups, valuations, salaryCap }] = await Promise.all([
      this.deps.participants.findByIds(field.map((entry) => entry.participantId)),
      this.deps.tiers.getEffectiveTiersAndValuations(sportEvent.id, field, choice),
    ]);
    return {
      tierGroups,
      valuations,
      salaryCap,
      selectionParticipants: buildSelectionParticipants({
        field,
        participantsById: new Map(participants.map((participant: Participant) => [participant.id, participant])),
        valuationBySportEventParticipantId: buildValuationLookup(valuations),
        event: sportEvent,
      }),
    };
  }

  /**
   * The room, assembled from a context and the picks currently on it.
   *
   * Takes the context rather than re-reading it, which is what lets a submission answer with
   * the room *as of the write*: the picks below are read fresh, so they include what was just
   * inserted or deleted, while the contest, its entries and its field are the ones the
   * submission validated against.
   */
  private async buildRoomView(input: {
    context: SelectionContext;
    engine: SelectionEngine;
    selectedEntryId?: string;
    actorUserId?: string;
    /** Every entry's picks in the event, when the caller already read them after its last write. */
    picks?: readonly ContestEntryPickWithParticipant[];
  }): Promise<SelectionView> {
    const { context, engine, actorUserId } = input;
    const { contest, configuration, tiers, entries: contestEntries } = context;
    const entryIds = contestEntries.map((entry) => entry.id);

    const picks = await (input.picks ?? this.findEventPicks(context, entryIds));

    const rosterSize = engine.rosterSize({ configuration, tiers });
    const entryUserIdMap = buildEntryUserIdMap(contestEntries, context.squadMemberships);
    const contestEntryById = new Map(contestEntries.map((entry) => [entry.id, entry]));
    const tierByParticipantId = buildTierByParticipantId(tiers);
    const priceBySportEventParticipantId = buildPriceLookup(context);

    // Until the event's picks are revealed a team sees only its own, the rule the contest's
    // entry reads follow (`areEventPicksRevealed`). The actor's teams are every squad they are
    // an active member of, co-owners included, not only the squad's first member, which is who
    // `entryUserIdMap` attributes an entry to.
    const { picksRevealed } = context;
    const actorSquadIds = new Set(
      actorUserId
        ? context.squadMemberships
          .filter((membership) => membership.userId === actorUserId)
          .map((membership) => membership.squadId)
        : [],
    );
    const actorEntryIds = new Set(
      contestEntries.filter((entry) => actorSquadIds.has(entry.squadId)).map((entry) => entry.id),
    );
    const visiblePicks = picksRevealed ? picks : picks.filter((pick) => actorEntryIds.has(pick.entryId));

    const picksByEntry = new Map<string, ContestEntryPickWithParticipant[]>();
    for (const pick of picks) {
      const existing = picksByEntry.get(pick.entryId) ?? [];
      existing.push(pick);
      picksByEntry.set(pick.entryId, existing);
    }

    const entries: SelectionEntry[] = contestEntries.map((entry) => ({
      id: entry.id,
      userId: entryUserIdMap.get(entry.id) ?? '',
      name: entry.name,
      pickCount: picksByEntry.get(entry.id)?.length ?? 0,
      status: contestEntrySlotStatus(entry, context.entrySlotId),
    }));

    const myEntryId = entries.find((entry) => actorEntryIds.has(entry.id))?.id ?? null;
    const canViewSelectedEntry = (entryId: string): boolean =>
      entries.some((entry) => entry.id === entryId) && (picksRevealed || actorEntryIds.has(entryId));
    const resolvedSelectedEntryId =
      input.selectedEntryId && canViewSelectedEntry(input.selectedEntryId)
        ? input.selectedEntryId
        : myEntryId;
    const selectedEntry = resolvedSelectedEntryId
      ? entries.find((entry) => entry.id === resolvedSelectedEntryId) ?? null
      : null;
    const selectedEntryPicks = resolvedSelectedEntryId
      ? picksByEntry.get(resolvedSelectedEntryId) ?? []
      : [];
    const selectedSportEventParticipantIds = new Set(
      selectedEntryPicks.map((pick) => pick.sportEventParticipantId),
    );
    const availableSportEventParticipantIds = buildAvailableParticipantIds(context);

    const isComplete =
      rosterSize > 0
        ? entries.every((entry) => entry.pickCount >= rosterSize)
        : false;
    const status = mapContestStatusToSelectionStatus(contest.status, isComplete);

    return {
      contest,
      contestType: context.contestType,
      sportEventId: context.sportEvent.id,
      acceptsPicks: context.acceptsPicks,
      drawOpen: randomDrawRefusal(context) === null,
      rosterSize,
      status,
      entries,
      picks: this.buildPickHistory({
        picks: visiblePicks,
        contestEntryById,
        tierByParticipantId,
        // A pick shows its salary only where picks are bought (#3450).
        priceBySportEventParticipantId: showsPrice(context.contestType) ? priceBySportEventParticipantId : new Map(),
        engine,
      }),
      selectionGroups: buildSelectionGroups(context, engine, rosterSize, selectedSportEventParticipantIds),
      myEntryId,
      selectedEntryId: resolvedSelectedEntryId,
      askedEntryHidden: input.selectedEntryId ? !canViewSelectedEntry(input.selectedEntryId) : false,
      selectedEntryName: selectedEntry?.name ?? null,
      tiebreakerValue: contestEntrySlotTiebreaker(contestEntryById.get(resolvedSelectedEntryId ?? '') ?? { slots: [] }, context.entrySlotId),
      tiebreaker: context.configuration?.tiebreaker ?? null,
      isComplete,
      lineupSummary: resolvedSelectedEntryId
        ? engine.summarizeLineup({
          configuration,
          salaryCap: context.salaryCap,
          rosterSize,
          tiers,
          picks: selectedEntryPicks.map((pick) => ({
            participantId: pick.participant.participantId,
            price: priceBySportEventParticipantId.get(pick.sportEventParticipantId),
          })),
          openField: openFieldOf(context, availableSportEventParticipantIds, selectedSportEventParticipantIds),
        })
        : null,
    };
  }

  /**
   * The room's pick history, each pick placed in a round.
   *
   * A pick carries the round it was stored with, and these counters are the fallback for one
   * that does not: the running index within its entry, and within its entry's picks from the
   * same tier. The round it shows in is the engine's: in a tiered room it *is* the tier
   * number, which is why a tiered history is grouped by tier rather than by when the picks
   * were made.
   */
  private buildPickHistory(input: {
    picks: readonly ContestEntryPickWithParticipant[];
    contestEntryById: ReadonlyMap<string, ContestEntry>;
    tierByParticipantId: ReadonlyMap<string, { tierId: string; tierNumber: number }>;
    priceBySportEventParticipantId: ReadonlyMap<string, number | undefined>;
    engine: SelectionEngine;
  }): PickHistoryRow[] {
    const pickIndexByEntry = new Map<string, number>();
    const pickIndexByEntryTier = new Map<string, number>();

    return input.picks.map((pick, index) => {
      const entry = input.contestEntryById.get(pick.entryId);
      const tier = input.tierByParticipantId.get(pick.participant.participantId);

      const entryPickIndex = (pickIndexByEntry.get(pick.entryId) ?? 0) + 1;
      pickIndexByEntry.set(pick.entryId, entryPickIndex);

      const tierKey = `${pick.entryId}:${tier?.tierId ?? ''}`;
      const tierPickIndex = tier ? (pickIndexByEntryTier.get(tierKey) ?? 0) + 1 : entryPickIndex;
      if (tier) pickIndexByEntryTier.set(tierKey, tierPickIndex);

      return {
        // A draw's pick carries its place in the deal; a member's has none, and the picks come
        // in the order they were made (#2630).
        pickNumber: pick.pickSequence ?? index + 1,
        round: input.engine.historyRound({ tierNumber: tier?.tierNumber, entryPickIndex }),
        pickInRound: pick.lineupSlot ?? tierPickIndex,
        entryId: pick.entryId,
        // A pick whose entry or participant has gone missing falls back to the id, so the
        // history stays renderable rather than showing a blank row.
        entryName: entry?.name ?? pick.entryId,
        sportEventParticipantId: pick.sportEventParticipantId,
        participantName: pick.participant.participantName,
        price: input.priceBySportEventParticipantId.get(pick.sportEventParticipantId),
        tierId: tier?.tierId,
        tierName: tier === undefined ? undefined : tierLabel(tier.tierNumber),
        isAutoPicked: pick.isAutoPicked,
        pickedAt: pick.pickedAt,
      };
    });
  }

  /** The field as the engine groups it, with which rows the viewed entry holds. */
}

/**
 * The field as the room groups it, each row marked selected when the viewed lineup holds it. The
 * room and a pick preview (#1612) both draw it from here.
 */
function buildSelectionGroups(
  field: Pick<SelectionContext, 'contestType' | 'tiers' | 'selectionParticipants'>,
  engine: SelectionEngine,
  rosterSize: number,
  selectedSportEventParticipantIds: ReadonlySet<string>,
): SelectionGroup[] {
  const withPrice = showsPrice(field.contestType);
  return engine
    .groupField({ tiers: field.tiers, participants: field.selectionParticipants, rosterSize })
    .map((group) => ({
      ...group,
      participants: group.participants.map((participant) => ({
        ...participant,
        price: withPrice ? participant.price : undefined,
        isSelected: selectedSportEventParticipantIds.has(participant.sportEventParticipantId),
      })),
    }));
}

/**
 * Whether the room shows each golfer's salary (#3450): only where picks are bought, the one owner
 * of what a pick shows (`lineupValueShown`, #3140). The event's slot prices its field for budget
 * contests, so a tiered or drawn room on the same event holds prices it must not pass on; the
 * engine's own budget checks still read them from the context.
 */
function showsPrice(contestType: SelectionContext['contestType']): boolean {
  return lineupValueShown(contestType) === LineupValue.PRICE;
}

/**
 * The set's tiers as a contest picking by tier takes them (a tiered contest from its field set, a
 * Clutch Card from its player set, #2030): each tier in play with its picks. Any other rules, and
 * a configuration without typed settings, take no picks per tier: the roster is 0, and the room
 * fails (a 500) rather than guessing a number.
 */
function selectionTiersOf(configuration: EngineRules, tierGroups: readonly SportEventTierGroup[]): SelectionTierConfig[] {
  const rules = configuration?.rules;
  return rules != null && isPicksByTierRules(rules)
    ? buildSelectionTiers(tierGroups, rules.picksPerTier)
    : buildSelectionTiers(tierGroups, 0);
}

/** What is still selectable: every field row that is itself available. */
function buildAvailableParticipantIds(context: Pick<SelectionContext, 'selectionParticipants'>): Set<string> {
  return new Set(context.selectionParticipants
    .filter((participant) => participant.isAvailable)
    .map((participant) => participant.sportEventParticipantId));
}

/** The field a lineup could still add: available rows it does not hold, for a budget's cheapest fill. */
function openFieldOf(
  context: Pick<SelectionContext, 'selectionParticipants'>,
  available: ReadonlySet<string>,
  held: ReadonlySet<string>,
): SelectionContext['selectionParticipants'] {
  return context.selectionParticipants.filter((participant) =>
    available.has(participant.sportEventParticipantId) && !held.has(participant.sportEventParticipantId));
}

/** The shape an engine reasons over: a pick's id, whom it points at, and its place. */
function toEntryPick(pick: LockedEntryPick): EntryPick {
  return { id: pick.id, participantId: pick.participantId, lineupSlot: pick.lineupSlot ?? undefined };
}

/** Each field row's price in dollars, by its `sportEventParticipantId`. */
function buildPriceLookup(context: SelectionContext): ReadonlyMap<string, number | undefined> {
  return new Map(
    context.selectionParticipants.map((participant) => [participant.sportEventParticipantId, participant.price]),
  );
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
 * Why the room refuses a pick change: a drawn contest's picks are the draw's (#601); otherwise
 * the contest no longer takes picks, or the event has started while it still does.
 */
function lockedSelectionError(context: SelectionContext, contestId: string): SelectionError {
  if (context.contest.drawnAt) return selectionErrors.dealtByDraw(contestId);
  return takesPicks(context.contest.status)
    ? selectionErrors.selectionLockedByEventStart(contestId)
    : selectionErrors.selectionLocked(contestId, context.contest.status);
}

/** Whether the contest's status takes picks, so a refusal can only be its event's start (#713). */
function takesPicks(status: ContestStatus): boolean {
  return status === ContestStatus.OPEN || status === ContestStatus.ACTIVE;
}

/** What stops an entry's lineup, of `picks` (its picks in the context's event), being submitted. */
function lineupIssues(
  context: SelectionContext,
  engine: SelectionEngine,
  picks: readonly Pick<LockedEntryPick, 'participantId' | 'sportEventParticipantId'>[],
  rosterSize: number,
): { issues: LineupIssue[]; pickCount: number } {
  const priceBySportEventParticipantId = buildPriceLookup(context);
  return {
    pickCount: picks.length,
    issues: engine.findLineupIssues({
      configuration: context.configuration,
      salaryCap: context.salaryCap,
      rosterSize,
      tiers: context.tiers,
      picks: picks.map((pick) => ({
        participantId: pick.participantId,
        price: priceBySportEventParticipantId.get(pick.sportEventParticipantId),
      })),
    }),
  };
}

/** What an entry receipt needs from the room, so the receipt reads none of it again (#1196). */
function receiptInput(
  context: SelectionContext,
  entryIds: readonly string[],
  picks: readonly ContestEntryPickWithParticipant[],
): EntrySubmittedReceiptInput {
  const sent = new Set(entryIds);
  return {
    picks,
    contest: context.contest,
    sportEvent: context.sportEvent,
    contestSeasonSlotId: context.entrySlotId,
    configuration: context.configuration,
    salaryCap: context.salaryCap,
    valuations: context.valuations,
    squadMemberships: context.squadMemberships,
    // The entries as the room holds them, the submit's own slot write included (#2600).
    entries: context.entries.filter((entry) => sent.has(entry.id)),
  };
}

/**
 * The context as `recordDraw` leaves it: the contest drawn, and every event row of every entry
 * submitted at the draw's time, as its one update writes them. The pick window and the reveal
 * follow from the drawn contest.
 */
function withDraw(context: SelectionContext, drawnAt: Date, now: Date): SelectionContext {
  const contest = { ...context.contest, drawnAt };
  return {
    ...context,
    contest,
    entries: context.entries.map((entry) => ({
      ...entry,
      slots: entry.slots.map((slot) => ({ ...slot, status: ContestEntryStatus.SUBMITTED, submittedAt: drawnAt })),
    })),
    acceptsPicks: areEventPicksOpen(contest, context.pickWindow, now),
    picksRevealed: areEventPicksRevealed(contest, context.pickWindow, now),
  };
}

/** The entry with its status on one slot row as a locked change left it. */
function withSlotStatus<Entry extends ContestEntry>(entry: Entry, contestSeasonSlotId: string, result: EntryChangeResult): Entry {
  const current = entry.slots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId);
  const changed = { ...current, contestSeasonSlotId, status: result.status, submittedAt: result.submittedAt ?? undefined };
  return {
    ...entry,
    slots: current
      ? entry.slots.map((slot) => (slot.contestSeasonSlotId === contestSeasonSlotId ? changed : slot))
      : [...entry.slots, changed],
  };
}

/** The context with one entry replaced by its freshly written row. */
function withEntry(context: SelectionContext, updated: SelectionContext['entries'][number]): SelectionContext {
  return {
    ...context,
    entries: context.entries.map((entry) => (entry.id === updated.id ? updated : entry)),
  };
}

/**
 * Why a random draw cannot run now, or null when it can (#601): the one rule the draw route
 * enforces and the room's `drawOpen` reports (#2854), so a client offers Run draw from the API's
 * answer and works out none of its own. The contest must be a random draw, not yet drawn, OPEN,
 * before its event's start, and have at least one entry. Whether the field can deal every entry
 * is the deal's own refusal, found only when the draw runs.
 */
function randomDrawRefusal(context: SelectionContext): SelectionError | null {
  const { contest } = context;
  if (contest.contestType !== ContestType.RANDOM_DRAW) return selectionErrors.notRandomDraw(contest.id, contest.contestType);
  if (contest.drawnAt) return selectionErrors.drawAlreadyRun(contest.id);
  if (contest.status !== ContestStatus.OPEN) return selectionErrors.drawNotOpen(contest.id, contest.status);
  if (!context.acceptsPicks) return selectionErrors.drawEventStarted(contest.id);
  if (context.entries.length === 0) return selectionErrors.drawNoEntries(contest.id);
  return null;
}
