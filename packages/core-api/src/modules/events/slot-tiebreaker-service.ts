/**
 * An event slot's tiebreaker game (#2048, plan §9c): the one Game whose combined score every
 * contest covering the slot guesses. This service is its one writer.
 *
 * - **The rule** (`chooseSlotTiebreakerGame`) chooses it as soon as the slot has a Game: the
 *   latest scheduled start, ties to the lower Game id; a Game with no start yet ranks after every
 *   scheduled one, the later round first, so a bracket's final is its tiebreaker game from entry time.
 *   A week that takes a weekly poll (#2165) waits for the poll, then chooses among its ranked
 *   games (`slotTiebreakerCandidates`), so no choice is made and then switched. A poll still
 *   missing within POLL_MISSING_LEAD_HOURS of the week's first game stops the wait: every game is
 *   offered, so a contest picking every game keeps its tiebreaker.
 * - **It runs again** after each write to the event's games (`EventDerivations`, or a bracket
 *   write's job), so a schedule change moves it, until the chosen Game starts; from then on it is
 *   fixed.
 * - **A root admin can choose another** of the slot's Games until the chosen one starts. Who chose
 *   it and when are kept on the slot and logged; the rule leaves an admin's choice alone.
 * - **A cancelled or moved game** is replaced by the rule's choice whoever chose it, started or
 *   not, and raises a TIEBREAKER_GAME_REPLACED finding. Guesses are kept on the entries, so they
 *   carry over to the new game, and reopen until it starts.
 * - **Any replacement** of one game by another, by the rule or an admin, tells the entries that
 *   guessed it (SLOT_TIEBREAKER_GAMES_CHANGED, #2016).
 *
 * Each write tells the event's results changed, so its contests' boards are rebuilt with it.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { SlotTiebreakerGame, SlotTiebreakerRepository, SlotTiebreakerState, SlotTiebreakerWrite } from '@poolmaster/shared/db';
import {
  MatchStatus,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  canBeSlotTiebreaker,
  chooseSlotTiebreakerGame,
  hasTiebreakerGameStarted,
  isLocked,
  slotTiebreakerCandidates,
  type ProviderSyncFindingRaise,
} from '@poolmaster/shared/domain';
import { DomainEventType, type DomainEvents, type SlotTiebreakerGameChange } from '../domain-events';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { SportEventError } from './errors';

export interface SlotTiebreakerServiceDeps {
  slots: SlotTiebreakerRepository;
  findings: Pick<ProviderSyncFindingService, 'raise'>;
  domainEvents: Pick<DomainEvents, 'collectAll'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** One of a slot's Games as the slot dialog offers it. */
export interface SlotTiebreakerOption extends SlotTiebreakerGame {
  /** Whether a root admin can choose it now: the rule could, and it has not started. */
  choosable: boolean;
}

/** One slot's tiebreaker game as the slot dialog reads it. */
export interface SlotTiebreakerView {
  seasonSlotId: string;
  tiebreakerGameId: string | null;
  /** Set while a root admin's choice stands. */
  chosen: SlotTiebreakerState['chosen'];
  /** Whether it can be changed: the slot's lock has not passed, and no game is chosen yet or the chosen one has not started. */
  editable: boolean;
  games: SlotTiebreakerOption[];
}

/** What one run of the rule over an event's slots did. */
export interface SlotTiebreakerRefresh {
  changedCount: number;
  replacedCount: number;
}

/**
 * The one writer of a slot's tiebreaker game (`chooseSlotTiebreakerGame`, or a root admin's
 * choice).
 */
export class SlotTiebreakerService {
  constructor(private readonly deps: SlotTiebreakerServiceDeps) {}

  private now(): Date {
    return this.deps.now();
  }

  /** Each slot of the event with its tiebreaker game and the Games it could be. */
  async listSlotTiebreakers(sportEventId: string): Promise<SlotTiebreakerView[]> {
    const now = this.now();
    const slots = await this.deps.slots.findBySportEvents([sportEventId]);
    return slots.map((slot) => viewOf(slot, now));
  }

  /**
   * Runs the rule for each slot of the events and writes what changed, in one read and one write
   * however many events (#3117): the derivation's step, and the job's handler. A slot whose lock has
   * passed (#3078), whose game has started, or whose game a root admin chose, keeps it, unless it
   * was cancelled or moved out of the slot. A single event is a set of one.
   */
  async refresh(sportEventIds: readonly string[]): Promise<SlotTiebreakerRefresh> {
    const now = this.now();
    const slots = await this.deps.slots.findBySportEvents(sportEventIds);
    const writes: Array<SlotTiebreakerWrite & { sportEventId: string }> = [];
    const changes: Array<SlotTiebreakerGameChange & { sportEventId: string }> = [];
    const replaced: SlotTiebreakerState[] = [];
    for (const slot of slots) {
      const current = slot.games.find((game) => game.id === slot.tiebreakerGameId) ?? null;
      const lost = current !== null && (current.moved || current.status === MatchStatus.CANCELLED);
      if (!lost && current !== null && (isLocked(slot, now) || hasTiebreakerGameStarted(current, now) || slot.chosen !== null)) continue;
      // A polled week chooses among its ranked games, once its poll is in (#2165).
      const next = chooseSlotTiebreakerGame(slotTiebreakerCandidates(slot.pollStatus, slot.games, now));
      if (!lost && (next?.id ?? null) === slot.tiebreakerGameId) continue;
      writes.push({ sportEventId: slot.sportEventId, sportEventSlotId: slot.sportEventSlotId, tiebreakerGameId: next?.id ?? null, chosen: null });
      if (slot.tiebreakerGameId !== null && next !== null) changes.push({ sportEventId: slot.sportEventId, ...gameChange(slot, next) });
      if (lost) replaced.push(slot);
      this.deps.logger?.info(
        { action: 'events.slotTiebreaker.chosenByRule', data: { sportEventId: slot.sportEventId, seasonSlotId: slot.seasonSlotId, from: slot.tiebreakerGameId, to: next?.id ?? null, replaced: lost } },
        'Chose a slot\'s tiebreaker game by the rule',
      );
    }
    await this.save(writes, changes);
    await this.deps.findings.raise(replaced.map((slot) => replacedFinding(slot)));
    return { changedCount: writes.length, replacedCount: replaced.length };
  }

  /**
   * A root admin chooses the slot's tiebreaker game. 404 SEASON_SLOT_NOT_FOUND for a slot the
   * event does not cover; 422 TIEBREAKER_GAME_NOT_IN_SLOT for a Game played elsewhere, and
   * TIEBREAKER_GAME_NOT_ELIGIBLE for one cancelled, moved or with no start; 409
   * SEASON_SLOT_LOCK_PASSED once the slot's lock has passed (#3078), and TIEBREAKER_GAME_STARTED
   * once the slot's game, or the one asked for, has started. Choosing the
   * game already chosen still records the choice.
   */
  async chooseTiebreakerGame(sportEventId: string, seasonSlotId: string, gameId: string, actorUserId: string): Promise<SlotTiebreakerView> {
    const now = this.now();
    const slots = await this.deps.slots.findBySportEvents([sportEventId]);
    const slot = slots.find((each) => each.seasonSlotId === seasonSlotId);
    if (slot === undefined) {
      throw new SportEventError(`Sport event ${sportEventId} covers no Season slot ${seasonSlotId}.`, 'SEASON_SLOT_NOT_FOUND', 404);
    }
    const game = slot.games.find((each) => each.id === gameId);
    if (game === undefined) {
      throw new SportEventError(`Game ${gameId} is not played in the slot.`, 'TIEBREAKER_GAME_NOT_IN_SLOT', 422);
    }
    if (!canBeSlotTiebreaker(game)) {
      throw new SportEventError(`Game ${gameId} is cancelled or moved.`, 'TIEBREAKER_GAME_NOT_ELIGIBLE', 422);
    }
    if (isLocked(slot, now)) {
      throw new SportEventError('The slot has locked, so its tiebreaker game is fixed.', 'SEASON_SLOT_LOCK_PASSED', 409);
    }
    const current = slot.games.find((each) => each.id === slot.tiebreakerGameId) ?? null;
    if ((current !== null && hasTiebreakerGameStarted(current, now)) || hasTiebreakerGameStarted(game, now)) {
      throw new SportEventError('The tiebreaker game has started.', 'TIEBREAKER_GAME_STARTED', 409);
    }
    const chosen = { at: now, byUserId: actorUserId };
    const changes = slot.tiebreakerGameId !== null && slot.tiebreakerGameId !== game.id ? [gameChange(slot, game)] : [];
    await this.save([{ sportEventId, sportEventSlotId: slot.sportEventSlotId, tiebreakerGameId: game.id, chosen }], changes.map((change) => ({ sportEventId, ...change })));
    this.deps.logger?.info(
      { action: 'events.slotTiebreaker.chosenByAdmin', userId: actorUserId, data: { sportEventId, seasonSlotId, from: slot.tiebreakerGameId, to: game.id } },
      'A root admin chose a slot\'s tiebreaker game',
    );
    return viewOf({ ...slot, tiebreakerGameId: game.id, chosen }, now);
  }

  /**
   * Writes the slots' new games in one write, with the jobs a change to each event's results
   * carries, and, for `changes`, the jobs that tell the guessers of each event's replaced games.
   */
  private async save(
    writes: ReadonlyArray<SlotTiebreakerWrite & { sportEventId: string }>,
    changes: ReadonlyArray<SlotTiebreakerGameChange & { sportEventId: string }>,
  ): Promise<void> {
    if (writes.length === 0) return;
    const changedEvents = [...new Set(writes.map((write) => write.sportEventId))];
    const replacedEvents = [...new Set(changes.map((change) => change.sportEventId))];
    const followUps = await this.deps.domainEvents.collectAll([
      ...changedEvents.map((sportEventId) => ({ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId })),
      ...replacedEvents.map((sportEventId) => ({
        type: DomainEventType.SLOT_TIEBREAKER_GAMES_CHANGED,
        sportEventId,
        slots: changes.filter((change) => change.sportEventId === sportEventId).map(({ sportEventId: _event, ...change }) => change),
      })),
    ]);
    await this.deps.slots.saveTiebreakerGames(writes.map(({ sportEventId: _event, ...write }) => write), followUps.jobs);
    followUps.queued();
  }
}

/** The slot's game replaced by `game`. */
function gameChange(slot: SlotTiebreakerState, game: SlotTiebreakerGame): SlotTiebreakerGameChange {
  return { seasonSlotId: slot.seasonSlotId, tiebreakerGameId: game.id, gameStartsAt: game.scheduledDate };
}

function viewOf(slot: SlotTiebreakerState, now: Date): SlotTiebreakerView {
  const current = slot.games.find((game) => game.id === slot.tiebreakerGameId) ?? null;
  const editable = !isLocked(slot, now) && (current === null || !hasTiebreakerGameStarted(current, now));
  return {
    seasonSlotId: slot.seasonSlotId,
    tiebreakerGameId: slot.tiebreakerGameId,
    chosen: slot.chosen,
    editable,
    games: slot.games.map((game) => ({ ...game, choosable: editable && canBeSlotTiebreaker(game) && !hasTiebreakerGameStarted(game, now) })),
  };
}

function replacedFinding(slot: SlotTiebreakerState): ProviderSyncFindingRaise {
  return {
    kind: ProviderSyncFindingKind.TIEBREAKER_GAME_REPLACED,
    severity: ProviderSyncFindingSeverity.WARNING,
    sportLeagueId: slot.sportLeagueId,
    sportEventId: slot.sportEventId,
    providerId: null,
    providerValue: null,
    providerValueName: null,
    seasonSlotId: slot.seasonSlotId,
  };
}
