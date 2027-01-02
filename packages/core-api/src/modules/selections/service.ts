/**
 * SelectionService — the selection room (#324, `docs/LAYERS.md` §2.4): showing it, a setup's pick
 * preview, submitting an entry, a random draw (by its commissioner or automatically) and the
 * draw's receipts. Saving one pick is not here: `EntryPickChangeService` does that, reading one
 * entry and no names (#3973).
 *
 * Before #324, all of it lived in `routes.ts`: fifteen module-private functions and thirteen
 * direct Prisma calls, with the submission path's ten validation rules interleaved with the
 * writes that depend on them. The rules were never wrong — they are more thorough than the
 * `engine/` classes #323 deleted — they were just unreachable from anywhere but an HTTP
 * request, so the only way to test a selection rule was to send one.
 *
 * **Each operation reads what it answers, by a loader named for it (#3973).** `loadRoom` (the
 * room), `loadEntrySlotRoom` (a submit, which answers with the room), `loadReceipts` (a drawn
 * contest's receipts) and `loadDraw` (what a draw deals from, no names). Each reads its one event,
 * never every event the contest covers, and none takes a flag that changes what it reads.
 *
 * **This is the shared handler; the per-type rules are engines (#198).** Auth, the pick
 * window, participant-in-event, availability, exclusivity and persistence are the same for
 * every contest type and live here and in `EntryPickChangeService`. What differs (roster size,
 * what a selection does to the entry, lineup completeness, a pick's round) is a
 * `SelectionEngine`, looked up by the contest's `ContestType`; every type has one.
 *
 * Dependencies arrive as an **options object**. `docs/LAYERS.md` §5 records why: the services
 * with twelve, nine and seven positional constructor parameters could not be safely
 * converted, and the attempt landed "a Prisma mock in a logger slot".
 */

import type { Clock } from '../../core/clock';
import { randomBytes } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import {
  CodedError,
  ContestEntryStatus,
  ContestStatus,
  ContestType,
  contestEntrySlotStatus,
  doesContestTakePicks,
  isContestVisibleToMembers,
  isEntrySubmittedOn,
  contestEntrySlotTiebreaker,
  hasEntered,
  entryOnlySlotOf,
  contestRoundCoverage,
  isInField,
  isPredictionContestType,
  type BudgetContestRules,
  type ContestWithDraw,
  type ContestEntry,
  type ContestRosterRules,
  type RosterContestType,
  type SportLeagueParticipant,
  type SportEventParticipant,
  type TieredContestRules,
  contestSetChoice,
  TierSetKind,
  hasSportEventStarted,
  isEventVisibleTo,
  isLeagueReadOnly,
  managesLeague,
  LineupIssueKind,
  firstLineupIssue,
  rosterSubmitRefusal,
  participantPickRefusal,
  ContestEntryMethod,
  type ContestTypeDefinition,
  pricedRosterSizeOf,
} from '@poolmaster/shared/domain';
import { RosterPickPool, rosterPickPoolOf } from '@poolmaster/shared/db';
import type { EntryWithSquadReads } from '../contest-entries';
import type {
  BracketSeatRepository,
  ContestConfigurationRepository,
  ContestEntryPickRepository,
  ContestEntryPickWithParticipant,
  ContestEntryRepository,
  ContestRepository,
  LeagueMembershipRepository,
  SportEventParticipantRepository,
  SportLeagueParticipantRepository,
  SportEventRepository,
  SportEventRow,
  SportEventWithMatchFormats,
  SquadMembershipRepository,
  SquadRepository,
  ContestTypeDefinitionReader,
} from '@poolmaster/shared/db';
import {
  type ContestEntryPickService,
} from '../contest-entry-picks';
import type { ContestService, EntrySubmittedReceiptInput } from '../contests/service';
import { areEventPicksOpen, areEventPicksRevealed, contestEventWindow } from '../contests/entry-window';
import type { PickSet, SportEventTierService } from '../events/sport-event-tier-service';
import { selectionErrors } from './selection-errors';
import { saveEntryDetails, type EntryDetailsOwner } from './entry-details-save';
import {
  buildAvailableParticipantIds,
  buildPickHistory,
  buildPriceLookup,
  lineupIssues,
  openFieldOf,
  roomEventIdOf,
  selectionTiersOf,
  withSlotStatus,
  showsPrice,
  lineupPickOf,
  rosterPicksRefusal,
} from './selection-checks';
import {
  buildEntryUserIdMap,
  buildSelectionParticipants,
  buildTierByParticipantId,
  buildValuationLookup,
  mapContestStatusToSelectionStatus,
  randomDrawField,
} from './selection-rules';
import { getSelectionEngine } from './selection-engines/registry';
import { dealRandomDraw } from './selection-engines/random-draw';
import { placeSelection, SelectionOutcomeKind, type EngineRules, type SelectionEngine } from './selection-engines/selection-engine';
import type {
  LineupPreview,
  SelectionContext,
  SelectionEntry,
  SelectionView,
  SelectionGroup,
  SelectionParticipant,
  SelectionTierConfig,
} from './types';
import { errorMessage } from '../../core/error-message';
import type { JobsForWrite } from '../background-jobs/background-job-queue';
import { DomainEventType, type DomainEvents } from '../domain-events';
import type { RoomFieldRow, RosterPicks } from '../contest-entry-picks/roster-picks';

export interface SelectionServiceDeps {
  contests: Pick<ContestRepository, 'findWithDrawById'>;
  /** What a setup's contest type is, for a preview: it has no contest to carry the definition. */
  contestTypeDefinitions: Pick<ContestTypeDefinitionReader, 'definitionOf'>;
  configurations: Pick<ContestConfigurationRepository, 'findPickSetupByContest' | 'findRosterRulesByContest'>;
  entries: Pick<ContestEntryRepository, 'findByContest' | 'findToDeal'>;
  /** What a drawn contest's receipts name each entry's team by. */
  entriesWithSquads: Pick<EntryWithSquadReads, 'findSubmittedWithSquad'>;
  /** Only ever read for the actor's own row, to answer whether they manage the league (#2894). */
  memberships: Pick<LeagueMembershipRepository, 'findByLeagueAndUser'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findBySquads'>;
  /** Read for the one team a submit's receipt names, once the entry has been submitted (#3990). */
  squads: Pick<SquadRepository, 'findById'>;
  field: Pick<SportEventParticipantRepository, 'findBySportEvent' | 'findDrawRows' | 'findPlayersBySportEvent' | 'findSeatedTeams'>;
  participants: Pick<SportLeagueParticipantRepository, 'findByIds'>;
  /** Read-only by design (#247); the two pick writes below go through `pickWrites`. */
  picks: Pick<RosterPicks, 'findByEntriesInEvent' | 'findInRoom'>;
  /** How many picks each team holds, while its room hides them. */
  pickCounts: Pick<ContestEntryPickRepository, 'countByEntriesInEvent'>;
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
  /** The owner of the entry's name and tiebreaker guess, which a submit may change with it (#4313). */
  entryDetails: EntryDetailsOwner;
  /** Read for the one event an operation is about: its start times close its picks. */
  sportEvents: Pick<SportEventRepository, 'findRowById' | 'findWithMatchFormats'>;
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

/**
 * A setup's trial picks after a tap, by the rule a pick change on an entry follows: a held row is
 * dropped; another is placed by the engine, which may swap one out. A row that cannot be picked,
 * or that the engine refuses, changes nothing: a preview has no save to refuse.
 */
function trialPicksAfter(
  engine: SelectionEngine,
  { tiers, rosterSize, standing, tapped, needsPrice }: {
    tiers: readonly SelectionTierConfig[];
    rosterSize: number;
    standing: readonly SelectionParticipant[];
    tapped: SelectionParticipant;
    needsPrice: boolean;
  },
): readonly SelectionParticipant[] {
  const others = (rowId: string) => standing.filter((row) => row.sportEventParticipantId !== rowId);
  if (standing.includes(tapped)) return engine.refuseUnselect() === null ? others(tapped.sportEventParticipantId) : standing;
  const outcome = placeSelection(engine, {
    participant: tapped,
    existingPicks: standing.map((row) => ({ id: row.sportEventParticipantId, participantId: row.participantId })),
    tiers,
    rosterSize,
  }, { needsPrice });
  if ('participantRefusal' in outcome) return standing;
  if (outcome.kind === SelectionOutcomeKind.REJECT) return standing;
  const kept = outcome.kind === SelectionOutcomeKind.REPLACE ? others(outcome.replacedPickId) : standing;
  return [...kept, tapped];
}

/** A roster setup's pick preview (#1612): its event, its unsaved rules and the trial picks. */
export interface PreviewLineupInput {
  sportEventId: string;
  /** Who asks: a draft event is there only for a root admin (#431). */
  viewer: { isRootAdmin: boolean };
  rules: TieredContestRules | BudgetContestRules;
  /** The trial picks that stand, by field row, in the order made. */
  sportEventParticipantIds: readonly string[];
  /** The field row just tapped, taken on them as a pick change is on an entry's; absent for none. */
  change?: string;
}

/**
 * What the automatic Sweepstakes draw did (#2700): drew it; found it drawn already; found it
 * closed (no longer an open Sweepstakes taking picks) or not yet due; found no entry to deal; or
 * found a field too small to deal every entry, with the event, for the job's finding.
 */
export type SweepstakesAutoDrawOutcome =
  | { outcome: 'alreadyDrawn' | 'closed' | 'notDue' | 'noEntries' }
  /** Drawn: the event is named so a SWEEPSTAKES_CANNOT_DRAW raised by an earlier sweep resolves. */
  | { outcome: 'drawn'; sportEvent: SportEventRow }
  | { outcome: 'fieldTooSmall'; sportEvent: SportEventRow; fieldSize: number; entryCount: number; picksPerEntry: number };

export interface RunDrawInput {
  contestId: string;
  /** The commissioner running the draw; the route's gate has already checked them. */
  actorUserId?: string;
}

/** A contest the room serves: a roster contest, never squares or game picks (`findRosterContest`). */
type RosterContest = ContestWithDraw & { contestType: RosterContestType };

/**
 * What a random draw deals from (`loadDraw`, #601): no names, tiers, prices or squads. The pick
 * window and whether the event still takes picks are the contest's on the entry slot's event.
 */
interface DrawContext {
  contest: ContestWithDraw;
  contestType: RosterContestType;
  pool: RosterPickPool;
  sportEvent: SportEventRow;
  entrySlotId: string;
  configuration: ContestRosterRules | null;
  entries: ContestEntry[];
  pickWindow: SelectionContext['pickWindow'];
  acceptsPicks: boolean;
  /** The field rows still in the field (on a seated event, only its seated teams'), by id. */
  availableFieldIds: string[];
}

export interface SubmitEntryInput {
  contestId: string;
  entryId: string;
  /** The entry slot submitted (#2016): its event's lineup ("submit your Masters picks"). */
  contestSeasonSlotId: string;
  actorUserId?: string;
  /** The entry's new name, saved with the submit (#4313); undefined leaves it as it is. */
  entryName?: string;
  /** The entry's tiebreaker guess, saved with the submit; undefined leaves it as it is. */
  tiebreakerValue?: number;
}

/**
 * Owns the selection room, a submit and a random draw; picks are written through
 * `ContestEntryPickService`. A single pick change is `EntryPickChangeService`'s.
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
    const sportEvent = await this.deps.sportEvents.findWithMatchFormats(input.sportEventId);
    if (!sportEvent || !isEventVisibleTo(sportEvent, input.viewer)) throw selectionErrors.sportEventNotFound(input.sportEventId);
    const { rules } = input;
    const field = await this.deps.field.findBySportEvent(sportEvent.id);
    const { selectionParticipants, tierGroups, salaryCap } = await this.readEventField(sportEvent, field, this.deps.tiers.previewPickSet(sportEvent.id, field, pricedRosterSizeOf(rules)));
    // A budget setup picks under the cap of the set it reads, so an event never priced has none to preview under.
    if (rules.contestType === ContestType.BUDGET_PICK && salaryCap === null) throw selectionErrors.eventNotPriced(sportEvent.id);
    const configuration: EngineRules = { rules };
    const participantByRowId = new Map(selectionParticipants.map((row) => [row.sportEventParticipantId, row]));
    const rowOf = (rowId: string) => {
      const row = participantByRowId.get(rowId);
      if (!row) throw selectionErrors.previewPickNotInEvent(rowId, sportEvent.id);
      return row;
    };

    const engine = getSelectionEngine(rules.contestType);
    const tiers = selectionTiersOf(configuration, tierGroups);
    const rosterSize = engine.rosterSize({ configuration, tiers });
    const standing = input.sportEventParticipantIds.map(rowOf);
    const picked = input.change === undefined
      ? standing
      : trialPicksAfter(engine, { tiers, rosterSize, standing, tapped: rowOf(input.change), needsPrice: showsPrice(this.deps.contestTypeDefinitions.definitionOf(rules.contestType)) });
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
      selectionGroups: buildSelectionGroups(this.deps.contestTypeDefinitions.definitionOf(rules.contestType), { tiers, selectionParticipants }, engine, rosterSize, pickedIds),
      sportEventParticipantIds: picked.map((row) => row.sportEventParticipantId),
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
    const context = await this.loadRoom(input.contestId, input.sportEventId);

    if (
      !isContestVisibleToMembers(context.contest)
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
   * Submit an entry (#481): its owner declares the lineup final, and from then on it counts on
   * the leaderboard, in standings and at settlement. Refused unless the lineup is complete
   * and, where the contest has a tiebreaker, the entry has a guess for it or the submit carries one (#4323).
   *
   * The guards are a pick change's, in the same order, because they protect the same thing:
   * an unknown entry answers 404 before an unauthenticated caller 401, then ownership, the
   * contest type, and the window picks change in. A name or tiebreaker guess sent with it is
   * saved with it, all or none (#4313). Submitting an entry that is already submitted leaves it
   * submitted, saves only those, and answers with the room.
   */
  async submitEntry(input: SubmitEntryInput): Promise<SelectionView> {
    const { contestId, entryId, contestSeasonSlotId, actorUserId } = input;
    const context = await this.loadEntrySlotRoom(contestId, contestSeasonSlotId);

    const entry = context.entries.find((candidate) => candidate.id === entryId);
    if (!entry) throw selectionErrors.entryNotFound(entryId, contestId);

    if (!actorUserId) throw selectionErrors.authSessionRequired();

    const ownsEntry = context.squadMemberships.some(
      (membership) => membership.squadId === entry.squadId && membership.userId === actorUserId,
    );
    if (!ownsEntry) throw selectionErrors.entryAccessDenied();

    const engine = getSelectionEngine(context.contestType);

    if (rosterPicksRefusal(context.contest, context.pickWindow, { own: ownsEntry, submitted: isEntrySubmittedOn(entry, context.entrySlotId) }, this.now()) !== null) {
      this.deps.logger?.warn(
        { action: 'selection.submitEntry.locked', data: { contestId, entryId, status: context.contest.status } },
        'Refused to submit an entry on a contest that no longer takes picks',
      );
      throw context.contest.drawnAt
        ? selectionErrors.dealtByDraw(contestId)
        : doesContestTakePicks(context.contest.status)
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
      field: roomFieldOf(context),
      at: this.now(),
      jobs: followUps.jobs,
      settle: ({ picks: lineup, status }) => {
        const { issues, pickCount } = lineupIssues(context, engine, lineup, rosterSize);
        const issue = firstLineupIssue(issues);
        if (issue?.kind === LineupIssueKind.TIER_SHORT || issue?.kind === LineupIssueKind.ROSTER_SHORT) {
          const shortfall = { pickCount, rosterSize, shortTierNames: issue.kind === LineupIssueKind.TIER_SHORT ? issue.tierNames : [] };
          this.deps.logger?.warn(
            { action: 'selection.submitEntry.incomplete', data: { contestId, entryId, ...shortfall } },
            'Refused to submit an entry with an incomplete lineup',
          );
          throw selectionErrors.lineupIncomplete(entryId, shortfall);
        }
        if (issue?.kind === LineupIssueKind.OVER_BUDGET) {
          this.deps.logger?.warn(
            { action: 'selection.submitEntry.overBudget', data: { contestId, entryId, spent: issue.spent, salaryCap: issue.salaryCap } },
            'Refused to submit an entry whose picks cost more than the salary cap',
          );
          throw selectionErrors.overBudget(entryId, issue.spent, issue.salaryCap);
        }
        // A saved guess is changed, never cleared, so the one read before the lock still stands (#4323).
        const guess = input.tiebreakerValue ?? contestEntrySlotTiebreaker(entry, context.entrySlotId);
        if (context.configuration?.tiebreaker != null && guess === null) {
          this.deps.logger?.warn(
            { action: 'selection.submitEntry.tiebreakerMissing', data: { contestId, entryId } },
            'Refused to submit an entry with no guess for its contest\'s tiebreaker',
          );
          throw selectionErrors.tiebreakerMissing(entryId);
        }
        return status === ContestEntryStatus.SUBMITTED ? null : ContestEntryStatus.SUBMITTED;
      },
    });

    // After the submit's own write, which holds the entry's lock: a refusal undoes both (#4313).
    const changedEntry = await saveEntryDetails(this.deps.entryDetails, context.contest, entryId, { name: input.entryName, tiebreakerValue: input.tiebreakerValue });

    // The event's picks are read once more, as the room shows them (#1254, #3973): every entry's
    // once revealed, else the actor's own and every entry's count. The receipt takes this entry's.
    const roomPicks = await this.readRoomPicks(context, actorEntryIdsOf(context, actorUserId));
    const submittedEntry = withSlotStatus(changedEntry ?? entry, context.entrySlotId, result);
    const submittedContext = withEntry(context, submittedEntry);
    if (result.statusChanged) {
      followUps.queued();
      this.deps.logger?.info(
        { action: 'selection.submitEntry.submitted', data: { contestId, entryId, sportEventId: context.sportEvent.id } },
        'Submitted a contest entry\'s picks for one event',
      );
      // The picks are already submitted, so a receipt that cannot be queued is logged and never fails the submit.
      try {
        await this.sendSubmitReceipt(submittedContext, submittedEntry, roomPicks.picks);
      } catch (error) {
        this.deps.logger?.error(
          { action: 'selection.submitEntry.receiptFailed', data: { contestId, entryId, error: errorMessage(error) } },
          'Failed to queue a submitted entry\'s receipt',
        );
      }
    }

    return this.buildRoomView({ context: submittedContext, engine, selectedEntryId: entryId, actorUserId, roomPicks });
  }

  /**
   * Sends the receipt of the entry a submit just moved: from the room the submit read, so the
   * receipt reads none of it again (#1196), and its team's name, which the room never holds (#3990).
   */
  private async sendSubmitReceipt(room: SelectionContext, entry: ContestEntry, picks: readonly ContestEntryPickWithParticipant[]): Promise<void> {
    if (!this.deps.entryReceipts) return;
    const squad = await this.deps.squads.findById(entry.squadId);
    if (squad === null) throw new Error(`Team ${entry.squadId} is gone, so the receipt of entry ${entry.id} names no team.`);
    await this.deps.entryReceipts.sendEntrySubmittedEmails({
      picks: picks.filter((pick) => pick.entryId === entry.id),
      contest: room.contest,
      sportEventId: room.sportEvent.id,
      contestSeasonSlotId: room.entrySlotId,
      configuration: room.configuration,
      salaryCap: room.salaryCap,
      valuations: room.valuations,
      squadMemberships: room.squadMemberships,
      // The entry as the submit left it, its own slot write included (#2600).
      entries: [{ ...entry, squadName: squad.name }],
    });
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
    const room = await this.loadDrawRoom(contestId);

    const refusal = randomDrawRefusal(room);
    if (refusal) throw refusal;

    const engine = getSelectionEngine(room.contestType);
    const dealt = await this.recordDraw(drawOfRoom(room), actorUserId ?? null);
    switch (dealt.outcome) {
      case 'alreadyDrawn':
        throw selectionErrors.drawAlreadyRun(contestId);
      case 'fieldTooSmall':
        throw selectionErrors.drawFieldTooSmall(contestId, dealt.fieldSize, room.entries.length, dealt.picksPerEntry);
      case 'drawn':
        break;
    }
    // The draw changed only what `recordDraw` wrote: the contest is drawn and every entry
    // submitted at the draw's time (#1196). The receipts are sent by the job the draw queued
    // with its write (#1171, `sendDrawReceipts`).
    const drawnRoom = withDraw(room, dealt.drawnAt, this.now());
    // A drawn contest's picks are revealed: every entry's, read once and counted from that read.
    const roomPicks = await this.readRoomPicks(drawnRoom, actorEntryIdsOf(drawnRoom, actorUserId));

    return this.buildRoomView({ context: drawnRoom, engine, actorUserId, roomPicks });
  }

  /**
   * The automatic draw (#2700): draws a Sweepstakes still undrawn once its lock passes (#3078), by the draw a commissioner's `runDraw` makes, with no one as its drawer.
   * The contest is read again here, so one drawn meanwhile by its commissioner, closed, or whose
   * cutoff moved later draws nothing. One the field cannot deal answers `fieldTooSmall` with its
   * event, for the job to raise a finding. It reads what the draw deals from (`loadDraw`), never the room.
   */
  async drawWhenDue(contestId: string): Promise<SweepstakesAutoDrawOutcome> {
    const draw = await this.loadDraw(contestId);
    // The draw route's own rule (`randomDrawRefusal`): one drawn already, or no longer an open
    // Sweepstakes taking picks, draws nothing; one with no entry is reported once it is due.
    const refusal = randomDrawRefusal(draw);
    if (refusal?.code === 'CONTEST_DRAW_ALREADY_RUN') return { outcome: 'alreadyDrawn' };
    // The automatic draw runs at the contest's lock (#3078), the moment its picks close: the closed
    // window that refuses a commissioner's draw is the one this draw waits for. An inactive league's
    // contest is never drawn for it (#2692).
    // At the lock the go-live job can take the contest live first: a live one undrawn is still dealt.
    const liveUndrawn = refusal?.code === 'CONTEST_DRAW_NOT_OPEN' && draw.contest.status === ContestStatus.ACTIVE;
    const waitsForLock = refusal === null || liveUndrawn || refusal.code === 'CONTEST_EVENT_ALREADY_STARTED' || refusal.code === 'CONTEST_DRAW_NO_ENTRIES';
    if (!waitsForLock || isLeagueReadOnly({ status: draw.contest.leagueStatus })) return { outcome: 'closed' };
    // The contest's window on its event (`contestEventWindow`): its covered slot's lock, never the event's start.
    if (!hasSportEventStarted(draw.pickWindow, this.now())) return { outcome: 'notDue' };
    if (draw.entries.length === 0) return { outcome: 'noEntries' };
    const dealt = await this.recordDraw(draw, null);
    if (dealt.outcome === 'fieldTooSmall') {
      return { outcome: 'fieldTooSmall', sportEvent: draw.sportEvent, fieldSize: dealt.fieldSize, entryCount: draw.entries.length, picksPerEntry: dealt.picksPerEntry };
    }
    return dealt.outcome === 'drawn' ? { outcome: 'drawn', sportEvent: draw.sportEvent } : { outcome: dealt.outcome };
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
    draw: DrawContext,
    drawnByUserId: string | null,
  ): Promise<{ outcome: 'drawn'; drawnAt: Date } | { outcome: 'alreadyDrawn' } | { outcome: 'fieldTooSmall'; fieldSize: number; picksPerEntry: number }> {
    const contestId = draw.contest.id;
    // A draw deals a set count to every entry, read from its rules alone: it has no tiers.
    const picksPerEntry = getSelectionEngine(draw.contestType).rosterSize({ configuration: draw.configuration, tiers: [] });
    if (picksPerEntry <= 0) throw selectionErrors.selectionConfigBroken(contestId);

    const { pool } = draw;
    const fieldIds = pool === RosterPickPool.SEASON_TEAMS
      ? await this.deps.seasonTeams.findSeasonTeamIds(draw.contest.sportLeagueSeasonId)
      : draw.availableFieldIds;
    if (fieldIds.length < draw.entries.length * picksPerEntry) {
      this.deps.logger?.warn(
        {
          action: 'selection.runDraw.fieldTooSmall',
          data: { contestId, fieldSize: fieldIds.length, entryCount: draw.entries.length, picksPerEntry, automatic: drawnByUserId === null },
        },
        'Refused a draw the field cannot deal',
      );
      return { outcome: 'fieldTooSmall', fieldSize: fieldIds.length, picksPerEntry };
    }

    const seed = this.deps.drawSeed?.() ?? randomBytes(16).toString('hex');
    const deal = dealRandomDraw({
      seed,
      poolIds: fieldIds,
      entryIds: draw.entries.map((entry) => entry.id),
      picksPerEntry,
    });

    // The draw submits every entry, so each entry's move to SUBMITTED is written with it (#1969), as
    // is the job that sends the entries their receipts.
    const followUps = await this.deps.domainEvents.collectAll([
      { type: DomainEventType.SWEEPSTAKES_DRAWN, contestId, sportEventId: draw.sportEvent.id },
      ...draw.entries
        .map((entry) => ({ entryId: entry.id, from: contestEntrySlotStatus(entry, draw.entrySlotId) }))
        .filter(({ from }) => from !== ContestEntryStatus.SUBMITTED)
        .map(({ entryId, from }) => this.entryStatusEvent(contestId, entryId, draw.entrySlotId, from, ContestEntryStatus.SUBMITTED)),
    ]);
    let drawnAt: Date;
    try {
      ({ drawnAt } = await this.deps.pickWrites.recordDraw({
        contestId,
        seed,
        pool,
        fieldOrder: deal.fieldOrder,
        entryOrder: deal.entryOrder,
        drawnByUserId,
        entries: deal.entries,
        jobs: followUps.jobs,
      }));
    } catch (error) {
      if (error instanceof CodedError && error.code === 'CONTEST_DRAW_ALREADY_RUN') return { outcome: 'alreadyDrawn' };
      if (error instanceof CodedError && error.code === 'CONTEST_DRAW_ENTRIES_CHANGED') throw selectionErrors.drawEntriesChanged(contestId);
      throw error;
    }
    followUps.queued();

    this.deps.logger?.info(
      {
        action: 'selection.runDraw.drawn',
        data: { contestId, entryCount: draw.entries.length, picksPerEntry, fieldSize: fieldIds.length, automatic: drawnByUserId === null },
      },
      'Ran a random draw',
    );
    return { outcome: 'drawn', drawnAt };
  }

  /**
   * Queues every entry of a drawn sweepstakes contest its receipt of the dealt picks (#867), by
   * the job the draw queued (#1171). The receipts' room is read once
   * (`loadReceipts`), the entries' picks in one read, and the receipts go to the outbox in one
   * batch, so the reads do not grow with the entries. The event is the one the draw dealt, as it
   * recorded it, even when the job runs after it started. A failure is thrown, so the job is run
   * again. Two draws have nothing to send, and no retry would: one whose contest was deleted since,
   * and one whose dealt event is no longer among its contest's events, which is logged.
   */
  async sendDrawReceipts({ contestId, sportEventId }: { contestId: string; sportEventId: string }): Promise<'sent' | 'contestGone' | 'eventGone'> {
    const contest = await this.deps.contests.findWithDrawById(contestId);
    if (contest === null) return 'contestGone';
    if (!contest.sportEventIds.includes(sportEventId)) {
      this.deps.logger?.warn(
        { action: 'email.drawReceipts.abandoned', data: { contestId, sportEventId } },
        'Gave up on a sweepstakes draw\'s receipts: the event it dealt is no longer one of the contest\'s',
      );
      return 'eventGone';
    }
    await this.deps.entryReceipts?.sendEntrySubmittedEmails(await this.loadReceipts(requireRosterContest(contest), sportEventId));
    return 'sent';
  }

  /**
   * The picks a room shows, and the pick count of each entry it lists, in the room's event (#3973).
   * Once the event's picks are revealed, every entry's picks, counted from them; until then only the
   * viewer's entries' picks, and the listed entries' counts (`listedEntriesOf`) by one grouped read,
   * so the room never loads the other teams' picks it hides.
   */
  private async readRoomPicks(
    context: Pick<SelectionContext, 'contest' | 'contestType' | 'sportEvent' | 'entries' | 'picksRevealed' | 'pool' | 'selectionParticipants'>,
    actorEntryIds: ReadonlySet<string>,
  ): Promise<RoomPicks> {
    const room = roomFieldOf(context);
    const picksOf = (entryIds: readonly string[]) => this.deps.picks.findInRoom(entryIds, context.sportEvent.id, context.pool, room);
    if (context.picksRevealed) {
      const picks = await picksOf(context.entries.map((entry) => entry.id));
      return { picks, pickCounts: countPicks(picks) };
    }
    const [picks, pickCounts] = await Promise.all([
      actorEntryIds.size === 0 ? Promise.resolve([]) : picksOf([...actorEntryIds]),
      this.deps.pickCounts.countByEntriesInEvent(listedEntriesOf(context, actorEntryIds).map((entry) => entry.id), context.sportEvent.id, context.pool),
    ]);
    return { picks, pickCounts };
  }

  /** The entries' picks in one event (#713), from their contest's pick pool: a lineup is one event's picks. */
  private findEventPicks(
    { sportEventId, pool }: { sportEventId: string; pool: RosterPickPool },
    entryIds: readonly string[],
  ): Promise<ContestEntryPickWithParticipant[]> {
    return this.deps.picks.findByEntriesInEvent(entryIds, sportEventId, pool);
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

  /** The follow-ups of one entry's row for a slot moving `from` → `to`, from the domain event map. */
  private entryStatusChanged(contestId: string, entryId: string, contestSeasonSlotId: string, from: ContestEntryStatus, to: ContestEntryStatus): Promise<JobsForWrite> {
    return this.deps.domainEvents.collect(this.entryStatusEvent(contestId, entryId, contestSeasonSlotId, from, to));
  }

  private entryStatusEvent(contestId: string, contestEntryId: string, contestSeasonSlotId: string, from: ContestEntryStatus, to: ContestEntryStatus) {
    return { type: DomainEventType.CONTEST_ENTRY_SLOT_STATUS_CHANGED, contestEntrySlot: { contestId, contestEntryId, contestSeasonSlotId }, from, to } as const;
  }

  /**
   * The room on one event, as a member sees it (#713): the event asked for, else the event of the
   * slot the contest's pages open on (`roomEventIdOf`). An event the contest does not cover answers 404.
   * Use it for: `getSelectionState` alone.
   * Don't use it for: a pick change (`EntryPickChangeService`, which reads one entry and no names),
   * a submit (`loadEntrySlotRoom`), a draw (`loadDrawRoom`, `loadDraw`) or receipts (`loadReceipts`).
   */
  private async loadRoom(contestId: string, sportEventId?: string): Promise<SelectionContext> {
    const contest = await this.findRosterContest(contestId);
    return this.readRoom(contest, roomEventIdOf(contest, { requestedSportEventId: sportEventId, now: this.now() }));
  }

  /**
   * The room on the event of the entry slot a submit names (#2016): a roster contest's entries
   * have one row, so the slot named must be it (404 otherwise), and its lineup is picked on that
   * slot's event. It answers the room because the submit answers with it.
   * Use it for: `submitEntry` alone.
   * Don't use it for: showing the room (`loadRoom`) or a pick change (`EntryPickChangeService`).
   */
  private async loadEntrySlotRoom(contestId: string, contestSeasonSlotId: string): Promise<SelectionContext> {
    const contest = await this.findRosterContest(contestId);
    if (contestSeasonSlotId !== entryOnlySlotOf(contest)) throw selectionErrors.slotNotInContest(contestSeasonSlotId, contestId);
    return this.readRoom(contest, roomEventIdOf(contest, { contestSeasonSlotId, now: this.now() }));
  }

  /**
   * The room on the entry slot's event (#2971), the event a draw deals on: the one event of most
   * contests, the first of one covering a whole Season. The commissioner's draw answers with the
   * room as dealt, so it reads the room once, before the draw, and the answer is that room with
   * what the draw wrote (`withDraw`), never a second read.
   * Use it for: `runDraw` alone.
   * Don't use it for: the automatic draw, which answers no room (`loadDraw`).
   */
  private async loadDrawRoom(contestId: string): Promise<SelectionContext> {
    const contest = await this.findRosterContest(contestId);
    return this.readRoom(contest, roomEventIdOf(contest, { contestSeasonSlotId: entryOnlySlotOf(contest) ?? undefined, now: this.now() }));
  }

  /**
   * What the receipts of a drawn contest name (#867, #1171, #3973), and nothing a room shows: the
   * event the draw dealt, as the draw recorded it, whatever the clock says now; the configuration;
   * each entry with its squad's name; the squads' members (who each receipt goes to); and the
   * entries' picks there with their names. A draw picks from no tier set, so none is read and no
   * pick has a tier or a price (#4080). No field, field names or pick window.
   * Use it for: `sendDrawReceipts` alone.
   * Don't use it for: showing the room (`loadRoom`), or a draw (`loadDraw`).
   */
  private async loadReceipts(contest: RosterContest, sportEventId: string): Promise<EntrySubmittedReceiptInput> {
    const contestId = contest.id;
    const entrySlotId = entryOnlySlotOf(contest);
    if (entrySlotId === null) throw selectionErrors.contestHasNoEvent(contestId);
    const [configuration, entries] = await Promise.all([
      this.deps.configurations.findPickSetupByContest(contestId),
      this.deps.entriesWithSquads.findSubmittedWithSquad(contestId),
    ]);
    const [squadMemberships, picks] = await Promise.all([
      this.deps.squadMemberships.findBySquads([...new Set(entries.map((entry) => entry.squadId))]),
      this.findEventPicks({ sportEventId, pool: rosterPickPoolOf(configuration?.coverageMode ?? null) }, entries.map((entry) => entry.id)),
    ]);
    return {
      contest,
      sportEventId,
      contestSeasonSlotId: entrySlotId,
      configuration,
      salaryCap: null,
      valuations: [],
      squadMemberships,
      entries,
      picks,
    };
  }

  /**
   * What a random draw deals from (#601, #2971), and nothing a screen shows: the contest, the
   * entry slot's event (the one event of most contests, the first of one covering a whole Season),
   * the configuration, the entries with their slot statuses, and the ids of the field rows still
   * in the field (only the seated teams' on a seated event). No names, tiers, prices or squads.
   * Use it for: `drawWhenDue`, the automatic draw, which answers an outcome and no room.
   * Don't use it for: the commissioner's draw, which answers with the room (`loadDrawRoom`).
   */
  private async loadDraw(contestId: string): Promise<DrawContext> {
    const contest = await this.findRosterContest(contestId);
    const now = this.now();
    const entrySlotId = entryOnlySlotOf(contest);
    const drawEventId = roomEventIdOf(contest, { contestSeasonSlotId: entrySlotId ?? undefined, now });
    // The dealt event's own row: its status and start are what the pick window runs on.
    const sportEvent = drawEventId === undefined ? null : await this.deps.sportEvents.findRowById(drawEventId);
    if (!sportEvent) throw selectionErrors.contestHasNoEvent(contestId);
    if (entrySlotId === null) throw selectionErrors.contestHasNoEvent(contestId);
    const [configuration, entries, eventField, seatedTeams] = await Promise.all([
      this.deps.configurations.findRosterRulesByContest(contestId),
      // The entries it deals to and submits, with their slot rows and no squad.
      this.deps.entries.findToDeal(contestId),
      // The rows it deals from: ids, participant and status, no seeds or names.
      this.deps.field.findDrawRows(sportEvent.id),
      // A random draw on a seated event deals only its seated teams (#2971).
      this.deps.field.findSeatedTeams(sportEvent.id),
    ]);
    const pickWindow = contestEventWindow(contest, sportEvent, []);
    return {
      contest,
      contestType: contest.contestType,
      pool: rosterPickPoolOf(configuration?.coverageMode ?? null),
      sportEvent,
      entrySlotId,
      configuration,
      entries,
      pickWindow,
      acceptsPicks: areEventPicksOpen(contest, pickWindow, now),
      availableFieldIds: randomDrawField(eventField, seatedTeams).filter(isInField).map((row) => row.id),
    };
  }

  /** The contest a roster read is about: 404 when there is none, 409 for squares and game-pick contests. */
  private async findRosterContest(contestId: string): Promise<RosterContest> {
    const contest = await this.deps.contests.findWithDrawById(contestId);
    if (!contest) throw selectionErrors.contestNotFound(contestId);
    return requireRosterContest(contest);
  }

  /**
   * The room on one event of the contest (#713): its configuration, entries, the entered squads'
   * members, its field by name with its tiers and prices, and its pick window. Three parallel
   * reads, then the squad memberships, the field's participants and the event's tiers and
   * valuations, which need the entries and the field first. The field is read once and handed to
   * the tier read (#1196). Only `loadRoom`, `loadEntrySlotRoom` and `loadDrawRoom` call it.
   */
  private async readRoom(contest: RosterContest, sportEventId: string | undefined): Promise<SelectionContext> {
    const { id: contestId, contestType } = contest;
    // The one event of the contest `sportEventId` names, with whether it plays matches: a room shows only a bracket's seeds.
    const sportEvent = sportEventId === undefined ? null : await this.deps.sportEvents.findWithMatchFormats(sportEventId);
    if (!sportEvent) throw selectionErrors.contestHasNoEvent(contestId);
    const entrySlotId = entryOnlySlotOf(contest);
    if (entrySlotId === null) throw selectionErrors.contestHasNoEvent(contestId);
    const now = this.now();
    const [configuration, entries, eventField, seatedTeams] = await Promise.all([
      this.deps.configurations.findPickSetupByContest(contestId),
      this.deps.entries.findByContest(contestId),
      // A contest picking players picks from the event's player rows, which the field leaves out (#2030).
      contest.typeDefinition.tierSetKind === TierSetKind.PLAYER ? this.deps.field.findPlayersBySportEvent(sportEvent.id) : this.deps.field.findBySportEvent(sportEvent.id),
      // A random draw on a seated event deals only its seated teams (#2971).
      !contest.typeDefinition.membersPick ? this.deps.field.findSeatedTeams(sportEvent.id) : Promise.resolve(null),
    ]);
    const field = randomDrawField(eventField, seatedTeams);
    // The contest's own window on the event (#2615): its covered slots', not the event's start, so
    // a play-in under way does not lock a contest on the rounds after it. A roster contest's window
    // never closes on one Game (only squares does, refused above), so it reads no games.
    const pickWindow = contestEventWindow(contest, sportEvent, []);

    const squadIds = Array.from(new Set(entries.map((entry) => entry.squadId)));
    const [squadMemberships, { selectionParticipants, tierGroups, valuations, salaryCap }] = await Promise.all([
      this.deps.squadMemberships.findBySquads(squadIds),
      // The set the contest picks from: the first slot it covers holding one (#2044).
      this.readEventField(sportEvent, field, this.deps.tiers.roomPickSet(sportEvent.id, field, contestSetChoice(contest.typeDefinition, contestRoundCoverage(contest).slotDefinitionIds), pricedRosterSizeOf(configuration?.rules))),
    ]);

    return {
      contest,
      contestType,
      // Where its roster picks live (#3075): its configuration's coverage.
      pool: rosterPickPoolOf(configuration?.coverageMode ?? null),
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
   * and the set's tiers and valuations. The room and a setup's preview both build it here, each
   * with its own `pickSet` read (`roomPickSet`, `previewPickSet`) under way beside the
   * participants'; the field is read once and handed in (#1196).
   */
  private async readEventField(sportEvent: SportEventWithMatchFormats, field: readonly SportEventParticipant[], pickSet: Promise<PickSet>) {
    const [participants, { tiers: tierGroups, valuations, salaryCap }] = await Promise.all([
      this.deps.participants.findByIds(field.map((entry) => entry.participantId)),
      pickSet,
    ]);
    return {
      tierGroups,
      valuations,
      salaryCap,
      selectionParticipants: buildSelectionParticipants({
        field,
        participantsById: new Map(participants.map((participant: SportLeagueParticipant) => [participant.id, participant])),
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
    /** The room's picks and counts (`readRoomPicks`), when the caller already read them after its last write. */
    roomPicks?: RoomPicks;
  }): Promise<SelectionView> {
    const { context, engine, actorUserId } = input;
    const { contest, configuration, tiers, entries: contestEntries } = context;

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
    const actorEntryIds = actorEntryIdsOf(context, actorUserId);
    const { picks, pickCounts } = input.roomPicks ?? await this.readRoomPicks(context, actorEntryIds);
    const visiblePicks = picksRevealed ? picks : picks.filter((pick) => actorEntryIds.has(pick.entryId));

    const picksByEntry = new Map<string, ContestEntryPickWithParticipant[]>();
    for (const pick of visiblePicks) {
      const existing = picksByEntry.get(pick.entryId) ?? [];
      existing.push(pick);
      picksByEntry.set(pick.entryId, existing);
    }

    const entries: SelectionEntry[] = listedEntriesOf(context, actorEntryIds).map((entry) => ({
      id: entry.id,
      userId: entryUserIdMap.get(entry.id) ?? '',
      name: entry.name,
      pickCount: pickCounts.get(entry.id) ?? 0,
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

    const submitted = selectedEntry?.status === ContestEntryStatus.SUBMITTED;
    const own = selectedEntry !== null && actorEntryIds.has(selectedEntry.id);

    const isComplete =
      rosterSize > 0 && entries.length > 0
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
      picks: buildPickHistory({
        picks: visiblePicks,
        contestEntryById,
        tierByParticipantId,
        // A pick shows its salary only where picks are bought (#3450).
        priceBySportEventParticipantId: showsPrice(contest.typeDefinition) ? priceBySportEventParticipantId : new Map(),
        engine,
      }),
      selectionGroups: buildSelectionGroups(contest.typeDefinition, context, engine, rosterSize, selectedSportEventParticipantIds),
      myEntryId,
      selectedEntryId: resolvedSelectedEntryId,
      askedEntryHidden: input.selectedEntryId ? !canViewSelectedEntry(input.selectedEntryId) : false,
      selectedEntryName: selectedEntry?.name ?? null,
      submitRefusal: rosterSubmitRefusal({
        takesChanges: rosterPicksRefusal(contest, context.pickWindow, { own, submitted }, this.now()) === null,
        submitted,
        issues: lineupIssues(context, engine, selectedEntryPicks.map(lineupPickOf), rosterSize).issues,
      }),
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

}

/** The picks a room shows and each listed entry's pick count in its event (`readRoomPicks`). */
interface RoomPicks {
  picks: readonly ContestEntryPickWithParticipant[];
  pickCounts: ReadonlyMap<string, number>;
}

/**
 * The viewer's entries in the room (#713): those of every squad they are a member of, co-owners
 * included, not only the squad's first member, which is who the room attributes an entry to.
 */
function actorEntryIdsOf(context: Pick<SelectionContext, 'entries' | 'squadMemberships'>, actorUserId: string | undefined): ReadonlySet<string> {
  if (actorUserId === undefined) return new Set();
  const actorSquadIds = new Set(context.squadMemberships
    .filter((membership) => membership.userId === actorUserId)
    .map((membership) => membership.squadId));
  return new Set(context.entries.filter((entry) => actorSquadIds.has(entry.squadId)).map((entry) => entry.id));
}

/**
 * The entries the room lists to a viewer (#4227): every one once the event's picks are revealed;
 * until then the viewer's own, and another team's only once it has entered, by the rule the
 * contest's entry list goes by (`hasEntered`), so a draft shows to its own team alone (#1739).
 */
function listedEntriesOf(
  { contest, entries, picksRevealed }: Pick<SelectionContext, 'contest' | 'entries' | 'picksRevealed'>,
  actorEntryIds: ReadonlySet<string>,
): ContestEntry[] {
  if (picksRevealed) return entries;
  // A squares contest has no room, so no entry here enters by a box.
  return entries.filter((entry) => actorEntryIds.has(entry.id) || hasEntered(contest.typeDefinition, { slots: entry.slots, holdsABox: false }));
}

/** The event's field as the room holds it, with every name: what its picks are joined with, so they ask for neither again. */
function roomFieldOf(context: Pick<SelectionContext, 'sportEvent' | 'selectionParticipants'>): RoomFieldRow[] {
  return context.selectionParticipants.map(({ sportEventParticipantId, participantId, participantName }) => ({
    id: sportEventParticipantId, sportEventId: context.sportEvent.id, participantId, participantName,
  }));
}

/** Each entry's number of picks among `picks`, for a room that read every entry's picks. */
function countPicks(picks: readonly ContestEntryPickWithParticipant[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const pick of picks) counts.set(pick.entryId, (counts.get(pick.entryId) ?? 0) + 1);
  return counts;
}

/**
 * The field as the room groups it, each row marked selected when the viewed lineup holds it. The
 * room and a pick preview (#1612) both draw it from here.
 */
function buildSelectionGroups(
  typeDefinition: Pick<ContestTypeDefinition, 'lineupValueShown'>,
  field: Pick<SelectionContext, 'tiers' | 'selectionParticipants'>,
  engine: SelectionEngine,
  rosterSize: number,
  selectedSportEventParticipantIds: ReadonlySet<string>,
): SelectionGroup[] {
  const withPrice = showsPrice(typeDefinition);
  return engine
    .groupField({ tiers: field.tiers, participants: field.selectionParticipants, rosterSize })
    .map((group) => ({
      ...group,
      participants: group.participants.map((participant) => ({
        ...participant,
        price: withPrice ? participant.price : undefined,
        ...pickStandingOf(participant, withPrice, selectedSportEventParticipantIds.has(participant.sportEventParticipantId)),
      })),
    }));
}


/** Whether the viewed lineup holds the row, and why it cannot be picked when it does not: a held one can always be given back (#4404). */
function pickStandingOf(participant: SelectionParticipant, needsPrice: boolean, isSelected: boolean): Pick<SelectionGroup['participants'][number], 'isSelected' | 'pickRefusal'> {
  return { isSelected, pickRefusal: isSelected ? null : participantPickRefusal(participant, { needsPrice }) };
}

/** What the commissioner's draw deals from, out of the room it read (`loadDrawRoom`): the room's available field. */
function drawOfRoom(room: SelectionContext): DrawContext {
  return {
    contest: room.contest,
    contestType: room.contestType,
    pool: room.pool,
    sportEvent: room.sportEvent,
    entrySlotId: room.entrySlotId,
    configuration: room.configuration,
    entries: room.entries,
    pickWindow: room.pickWindow,
    acceptsPicks: room.acceptsPicks,
    availableFieldIds: [...buildAvailableParticipantIds(room)],
  };
}

/** The contest as one whose entries pick a roster: 409 for squares and game-pick contests. */
function requireRosterContest(contest: NonNullable<Awaited<ReturnType<ContestRepository['findWithDrawById']>>>): RosterContest {
  if (contest.typeDefinition.entryMethod === ContestEntryMethod.BOXES) throw selectionErrors.contestTakesSquares(contest.id);
  if (isPredictionContestType(contest.typeDefinition)) throw selectionErrors.contestTakesGamePicks(contest.id);
  return contest as RosterContest;
}

/**
 * The room as `recordDraw` leaves it: the contest drawn, and every event row of every entry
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

/** The context with one entry replaced by its freshly written row. */
function withEntry(context: SelectionContext, updated: ContestEntry): SelectionContext {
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
function randomDrawRefusal(context: Pick<DrawContext, 'contest' | 'acceptsPicks' | 'entries'>): CodedError | null {
  const { contest } = context;
  if (contest.contestType !== ContestType.RANDOM_DRAW) return selectionErrors.notRandomDraw(contest.id, contest.contestType);
  if (contest.drawnAt) return selectionErrors.drawAlreadyRun(contest.id);
  if (contest.status !== ContestStatus.OPEN) return selectionErrors.drawNotOpen(contest.id, contest.status);
  if (!context.acceptsPicks) return selectionErrors.drawEventStarted(contest.id);
  if (context.entries.length === 0) return selectionErrors.drawNoEntries(contest.id);
  return null;
}
