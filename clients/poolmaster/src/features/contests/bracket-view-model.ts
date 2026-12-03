/**
 * A bracket as its drawing reads it (#1753): the regions, each a small tree of rounds, and the
 * rounds where the regions meet in the middle, with every line's team and how the pick that put
 * it there stands. The left half of a desktop bracket holds the first, third… regions and the
 * right half, mirrored, the second, fourth…, so each half meets its neighbour in the semifinal
 * the bracket lists first. Everything is derived from the game-pick read; nothing is stored.
 */
import { MatchStatus, PickOutcome } from '@poolmaster/shared/domain';
import type { TeamLineMark } from '@/features/shared/ui';
import { bracketTeamOf, buildBracketRounds, describeOpenSide, isFinalGame, pickedHolderId, type BracketGame, type BracketRound, type BracketTeam } from './bracket-layout';

/** One line of a game: the team the entry's picks put there, or an open line waiting for them. */
export interface BracketLine {
  /** Null while an earlier pick has still to fill it. */
  team: BracketTeam | null;
  /** How the pick that put the team here stands: right, wrong (or already out), not played yet. */
  mark: TeamLineMark;
  /** On a wrong line, the team that really won the place, once it is known. */
  actual: { name: string } | null;
  /** Whether this is the entry's pick to win the game. */
  isPicked: boolean;
  /** An open line's words: whose winner fills it. */
  openLabel: string;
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
  /** A region's winner as the entry picked it: its last game's pick. Null for the middle. */
  winner: BracketLine | null;
}

export interface BracketChampion {
  team: BracketTeam;
  /** BUSTED: the team is out. */
  isOut: boolean;
}

export interface BracketDrawing {
  regions: BracketGroup[];
  /** The rounds where the regions meet; null in a bracket whose regions never meet. */
  middle: BracketGroup | null;
  /** The entry's pick to win it all; null until the final is picked. */
  champion: BracketChampion | null;
}

const MARKS: Partial<Record<PickOutcome, TeamLineMark>> = {
  [PickOutcome.CORRECT]: 'right',
  [PickOutcome.BUSTED]: 'wrong',
};

function markOf(pick: BracketGame['pick'] | undefined): TeamLineMark {
  return (pick?.outcome && MARKS[pick.outcome]) ?? 'none';
}


/**
 * The line a team stands on in a game: marked by the entry's pick that sent it there, in the
 * round before. The bracket's own first round has no such pick, so its lines are plain.
 */
function drawLine(
  game: BracketGame,
  team: BracketTeam | null,
  realTeam: BracketGame['sides'][number]['team'],
  feederPick: BracketGame['pick'] | undefined,
  openLabel: string,
): BracketLine {
  const mark = team ? markOf(feederPick) : 'none';
  return {
    team,
    mark,
    actual: mark === 'wrong' && realTeam && realTeam.sportEventParticipantId !== team?.sportEventParticipantId ? realTeam : null,
    isPicked: team !== null && pickedHolderId(game.pick) === team.holderId,
    openLabel,
  };
}

/** A region's winner as the entry picked it: its last game's pick, marked by how that pick stands. */
function winnerLine(game: BracketGame): BracketLine | null {
  const id = pickedHolderId(game.pick);
  const team = game.sides.map(bracketTeamOf).find((line) => line !== null && line.holderId === id) ?? null;
  if (!team) {
    return null;
  }
  const realWinner = game.status === MatchStatus.COMPLETED && game.pick?.outcome === PickOutcome.BUSTED
    ? game.sides.find((side) => side.team !== null && side.team.sportEventParticipantId !== team.sportEventParticipantId)?.team ?? null
    : null;
  return { team, mark: markOf(game.pick), actual: realWinner, isPicked: false, openLabel: '' };
}

/** The entry's pick to win the final, and whether that team is out; null until it is picked. */
function drawChampion(rounds: readonly BracketRound[]): BracketChampion | null {
  // The final is the game the API marks as the final (#2006), never the last round's.
  const finals = rounds.flatMap((round) => round.regions.flatMap((region) => region.games)).filter(isFinalGame);
  const final = finals.length === 1 ? finals[0] : null;
  const winner = final ? winnerLine(final) : null;
  return winner?.team ? { team: winner.team, isOut: winner.mark === 'wrong' } : null;
}

/** The bracket's games drawn as regions meeting in the middle, with every line marked. */
export function drawBracket(games: readonly BracketGame[]): BracketDrawing {
  const rounds = buildBracketRounds(games);
  // Each round's lines, by holder, marked by the pick of the round before that sent them there.
  const feederPicks = new Map<number, Map<string, NonNullable<BracketGame['pick']>>>();
  const drawnRounds = rounds.map((round) => {
    const openLabel = describeOpenSide(round, rounds);
    const regions = round.regions.map((region) => ({
      seedGroupId: region.seedGroupId,
      games: region.games.map((game): BracketDrawnGame => ({
        game,
        // One line per side, side 1 first.
        lines: [...game.sides].sort((left, right) => left.sideNumber - right.sideNumber).map((side) => {
          const line = bracketTeamOf(side);
          return drawLine(game, line, side.team, line ? feederPicks.get(round.roundNumber)?.get(line.holderId) : undefined, openLabel);
        }),
      })),
    }));
    // This round's picks mark the lines their teams stand on in the next.
    for (const game of round.regions.flatMap((region) => region.games)) {
      const holderId = pickedHolderId(game.pick);
      if (game.pick && holderId !== null) {
        const next = feederPicks.get(round.roundNumber + 1) ?? new Map<string, NonNullable<BracketGame['pick']>>();
        feederPicks.set(round.roundNumber + 1, next.set(holderId, game.pick));
      }
    }
    return { round, regions };
  });

  // Each region once by its seed group, with the name the API gives it.
  const regionNames = new Map(games.flatMap((game) => (game.seedGroupId === null ? [] : [[game.seedGroupId, game.seedGroupName ?? ''] as const])));
  const seedGroupIds = [...regionNames.keys()];
  // The regions in the order the bracket lists them: by their first game.
  seedGroupIds.sort((left, right) => {
    const [one, other] = [firstMatch(games, left), firstMatch(games, right)];
    return one.roundNumber - other.roundNumber || one.matchNumber - other.matchNumber;
  });
  const regions = seedGroupIds.map((seedGroupId): BracketGroup => {
    const regionRounds = drawnRounds.flatMap(({ round, regions: drawn }) => {
      const region = drawn.find((candidate) => candidate.seedGroupId === seedGroupId);
      return region ? [{ roundNumber: round.roundNumber, label: round.label, games: region.games }] : [];
    });
    // A region's own last round names its winner; the bracket's final is found by its flag (splitMiddle).
    const lastGame = regionRounds.at(-1)?.games;
    return {
      label: regionNames.get(seedGroupId) ?? '',
      seedGroupId,
      rounds: regionRounds,
      winner: lastGame?.length === 1 ? winnerLine(lastGame[0].game) : null,
    };
  });
  const middleRounds = drawnRounds.flatMap(({ round, regions: drawn }) => {
    const middle = drawn.find((candidate) => candidate.seedGroupId === null);
    return middle ? [{ roundNumber: round.roundNumber, label: round.label, games: middle.games }] : [];
  });
  return {
    regions,
    middle: middleRounds.length > 0 ? { label: middleRounds[0].label, seedGroupId: null, rounds: middleRounds, winner: null } : null,
    champion: drawChampion(rounds),
  };
}

/** A region's first game in bracket order: its earliest round, then the lowest number in that round. */
function firstMatch(games: readonly BracketGame[], seedGroupId: string): Pick<BracketGame, 'roundNumber' | 'matchNumber'> {
  const [first] = games.filter((game) => game.seedGroupId === seedGroupId)
    .sort((left, right) => left.roundNumber - right.roundNumber || left.matchNumber - right.matchNumber);
  return first;
}

/** The regions on each half of a desktop bracket: the first, third… on the left, the rest mirrored on the right. */
export function bracketHalves(drawing: BracketDrawing): { left: BracketGroup[]; right: BracketGroup[] } {
  return {
    left: drawing.regions.filter((_, index) => index % 2 === 0),
    right: drawing.regions.filter((_, index) => index % 2 === 1),
  };
}

/** How many rounds a phone shows side by side. */
export const PHONE_ROUNDS_SHOWN = 2;

/**
 * The first round a phone shows of a group: the round being played now (the first with a game
 * not finished), or the last pair once every round is done.
 */
export function openingRoundIndex(group: Pick<BracketGroup, 'rounds'>): number {
  const current = group.rounds.findIndex((round) => round.games.some(({ game }) => game.status !== MatchStatus.COMPLETED && game.status !== MatchStatus.CANCELLED));
  const lastStart = Math.max(group.rounds.length - PHONE_ROUNDS_SHOWN, 0);
  return Math.min(current < 0 ? lastStart : current, lastStart);
}

/**
 * The middle of a bracket laid out as on paper: the final in the centre, and each round before it
 * split in two, its first games on the left and the rest on the right, so the Final Four's first
 * semifinal sits left and its second right. A bracket of one game has only the centre.
 */
export function splitMiddle(middle: Pick<BracketGroup, 'rounds'>): {
  final: BracketDrawnGame | null;
  finalRound: BracketDrawnRound | null;
  left: BracketDrawnRound[];
  right: BracketDrawnRound[];
} {
  // The final is the game the API marks as the final (#2006), never the last round's.
  const finalRound = middle.rounds.find((round) => round.games.length === 1 && round.games.every(({ game }) => isFinalGame(game))) ?? null;
  const final = finalRound?.games.find(({ game }) => isFinalGame(game)) ?? null;
  const before = middle.rounds.filter((round) => round !== finalRound);
  const half = (round: BracketDrawnRound, side: 'left' | 'right'): BracketDrawnRound => {
    const cut = Math.ceil(round.games.length / 2);
    return { ...round, games: side === 'left' ? round.games.slice(0, cut) : round.games.slice(cut) };
  };
  return {
    final,
    finalRound,
    left: before.map((round) => half(round, 'left')),
    right: before.map((round) => half(round, 'right')).filter((round) => round.games.length > 0),
  };
}
