import { displayString } from '@poolmaster/contract/display-strings';
import { PickChoice, PickChoiceSet, TeamLine, Text, cn } from '@/features/shared/ui';
import type { BracketTeam } from './bracket-layout';
import type { BracketDrawnGame, BracketDrawnRound, BracketLine } from './bracket-view-model';
import type { GamePickAction } from './use-game-picks';

/** What a press on a line the entry can pick does: the pick it saves, or a setup preview's trial, which saves nothing. */
export type BracketPress = { pick: GamePickAction; trial?: undefined } | { pick?: undefined; trial: { choose: () => void; isHeld: boolean } };

/**
 * What a bracket's lines do.
 * - `view`: nothing; no line is a button (a leaderboard's bracket, an entry's result).
 * - `pick`: a line the API still takes a pick of is a pick choice, which saves on the press.
 * - `seat`: a line whose seat the API offers is a button that opens the page's chooser for it.
 */
export type BracketMode =
  | { kind: 'view' }
  | { kind: 'pick'; pressOf: (game: BracketDrawnGame['game'], team: BracketTeam) => BracketPress }
  | { kind: 'seat'; onChooseSeat: (seasonSeatId: string) => void };

/** A game's lines by name, for a screen reader's name of the choice between them: "Duke vs Vermont". */
function matchupOf(lines: readonly BracketLine[]): string {
  return lines.map((line) => line.team?.name ?? line.openLabel).join(` ${displayString('word.matchupVs')} `);
}

function GameLines({ drawn, isMirrored, mode }: { drawn: BracketDrawnGame; isMirrored: boolean; mode: BracketMode }) {
  const { game } = drawn;
  const lineTestId = (kind: 'open' | 'team', id: string) => `bracket-game-${game.roundNumber}-${game.matchNumber}-${kind}-${id}`;
  const lines = drawn.lines.map((line, index) => {
    const side = index === 0 ? 'home' : 'away';
    const onChoose = mode.kind === 'seat' && line.choosableSeatId !== null ? () => mode.onChooseSeat(line.choosableSeatId ?? '') : undefined;
    if (!line.team) {
      return (
        <TeamLine
          isMirrored={isMirrored}
          isOpen
          key={side}
          // A seat nobody holds yet says so; any other open line says whose winner fills it.
          name={onChoose ? displayString('page.contests.bracketEmptySeat') : line.openLabel}
          onChoose={onChoose}
          testId={lineTestId('open', side)}
        />
      );
    }
    const team = line.team;
    const testId = lineTestId('team', team.holderId);
    const drawnLine = (
      <TeamLine
        actualName={line.actual?.name}
        isMirrored={isMirrored}
        mark={line.mark}
        name={team.name}
        onChoose={onChoose}
        seed={team.seedNumber}
        testId={mode.kind === 'pick' && line.canPick ? undefined : testId}
      />
    );
    return mode.kind === 'pick' && line.canPick
      ? <PickChoice isChosen={line.isPicked} key={side} look="line" testId={testId} {...mode.pressOf(game, team)}>{drawnLine}</PickChoice>
      : <div key={side}>{drawnLine}</div>;
  });
  const isChoice = mode.kind === 'pick' && drawn.lines.some((line) => line.canPick);
  return (
    <div className="flex flex-1 flex-col justify-center py-1" data-testid={`bracket-game-${game.roundNumber}-${game.matchNumber}`}>
      {/* A game is one answer: picking a line takes the other's place, and pressing the pick again does nothing. */}
      {isChoice
        ? <PickChoiceSet label={matchupOf(drawn.lines)} selects="one"><div className="flex flex-col gap-0.5">{lines}</div></PickChoiceSet>
        : <div className="flex flex-col gap-0.5">{lines}</div>}
    </div>
  );
}

/** A region's winner, as the last column of its tree on a phone. */
function WinnerColumn({ isMirrored, line, testId }: { isMirrored: boolean; line: BracketLine | null; testId: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col justify-center" data-testid={testId}>
      {line?.team ? (
        <TeamLine actualName={line.actual?.name} isMirrored={isMirrored} mark={line.mark} name={line.team.name} seed={line.team.seedNumber} />
      ) : (
        <TeamLine isMirrored={isMirrored} isOpen name={displayString('page.contests.viewWinner')} />
      )}
    </div>
  );
}

/**
 * A run of a bracket's rounds side by side, each round a column whose games sit between the two
 * games that feed them, as on paper. Mirrored, the rounds run right to left toward the middle.
 */
export function BracketTree({
  columnClassName,
  isMirrored = false,
  mode,
  rounds,
  showHeaders,
  winner,
}: {
  /** A column's width: fixed on a desktop, an even share of the screen on a phone. */
  columnClassName: string;
  isMirrored?: boolean;
  mode: BracketMode;
  rounds: readonly BracketDrawnRound[];
  /** Each column's round name above it; a phone names them in its round row instead. */
  showHeaders: boolean;
  /** A last column holding the region's winner, with its test id; omitted, none. */
  winner?: { line: BracketLine | null; testId: string };
}) {
  return (
    <div className={cn('flex items-stretch gap-2', isMirrored && 'flex-row-reverse')}>
      {rounds.map((round) => (
        <div className={cn('flex flex-col', columnClassName)} data-testid={`bracket-round-${round.roundNumber}`} key={round.roundNumber}>
          {showHeaders ? (
            <div className="pb-1"><Text align={isMirrored ? 'right' : 'left'} as="div" variant="label">{round.label}</Text></div>
          ) : null}
          <div className="flex flex-1 flex-col">
            {round.games.map((drawn) => (
              <GameLines drawn={drawn} isMirrored={isMirrored} key={drawn.game.sportEventRoundMatchId} mode={mode} />
            ))}
          </div>
        </div>
      ))}
      {winner ? (
        <div className={cn('flex flex-col', columnClassName)}>
          <WinnerColumn isMirrored={isMirrored} line={winner.line} testId={winner.testId} />
        </div>
      ) : null}
    </div>
  );
}
