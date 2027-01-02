import { describe, expect, it } from 'vitest';
import { TEAMS, emptyBracketGames, filledBracketGames, gamePick, secondChanceBracketGames } from '../test/bracket-fixtures';
import { seatHolder, withPickFacts } from '../test/game-pick-sides';
import { midTournamentBracket, tournamentBracket } from '../test/bracket-tournament-fixture';
import { bracketHalves, drawBracket, firstRoundShown, splitMiddle, type BracketDrawing, type BracketGame, type BracketGroup } from './bracket-drawing';

/** Every group of a drawing: the regions, then the middle. */
function bracketGroups(drawing: BracketDrawing): BracketGroup[] {
  return drawing.middle ? [...drawing.regions, drawing.middle] : drawing.regions;
}

const drawnGames = (drawing: BracketDrawing) => bracketGroups(drawing).flatMap((group) => group.rounds.flatMap((round) => round.games));
const drawMidTournament = () => drawBracket(midTournamentBracket().games);
const noRegions = (games: readonly BracketGame[]) => games.map((game) => ({ ...game, seedGroupId: null, seedGroupName: null }));

function lineOf(drawing: BracketDrawing, roundNumber: number, matchNumber: number, name: string) {
  const line = drawnGames(drawing)
    .find(({ game }) => game.roundNumber === roundNumber && game.matchNumber === matchNumber)
    ?.lines.find((candidate) => candidate.team?.name === name);
  if (!line) throw new Error(`No ${name} in round ${roundNumber} game ${matchNumber}`);
  return line;
}

describe('drawBracket', () => {
  it('draws side 1 above side 2 whichever order the answer names them in, so a team keeps its place below the game that sent it', () => {
    const games = emptyBracketGames();
    const namesHostFirst = games.map((game) => ({ ...game, sides: [...game.sides].reverse() }));

    const linesOf = (drawing: BracketDrawing) => drawnGames(drawing).map(({ lines }) => lines.map((line) => line.team?.name ?? null));
    expect(linesOf(drawBracket(namesHostFirst))).toEqual(linesOf(drawBracket(games)));
  });

  describe('a line a play-in feeds', () => {
    const fedSeat = { seasonSeatId: 'seat-4', seedNumber: 4, candidates: [TEAMS.vermont, TEAMS.yale] };
    const seatPick = { ...gamePick(TEAMS.vermont, { outcome: 'CORRECT', points: 1 }), holder: seatHolder('seat-4') };
    /** The first game's second side is the seat, picked to win, with `through` come through its play-in. */
    const fedGames = (through: typeof TEAMS.yale | null) => emptyBracketGames().map((game) => {
      if (game.roundNumber === 1 && game.matchNumber === 1) {
        return { ...game, sides: game.sides.map((side) => (side.sideNumber === 2 ? { ...side, team: through, predictedTeam: through, predictedFedSeat: fedSeat, pickHolder: seatHolder('seat-4') } : side)), pick: seatPick };
      }
      if (game.roundNumber === 2 && game.matchNumber === 1) {
        return { ...game, sides: game.sides.map((side) => (side.sideNumber === 1 ? { ...side, predictedFedSeat: fedSeat, pickHolder: seatHolder('seat-4') } : side)) };
      }
      return game;
    });

    it('reads as its play-in teams with the seat\'s seed and is picked as the seat, and carries the seat pick to the next round\'s line', () => {
      const drawing = drawBracket(withPickFacts(fedGames(null)));

      expect(lineOf(drawing, 1, 1, 'Vermont / Yale')).toMatchObject({ team: { holderId: 'seat-4', holder: { kind: 'FED_SEAT', seasonSeatId: 'seat-4' }, seedNumber: 4 }, isPicked: true });
      expect(lineOf(drawing, 2, 1, 'Vermont / Yale')).toMatchObject({ team: { holderId: 'seat-4' }, mark: 'right' });
    });

    it('reads as the team that came through once the play-in is final, and is still picked as the seat', () => {
      expect(lineOf(drawBracket(withPickFacts(fedGames(TEAMS.yale))), 1, 1, 'Yale')).toMatchObject({
        team: { holderId: 'seat-4', holder: { kind: 'FED_SEAT', seasonSeatId: 'seat-4' }, seedNumber: TEAMS.yale.seedNumber },
        isPicked: true,
      });
    });
  });

  it('groups a four-region bracket by region in the order the bracket lists them, with the Final Four and final in the middle', () => {
    const drawing = drawMidTournament();

    expect(drawing.regions.map((region) => region.label)).toEqual(['South', 'East', 'West', 'Midwest']);
    expect(drawing.regions[0].rounds.map((round) => [round.label, round.games.length])).toEqual([
      ['First Round', 8], ['Round of 32', 4], ['Sweet 16', 2], ['Elite Eight', 1],
    ]);
    expect(drawing.middle?.label).toBe('Final Four');
    expect(drawing.middle?.rounds.map((round) => [round.label, round.games.length])).toEqual([['Final Four', 2], ['National Championship', 1]]);
  });

  it('names a second-chance bracket\'s rounds for where they fall in the whole bracket, its first round waiting on none and the next on the Elite Eight', () => {
    const drawing = drawBracket(secondChanceBracketGames());

    expect(drawing.regions.map((region) => [region.label, region.rounds.map((round) => round.label)])).toEqual([['East', ['Elite Eight']], ['West', ['Elite Eight']]]);
    expect(drawing.middle?.rounds.map((round) => round.label)).toEqual(['Final Four', 'National Championship']);
    expect(drawing.regions[0].rounds[0].games[0].lines[0].openLabel).toBe('To be decided');
    expect(drawing.middle?.rounds[0].games[0].lines[0].openLabel).toBe('Elite Eight winner');
  });

  it('puts the first and third regions on the left half and the second and fourth on the right, so each meets its semifinal opponent', () => {
    const { left, right } = bracketHalves(drawMidTournament().regions);

    expect(left.map((region) => region.label)).toEqual(['South', 'West']);
    expect(right.map((region) => region.label)).toEqual(['East', 'Midwest']);
  });

  it('leaves the bracket\'s own first round plain, and marks a later line right when the pick that sent its team there was', () => {
    const drawing = drawMidTournament();

    expect(lineOf(drawing, 1, 1, 'Auburn').mark).toBe('none');
    // Auburn won its first-round game (1), as picked, so its line in the Round of 32 game is right.
    expect(lineOf(drawing, 2, 1, 'Auburn').mark).toBe('right');
  });

  it('marks a line wrong when the pick that sent its team there lost, with the team that really won the place', () => {
    // The entry picked Michigan over UC San Diego in game 3; UC San Diego won.
    expect(lineOf(drawMidTournament(), 2, 2, 'Michigan')).toMatchObject({ mark: 'wrong', actualName: 'UC San Diego' });
  });

  it('marks a later pick whose team is already out wrong before its own game is played, with no real winner yet to show', () => {
    const drawing = drawBracket(tournamentBracket({ playedRounds: 1, realUpsets: [[1, 'UC San Diego']], upsets: [[2, 'Michigan']] }).games);

    // Michigan is out after the first round; the entry still has it in the Sweet 16.
    const michigan = lineOf(drawing, 3, 1, 'Michigan');
    expect(michigan.mark).toBe('wrong');
    expect(michigan.actualName).toBeUndefined();
  });

  it('leaves every line plain before any game is played', () => {
    const drawing = drawBracket(tournamentBracket({ playedRounds: 0 }).games);

    expect([...new Set(drawnGames(drawing).flatMap(({ lines }) => lines.map((line) => line.mark)))]).toEqual(['none']);
  });

  it('marks the team the entry picked in each game, and waits an open line on the round before\'s winner', () => {
    const final = drawBracket(emptyBracketGames()).middle?.rounds.at(-1)?.games[0];
    expect(final?.lines.map((line) => [line.team, line.openLabel])).toEqual([[null, 'Final Four winner'], [null, 'Final Four winner']]);

    const filled = drawBracket(withPickFacts(filledBracketGames()));
    expect(filled.regions[0].rounds[0].games[0].lines.map((line) => [line.team?.name, line.isPicked])).toEqual([['Duke', true], ['Vermont', false]]);
  });

  it('shows the pick on the side the API numbers, comparing no teams: a pick the API puts on neither side marks no line', () => {
    const [first, ...rest] = withPickFacts(filledBracketGames());
    const picked = (sideNumber: number | null) => drawBracket([{ ...first, pick: first.pick && { ...first.pick, sideNumber } }, ...rest])
      .regions[0].rounds[0].games[0].lines.map((line) => [line.team?.name, line.isPicked]);

    expect(picked(2)).toEqual([['Duke', false], ['Vermont', true]]);
    expect(picked(null)).toEqual([['Duke', false], ['Vermont', false]]);
  });

  it('marks a line by the outcome the API gives its side, matching no earlier pick itself', () => {
    // The fixture states no outcome on the sides, though the round before holds a correct pick of Duke.
    const games = filledBracketGames().map((game) => (game.roundNumber === 1 ? { ...game, pick: game.pick && { ...game.pick, outcome: 'CORRECT' as const } } : game));
    const lineOfDuke = (drawing: BracketDrawing) => lineOf(drawing, 2, 1, 'Duke');

    expect(lineOfDuke(drawBracket(games)).mark).toBe('none');
    const told = games.map((game) => (game.roundNumber === 2 ? { ...game, sides: game.sides.map((side) => ({ ...side, reachedByPickOutcome: 'BUSTED' as const })) } : game));
    expect(lineOfDuke(drawBracket(told)).mark).toBe('wrong');
  });

  it('gives a line the holder the API names for its side, to send back as the pick, and leaves a side with none open', () => {
    const [first] = drawBracket(emptyBracketGames()).regions[0].rounds[0].games;
    expect(first.lines[0].team).toMatchObject({ holderId: 'sep-duke', holder: { kind: 'TEAM', sportEventParticipantId: 'sep-duke' } });

    const noHolder = emptyBracketGames().map((game) => ({ ...game, sides: game.sides.map((side) => ({ ...side, pickHolder: null })) }));
    expect(drawBracket(noHolder).regions[0].rounds[0].games[0].lines.map((line) => line.team)).toEqual([null, null]);
  });

  it('puts the team picked to win each region\'s last game on the line past it, and none until that game is picked', () => {
    expect(drawMidTournament().regions.map((region) => region.winner?.team?.name)).toEqual(['Auburn', 'Duke', 'Florida', 'Kentucky']);
    expect(drawBracket(emptyBracketGames()).regions.map((region) => region.winner)).toEqual([null, null]);
  });

  it('marks a region\'s winner line wrong once its pick is, with the side the API says won the game', () => {
    const { regions } = drawBracket(tournamentBracket({ playedRounds: 4, realUpsets: [[4, 'Alabama']] }).games);

    expect(regions[1].winner).toMatchObject({ team: { name: 'Duke' }, mark: 'wrong', actualName: 'Alabama' });
    expect(regions[0].winner).toMatchObject({ team: { name: 'Auburn' }, mark: 'right', actualName: undefined });
  });

  it('draws a bracket with no regions as its middle alone', () => {
    const drawing = drawBracket(noRegions(emptyBracketGames()));

    expect(drawing.regions).toEqual([]);
    expect(drawing.middle?.rounds).toHaveLength(3);
  });
});

describe('splitMiddle', () => {
  it('puts the first semifinal on the left, the second on the right and the final in the centre', () => {
    const { finalRound, left, right } = splitMiddle(drawMidTournament().middle?.rounds ?? []);

    expect(finalRound?.roundNumber).toBe(6);
    expect(left.map((round) => round.games.map(({ lines }) => lines.map((line) => line.team?.name)))).toEqual([[['Auburn', 'Duke']]]);
    expect(right.map((round) => round.games.map(({ lines }) => lines.map((line) => line.team?.name)))).toEqual([[['Florida', 'Kentucky']]]);
  });

  it('puts a round of one game beside the centre unless the API marks its game as the final', () => {
    const notFinal = emptyBracketGames().map((game) => ({ ...game, isFinal: false }));
    const { finalRound, left } = splitMiddle(drawBracket(notFinal).middle?.rounds ?? []);

    expect(finalRound).toBeNull();
    expect(left.map((round) => round.roundNumber)).toEqual([3]);
  });

  it('splits every round before the final in two for a bracket with no regions, and leaves a lone final with no sides', () => {
    const rounds = drawBracket(noRegions(emptyBracketGames())).middle?.rounds ?? [];
    const { left, right } = splitMiddle(rounds);

    expect(left.map((round) => round.games.map(({ game }) => game.matchNumber))).toEqual([[1, 2], [1]]);
    expect(right.map((round) => round.games.map(({ game }) => game.matchNumber))).toEqual([[3, 4], [2]]);
    expect(splitMiddle(rounds.slice(-1))).toMatchObject({ left: [], right: [] });
  });
});

describe('firstRoundShown', () => {
  const rounds = [1, 2, 3, 4].map((roundNumber) => ({ roundNumber }));

  it('opens on the round the bracket is on, keeping two rounds on screen', () => {
    expect([1, 2, 3, 4].map((roundNumber) => firstRoundShown(rounds, roundNumber))).toEqual([0, 1, 2, 2]);
  });

  it('opens on the last pair once the bracket has moved past the region, or is over', () => {
    expect([firstRoundShown(rounds, 5), firstRoundShown(rounds, null)]).toEqual([2, 2]);
  });

  it('opens a region whose first round is still to come on that round', () => {
    expect(firstRoundShown(rounds, 0)).toBe(0);
  });

  it('opens a region of one round on it', () => {
    expect(firstRoundShown([{ roundNumber: 4 }], 4)).toBe(0);
  });
});
