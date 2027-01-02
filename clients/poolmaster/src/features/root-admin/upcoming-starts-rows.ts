import { eventNameLabel, slotLabel } from '@poolmaster/contract/display-strings';
import { StartWatchState } from '@poolmaster/contract';
import type { DataGridRowTone } from '@/features/shared/ui';
import type { UpcomingStartsResponse } from '@/lib/api';

export type UpcomingStartSlot = UpcomingStartsResponse['slots'][number];
export type UpcomingStartGame = UpcomingStartSlot['games'][number];

/**
 * One line of Upcoming starts: a slot, or one of its Games drawn under it. The watch facts
 * (state, minutes to start, actions, findings) are the API's for that line.
 */
export type UpcomingStartRow = {
  id: string;
  slot: UpcomingStartSlot;
  /** The Game this line is; null on the slot's own line. */
  game: UpcomingStartGame | null;
  watchState: StartWatchState;
  minutesToStart: number | null;
  actions: UpcomingStartSlot['actions'];
  openFindings: UpcomingStartSlot['openFindings'];
};

/** Each state's highlight on its line (the epic's screen): red for the alarms, which are also pinned to the top, amber within the hour, green live, blue postponed, grey once over. */
export const START_WATCH_ROW_TONES: Record<StartWatchState, DataGridRowTone | undefined> = {
  [StartWatchState.START_MISSING]: 'danger',
  [StartWatchState.NOT_LIVE_AFTER_START]: 'danger',
  [StartWatchState.NOT_RELEASED]: 'warning',
  [StartWatchState.STARTS_WITHIN_HOUR]: 'warning',
  [StartWatchState.UPCOMING]: undefined,
  [StartWatchState.LIVE]: 'active',
  [StartWatchState.POSTPONED]: 'info',
  [StartWatchState.CANCELLED]: 'muted',
  [StartWatchState.FINAL]: 'muted',
};

function slotRow(slot: UpcomingStartSlot): UpcomingStartRow {
  return {
    id: slot.seasonSlotId,
    slot,
    game: null,
    watchState: slot.watchState,
    minutesToStart: slot.minutesToStart,
    actions: slot.actions,
    openFindings: slot.openFindings,
  };
}

function gameRow(slot: UpcomingStartSlot, game: UpcomingStartGame): UpcomingStartRow {
  return {
    id: game.id,
    slot,
    game,
    watchState: game.watchState,
    minutesToStart: game.minutesToStart,
    actions: game.actions,
    openFindings: game.openFindings,
  };
}

/** The grid's lines: each slot, then its Games under it, in the API's order, which puts the slots that need a look now first. */
export function upcomingStartRowsOf(slots: readonly UpcomingStartSlot[]): UpcomingStartRow[] {
  return slots.flatMap((slot) => [slotRow(slot), ...slot.games.map((game) => gameRow(slot, game))]);
}

/** The line's name: the event and slot on a slot's line ("NBA 2026-27 · Dec 10 slate"), the sides on a Game's ("Celtics v Knicks · Game 2"). */
export function upcomingStartName(row: UpcomingStartRow): string {
  if (row.game === null) {
    const slot = slotLabel(row.slot);
    return row.slot.event === null ? slot : `${eventNameLabel(row.slot.event)} · ${slot}`;
  }
  const sides = row.game.sides.map((side) => side.participantName ?? 'To be decided').join(' v ');
  return row.game.gameNumber > 1 ? `${sides} · Game ${String(row.game.gameNumber)}` : sides;
}

/** The posted start of the line: the slot's start, or the Game's kickoff. */
export function upcomingStartAt(row: UpcomingStartRow): string | null {
  return row.game === null ? row.slot.startsAt : row.game.kickoff;
}

/** Minutes as the Starts column words them: "in 39 min", "started 52 min ago", "in 25 h", "in 2 d"; a dash with no start. */
export function startsInText(minutes: number | null): string {
  if (minutes === null) return '—';
  const size = Math.abs(minutes);
  const amount = size < 60 ? `${String(size)} min` : size < 48 * 60 ? `${String(Math.round(size / 60))} h` : `${String(Math.round(size / (24 * 60)))} d`;
  return minutes >= 0 ? `in ${amount}` : `started ${amount} ago`;
}
