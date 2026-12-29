/**
 * How a bracket contest's games are laid out on screen (#721): by round, first round first (a
 * second-chance bracket's first round is a later one, still named for where it falls), and
 * within a round by region in the order the bracket lists them. The later rounds, where the
 * regions meet (a Final Four, a Super Bowl), carry no region, so they read as one group after the
 * regional rounds. Everything here is derived from the entry's games as the API sends them; nothing is stored.
 */
import { PickOutcome } from '@poolmaster/contract';
import { enumLabel, roundLabels, displayString } from '@poolmaster/contract/display-strings';
import type { StatusBadgeProps } from '@/features/shared/ui';
import type { PickEmGame } from './pick-em-week';

/** A team as a bracket line shows it. */
type BracketGameTeam = Pick<NonNullable<PickEmGame['sides'][number]['team']>, 'sportEventParticipantId' | 'name' | 'seedNumber'>;

/**
 * A bracket game as it is drawn: an entry's from the pick sheet's read, or one opened from the
 * leaderboard (`getContestEntryStanding`), which has no lock since nothing is picked there.
 */
export type BracketGame = Pick<PickEmGame, 'sportEventRoundMatchId' | 'roundNumber' | 'matchNumber' | 'slot' | 'isFinal' | 'seedGroupId' | 'seedGroupName' | 'status'> & {
  pick: Pick<NonNullable<PickEmGame['pick']>, 'sportEventParticipantId' | 'fedSeasonSeatId' | 'outcome' | 'points'> | null;
  sides: Array<{
    team: BracketGameTeam | null;
    predictedTeam: BracketGameTeam | null;
    predictedFedSeat: { seasonSeatId: string; seedNumber: number | null; candidates: Array<{ name: string }> } | null;
  }>;
  /** Whether the pick sheet still takes a pick of the game; absent where nothing is picked. */
  locked?: boolean;
};
type BracketSide = BracketGame['sides'][number];
type BracketPick = NonNullable<BracketGame['pick']>;

/**
 * What an entry's picks put on a line: a team, or a seat a play-in feeds (10h.2f.2), which a pick
 * of the line names, before and after the play-in. A seat reads as its play-in teams ("Howard /
 * Wagner") until one has come through it, then as that team.
 */
export interface BracketTeam {
  /** The line's holder across the rounds: its seat where a play-in feeds it, else its team's field row. */
  holderId: string;
  /** The team the holder means now: its own, or the one that came through its seat; null while the play-in is unplayed. */
  sportEventParticipantId: string | null;
  /** The pick a tap of the line saves. */
  write: { sportEventParticipantId: string } | { fedSeasonSeatId: string };
  name: string;
  seedNumber: number | null;
}

/** A side's line as the entry's picks fill it: its fed seat, else its predicted team; null while neither is decided. */
export function bracketTeamOf(side: Pick<BracketSide, 'predictedTeam' | 'predictedFedSeat'>): BracketTeam | null {
  const { predictedTeam, predictedFedSeat } = side;
  if (predictedFedSeat) {
    return {
      holderId: predictedFedSeat.seasonSeatId,
      sportEventParticipantId: predictedTeam?.sportEventParticipantId ?? null,
      write: { fedSeasonSeatId: predictedFedSeat.seasonSeatId },
      name: predictedTeam?.name ?? predictedFedSeat.candidates.map((candidate) => candidate.name).join(' / '),
      seedNumber: predictedTeam?.seedNumber ?? predictedFedSeat.seedNumber,
    };
  }
  return predictedTeam
    ? { holderId: predictedTeam.sportEventParticipantId, sportEventParticipantId: predictedTeam.sportEventParticipantId, write: { sportEventParticipantId: predictedTeam.sportEventParticipantId }, name: predictedTeam.name, seedNumber: predictedTeam.seedNumber }
    : null;
}

/** The holder a pick names: its fed seat, else its team. */
export function pickedHolderId(pick: Pick<BracketPick, 'sportEventParticipantId' | 'fedSeasonSeatId'> | null | undefined): string | null {
  return pick?.fedSeasonSeatId ?? pick?.sportEventParticipantId ?? null;
}

/**
 * A round's games in one region: its seed group as the API gives it (the id, and the name "East"),
 * both null for the games where the regions meet.
 */
export type BracketRegionGroup = Pick<BracketGame, 'seedGroupId' | 'seedGroupName'> & { games: BracketGame[] };

export interface BracketRound {
  roundNumber: number;
  /** The round's name, its slot's: "Sweet 16", "Super Bowl". */
  label: string;
  regions: BracketRegionGroup[];
}

/** Whether a game is the bracket's final, as the API says (#2006). */
export function isFinalGame(game: Pick<BracketGame, 'isFinal'>): boolean {
  return game.isFinal;
}

/** The bracket's games by round and region, in the order the bracket lists them, each round named by its slot. */
export function buildBracketRounds(games: readonly BracketGame[]): BracketRound[] {
  // The API sends a bracket's games in bracket order, round then match (#3140).
  const nameOfRound = roundLabels(games);
  const rounds = new Map<number, BracketRound>();
  for (const game of games) {
    let round = rounds.get(game.roundNumber);
    if (!round) {
      round = { roundNumber: game.roundNumber, label: nameOfRound(game.roundNumber), regions: [] };
      rounds.set(game.roundNumber, round);
    }
    let region = round.regions.find((candidate) => candidate.seedGroupId === game.seedGroupId);
    if (!region) {
      region = { seedGroupId: game.seedGroupId, seedGroupName: game.seedGroupName, games: [] };
      round.regions.push(region);
    }
    region.games.push(game);
  }
  return [...rounds.values()];
}

/**
 * What a side shows before the entry's earlier picks fill it: whose winner it waits for. The
 * first round's teams are the bracket's own, so only a later round waits.
 */
export function describeOpenSide(round: Pick<BracketRound, 'roundNumber'>, rounds: readonly BracketRound[]): string {
  const previous = rounds.find((candidate) => candidate.roundNumber === round.roundNumber - 1);
  return previous ? displayString('page.contests.layoutWinnerOf', { round: previous.label }) : displayString('page.contests.layoutToBeDecided');
}

const OUTCOME_TONES: Record<PickOutcome, NonNullable<StatusBadgeProps['tone']>> = {
  CORRECT: 'success',
  BUSTED: 'danger',
  PUSH: 'neutral',
  PENDING: 'neutral',
};

/** How a pick stands against the results, as its mark reads: "Correct · 4 pts", "Busted", "Pending". */
export function describePickOutcome(pick: NonNullable<BracketGame['pick']>): { label: string; tone: NonNullable<StatusBadgeProps['tone']> } | null {
  if (pick.outcome === null) {
    return null;
  }
  const label = pick.outcome === PickOutcome.CORRECT && pick.points !== null
    ? displayString('page.contests.layoutOutcomePoints', { outcome: enumLabel('PickOutcome', pick.outcome), points: formatPoints(pick.points) })
    : enumLabel('PickOutcome', pick.outcome);
  return { label, tone: OUTCOME_TONES[pick.outcome] };
}

/** "1 pt", "12 pts". */
export function formatPoints(points: number): string {
  return displayString('page.contests.layoutPoints', { count: points });
}

/** What an entry has scored, once anyone can see it; a dash before. */
export function formatEntryScore(points: number | null): string {
  return points === null ? '—' : formatPoints(points);
}

/** A locked bracket's tiebreaker, under its middle: "Tiebreaker: 148 total points in the final." */
export function describeBracketTiebreaker(value: number | null, scoreUnit: string): string {
  return value === null ? displayString('page.contests.layoutNoTiebreaker') : displayString('page.contests.layoutTiebreaker', { value, unit: scoreUnit });
}

