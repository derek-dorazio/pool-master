import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { GameSidePickRefusal, MatchStatus, PickOutcome, SurvivorWeekOutcome } from '@poolmaster/contract';
import { Lock } from 'lucide-react';
import type { ReactNode } from 'react';
import type { WriteRequest } from '@/lib/api-writes';
import {
  Chip,
  cn,
  EnumBadge,
  formatDateTimeDisplay,
  InlinePair,
  LockedChoice,
  PickChoice,
  PickChoiceSet,
  Text,
  useDisplayPreferences,
  type PickAction,
  type PickNumber,
  type TrialPickNumber,
} from '@/features/shared/ui';
import { formatPoints } from './bracket-layout';
import { EventScheduleChip } from './event-schedule-chip';

/** What a press on a side does: the pick it saves, or a setup preview's trial, which saves nothing. Each may carry the number saved with the pick. */
export type GameSidePress<TAnswer = never, TRequest = never, TShown = undefined> =
  | { pick: PickAction<TAnswer, TRequest, TShown>; trial?: undefined; number?: GameSideNumber<PickNumber<TRequest>> }
  | { pick?: undefined; trial: { choose: () => void; isHeld: boolean }; number?: GameSideNumber<TrialPickNumber> };

/** A pick's number as the card takes it: the card gives it its test id. */
type GameSideNumber<TNumber> = Omit<TNumber, 'testId'>;

/** One side of the game. */
export interface GameSide<TAnswer = never, TRequest = never, TShown = undefined> {
  /** What the side is picked as: its field row. Its test ids end with it. */
  id: string;
  name: string;
  /** Its team's rank in the week's poll, drawn before the name. */
  pollRank?: number | null;
  /** The points spread the side plays at ("-3.5"), drawn after the name. */
  spread?: string | null;
  /** Whether it is the entry's pick, as the API last said. */
  isChosen: boolean;
  /** Why it cannot be picked though the game takes picks, as the API answers it: shown on the side, which then takes no press. */
  pickRefusal?: GameSidePickRefusal | null;
  /** The week it was used in, as the API names it, with a refusal that has one: "Used · Week 11". */
  usedIn?: string | null;
  /** What pressing it does. Left out, the side is a line to read, marked when chosen. */
  press?: GameSidePress<TAnswer, TRequest, TShown>;
  /** The number the pick was saved with, on a side that takes no press: a value, or null for none given. Left out where picks carry none. */
  savedNumber?: number | null;
}

/** How the pick stands, in the enum the API sent it in: a survivor week reads its own. */
export type GameCardOutcome =
  | { enum: 'PickOutcome'; value: PickOutcome; points: number | null }
  | { enum: 'SurvivorWeekOutcome'; value: SurvivorWeekOutcome };

export interface GameCardProps<TAnswer = never, TRequest = never, TShown = undefined> {
  /** The card's own; every id inside it starts with this one. */
  testId: string;
  /** When the game starts, an ISO time; drawn in the viewer's time zone. */
  startsAt: string;
  /** The line naming the game: "BUF at KC". */
  matchup: string;
  /** The game's schedule status. Only one not going ahead as scheduled is drawn: Postponed, Cancelled. */
  status: MatchStatus;
  /** Whether the game's pick has locked, and when it does: "Locked", "Locks Sun 1:00 PM", or nothing while it has no lock time. */
  lock: { isLocked: boolean; locksAt: string | null };
  /** The game whose total the week's tiebreaker guesses. */
  isTiebreakerGame?: boolean;
  /** Set on a game outside a ranked week's slate: the top N no team of it is in. */
  notInSlate?: { topN: number } | null;
  /** How the pick stands, as the API sends it once it may be shown. Left out or null, nothing is drawn. */
  outcome?: GameCardOutcome | null;
  /** The two sides in the order a schedule names them, or three where a tie can be picked (the tie second). Null is a side not known yet. */
  sides: readonly (GameSide<TAnswer, TRequest, TShown> | null)[];
  /**
   * What the game's own pick is called for a screen reader ("Bills at Chiefs"), when its sides are
   * one answer. Left out where they are read-only, or where the answer is among more games than
   * this one: the page's `PickChoiceSet` then stands around the list of cards.
   */
  pickName?: string;
  /** One line under the sides, such as the saved tiebreaker. */
  footnote?: string | null;
  /** `compact` is a tighter box, for several to a row. */
  density?: 'compact' | 'roomy';
}

/**
 * One real game with its sides, picked or shown: a pick'em, confidence, survivor or
 * against-the-spread week. The page passes what the API says of the game; the card owns how it is
 * drawn: the kickoff and matchup, the markers in one fixed order (schedule status, tiebreaker
 * game, not in the slate, the lock, the outcome), the sides beside each other, stacked on a phone,
 * and the number saved with a pick at the end of the picked team's row. It reads and saves
 * nothing itself: a side with `press` is the shared `PickChoice`, which owns the save. It is a
 * list item, so it stands in a list.
 *
 * Use it for: a game on a pick screen, an entry's own or another member's to read.
 *
 * Do not use it for: one participant picked from a long field (the pick row); a bracket's seat
 * (the bracket's own card); a score with nothing to pick (`SimpleTable`, `DataGrid`); a squares box.
 */
export function GameCard<TAnswer = never, TRequest extends WriteRequest = never, TShown = undefined>({
  density = 'roomy',
  footnote,
  isTiebreakerGame = false,
  lock,
  matchup,
  notInSlate,
  outcome,
  pickName,
  sides,
  startsAt,
  status,
  testId,
}: GameCardProps<TAnswer, TRequest, TShown>) {
  const displayPreferences = useDisplayPreferences();
  const drawnSides = (
    <div className={cn('grid gap-2', sides.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2')}>
      {sides.map((side, index) => (side === null
        ? <SideToBeDecided key={index} />
        : <GameSideLine key={side.id} side={side} testId={testId} />))}
    </div>
  );
  return (
    <li
      className={cn('rounded-lg border border-border bg-background', density === 'compact' ? 'space-y-2 p-3' : 'space-y-3 p-4')}
      data-testid={testId}
    >
      <Text as="div" variant="caption">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span data-testid={`${testId}-kickoff`}>{formatDateTimeDisplay(startsAt, displayPreferences)}</span>
          <span className="flex flex-wrap items-center gap-2">
            <EventScheduleChip status={status} testId={`${testId}-schedule`} />
            {isTiebreakerGame ? <Chip data-testid={`${testId}-tiebreaker-game`} tone="info">{displayString('page.contests.gamesTiebreakerGame')}</Chip> : null}
            {notInSlate ? <Chip data-testid={`${testId}-not-in-slate`} tone="neutral">{displayString('page.contests.notInSlate', { topN: notInSlate.topN })}</Chip> : null}
            {lock.isLocked ? (
              <InlinePair testId={`${testId}-locked`}>
                <Lock aria-hidden size={13} />
                {displayString('page.contests.gamesLocked')}
              </InlinePair>
            ) : lock.locksAt !== null ? (
              <span data-testid={`${testId}-locks`}>{displayString('page.contests.gamesLocksAt', { when: formatDateTimeDisplay(lock.locksAt, displayPreferences) })}</span>
            ) : null}
            {outcome ? <OutcomeBadge outcome={outcome} testId={`${testId}-outcome`} /> : null}
          </span>
        </div>
      </Text>
      <Text as="p" data-testid={`${testId}-matchup`} variant="caption">{matchup}</Text>
      {pickName === undefined ? drawnSides : <PickChoiceSet label={pickName} selects="one">{drawnSides}</PickChoiceSet>}
      {footnote ? <Text as="p" data-testid={`${testId}-footnote`}>{footnote}</Text> : null}
    </li>
  );
}

/** Correct with the points it earned ("Correct · 4 pts"), or a survivor's week in its short words ("Out"). */
function OutcomeBadge({ outcome, testId }: { outcome: GameCardOutcome; testId: string }) {
  if (outcome.enum === 'SurvivorWeekOutcome') return <EnumBadge enum="SurvivorWeekOutcome" short testId={testId} value={outcome.value} />;
  return <EnumBadge detail={outcome.points === null ? undefined : formatPoints(outcome.points)} enum="PickOutcome" testId={testId} value={outcome.value} />;
}

/** The dashed line standing in for a side not known yet, the height of a choice. */
function SideToBeDecided() {
  return (
    <div className="flex h-9 items-center rounded-lg border border-dashed border-border px-3">
      <Text variant="meta">{displayString('page.contests.gamesToBeDecided')}</Text>
    </div>
  );
}

function GameSideLine<TAnswer, TRequest extends WriteRequest, TShown>({ side, testId }: { side: GameSide<TAnswer, TRequest, TShown>; testId: string }) {
  const { isChosen, press, savedNumber } = side;
  const sideTestId = `${testId}-team-${side.id}`;
  if (press === undefined) {
    return (
      <NumberedLine number={isChosen && savedNumber !== undefined ? <SavedNumber testId={`${testId}-confidence-value`} value={savedNumber} /> : null}>
        <LockedChoice chosenLabel={displayString('page.contests.optionPicked')} isChosen={isChosen} testId={sideTestId}>
          <SideName side={side} testId={testId} />
        </LockedChoice>
      </NumberedLine>
    );
  }
  const shared = { isChosen, testId: sideTestId, unavailable: sideRefusalWords(side) };
  const name = <SideName side={side} testId={testId} />;
  const numberTestId = `${testId}-confidence`;
  return press.trial === undefined
    ? <PickChoice {...shared} number={press.number && { ...press.number, testId: numberTestId }} pick={press.pick}>{name}</PickChoice>
    : <PickChoice {...shared} number={press.number && { ...press.number, testId: numberTestId }} trial={press.trial}>{name}</PickChoice>;
}

/** Why the side takes no press, in words: with the week it names, "Used · Week 11". */
function sideRefusalWords({ pickRefusal, usedIn }: Pick<GameSide, 'pickRefusal' | 'usedIn'>): string | undefined {
  if (!pickRefusal) return undefined;
  return usedIn ? displayString('page.contests.optionUsed', { where: usedIn }) : enumLabel('GameSidePickRefusal', pickRefusal);
}

function NumberedLine({ children, number }: { children: ReactNode; number: ReactNode }) {
  return number === null ? children : <div className="grid grid-cols-[minmax(0,1fr)_auto] items-stretch gap-2">{children}{number}</div>;
}

/** The number a pick was saved with, once it can no longer change: where the control stood. */
function SavedNumber({ testId, value }: { testId: string; value: number | null }) {
  return (
    <div className="flex items-center justify-center rounded-md border border-border px-3">
      <Text data-testid={testId} variant="value">
        {value === null ? displayString('page.contests.gamesNotRanked') : displayString('page.contests.gamesConfidenceValue', { n: value })}
      </Text>
    </div>
  );
}

/** The side's name with its poll rank before it and its spread after: the name gives way on a narrow line, the figures never do. */
function SideName({ side, testId }: { side: Pick<GameSide, 'id' | 'name' | 'pollRank' | 'spread'>; testId: string }) {
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      {side.pollRank == null ? null : (
        <span className="shrink-0"><Text data-testid={`${testId}-rank-${side.id}`} variant="caption">{displayString('page.contests.pollRank', { rank: side.pollRank })}</Text></span>
      )}
      <span className="truncate">{side.name}</span>
      {side.spread == null ? null : (
        <span className="shrink-0"><Text data-testid={`${testId}-spread-${side.id}`} size="xs" tone="muted" variant="value">{side.spread}</Text></span>
      )}
    </span>
  );
}
