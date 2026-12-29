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
 *   it and when are kept on the slot and logged; the rule leaves an admin's choice alone, also one
 *   made after a run read the slot: the rule's write lands only while the slot holds what it read
 *   (#3401), and only a write that lands is logged, raised, counted or followed up.
 * - **A cancelled or moved game** is replaced by the rule's choice whoever chose it, started or
 *   not, and raises a TIEBREAKER_GAME_REPLACED finding. Guesses are kept on the entries, so they
 *   carry over to the new game, and reopen until it starts.
 * - **Any replacement** of one game by another, by the rule or an admin, tells the entries that
 *   guessed it (SLOT_TIEBREAKER_GAMES_CHANGED, #2016).
 *
 * Each write tells the event's results changed, so its contests' boards, computed on read, show it (#3089).
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { ScopeLocks, SlotTiebreakerChoiceGame, SlotTiebreakerRepository, SlotTiebreakerRuleRow, SlotTiebreakerRuleWrite, SlotTiebreakerWrite } from '@poolmaster/shared/db';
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
  AdminOverrideLockScope,
} from '@poolmaster/shared/domain';
import { DomainEventType, type DomainEvents, type SlotTiebreakerGameChange } from '../domain-events';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { SlotTiebreakerChoice, SlotTiebreakerReader, SlotTiebreakerRuleSlot } from './slot-tiebreaker-reader';
import { SportEventError } from './errors';
import type { EventResults } from './event-derivations';
import { requireYearOpen, type ChampionshipYearFrozenRead } from '../championship/year-open';

export interface SlotTiebreakerServiceDeps {
  /** Whether the row's championship year takes no change any more (#4017): each root admin write here is refused then (`requireYearOpen`). */
  years: ChampionshipYearFrozenRead;
  /** The slots with their Games as the rule weighs them, and the one write of a slot's tiebreaker game. */
  games: Pick<SlotTiebreakerRepository, 'findBySportEvents' | 'findRuleSlot' | 'saveTiebreakerGames'>;
  /** What else a slot's game is decided on, joined over its owners: its lock and its poll. */
  slots: Pick<SlotTiebreakerReader, 'withLocks' | 'withPolls' | 'findChoice' | 'findChoices'>;
  /** The events' row locks, taken before the slots are read (#3555). */
  scopeLocks: Pick<ScopeLocks, 'lockEach' | 'lock'>;
  findings: Pick<ProviderSyncFindingService, 'raise'>;
  domainEvents: Pick<DomainEvents, 'collectAll'>;
  /**
   * The results step (#3113): a slot's new tiebreaker game is a result its boards read, so each
   * written event gets a new results version. Held directly, as this service is a step of the
   * event derivations themselves.
   */
  eventResults: Pick<EventResults, 'record'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** One of a slot's Games as the slot dialog offers it. */
export interface SlotTiebreakerOption extends SlotTiebreakerChoiceGame {
  /** Whether a root admin can choose it now: the rule could, and it has not started. */
  choosable: boolean;
}

/** One slot's tiebreaker game as the slot dialog reads it. */
export interface SlotTiebreakerView {
  seasonSlotId: string;
  tiebreakerGameId: string | null;
  /** Set while a root admin's choice stands. */
  chosen: SlotTiebreakerChoice['chosen'];
  /** Whether it can be changed: the slot's lock has not passed, and no game is chosen yet or the chosen one has not started. */
  editable: boolean;
  games: SlotTiebreakerOption[];
}

/** What one run of the rule over an event's slots did. */
export interface SlotTiebreakerRefresh {
  changedCount: number;
  replacedCount: number;
  /** The events whose slots' tiebreaker games changed: new versions of their results (#3113). */
  changedEventIds: string[];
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

  /** Each slot of the event with its tiebreaker game and the Games it could be; none can be chosen once the event's championship year is closing or settled (#4017). */
  async listSlotTiebreakers(sportEventId: string): Promise<SlotTiebreakerView[]> {
    const now = this.now();
    const [slots, yearClosed] = await Promise.all([this.deps.slots.findChoices(sportEventId), this.deps.years.isFrozen({ sportEventId })]);
    return slots.map((slot) => viewOf(slot, now, yearClosed));
  }

  /**
   * Runs the rule for each slot of the events and writes what changed, in one read and one write
   * however many events (#3117): the derivation's step, and the job's handler. A slot whose lock has
   * passed (#3078), whose game has started, or whose game a root admin chose, keeps it, unless it
   * was cancelled or moved out of the slot. A single event is a set of one.
   */
  async refresh(sportEventIds: readonly string[], { recordsResults = true }: { recordsResults?: boolean } = {}): Promise<SlotTiebreakerRefresh> {
    // The events' rows first (#3555): a bracket load takes its event's before it reads and replaces
    // the Games, so a slot is never pointed at a Game the load is removing, nor the two deadlocked.
    await this.deps.scopeLocks.lockEach(AdminOverrideLockScope.SPORT_EVENT, sportEventIds);
    return this.refreshHeld(sportEventIds, { recordsResults });
  }

  /**
   * `refresh` for a caller that already holds the events' row locks in its unit of work: the event
   * derivation, which takes them once for every step that needs them (#3080), and records the
   * changed events' results itself (`recordsResults` false, #3113).
   * Don't use for: a change to one slot's own Games (`refreshHeldSlot`).
   */
  async refreshHeld(sportEventIds: readonly string[], { recordsResults = true }: { recordsResults?: boolean } = {}): Promise<SlotTiebreakerRefresh> {
    return this.applyRule(await this.deps.games.findBySportEvents(sportEventIds), recordsResults);
  }

  /**
   * Runs the rule for one slot of an event, once that slot's own Games moved: a test slot a root
   * admin started by hand (`EventDerivations.afterAdminSlotSet`). The rule weighs only the slot's
   * own Games, poll and lock, so the event's other slots are neither read nor written. The caller
   * holds the event's row lock and records the event's results itself (#3113).
   * Don't use for: a write that reaches several slots of the event (`refreshHeld`).
   */
  async refreshHeldSlot(sportEventId: string, seasonSlotId: string): Promise<SlotTiebreakerRefresh> {
    const slot = await this.deps.games.findRuleSlot(sportEventId, seasonSlotId);
    return this.applyRule(slot === null ? [] : [slot], false);
  }

  /** The rule over the slots as read: writes the games that change, logs them and raises the findings of those replaced. */
  private async applyRule(rows: readonly SlotTiebreakerRuleRow[], recordsResults: boolean): Promise<SlotTiebreakerRefresh> {
    const now = this.now();
    const writes: RuleWrite[] = [];
    const lostIds = new Set(rows.filter(hasLostGame).map((row) => row.sportEventSlotId));
    // Asked for in turn, each only of the slots still open to the rule: what a slot's own game
    // settles first, then its lock, and a polled week's poll last.
    const open = rows.filter((row) => lostIds.has(row.sportEventSlotId) || !keepsItsGame(row, now));
    const unlocked = (await this.deps.slots.withLocks(open)).filter((slot) => lostIds.has(slot.sportEventSlotId) || currentGame(slot) === null || !isLocked(slot, now));
    for (const slot of await this.deps.slots.withPolls(unlocked)) {
      const lost = lostIds.has(slot.sportEventSlotId);
      // A polled week chooses among its ranked games, once its poll is in (#2165).
      const next = chooseSlotTiebreakerGame(slotTiebreakerCandidates(slot.pollStatus, slot.games, now));
      if (!lost && (next?.id ?? null) === slot.tiebreakerGameId) continue;
      writes.push({
        sportEventId: slot.sportEventId,
        sportEventSlotId: slot.sportEventSlotId,
        seasonSlotId: slot.seasonSlotId,
        tiebreakerGameId: next?.id ?? null,
        chosen: null,
        // Written only while the slot still holds what was read here (#3401).
        read: { tiebreakerGameId: slot.tiebreakerGameId, chosenAt: slot.chosen?.at ?? null },
        change: slot.tiebreakerGameId !== null && next !== null ? gameChange(slot, next) : null,
        replaced: lost ? slot : null,
      });
    }
    const written = await this.save(writes, recordsResults);
    for (const write of written) {
      this.deps.logger?.info(
        { action: 'events.slotTiebreaker.chosenByRule', data: { sportEventId: write.sportEventId, seasonSlotId: write.seasonSlotId, from: write.read.tiebreakerGameId, to: write.tiebreakerGameId, replaced: write.replaced !== null } },
        'Chose a slot\'s tiebreaker game by the rule',
      );
    }
    const replaced = written.flatMap((write) => (write.replaced === null ? [] : [write.replaced]));
    await this.deps.findings.raise(replaced.map((slot) => replacedFinding(slot)));
    return { changedCount: written.length, replacedCount: replaced.length, changedEventIds: [...new Set(written.map((write) => write.sportEventId))] };
  }

  /**
   * A root admin chooses the slot's tiebreaker game. 404 SEASON_SLOT_NOT_FOUND for a slot the
   * event does not cover; 422 TIEBREAKER_GAME_NOT_IN_SLOT for a Game played elsewhere, and
   * TIEBREAKER_GAME_NOT_ELIGIBLE for one cancelled, moved or with no start; 409
   * SEASON_SLOT_LOCK_PASSED once the slot's lock has passed (#3078), and TIEBREAKER_GAME_STARTED
   * once the slot's game, or the one asked for, has started. Choosing the
   * game already chosen still records the choice. 409 CHAMPIONSHIP_YEAR_CLOSED once its championship year is closing or settled (#4017).
   */
  async chooseTiebreakerGame(sportEventId: string, seasonSlotId: string, gameId: string, actorUserId: string): Promise<SlotTiebreakerView> {
    // The event's row first, as `refresh` takes it (#3555).
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    await requireYearOpen(this.deps.years, { sportEventId });
    const now = this.now();
    const slot = await this.deps.slots.findChoice(sportEventId, seasonSlotId);
    if (slot === null) {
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
    const change = slot.tiebreakerGameId !== null && slot.tiebreakerGameId !== game.id ? gameChange(slot, game) : null;
    await this.save([{ sportEventId, sportEventSlotId: slot.sportEventSlotId, tiebreakerGameId: game.id, chosen, change }]);
    this.deps.logger?.info(
      { action: 'events.slotTiebreaker.chosenByAdmin', userId: actorUserId, data: { sportEventId, seasonSlotId, from: slot.tiebreakerGameId, to: game.id } },
      'A root admin chose a slot\'s tiebreaker game',
    );
    return viewOf({ ...slot, tiebreakerGameId: game.id, chosen }, now, false);
  }

  /**
   * Writes the slots' new games in one write, a rule's only where its slot still holds what the
   * rule read, with the jobs a change to each written event's results carries, and, for each
   * written `change`, the jobs that tell the guessers of the event's replaced games. Answers the
   * writes made.
   */
  private async save<W extends SlotTiebreakerWrite & Followed>(writes: readonly W[], recordsResults = true): Promise<W[]> {
    if (writes.length === 0) return [];
    let queued = (): void => undefined;
    const written = await this.deps.games.saveTiebreakerGames(writes, async (made) => {
      const changes = made.flatMap((write) => (write.change === null ? [] : [{ sportEventId: write.sportEventId, ...write.change }]));
      const replacedEvents = [...new Set(changes.map((change) => change.sportEventId))];
      const followUps = await this.deps.domainEvents.collectAll([
        ...replacedEvents.map((sportEventId) => ({
          type: DomainEventType.SLOT_TIEBREAKER_GAMES_CHANGED,
          sportEventId,
          slots: changes.filter((change) => change.sportEventId === sportEventId).map(({ sportEventId: _event, ...change }) => change),
        })),
      ]);
      queued = () => followUps.queued();
      return followUps.jobs;
    });
    queued();
    const changedEvents = [...new Set(written.map((write) => write.sportEventId))];
    // Inside the event derivations their results step records them, with the write's own, once (#3113).
    if (recordsResults) await this.deps.eventResults.record(changedEvents, changedEvents.map((sportEventId) => ({ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId })));
    return written;
  }
}

/** The slot's tiebreaker game among its Games; null when it names none of them. */
function currentGame<Game extends { id: string }>(slot: { tiebreakerGameId: string | null; games: readonly Game[] }): Game | null {
  return slot.games.find((game) => game.id === slot.tiebreakerGameId) ?? null;
}

/** Whether the slot's tiebreaker game was cancelled or moved out of it: the rule replaces it whoever chose it, locked or not. */
function hasLostGame(slot: SlotTiebreakerRuleRow): boolean {
  const current = currentGame(slot);
  return current !== null && (current.moved || current.status === MatchStatus.CANCELLED);
}

/** Whether the slot keeps its game by what it holds itself: a game that has started, or a root admin's choice. */
function keepsItsGame(slot: SlotTiebreakerRuleRow, now: Date): boolean {
  const current = currentGame(slot);
  return current !== null && (hasTiebreakerGameStarted(current, now) || slot.chosen !== null);
}

/** What a slot's write carries for its follow-ups: its event, and the game it replaces for the entries that guessed it, if any. */
interface Followed {
  sportEventId: string;
  change: SlotTiebreakerGameChange | null;
}

/** A write of the rule's choice, with what the run logs and raises for it once written. */
type RuleWrite = SlotTiebreakerRuleWrite & Followed & {
  seasonSlotId: string;
  /** The slot as read, when its game was cancelled or moved: a TIEBREAKER_GAME_REPLACED finding once written. */
  replaced: SlotTiebreakerRuleSlot | null;
};

/** The slot's game replaced by `game`. */
function gameChange(slot: SlotTiebreakerChoice, game: SlotTiebreakerChoiceGame): SlotTiebreakerGameChange {
  return { seasonSlotId: slot.seasonSlotId, tiebreakerGameId: game.id };
}

function viewOf(slot: SlotTiebreakerChoice, now: Date, yearClosed: boolean): SlotTiebreakerView {
  const current = slot.games.find((game) => game.id === slot.tiebreakerGameId) ?? null;
  const editable = !yearClosed && !isLocked(slot, now) && (current === null || !hasTiebreakerGameStarted(current, now));
  return {
    seasonSlotId: slot.seasonSlotId,
    tiebreakerGameId: slot.tiebreakerGameId,
    chosen: slot.chosen,
    editable,
    games: slot.games.map((game) => ({ ...game, choosable: editable && canBeSlotTiebreaker(game) && !hasTiebreakerGameStarted(game, now) })),
  };
}

function replacedFinding(slot: SlotTiebreakerRuleSlot): ProviderSyncFindingRaise {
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
