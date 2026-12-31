/**
 * One entry's lineup read alone (`getContestEntryStanding`), as the columns and rows a
 * leaderboard shows a lineup in. The read names each pick's participant and gives its result with
 * it, so nothing is joined here; which family's columns show follows from the block its picks
 * carry, and there are none before a pick is scored.
 */
import { enumLabel } from '@poolmaster/contract/display-strings';
import { formatDollars, type LeaderboardKind, type Sport } from '@poolmaster/contract';
import type { ContestEntryStandingDetailDto } from '@/lib/api';
import { compositeColumns, compositePickDetail } from './composite-total';
import { finishColumns, finishPickDetail, finishText, provisionalFootnote } from './finish-position';
import { knockoutColumns, knockoutPickDetail, opponentLabel, outsideFieldCells } from './head-to-head';
import { strokeColumns, strokePickDetail, strokeThru, unplayedFootnote } from './stroke-play';
import type { LeaderboardContext, LeaderboardDetailColumn, LeaderboardFootnote, LeaderboardPickDetail, LeaderboardPickRow } from './types';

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

type LineupColumns = Pick<EntryLineupView, 'columns' | 'footnote'>;

/** The scored blocks a pick can carry, one for each scoring family and one for a composite total: the pick's nullable objects. */
type ScoreBlockName = { [Key in keyof LineupPick]-?: null extends LineupPick[Key] ? (NonNullable<LineupPick[Key]> extends object ? Key : never) : never }[keyof LineupPick];

/** The lineup a pick is shown in. */
interface ShownLineup { context: LeaderboardContext; entryId: string; lineup: EntryLineup; sport: Sport }

interface ScoreBlockView {
  /** The columns after the total and the note under them; null when no pick of the lineup carries the block. */
  columnsOf: (lineup: EntryLineup, sport: Sport) => LineupColumns | null;
  /** One pick's score and cells; null when it does not carry the block. */
  detailOf: (pick: LineupPick, shown: ShownLineup) => LeaderboardPickDetail | null;
}

/** How each scored block reads. Every block the API can send has its entry here, or this does not compile. */
const SCORE_BLOCKS: Record<ScoreBlockName, ScoreBlockView> = {
  golf: {
    columnsOf: ({ picks, roundNumbers, unplayedRoundToParText }) => {
      const scored = picks.flatMap(({ golf }) => golf ?? []);
      if (scored.length === 0) return null;
      const hasUnplayed = scored.some((golf) => golf.unplayedRoundNumbers.length > 0);
      return { columns: strokeColumns(roundNumbers), footnote: hasUnplayed && unplayedRoundToParText !== null ? unplayedFootnote(unplayedRoundToParText) : null };
    },
    detailOf: ({ golf, pickId, standingStatus, totalText: total }, { entryId, lineup, sport }) => {
      if (!golf) return null;
      const thru = strokeThru(standingStatus, golf.rounds.find((round) => round.roundNumber === golf.currentRoundNumber), sport);
      return strokePickDetail(entryId, pickId, { total, thru, rounds: golf.rounds, unplayedRoundNumbers: golf.unplayedRoundNumbers }, lineup);
    },
  },
  race: {
    columnsOf: ({ picks }, sport) => {
      const raced = picks.flatMap(({ race }) => race ?? []);
      if (raced.length === 0) return null;
      // A runner with no result yet is no place to call provisional.
      const provisional = raced.some((race) => race.resultStatus !== null && !race.isOfficial);
      return { columns: finishColumns(), footnote: provisional ? provisionalFootnote(sport) : null };
    },
    detailOf: ({ eventDisplayPosition, fieldStatus, pickId, race, totalText }, { entryId, sport }) => (
      race && finishPickDetail(entryId, pickId, totalText, finishText({ displayPosition: eventDisplayPosition, fieldStatus, race }, sport))
    ),
  },
  composite: {
    columnsOf: ({ picks }) => (picks.some(({ composite }) => composite !== null) ? { columns: compositeColumns(), footnote: null } : null),
    detailOf: ({ composite, pickId, totalText }, { entryId }) => composite && compositePickDetail(entryId, pickId, totalText, composite),
  },
  knockout: {
    // A Season team outside the event's field has a standing too, so a lineup of only those has the columns.
    columnsOf: ({ picks, picksOutsideField, upsetBonus }) => (picksOutsideField.length > 0 || picks.some(({ knockout }) => knockout !== null) ? { columns: knockoutColumns(upsetBonus), footnote: null } : null),
    detailOf: ({ knockout, participantName, pickId, totalText }, { context, entryId, lineup, sport }) => knockout && knockoutPickDetail(entryId, pickId, {
      name: participantName,
      total: totalText,
      knockout: {
        ...knockout,
        games: knockout.games.map((game) => ({ ...game, opponent: opponentLabel(game.opponent) })),
        nextGame: knockout.nextGame && { ...knockout.nextGame, opponent: opponentLabel(knockout.nextGame.opponent) },
      },
    }, { context, showsBonus: lineup.upsetBonus, sport }),
  },
};

/** What the first scored block that answers gives; null when none does, before anything is scored. */
function fromScoreBlock<Answer>(ask: (block: ScoreBlockView) => Answer | null): Answer | null {
  for (const block of Object.values(SCORE_BLOCKS)) {
    const answer = ask(block);
    if (answer !== null) return answer;
  }
  return null;
}

/** Each column's cell of a row that has none of its own, so a row of any kind fills the grid. */
function fillCells(entryId: string, pickId: string, columns: readonly LeaderboardDetailColumn[], cells: LeaderboardPickDetail['detailCells']): LeaderboardPickDetail['detailCells'] {
  const byKey = new Map(cells.map((cell) => [cell.key, cell]));
  return columns.map((column) => byKey.get(column.key) ?? { key: column.key, testId: `contest-leaderboard-pick-${column.key}-${entryId}-${pickId}`, text: null });
}

/** The lineup's view, its picks in the API's order: counting picks first, then the teams not in the event's field. */
export function buildEntryLineupView(entryId: string, lineup: EntryLineup, sport: Sport, context: LeaderboardContext): EntryLineupView {
  const { columns, footnote } = fromScoreBlock((block) => block.columnsOf(lineup, sport)) ?? { columns: [], footnote: null };
  const picked = lineup.picks.map((pick): LeaderboardPickRow => {
    const detail = fromScoreBlock((block) => block.detailOf(pick, { context, entryId, lineup, sport })) ?? { total: pick.totalText, detailCells: [] };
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
    detailCells: fillCells(entryId, pick.pickId, columns, outsideFieldCells(entryId, pick.pickId, pick.standing, sport)),
  }));
  return { columns, footnote, rows: [...picked, ...outside] };
}
