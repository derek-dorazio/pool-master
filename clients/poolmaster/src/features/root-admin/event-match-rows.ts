import { roundLabels } from '@poolmaster/contract/display-strings';
import type { EventBracketTeamDto, ScheduledGameDto, SportEventRoundMatchDto } from '@/lib/api';
import { billedSides, isTied, winningSide } from '@/lib/match-sides';
import { describeEntry, sideEntry } from './bracket-copy';

/** One row of the Event page's Matches grid: the match and its sides read flat. */
export type EventMatchRow = {
  match: SportEventRoundMatchDto;
  id: string;
  roundNumber: number;
  roundName: string;
  matchNumber: number;
  /** "Duke vs UNC" on a neutral site, else "Away @ Home"; a side not decided yet is "TBD". */
  pairingLabel: string;
  scheduledDate: string | null;
  status: SportEventRoundMatchDto['status'];
  /** Who won, or "Tie"; null until the match is decided. */
  result: string | null;
  completedAt: string | null;
  /** Each side, side 1 first: its team and how it came out of the match. */
  sides: EventMatchSideRow[];
  /** Each game in game-number order, with where each side plays it. */
  games: EventMatchGameRow[];
};

export type EventMatchSideRow = {
  sideNumber: number;
  name: string;
  outcome: SportEventRoundMatchDto['sides'][number]['outcome'];
};

export type EventMatchGameRow = Omit<ScheduledGameDto, 'sides'> & {
  sides: Array<{ name: string } & ScheduledGameDto['sides'][number]>;
};

function sideName(match: SportEventRoundMatchDto, sideNumber: number | undefined, teamById: ReadonlyMap<string, EventBracketTeamDto>): string {
  const entry = sideNumber === undefined ? undefined : sideEntry(match, sideNumber, teamById);
  return entry === undefined ? 'TBD' : describeEntry(entry);
}

/** The Matches grid's rows, in match order, each named by its round's slot and its two sides. */
export function eventMatchRows(
  matches: readonly SportEventRoundMatchDto[],
  teams: readonly EventBracketTeamDto[],
): EventMatchRow[] {
  const nameOfRound = roundLabels(matches);
  const teamById = new Map(teams.map((team) => [team.id, team]));
  return matches.map((match) => {
    const { first, second, isNeutralSite } = billedSides(match);
    const away = sideName(match, first?.sideNumber, teamById);
    const home = sideName(match, second?.sideNumber, teamById);
    const winner = winningSide(match);
    return {
      match,
      id: match.id,
      roundNumber: match.roundNumber,
      roundName: nameOfRound(match.roundNumber),
      matchNumber: match.matchNumber,
      pairingLabel: isNeutralSite ? `${home} vs ${away}` : `${away} @ ${home}`,
      scheduledDate: match.scheduledDate,
      status: match.status,
      result: winner === undefined ? (isTied(match) ? 'Tie' : null) : sideName(match, winner.sideNumber, teamById),
      completedAt: match.completedAt,
      sides: [...match.sides]
        .sort((left, right) => left.sideNumber - right.sideNumber)
        .map((side) => ({ sideNumber: side.sideNumber, name: sideName(match, side.sideNumber, teamById), outcome: side.outcome })),
      games: [...match.games]
        .sort((left, right) => left.gameNumber - right.gameNumber)
        .map((game) => ({
          ...game,
          sides: [...game.sides]
            .sort((left, right) => left.sideNumber - right.sideNumber)
            .map(({ sideNumber, homeAway }) => ({ sideNumber, name: sideName(match, sideNumber, teamById), homeAway })),
        })),
    };
  });
}
