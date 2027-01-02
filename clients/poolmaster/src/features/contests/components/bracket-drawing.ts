/**
 * How the bracket piece arranges the games the API sends (#721, #1753): the regions, each a small
 * tree of rounds, and the rounds where the regions meet in the middle (a Final Four, a Super
 * Bowl), with each line's team and the look of the pick that put it there. It only arranges: the
 * round a bracket is on, the champion and how each pick stands are the API's answer.
 */
import { MatchSideOutcome, PickOutcome } from '@poolmaster/contract';
import { displayString, roundLabels } from '@poolmaster/contract/display-strings';
import { refusalOf, type StatedRefusal, type TeamLineMark } from '@/features/shared/ui';
import type { GamePicksResponse } from '@/lib/api';

type AnswerGame = GamePicksResponse['games'][number];
type AnswerSide = AnswerGame['sides'][number];
type AnswerPick = NonNullable<AnswerGame['pick']>;
type AnswerTeam = Pick<NonNullable<AnswerSide['team']>, 'sportEventParticipantId' | 'name' | 'seedNumber'>;

/** A seat a play-in feeds, as a line shows it. */
interface FedSeat {
  seasonSeatId: string;
  seedNumber: number | null;
  candidates: ReadonlyArray<{ name: string }>;
}

interface BracketSide extends Pick<AnswerSide, 'sideNumber' | 'outcome'>, Partial<Pick<AnswerSide, 'pickRefusal' | 'usedInSlot'>> {
  team: AnswerTeam | null;
  predictedTeam: AnswerTeam | null;
  predictedFedSeat: FedSeat | null;
  /** The seat a root admin can set on this side, as the API offers it; absent or null where it offers none. */
  choosableSeatId?: string | null;
}

/** A bracket game as the API sends it: an entry's or a preview's from its game picks, or one of an opened leaderboard row. */
export interface BracketGame extends Pick<AnswerGame, 'sportEventRoundMatchId' | 'roundNumber' | 'matchNumber' | 'slot' | 'isFinal' | 'seedGroupId' | 'seedGroupName'> {
  pick: Pick<AnswerPick, 'sportEventParticipantId' | 'fedSeasonSeatId' | 'outcome'> | null;
  sides: readonly BracketSide[];
  /** Whether the caller can pick the game now, as the API says; absent where nothing is picked. */
  canPick?: boolean;
}

/** The entry's pick to win it all, as the API names it: a team, or the seat a play-in feeds. */
export interface BracketChampion {
  team: { name: string } | null;
  fedSeat: Pick<FedSeat, 'candidates'> | null;
  isOut: boolean;
}

/**
 * What an entry's picks put on a line: a team, or a seat a play-in feeds (10h.2f.2), which a pick
 * of the line names, before and after the play-in. A seat reads as its play-in teams ("Howard /
 * Wagner") until one has come through it, then as that team.
 */
export interface BracketTeam {
  /** The line's holder across the rounds: its seat where a play-in feeds it, else its team's field row. */
  holderId: string;
  /** The pick a press of the line saves. */
  write: { sportEventParticipantId: string } | { fedSeasonSeatId: string };
  name: string;
  seedNumber: number | null;
}

/** One line of a game: the team the entry's picks put there, or an open line waiting for them. */
export interface BracketLine {
  /** Null while an earlier pick has still to fill it. */
  team: BracketTeam | null;
  /** The look of the pick that put the team here: right, wrong (or already out), not played yet. */
  mark: TeamLineMark;
  /** On a wrong line, the name of the team that really won the place, once the API names one. */
  actualName?: string;
  /** Whether this is the entry's pick to win the game. */
  isPicked: boolean;
  /** An open line's words: whose winner fills it. */
  openLabel: string;
  /** Whether the line still takes a pick: the API's `canPick` of its game, on a line that holds a team. */
  canPick: boolean;
  /** Why the API says the line's team cannot be picked ("Withdrawn"); null where it can, and where nothing is picked. */
  refusal: StatedRefusal | null;
  choosableSeatId: string | null;
}

export interface BracketDrawnGame {
  game: BracketGame;
  /** One line per side of the game, side 1 first. */
  lines: BracketLine[];
}

export interface BracketDrawnRound {
  roundNumber: number;
  label: string;
  games: BracketDrawnGame[];
}

/** A region, or the rounds where the regions meet. */
export interface BracketGroup {
  /** The region's name, or for the middle its first round's name ("Final Four"). */
  label: string;
  /** The region's seed group; null for the middle. */
  seedGroupId: string | null;
  rounds: BracketDrawnRound[];
  /** The line past a region's last game, holding its pick. Null for the middle, and until that game is picked. */
  winner: BracketLine | null;
}

export interface BracketDrawing {
  regions: BracketGroup[];
  /** The rounds where the regions meet; null in a bracket whose regions never meet. */
  middle: BracketGroup | null;
}

const MARKS: Partial<Record<PickOutcome, TeamLineMark>> = {
  [PickOutcome.CORRECT]: 'right',
  [PickOutcome.BUSTED]: 'wrong',
};

function markOf(pick: BracketGame['pick'] | undefined): TeamLineMark {
  return (pick?.outcome && MARKS[pick.outcome]) ?? 'none';
}

/** A team's name, or while a seat's play-in is unplayed the teams that may come through it. */
export function nameOnLine(team: { name: string } | null, fedSeat: Pick<FedSeat, 'candidates'> | null): string {
  return team?.name ?? fedSeat?.candidates.map((candidate) => candidate.name).join(' / ') ?? '';
}

/** What a side's line holds as the entry's picks fill it; null while neither a team nor a seat is there. */
function teamOnLine({ predictedFedSeat: seat, predictedTeam: team }: BracketSide): BracketTeam | null {
  if (seat) {
    return { holderId: seat.seasonSeatId, write: { fedSeasonSeatId: seat.seasonSeatId }, name: nameOnLine(team, seat), seedNumber: team?.seedNumber ?? seat.seedNumber };
  }
  return team && { holderId: team.sportEventParticipantId, write: { sportEventParticipantId: team.sportEventParticipantId }, name: team.name, seedNumber: team.seedNumber };
}

/** The holder a pick names: its fed seat, else its team. */
function pickedHolderId(pick: BracketGame['pick']): string | null {
  return pick?.fedSeasonSeatId ?? pick?.sportEventParticipantId ?? null;
}

/** The line past a region's last game, holding the team picked to win it. */
function winnerLine({ pick, sides }: BracketGame): BracketLine | null {
  const picked = pickedHolderId(pick);
  const team = sides.map(teamOnLine).find((line) => line !== null && line.holderId === picked) ?? null;
  if (!team) return null;
  const mark = markOf(pick);
  return {
    team,
    mark,
    actualName: mark === 'wrong' ? sides.find((side) => side.outcome === MatchSideOutcome.WON)?.team?.name : undefined,
    isPicked: false,
    openLabel: '',
    canPick: false,
    refusal: null,
    choosableSeatId: null,
  };
}

/** The bracket's games drawn as regions meeting in the middle, in the order the API lists them. */
export function drawBracket(games: readonly BracketGame[]): BracketDrawing {
  const nameOfRound = roundLabels(games);
  const roundNumbers = new Set(games.map((game) => game.roundNumber));
  // Each round's picks by the holder they send on, so its line in the next round is marked by the pick.
  const picksOfRound = new Map([...roundNumbers].map((roundNumber) => [roundNumber, new Map<string, BracketGame['pick']>()]));
  for (const game of games) {
    const holderId = pickedHolderId(game.pick);
    if (holderId !== null) picksOfRound.get(game.roundNumber)?.set(holderId, game.pick);
  }

  const drawLine = (game: BracketGame, side: BracketSide): BracketLine => {
    const team = teamOnLine(side);
    // A bracket's own first round has no pick before it, so its lines are plain.
    const mark = team ? markOf(picksOfRound.get(game.roundNumber - 1)?.get(team.holderId)) : 'none';
    return {
      team,
      mark,
      actualName: mark === 'wrong' && side.team?.sportEventParticipantId !== side.predictedTeam?.sportEventParticipantId ? side.team?.name : undefined,
      isPicked: team !== null && pickedHolderId(game.pick) === team.holderId,
      openLabel: roundNumbers.has(game.roundNumber - 1)
        ? displayString('page.contests.layoutWinnerOf', { round: nameOfRound(game.roundNumber - 1) })
        : displayString('page.contests.layoutToBeDecided'),
      canPick: team !== null && game.canPick === true,
      refusal: refusalOf('GameSidePickRefusal', side.pickRefusal ?? null, { where: side.usedInSlot?.name ?? null }),
      choosableSeatId: side.choosableSeatId ?? null,
    };
  };

  const groups = new Map<string | null, BracketGroup>();
  for (const game of games) {
    const label = nameOfRound(game.roundNumber);
    const group = groups.get(game.seedGroupId) ?? { label: game.seedGroupName ?? label, seedGroupId: game.seedGroupId, rounds: [], winner: null };
    groups.set(game.seedGroupId, group);
    let round = group.rounds.find((candidate) => candidate.roundNumber === game.roundNumber);
    if (!round) {
      round = { roundNumber: game.roundNumber, label, games: [] };
      group.rounds.push(round);
    }
    // A bracket keeps side 1 above side 2, whichever a schedule names first.
    const lines = [...game.sides].sort((left, right) => left.sideNumber - right.sideNumber).map((side) => drawLine(game, side));
    round.games.push({ game, lines });
  }

  const regions = [...groups.values()].filter((group) => group.seedGroupId !== null);
  for (const region of regions) {
    const lastRoundNumber = Math.max(...region.rounds.map((round) => round.roundNumber));
    const [last, ...others] = region.rounds.find((round) => round.roundNumber === lastRoundNumber)?.games ?? [];
    region.winner = others.length === 0 ? winnerLine(last.game) : null;
  }
  return { regions, middle: groups.get(null) ?? null };
}

/** The regions on each half of a desktop bracket: the first, third… on the left, the rest mirrored on the right. */
export function bracketHalves(regions: readonly BracketGroup[]): { left: BracketGroup[]; right: BracketGroup[] } {
  return {
    left: regions.filter((_, index) => index % 2 === 0),
    right: regions.filter((_, index) => index % 2 === 1),
  };
}

/** How many rounds a phone shows side by side. */
export const PHONE_ROUNDS_SHOWN = 2;

/**
 * Where a phone opens a region: at the round the API says the bracket is on, or at the last pair
 * of rounds where the region has no later ones, or the bracket is over.
 */
export function firstRoundShown(rounds: readonly Pick<BracketDrawnRound, 'roundNumber'>[], currentRoundNumber: number | null): number {
  const lastStart = Math.max(rounds.length - PHONE_ROUNDS_SHOWN, 0);
  const at = currentRoundNumber === null ? -1 : rounds.findIndex((round) => round.roundNumber >= currentRoundNumber);
  return at < 0 ? lastStart : Math.min(at, lastStart);
}

/**
 * The middle of a bracket laid out as on paper: the final in the centre, and each round before it
 * split in two, its first games on the left and the rest on the right, so the Final Four's first
 * semifinal sits left and its second right. A bracket of one game has only the centre.
 */
export function splitMiddle(rounds: readonly BracketDrawnRound[]): {
  finalRound: BracketDrawnRound | null;
  left: BracketDrawnRound[];
  right: BracketDrawnRound[];
} {
  const finalRound = rounds.find((round) => round.games.every(({ game }) => game.isFinal)) ?? null;
  const before = rounds.filter((round) => round !== finalRound);
  const cut = (round: BracketDrawnRound) => Math.ceil(round.games.length / 2);
  return {
    finalRound,
    left: before.map((round) => ({ ...round, games: round.games.slice(0, cut(round)) })),
    right: before.map((round) => ({ ...round, games: round.games.slice(cut(round)) })).filter((round) => round.games.length > 0),
  };
}
