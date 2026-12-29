/**
 * SeasonCompetitionStatusService (#2158, 14c): the one writer of a Season competition's status and
 * champion, and of a Season phase's status. Status bubbles up from Season slots
 * (`SlotStatusService`) to their competition (`seasonCompetitionStatusOf`), and from competitions to
 * their phase (`seasonPhaseStatusOf`). What moves a slot (`EventDerivations`, #3111; a slot no event
 * plays) asks here for its competition's refresh, and the unit of work runs one refresh of everything
 * asked for as its closing step (`refreshStatusesAtClose`, #4068), however many asked; a competition
 * that moves moves its phase in it.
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
import type { FinalSlotPlay, SeasonCompetitionStatusRepository, SeasonCompetitionStatusState, SeasonPhaseStatusState, SlotPlayReader } from '@poolmaster/shared/db';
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
  type SportEventSlotDefinition,
} from '@poolmaster/shared/domain';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { refreshStatusesAtClose, type StatusMoves } from '../../core/unit-of-work';

/** What was played in a competition's FINAL slots, by the slot's id. */
type Finals = ReadonlyMap<string, FinalSlotPlay>;

/** The finals of a competition not completed: none are read. */
const NO_FINALS: Finals = new Map();

export interface SeasonCompetitionStatusServiceDeps {
  statuses: SeasonCompetitionStatusRepository;
  /** What was played in a completed competition's FINAL slots: its champion. */
  slotPlays: Pick<SlotPlayReader, 'findFinals'>;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfSeasonSlot'>;
  logger?: FastifyBaseLogger;
}

export class SeasonCompetitionStatusService {
  constructor(private readonly deps: SeasonCompetitionStatusServiceDeps) {}

  /**
   * Asks for the Season competitions a derivation of these events reaches (#3111) to be refreshed as
   * the unit closes: those `movedCompetitionIds` names (their real slots that moved), and those whose
   * FINAL slot one of the events plays, since a result corrected in a FINAL moves the champion with
   * no slot moving. The events as their writer read them say whether any plays a FINAL at all, so a
   * set that plays none, and moved no slot, asks for nothing.
   */
  refreshOfEvents(events: ReadonlyArray<Pick<SportEvent, 'id'> & { slotDefinitions: ReadonlyArray<Pick<SportEventSlotDefinition, 'slotKind'>> }>, movedCompetitionIds: readonly string[]): Promise<void> {
    const finalEventIds = events.filter((event) => event.slotDefinitions.some((definition) => definition.slotKind === SlotKind.FINAL)).map((event) => event.id);
    if (movedCompetitionIds.length === 0 && finalEventIds.length === 0) return Promise.resolve();
    return this.refreshAtClose({ movedCompetitionIds, finalEventIds });
  }

  /** Asks for one Season competition, whose real slot just moved with no event to derive it, to be refreshed as the unit closes. */
  refreshCompetition(seasonCompetitionId: string): Promise<void> {
    return this.refreshAtClose({ movedCompetitionIds: [seasonCompetitionId], finalEventIds: [] });
  }

  /** Asks for the refresh, which has not run when this answers: the unit runs it as it closes. */
  private refreshAtClose(moves: StatusMoves): Promise<void> {
    refreshStatusesAtClose(moves, this.refresh);
    return Promise.resolve();
  }

  /**
   * The unit's closing step: moves each competition reported to the status its real slots give it,
   * with the champion its FINAL gives a COMPLETED one, then the phases of those whose status moved.
   * Nothing else waits on a move, so none raises a domain event (#3119); a champion's change alone
   * moves no phase.
   *
   * The competitions whose real slots moved are read under their rows' locks, so two units
   * finishing slots of one competition at once take turns and the second reads the first's slot
   * (#3888); a competition reached only by its FINAL's result is read without one, as no slot of
   * it moved. Each distinct competition is refreshed once, in id order, and the phases are read
   * under their rows' locks for the same reason. These are the last locks of the unit
   * (`architecture-rules.md` §5).
   *
   * One function per service, not one per ask: a unit of work closes with a single refresh.
   */
  private readonly refresh = async (moves: readonly StatusMoves[]): Promise<void> => {
    const finals = await this.deps.statuses.findCompetitionIdsOfEventFinals([...new Set(moves.flatMap((move) => move.finalEventIds))]);
    const locked = [...new Set(moves.flatMap((move) => move.movedCompetitionIds))].sort();
    await this.deps.statuses.lockCompetitions(locked);
    const movedPhaseIds = new Set<string>();
    for (const id of [...new Set([...locked, ...finals])].sort()) {
      const phaseId = await this.moveCompetition(id);
      if (phaseId !== null) movedPhaseIds.add(phaseId);
    }
    for (const phase of await this.deps.statuses.lockPhases([...movedPhaseIds].sort())) await this.movePhase(phase);
  };

  /** One competition's move, answering its phase when its status moved, for the phase to follow, and null otherwise. */
  private async moveCompetition(seasonCompetitionId: string): Promise<string | null> {
    const state = await this.deps.statuses.findCompetition(seasonCompetitionId);
    if (state === null) return null;
    const status = seasonCompetitionStatusOf(state.realSlotStatuses);
    // Only a completed competition has a champion, so only its finals' results are read.
    const finals = status === SeasonCompetitionStatus.COMPLETED ? await this.deps.slotPlays.findFinals(state.finalSlotIds) : NO_FINALS;
    const champion = status === SeasonCompetitionStatus.COMPLETED ? seasonChampionOf(state.finalSlotIds.map((seasonSlotId) => ({ seasonSlotId, matches: finals.get(seasonSlotId)?.matches ?? [] }))) : { kind: 'NONE' as const };
    const championParticipantId = champion.kind === 'CHAMPION' ? champion.participantId : null;
    if (champion.kind === 'UNDETERMINED') await this.raiseUndetermined(state, finals, champion.seasonSlotIds);
    else await this.resolveUndetermined(state);
    if (status === state.status && championParticipantId === state.championParticipantId) return null;

    const move = declaredStatusMove(SEASON_COMPETITION_STATUS_MOVES, state.status, status);
    const moved = await this.deps.statuses.moveCompetitionStatus(
      seasonCompetitionId,
      { status: move ?? { keeps: state.status }, champion: { from: state.championParticipantId, to: championParticipantId } },
    );
    if (!moved) {
      this.deps.logger?.info({ seasonCompetitionId, from: state.status, to: status }, 'Skipped a Season competition status change because it had already moved on');
      return null;
    }
    this.deps.logger?.info(
      { action: 'events.seasonCompetition.statusMoved', data: { seasonCompetitionId, from: state.status, to: status, championParticipantId } },
      'Moved a Season competition status',
    );
    // A champion the feed corrected after the competition was decided is told to a root admin.
    if (champion.kind === 'CHAMPION' && state.championParticipantId !== null && state.championParticipantId !== championParticipantId) {
      await this.deps.findings.raise([this.findingOf(ProviderSyncFindingKind.CHAMPION_CHANGED, ProviderSyncFindingSeverity.INFO, state, finals, champion.seasonSlotId)]);
    }
    return status !== state.status ? state.seasonPhaseId : null;
  }

  /** Moves a phase, read under its lock, to the status its played competitions give it; nothing follows from the move. */
  private async movePhase(state: SeasonPhaseStatusState): Promise<void> {
    const { seasonPhaseId } = state;
    const status = seasonPhaseStatusOf(state.playedCompetitionStatuses);
    const move = declaredStatusMove(SEASON_COMPETITION_STATUS_MOVES, state.status, status);
    if (move === null) return;
    const moved = await this.deps.statuses.movePhaseStatus(seasonPhaseId, move);
    if (!moved) {
      this.deps.logger?.info({ seasonPhaseId, from: state.status, to: status }, 'Skipped a Season phase status change because it had already moved on');
      return;
    }
    this.deps.logger?.info({ action: 'events.seasonPhase.statusMoved', data: { seasonPhaseId, from: state.status, to: status } }, 'Moved a Season phase status');
  }

  /**
   * Runs on every refresh of an undetermined competition. That is safe: the raise upserts the open
   * finding of each FINAL slot (it only bumps lastSeenAt and seenCount), so a root admin is told once.
   */
  private async raiseUndetermined(state: SeasonCompetitionStatusState, finals: Finals, seasonSlotIds: readonly string[]): Promise<void> {
    this.deps.logger?.warn(
      { action: 'events.seasonCompetition.championUndetermined', data: { seasonCompetitionId: state.seasonCompetitionId, seasonSlotIds } },
      'A completed Season competition\'s FINAL names no single winner; no champion is written',
    );
    await this.deps.findings.raise(seasonSlotIds.map((seasonSlotId) => this.findingOf(ProviderSyncFindingKind.CHAMPION_UNDETERMINED, ProviderSyncFindingSeverity.WARNING, state, finals, seasonSlotId)));
  }

  /** A competition whose champion is now decided, or that is not complete, leaves no FINAL of it undetermined. */
  private async resolveUndetermined(state: SeasonCompetitionStatusState): Promise<void> {
    for (const seasonSlotId of state.finalSlotIds) {
      await this.deps.findings.resolveOfSeasonSlot({ kind: ProviderSyncFindingKind.CHAMPION_UNDETERMINED, seasonSlotId });
    }
  }

  private findingOf(kind: ProviderSyncFindingKind, severity: ProviderSyncFindingSeverity, state: SeasonCompetitionStatusState, finals: Finals, seasonSlotId: string): ProviderSyncFindingRaise {
    return {
      kind,
      severity,
      sportLeagueId: state.sportLeagueId,
      sportEventId: finals.get(seasonSlotId)?.sportEventId ?? null,
      providerId: null,
      providerValue: null,
      providerValueName: null,
      seasonSlotId,
    };
  }
}
