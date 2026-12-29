/**
 * One entry's lineup read alone (`getContestEntryStanding`), as the columns and rows a
 * leaderboard shows a lineup in. The read names each pick's participant and gives its result with
 * it, so nothing is joined here; which family's columns show follows from the block its picks
 * carry, and there are none before a pick is scored.
 */
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import { formatDollars, type LeaderboardKind, type Sport } from '@poolmaster/contract';
import type { ContestEntryStandingDetailDto } from '@/lib/api';
import type { LeaderboardPickRow } from '../contest-leaderboard';
import { compositeColumns, compositePickDetail } from './composite-total';
import { finishColumns, finishPickDetail, finishText, provisionalFootnote } from './finish-position';
import { knockoutColumns, knockoutPickDetail, opponentLabel } from './head-to-head';
import { strokeColumns, strokePickDetail, strokeThru, unplayedFootnote } from './stroke-play';
import type { LeaderboardContext, LeaderboardDetailColumn, LeaderboardFootnote, LeaderboardPickDetail } from './types';

export type EntryLineup = Extract<ContestEntryStandingDetailDto['picks'], { kind: typeof LeaderboardKind.ROSTER }>;
type LineupPick = EntryLineup['picks'][number];

export interface EntryLineupView {
  columns: LeaderboardDetailColumn[];
  footnote: LeaderboardFootnote | null;
  rows: LeaderboardPickRow[];
}

/** What a pick took to make: its tier or its price; null where the contest gives it neither. */
function pickValue({ price, tierNumber }: LineupPick): string | null {
  if (tierNumber !== null) return `${enumLabel('LineupValue', 'TIER')} ${String(tierNumber)}`;
  return price === null ? null : formatDollars(price);
}

/** The columns after the total, and the note under them. */
function columnsOf(lineup: EntryLineup, sport: Sport): Pick<EntryLineupView, 'columns' | 'footnote'> {
  const { picks, roundNumbers, unplayedRoundToParText, upsetBonus } = lineup;
  if (picks.some((pick) => pick.golf !== null)) {
    const hasUnplayed = picks.some((pick) => (pick.golf?.unplayedRoundNumbers ?? []).length > 0);
    return { columns: strokeColumns(roundNumbers), footnote: hasUnplayed && unplayedRoundToParText !== null ? unplayedFootnote(unplayedRoundToParText) : null };
  }
  if (picks.some((pick) => pick.race !== null)) {
    // A runner with no result yet is no place to call provisional.
    const provisional = picks.some((pick) => pick.race !== null && pick.race.resultStatus !== null && !pick.race.isOfficial);
    return { columns: finishColumns(), footnote: provisional ? provisionalFootnote(sport) : null };
  }
  if (picks.some((pick) => pick.composite !== null)) return { columns: compositeColumns(), footnote: null };
  if (picks.some((pick) => pick.knockout !== null)) return { columns: knockoutColumns(upsetBonus), footnote: null };
  return { columns: [], footnote: null };
}

/** One pick's score and cells, by the block it carries. */
function detailOf(entryId: string, lineup: EntryLineup, pick: LineupPick, sport: Sport, context: LeaderboardContext): LeaderboardPickDetail {
  const { composite, eventDisplayPosition, fieldStatus, golf, knockout, pickId, race, standingStatus, totalText: total } = pick;
  if (golf) {
    // The current round is the highest the golfer has a score in.
    const currentRoundNumber = Math.max(...golf.rounds.map((round) => round.roundNumber));
    const thru = strokeThru(standingStatus, golf.rounds.find((round) => round.roundNumber === currentRoundNumber), sport);
    return strokePickDetail(entryId, pickId, { total, thru, rounds: golf.rounds, unplayedRoundNumbers: golf.unplayedRoundNumbers }, lineup);
  }
  if (race) return finishPickDetail(entryId, pickId, total, finishText({ displayPosition: eventDisplayPosition, fieldStatus, race }, sport));
  if (composite) return compositePickDetail(entryId, pickId, total, composite);
  if (knockout) {
    return knockoutPickDetail(entryId, pickId, {
      name: pick.participantName,
      total,
      fieldStatus,
      standingStatus,
      knockout: {
        ...knockout,
        games: knockout.games.map((game) => ({ ...game, opponent: opponentLabel(game.opponent) })),
        nextGame: knockout.nextGame && { ...knockout.nextGame, opponent: opponentLabel(knockout.nextGame.opponent) },
      },
    }, { context, showsBonus: lineup.upsetBonus, sport });
  }
  return { total, detailCells: [] };
}

/** Each column's cell of a row that has none of its own, so a row of any kind fills the grid. */
function fillCells(entryId: string, pickId: string, columns: readonly LeaderboardDetailColumn[], cells: LeaderboardPickDetail['detailCells']): LeaderboardPickDetail['detailCells'] {
  const byKey = new Map(cells.map((cell) => [cell.key, cell]));
  return columns.map((column) => byKey.get(column.key) ?? { key: column.key, testId: `contest-leaderboard-pick-${column.key}-${entryId}-${pickId}`, text: null });
}

/** The lineup's view, its picks in the API's order: counting picks first, then the teams not in the event's field. */
export function buildEntryLineupView(entryId: string, lineup: EntryLineup, sport: Sport, context: LeaderboardContext): EntryLineupView {
  const { columns, footnote } = columnsOf(lineup, sport);
  const picked = lineup.picks.map((pick): LeaderboardPickRow => {
    const detail = detailOf(entryId, lineup, pick, sport, context);
    return {
      pickId: pick.pickId,
      position: pick.eventDisplayPosition,
      participantName: pick.participantName,
      isDropped: pick.isDropped,
      total: detail.total,
      detailCells: fillCells(entryId, pick.pickId, columns, detail.detailCells),
      statLine: [pickValue(pick), detail.statLine].filter(Boolean).join(' · ') || undefined,
    };
  });
  const outside = lineup.picksOutsideField.map((pick): LeaderboardPickRow => ({
    pickId: pick.pickId,
    position: null,
    participantName: pick.participantName,
    isDropped: false,
    total: null,
    detailCells: fillCells(entryId, pick.pickId, columns, []),
    statLine: pick.isAlive ? undefined : displayString('page.contests.h2hOut'),
  }));
  return { columns, footnote, rows: [...picked, ...outside] };
}
