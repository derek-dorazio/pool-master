import { displayString } from '@poolmaster/contract/display-strings';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button, FilterPicker, PickChoice, PickChoiceSet, TeamLine, Text, Tile, TrophyMark, ViewFilter, WIDE_SCREEN_QUERY, useMediaQuery } from '@/features/shared/ui';
import type { GamePickAction } from '../use-game-picks';
import {
  PHONE_ROUNDS_SHOWN,
  bracketHalves,
  drawBracket,
  firstRoundShown,
  nameOnLine,
  splitMiddle,
  type BracketChampion,
  type BracketDrawing,
  type BracketDrawnGame,
  type BracketDrawnRound,
  type BracketGame,
  type BracketGroup,
  type BracketLine,
  type BracketTeam,
} from './bracket-drawing';

/** The most parts a phone draws as a switch; a bracket of more parts picks one from a list (`rules/ux-rules.md` navigation). */
const MAX_SWITCH_PARTS = 4;
/** How far a finger must travel sideways for a swipe to change rounds. */
const SWIPE_PX = 40;

/** A desktop column: wide enough for a seed and a school's short name. */
const DESKTOP_COLUMN = 'w-40 shrink-0';
/** A phone column: an even share of the screen. */
const PHONE_COLUMN = 'min-w-0 flex-1';

export interface BracketViewProps {
  /** The bracket's games as the API sends them, in its order: the piece arranges them itself. */
  games: readonly BracketGame[];
  /** The round the bracket is on, as the API says: a phone opens there. Null once every game is decided. */
  currentRoundNumber: number | null;
  /** The entry's pick to win it all, as the API names it; null until there is one. */
  champion: BracketChampion | null;
  /** What the lines do: nothing (`view`, the default), save a pick, or open a seat's chooser. */
  mode?: BracketMode;
  /** Whether the bracket is the viewer's own, so its champion is "Your champion". */
  isOwnEntry: boolean;
  /** The entry's guess of the final's total and what it counts ("points"), said under the middle; omitted, nothing is said. */
  tiebreaker?: { value: number | null; unit: string };
}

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
  | { kind: 'pick'; pressOf: (game: BracketGame, team: BracketTeam) => BracketPress }
  | { kind: 'seat'; onChooseSeat: (seasonSeatId: string) => void };

/** A game's lines by name, for a screen reader's name of the choice between them: "Duke vs Vermont". */
function matchupOf(lines: readonly BracketLine[]): string {
  return lines.map((line) => line.team?.name ?? line.openLabel).join(` ${displayString('word.matchupVs')} `);
}

function GameLines({ drawn, isMirrored, isTouchSize, mode }: { drawn: BracketDrawnGame; isMirrored: boolean; isTouchSize: boolean; mode: BracketMode }) {
  const { game } = drawn;
  const lineTestId = (kind: 'open' | 'team', id: string) => `bracket-game-${game.roundNumber}-${game.matchNumber}-${kind}-${id}`;
  const lines = drawn.lines.map((line, index) => {
    const side = index === 0 ? 'home' : 'away';
    const seatId = line.choosableSeatId;
    const opens = mode.kind === 'seat' && seatId !== null ? () => mode.onChooseSeat(seatId) : undefined;
    if (!line.team) {
      return (
        <TeamLine
          isMirrored={isMirrored}
          isOpen
          isTouchSize={isTouchSize}
          key={side}
          // A seat nobody holds yet says so; any other open line says whose winner fills it.
          name={opens ? displayString('page.contests.bracketEmptySeat') : line.openLabel}
          opens={opens}
          testId={lineTestId('open', side)}
        />
      );
    }
    const team = line.team;
    const testId = lineTestId('team', team.holderId);
    const drawnLine = (
      <TeamLine
        actualName={line.actualName}
        isMirrored={isMirrored}
        isTouchSize={isTouchSize}
        mark={line.mark}
        name={team.name}
        opens={opens}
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
function WinnerColumn({ isMirrored, isTouchSize, line, testId }: { isMirrored: boolean; isTouchSize: boolean; line: BracketLine | null; testId: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col justify-center" data-testid={testId}>
      {line?.team ? (
        <TeamLine actualName={line.actualName} isMirrored={isMirrored} isTouchSize={isTouchSize} mark={line.mark} name={line.team.name} seed={line.team.seedNumber} />
      ) : (
        <TeamLine isMirrored={isMirrored} isOpen isTouchSize={isTouchSize} name={displayString('page.contests.viewWinner')} />
      )}
    </div>
  );
}

/**
 * A run of a bracket's rounds side by side, each round a column whose games sit between the two
 * games that feed them, as on paper. Mirrored, the rounds run right to left toward the middle.
 */
function BracketTree({
  columnClassName,
  isMirrored = false,
  isTouchSize = false,
  mode,
  rounds,
  showHeaders,
  winner,
}: {
  /** A column's width: fixed on a desktop, an even share of the screen on a phone. */
  columnClassName: string;
  isMirrored?: boolean;
  /** Whether the lines are a phone's tap size. */
  isTouchSize?: boolean;
  mode: BracketMode;
  rounds: readonly BracketDrawnRound[];
  /** Each column's round name above it; a phone names them in its round row instead. */
  showHeaders: boolean;
  /** A last column holding the region's winner, with its test id; omitted, none. */
  winner?: { line: BracketLine | null; testId: string };
}) {
  return (
    <div className={`flex items-stretch gap-2 ${isMirrored ? 'flex-row-reverse' : ''}`}>
      {rounds.map((round) => (
        <div className={`flex flex-col ${columnClassName}`} data-testid={`bracket-round-${round.roundNumber}`} key={round.roundNumber}>
          {showHeaders ? (
            <div className="pb-1"><Text align={isMirrored ? 'right' : 'left'} as="div" variant="label">{round.label}</Text></div>
          ) : null}
          <div className="flex flex-1 flex-col">
            {round.games.map((drawn) => (
              <GameLines drawn={drawn} isMirrored={isMirrored} isTouchSize={isTouchSize} key={drawn.game.sportEventRoundMatchId} mode={mode} />
            ))}
          </div>
        </div>
      ))}
      {winner ? (
        <div className={`flex flex-col ${columnClassName}`}>
          <WinnerColumn isMirrored={isMirrored} isTouchSize={isTouchSize} line={winner.line} testId={winner.testId} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * The entry's champion (#1753, option A): our drawn trophy, "Your champion" and the team. The
 * bracket around it already shows the team's seed and region. Once the team is out the trophy
 * greys and the name is struck through in red. A seat a play-in feeds reads as the teams that may
 * come through it, as its line does.
 */
function BracketChampionCard({ champion, isOwnEntry }: { champion: BracketChampion; isOwnEntry: boolean }) {
  return (
    <Tile
      data-out={champion.isOut || undefined}
      data-testid="bracket-champion"
      padding="sm"
    >
      <div className="flex flex-col items-center gap-1 text-center">
        <TrophyMark isOut={champion.isOut} />
        <Text variant="label">{isOwnEntry ? displayString('page.contests.championYours') : displayString('page.contests.champion')}</Text>
        <Text
          size="lg"
          tone={champion.isOut ? 'danger' : 'default'}
          variant="display"
        >
          <span className={champion.isOut ? 'inline-flex items-center gap-1 align-top line-through' : undefined} data-testid="bracket-champion-name">
            {champion.isOut ? <X aria-label={displayString('page.contests.championOut')} size={16} strokeWidth={3} /> : null}
            {nameOnLine(champion.team, champion.fedSeat)}
          </span>
        </Text>
      </div>
    </Tile>
  );
}

/**
 * Where a bracket's regions meet (#1753): the first semifinal on the left, the second on the
 * right, and in the centre the final with the champion card under it, then the tiebreaker. The
 * middle of a desktop bracket and a phone's Final Four tab are the same drawing.
 */
function BracketMiddle({
  champion,
  columnClassName,
  isOwnEntry,
  isTouchSize = false,
  middle,
  mode,
  tiebreaker,
}: {
  champion: BracketChampion | null;
  columnClassName: string;
  isOwnEntry: boolean;
  isTouchSize?: boolean;
  middle: BracketGroup;
  mode: BracketMode;
  tiebreaker: BracketViewProps['tiebreaker'];
}) {
  const { finalRound, left, right } = splitMiddle(middle.rounds);
  return (
    <div className="flex flex-col items-center gap-4" data-testid="bracket-middle">
      <div className="flex w-full items-center justify-center gap-2">
        {left.length > 0 ? <BracketTree columnClassName={columnClassName} isTouchSize={isTouchSize} mode={mode} rounds={left} showHeaders /> : null}
        {finalRound ? (
          <div className={`flex flex-col gap-3 ${columnClassName}`}>
            <BracketTree columnClassName="min-w-0 flex-1" isTouchSize={isTouchSize} mode={mode} rounds={[finalRound]} showHeaders />
            {champion ? <BracketChampionCard champion={champion} isOwnEntry={isOwnEntry} /> : null}
          </div>
        ) : null}
        {right.length > 0 ? <BracketTree columnClassName={columnClassName} isMirrored isTouchSize={isTouchSize} mode={mode} rounds={right} showHeaders /> : null}
      </div>
      {tiebreaker ? (
        <Text as="div" data-testid="bracket-view-tiebreaker" size="sm" variant="meta">
          {tiebreaker.value === null
            ? displayString('page.contests.layoutNoTiebreaker')
            : displayString('page.contests.layoutTiebreaker', { value: tiebreaker.value, unit: tiebreaker.unit })}
        </Text>
      ) : null}
    </div>
  );
}

type DrawnBracketProps = Omit<BracketViewProps, 'games' | 'mode'> & { drawing: BracketDrawing; mode: BracketMode };

const VIEW: BracketMode = { kind: 'view' };

/**
 * The whole bracket on a desktop (#1753): the first and third regions on the left, the second
 * and fourth mirrored on the right, and where they meet the semifinals, the final, the champion
 * and the tiebreaker. Wider than its column, it scrolls sideways inside itself.
 */
function DesktopBracket({ champion, drawing, isOwnEntry, mode, tiebreaker }: DrawnBracketProps) {
  const { left, right } = bracketHalves(drawing.regions);
  const half = (groups: BracketGroup[], isMirrored: boolean) => (groups.length > 0 ? (
    <div className="flex flex-col gap-6">
      {groups.map((group) => (
        <section aria-label={group.label} className="flex flex-col gap-2" data-testid={`bracket-region-${group.label}`} key={group.seedGroupId ?? group.label}>
          <Text align={isMirrored ? 'right' : 'left'} size="sm" variant="label">{group.label}</Text>
          <BracketTree columnClassName={DESKTOP_COLUMN} isMirrored={isMirrored} mode={mode} rounds={group.rounds} showHeaders />
        </section>
      ))}
    </div>
  ) : null);
  return (
    // A box that scrolls cuts whatever is drawn outside its lines, so it keeps room at its edges for a line's focus ring.
    <div className="relative overflow-x-auto p-1 pb-2" data-layout="desktop" data-testid="bracket-board">
      <div className="mx-auto flex w-max items-center gap-6">
        {half(left, false)}
        {drawing.middle ? (
          <BracketMiddle
            champion={champion}
            columnClassName={DESKTOP_COLUMN}
            isOwnEntry={isOwnEntry}
            middle={drawing.middle}
            mode={mode}
            tiebreaker={tiebreaker}
          />
        ) : null}
        {half(right, true)}
      </div>
    </div>
  );
}

/**
 * One region on a phone: two rounds side by side plus the region's winner once the last round is
 * on screen, under a row of round names. The rounds on screen read as plain names; the round just
 * off screen on either side is a link that moves to it, as a swipe does. A link names its round
 * in full; where the row is tight, the names on screen wrap onto a second line instead.
 */
function PhoneRegion({ currentRoundNumber, group, isTouchSize, mode }: { currentRoundNumber: number | null; group: BracketGroup; isTouchSize: boolean; mode: BracketMode }) {
  const [start, setStart] = useState(() => firstRoundShown(group.rounds, currentRoundNumber));
  const touchStartX = useRef<number | null>(null);
  const lastStart = Math.max(group.rounds.length - PHONE_ROUNDS_SHOWN, 0);
  const shown = group.rounds.slice(start, start + PHONE_ROUNDS_SHOWN);
  const before = start > 0 ? group.rounds[start - 1] : null;
  const after = start < lastStart ? group.rounds[start + PHONE_ROUNDS_SHOWN] : null;
  const showsWinner = start === lastStart;
  const move = (step: number) => setStart((current) => Math.min(Math.max(current + step, 0), lastStart));
  return (
    <div className="flex flex-col gap-2">
      <nav aria-label={displayString('page.contests.viewRounds', { group: group.label })} className="flex items-center gap-2" data-testid="bracket-round-nav">
        {before ? (
          <Button placement={{ noShrink: true }} data-testid="bracket-round-nav-back" onClick={() => move(-1)} size="xs" type="button" variant="link">
            <ChevronLeft aria-hidden size={14} />
            {before.label}
          </Button>
        ) : null}
        {shown.map((round) => (
          <Text data-testid="bracket-round-nav-shown" key={round.roundNumber} variant="label">{round.label}</Text>
        ))}
        {showsWinner ? <Text variant="label">{displayString('page.contests.viewWinner')}</Text> : null}
        {after ? (
          <Button placement={{ atRowEnd: true, noShrink: true }} data-testid="bracket-round-nav-next" onClick={() => move(1)} size="xs" type="button" variant="link">
            {after.label}
            <ChevronRight aria-hidden size={14} />
          </Button>
        ) : null}
      </nav>
      <div
        data-testid="bracket-region-rounds"
        onTouchEnd={(event) => {
          const from = touchStartX.current;
          touchStartX.current = null;
          const to = event.changedTouches.length > 0 ? event.changedTouches[0].clientX : null;
          if (from === null || to === null || Math.abs(to - from) < SWIPE_PX) return;
          // A swipe to the left brings the later rounds in, as turning a page does.
          move(to < from ? 1 : -1);
        }}
        onTouchStart={(event) => {
          touchStartX.current = event.touches.length > 0 ? event.touches[0].clientX : null;
        }}
      >
        <BracketTree
          columnClassName={PHONE_COLUMN}
          isTouchSize={isTouchSize}
          mode={mode}
          rounds={shown}
          showHeaders={false}
          winner={showsWinner ? { line: group.winner, testId: 'bracket-region-winner' } : undefined}
        />
      </div>
    </div>
  );
}

/**
 * The bracket on a phone (#1753): one part at a time, each region and then where the regions
 * meet. Up to four parts take the section switch and more take the filter picker. A bracket with
 * no regions is that middle alone. Where lines are pressed, they are a phone's tap size.
 */
function PhoneBracket({ champion, currentRoundNumber, drawing, isOwnEntry, mode, tiebreaker }: DrawnBracketProps) {
  const [chosen, setChosen] = useState('region-0');
  const isTouchSize = mode.kind !== 'view';
  const middle = drawing.middle ? (
    <div className="relative overflow-x-auto p-1">
      <BracketMiddle
        champion={champion}
        columnClassName={PHONE_COLUMN}
        isOwnEntry={isOwnEntry}
        isTouchSize={isTouchSize}
        middle={drawing.middle}
        mode={mode}
        tiebreaker={tiebreaker}
      />
    </div>
  ) : null;
  if (drawing.regions.length === 0) {
    return <div data-layout="phone" data-testid="bracket-board">{middle}</div>;
  }
  const parts = [
    ...drawing.regions.map((group, index) => ({ label: group.label, value: `region-${index}`, testId: `bracket-tab-region-${index}` })),
    ...(drawing.middle ? [{ label: drawing.middle.label, value: 'middle', testId: 'bracket-tab-middle' }] : []),
  ];
  // A refreshed bracket may hold fewer regions than the one the choice was made on.
  const shown = parts.some((part) => part.value === chosen) ? chosen : 'region-0';
  const group = drawing.regions.find((_, index) => shown === `region-${index}`);
  return (
    <div className="flex flex-col gap-3" data-layout="phone" data-testid="bracket-board">
      {parts.length > MAX_SWITCH_PARTS
        ? <FilterPicker label={displayString('page.contests.viewRegion')} onChange={setChosen} options={parts} testId="bracket-part-picker" value={shown} />
        : parts.length > 1 ? <div><ViewFilter aria-label={displayString('page.contests.viewRegions')} onChange={setChosen} options={parts} value={shown} /></div> : null}
      {group ? <PhoneRegion currentRoundNumber={currentRoundNumber} group={group} isTouchSize={isTouchSize} key={shown} mode={mode} /> : middle}
    </div>
  );
}

/**
 * One bracket drawing everywhere a bracket is shown (#1753): the pick page, where pressing a team
 * picks it, an entry's result and the setup preview. A page hands it the games the API sent and
 * the facts the API says of them, and it arranges the rest: the whole bracket on a desktop, one
 * region at a time on a phone.
 */
export function BracketView({ games, mode = VIEW, ...bracket }: BracketViewProps) {
  const isWide = useMediaQuery(WIDE_SCREEN_QUERY);
  const drawing = drawBracket(games);
  return isWide ? <DesktopBracket {...bracket} drawing={drawing} mode={mode} /> : <PhoneBracket {...bracket} drawing={drawing} mode={mode} />;
}
