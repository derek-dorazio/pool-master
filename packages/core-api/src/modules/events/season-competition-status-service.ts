/**
 * SeasonCompetitionStatusService (#2158, 14c): the one writer of a Season competition's status and
 * champion, and of a Season phase's status. Status bubbles up from Season slots
 * (`SlotStatusService`) to their competition (`seasonCompetitionStatusOf`), and from competitions to
 * their phase (`seasonPhaseStatusOf`). An event's derivations (`EventDerivations`, #3111) move the
 * competitions its slots moved in the writer's own unit of work, and a competition that moves moves
 * its phase in the same one; each move still raises its domain event for the actions that follow.
 * Every write is guarded by what it was read with, so a retry that finds the row already moved
 * writes nothing.
 *
 * The champion is worked out on every refresh of a COMPLETED competition, from its FINAL slot's
 * result as the feed states it (`seasonChampionOf`), and written only when it differs: set on
 * completion, rewritten when the feed corrects the FINAL (CHAMPION_CHANGED tells a root admin), and
 * cleared when the competition reopens. A FINAL that names no single winner leaves it null with a
 * CHAMPION_UNDETERMINED finding, which a later refresh resolves.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { SeasonCompetitionStatusRepository, SeasonCompetitionStatusState, SeasonPhaseStatusState } from '@poolmaster/shared/db';
import {
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  SeasonCompetitionStatus,
  SEASON_COMPETITION_STATUS_MOVES,
  declaredStatusMove,
  seasonChampionOf,
  seasonCompetitionStatusOf,
  seasonPhaseStatusOf,
  SlotKind,
  type ProviderSyncFindingRaise,
  type SportEvent,
} from '@poolmaster/shared/domain';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { StatusRefreshResult } from './slot-status-service';

export interface SeasonCompetitionStatusServiceDeps {
  statuses: SeasonCompetitionStatusRepository;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfSeasonSlot'>;
  logger?: FastifyBaseLogger;
}

export class SeasonCompetitionStatusService {
  constructor(private readonly deps: SeasonCompetitionStatusServiceDeps) {}

  /**
   * Moves the Season competitions a derivation of these events reaches (#3111): those
   * `movedCompetitionIds` names (their real slots that moved), and those whose FINAL slot one of the
   * events plays, since a result corrected in a FINAL moves the champion with no slot moving. Each
   * moves its phase with it. The events as their writer read them say whether any plays a FINAL at
   * all, so a set that plays none reads nothing more; the finals of all of them are one read.
   */
  async refreshOfEvents(events: ReadonlyArray<Pick<SportEvent, 'id' | 'slotDefinitions'>>, movedCompetitionIds: readonly string[]): Promise<StatusRefreshResult> {
    const playingFinals = events.filter((event) => event.slotDefinitions.some((definition) => definition.slotKind === SlotKind.FINAL)).map((event) => event.id);
    const finals = await this.deps.statuses.findCompetitionIdsOfEventFinals(playingFinals);
    return this.refresh(movedCompetitionIds, finals);
  }

  /**
   * Moves one Season competition whose real slot just moved to the status its real slots give it,
   * with the champion its FINAL gives a COMPLETED one; when its status moved, its phase then
   * follows in the same unit of work. Nothing else waits on the move, so it raises no domain event
   * (#3119). A champion's change alone raises no status event and moves no phase: a phase does not
   * follow the champion.
   */
  async refreshCompetition(seasonCompetitionId: string): Promise<StatusRefreshResult> {
    return this.refresh([seasonCompetitionId], []);
  }

  /**
   * The competitions whose real slots moved are read under their rows' locks, so two units
   * finishing slots of one competition at once take turns and the second reads the first's slot
   * (#3888); a competition reached only by its FINAL's result is read without one, as no slot of
   * it moved. Each distinct competition is refreshed once, in id order, and the phases of those
   * whose status moved follow, read under their rows' locks for the same reason. These are the last
   * locks of the unit (`architecture-rules.md` §5).
   */
  private async refresh(slotsMovedIn: readonly string[], finalsOf: readonly string[]): Promise<StatusRefreshResult> {
    const locked = [...new Set(slotsMovedIn)].sort();
    const ids = [...new Set([...locked, ...finalsOf])].sort();
    if (ids.length === 0) return { changedCount: 0 };
    await this.deps.statuses.lockCompetitions(locked);
    let changedCount = 0;
    const movedPhaseIds = new Set<string>();
    for (const id of ids) {
      const moved = await this.moveCompetition(id);
      changedCount += moved.changedCount;
      if (moved.statusMovedIn !== null) movedPhaseIds.add(moved.statusMovedIn);
    }
    for (const phase of await this.deps.statuses.lockPhases([...movedPhaseIds].sort())) await this.movePhase(phase);
    return { changedCount };
  }

  /** One competition's move, answering the phase it moved in when its status moved, for the phase to follow. */
  private async moveCompetition(seasonCompetitionId: string): Promise<StatusRefreshResult & { statusMovedIn: string | null }> {
    const unchanged = { changedCount: 0, statusMovedIn: null };
    const state = await this.deps.statuses.findCompetition(seasonCompetitionId);
    if (state === null) return unchanged;
    const status = seasonCompetitionStatusOf(state.realSlotStatuses);
    const champion = status === SeasonCompetitionStatus.COMPLETED ? seasonChampionOf(state.finalSlots) : { kind: 'NONE' as const };
    const championParticipantId = champion.kind === 'CHAMPION' ? champion.participantId : null;
    if (champion.kind === 'UNDETERMINED') await this.raiseUndetermined(state, champion.seasonSlotIds);
    else await this.resolveUndetermined(state);
    if (status === state.status && championParticipantId === state.championParticipantId) return unchanged;

    const move = declaredStatusMove(SEASON_COMPETITION_STATUS_MOVES, state.status, status);
    const moved = await this.deps.statuses.moveCompetitionStatus(
      seasonCompetitionId,
      { status: move ?? { keeps: state.status }, champion: { from: state.championParticipantId, to: championParticipantId } },
    );
    if (!moved) {
      this.deps.logger?.info({ seasonCompetitionId, from: state.status, to: status }, 'Skipped a Season competition status change because it had already moved on');
      return unchanged;
    }
    this.deps.logger?.info(
      { action: 'events.seasonCompetition.statusMoved', data: { seasonCompetitionId, from: state.status, to: status, championParticipantId } },
      'Moved a Season competition status',
    );
    // A champion the feed corrected after the competition was decided is told to a root admin.
    if (champion.kind === 'CHAMPION' && state.championParticipantId !== null && state.championParticipantId !== championParticipantId) {
      await this.deps.findings.raise([this.findingOf(ProviderSyncFindingKind.CHAMPION_CHANGED, ProviderSyncFindingSeverity.INFO, state, champion.seasonSlotId)]);
    }
    return { changedCount: 1, statusMovedIn: status !== state.status ? state.seasonPhaseId : null };
  }

  /** Moves a phase, read under its lock, to the status its played competitions give it; nothing follows from the move. */
  private async movePhase(state: SeasonPhaseStatusState): Promise<StatusRefreshResult> {
    const { seasonPhaseId } = state;
    const status = seasonPhaseStatusOf(state.playedCompetitionStatuses);
    const move = declaredStatusMove(SEASON_COMPETITION_STATUS_MOVES, state.status, status);
    if (move === null) return { changedCount: 0 };
    const moved = await this.deps.statuses.movePhaseStatus(seasonPhaseId, move);
    if (!moved) {
      this.deps.logger?.info({ seasonPhaseId, from: state.status, to: status }, 'Skipped a Season phase status change because it had already moved on');
      return { changedCount: 0 };
    }
    this.deps.logger?.info({ action: 'events.seasonPhase.statusMoved', data: { seasonPhaseId, from: state.status, to: status } }, 'Moved a Season phase status');
    return { changedCount: 1 };
  }

  /**
   * Runs on every refresh of an undetermined competition. That is safe: the raise upserts the open
   * finding of each FINAL slot (it only bumps lastSeenAt and seenCount), so a root admin is told once.
   */
  private async raiseUndetermined(state: SeasonCompetitionStatusState, seasonSlotIds: readonly string[]): Promise<void> {
    this.deps.logger?.warn(
      { action: 'events.seasonCompetition.championUndetermined', data: { seasonCompetitionId: state.seasonCompetitionId, seasonSlotIds } },
      'A completed Season competition\'s FINAL names no single winner; no champion is written',
    );
    await this.deps.findings.raise(seasonSlotIds.map((seasonSlotId) => this.findingOf(ProviderSyncFindingKind.CHAMPION_UNDETERMINED, ProviderSyncFindingSeverity.WARNING, state, seasonSlotId)));
  }

  /** A competition whose champion is now decided, or that is not complete, leaves no FINAL of it undetermined. */
  private async resolveUndetermined(state: SeasonCompetitionStatusState): Promise<void> {
    for (const slot of state.finalSlots) {
      await this.deps.findings.resolveOfSeasonSlot({ kind: ProviderSyncFindingKind.CHAMPION_UNDETERMINED, seasonSlotId: slot.seasonSlotId });
    }
  }

  private findingOf(kind: ProviderSyncFindingKind, severity: ProviderSyncFindingSeverity, state: SeasonCompetitionStatusState, seasonSlotId: string): ProviderSyncFindingRaise {
    return {
      kind,
      severity,
      sportLeagueId: state.sportLeagueId,
      sportEventId: state.finalSlots.find((slot) => slot.seasonSlotId === seasonSlotId)?.sportEventId ?? null,
      providerId: null,
      providerValue: null,
      providerValueName: null,
      seasonSlotId,
    };
  }
}
