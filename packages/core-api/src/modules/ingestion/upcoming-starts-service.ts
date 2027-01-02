/**
 * Upcoming starts (#3065, epic #3063): every synced slot and Game starting in the watch window, or
 * holding an open start finding, with where each stands against its posted start and what a root
 * admin can do about it. The rules are the domain's (`start-watch.ts`); this only applies them.
 */
import type { Clock } from '../../core/clock';
import type { UpcomingStartsReader } from './upcoming-starts-reader';
import type { AdminOverrideRepository, UpcomingStartFindingView, UpcomingStartGameView, UpcomingStartSlotView } from '@poolmaster/shared/db';
import {
  adminLockAdjustRefusal,
  AdminOverrideFact,
  AdminOverrideSubject,
  gameStartWatchActionsOf,
  slotStartWatchActionsOf,
  StartWatchHorizon,
  needsLookNow,
  startWatchStateCountsOf,
  startWatchStateOf,
  startWatchWindowOf,
  MatchStatus,
  SeasonSlotStatus,
  type SportEventStatus,
  type StartWatchAction,
  type StartWatchState,
  type StartWatchStateCount,
  MINUTE_MS,
} from '@poolmaster/shared/domain';


/** Where a row stands at the read's moment. */
interface StartWatchRow {
  watchState: StartWatchState;
  /** Whole minutes from the read's moment to its posted start, negative once passed; null with no posted start. */
  minutesToStart: number | null;
  actions: StartWatchAction[];
}

export type UpcomingStartGame = UpcomingStartGameView & StartWatchRow & {
  /** Whether its kickoff is a root admin's: a standing `AdminOverride` on the Game's kickoff (#3066, #3281). */
  kickoffOverrideId: string | null;
};

export interface UpcomingStartSlot extends Omit<UpcomingStartSlotView, 'games'>, StartWatchRow {
  games: UpcomingStartGame[];
}

export interface UpcomingStarts {
  /** The moment the read judged every row at. */
  asOf: Date;
  /** How far ahead it read posted starts (#3308). */
  horizon: StartWatchHorizon;
  /** The posted starts it lists, besides the rows holding an open start finding. */
  window: { from: Date; to: Date };
  /** How many slots and Games alike are in each state the screen counts, in its order (#4402). */
  stateCounts: StartWatchStateCount[];
  /** Those needing a look now first (`needsLookNow`), each part by posted start. */
  slots: UpcomingStartSlot[];
}

export interface UpcomingStartsServiceOptions {
  reader: Pick<UpcomingStartsReader, 'findUpcomingStarts'>;
  /** Which Games' kickoffs are a root admin's (#3281): the standing overrides, one read for every listed Game. */
  overrides: Pick<AdminOverrideRepository, 'standingOverridesForGames'>;
  now: Clock;
}

export class UpcomingStartsService {
  private readonly now: Clock;

  constructor(private readonly options: UpcomingStartsServiceOptions) {
    this.now = options.now;
  }

  /** Every row on the watch at one moment, reading posted starts as far ahead as `horizon` (#3308). */
  async list(horizon: StartWatchHorizon = StartWatchHorizon.NEXT_2_DAYS): Promise<UpcomingStarts> {
    const asOf = this.now();
    const window = startWatchWindowOf(asOf, horizon);
    const views = await this.options.reader.findUpcomingStarts(window);
    const standing = await this.options.overrides.standingOverridesForGames(views.flatMap((view) => view.games.map((game) => game.id)), [AdminOverrideFact.GAME_KICKOFF]);
    const entered = new Map(standing.flatMap(({ where, id }) => (where.subject === AdminOverrideSubject.GAME ? [[where.gameId, id] as const] : [])));
    const slots = views.map((view) => slotRowOf(view, asOf, entered));
    // The sort is stable, so each part keeps the reader's order: earliest posted start first.
    return { asOf, horizon, window, stateCounts: startWatchStateCountsOf(slots), slots: slots.sort((left, right) => Number(needsLookNow(right)) - Number(needsLookNow(left))) };
  }
}

function slotRowOf(view: UpcomingStartSlotView, asOf: Date, entered: ReadonlyMap<string, string>): UpcomingStartSlot {
  const eventStatus = view.event?.status ?? null;
  // A day-only slot start is a missing time (#3097): START_MISSING, as a day-only Game kickoff is.
  const watchState = startWatchStateOf({ start: view.startsAt, startPrecision: view.startsAtPrecision, status: view.status, eventStatus }, asOf);
  return {
    ...view,
    watchState,
    minutesToStart: minutesTo(view.startsAt, asOf),
    actions: slotStartWatchActionsOf({
      state: watchState,
      eventStatus,
      placedByWindow: view.placedByWindow,
      placedByConfirmedGames: view.placedByConfirmedGames,
      openFindingKinds: kindsOf(view.openFindings),
      lockAdjustable: adminLockAdjustRefusal({ takesLock: view.status !== SeasonSlotStatus.CANCELLED, lock: view.lock }, asOf) === null,
    }),
    games: view.games.map((game) => gameRowOf(game, eventStatus, asOf, entered.get(game.id) ?? null)),
  };
}

function gameRowOf(game: UpcomingStartGameView, eventStatus: SportEventStatus | null, asOf: Date, kickoffOverrideId: string | null): UpcomingStartGame {
  const watchState = startWatchStateOf({ start: game.kickoff, startPrecision: game.kickoffPrecision, status: game.status, eventStatus }, asOf);
  return { ...game, kickoffOverrideId, watchState, minutesToStart: minutesTo(game.kickoff, asOf), actions: gameStartWatchActionsOf({
      state: watchState,
      kickoffEntered: kickoffOverrideId !== null,
      // The read lists no Game moved to another, so only a cancelled one takes no lock.
      lockAdjustable: adminLockAdjustRefusal({ takesLock: game.status !== MatchStatus.CANCELLED, lock: game.lock }, asOf) === null,
    }) };
}

function minutesTo(start: Date | null, asOf: Date): number | null {
  return start === null ? null : Math.trunc((start.getTime() - asOf.getTime()) / MINUTE_MS);
}

function kindsOf(findings: readonly UpcomingStartFindingView[]) {
  return findings.map((finding) => finding.kind);
}
