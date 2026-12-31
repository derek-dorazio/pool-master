import { displayString } from '@poolmaster/contract/display-strings';
import { Lock } from 'lucide-react';
import { PickEmMode, PickOutcome } from '@poolmaster/contract';
import type { ReactNode } from 'react';
import type { WriteRequest } from '@/lib/api-writes';
import {
  Chip,
  EnumBadge,
  formatDateTimeDisplay,
  FormField,
  Notice,
  PickChoiceSet,
  Select,
  Text,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { formatPoints } from './bracket-layout';
import { EmptyPickSlot } from './empty-pick-slot';
import { EventScheduleChip } from './event-schedule-chip';
import { GameCard } from './game-card';
import { matchupLine } from './pick-em-board';
import { PickedLine, PickOption, type GameSidePress } from './pick-option';
import { confidenceOptions, describeMatchup, gameTeams, isSurvivorWeek, teamPollRank, teamUsedInWeek, teamSpread, type PickEmGame, type PickEmTeam, type PickEmWeek } from './pick-em-week';

/**
 * How a pick stands against its game. A survivor pick reads its week as the API decides it
 * (#1992): Survived, Life lost, Out (the short form of Eliminated) or Pending. Any other pick
 * reads its outcome, a correct one with the points it earned: "Correct · 4 pts".
 */
function PickOutcomeBadge({ gamePicks, pick, testId }: { gamePicks: PickEmWeek; pick: NonNullable<PickEmGame['pick']>; testId: string }) {
  if (pick.outcome === null) return null;
  if (isSurvivorWeek(gamePicks) && pick.survivorOutcome !== null) {
    return <EnumBadge enum="SurvivorWeekOutcome" short testId={testId} value={pick.survivorOutcome} />;
  }
  const points = pick.outcome === PickOutcome.CORRECT && pick.points !== null ? formatPoints(pick.points) : undefined;
  return <EnumBadge detail={points} enum="PickOutcome" testId={testId} value={pick.outcome} />;
}

/**
 * The team's name, with its poll rank before it in a ranked pick'em (#2165), and its spread beside
 * it when the pool is scored against the spread (#720).
 */
function TeamName({ game, spread, team }: { game: PickEmGame; spread: string | null; team: PickEmTeam }) {
  const pollRank = teamPollRank(game, team);
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      {pollRank === null ? null : (
        <Text className="shrink-0" data-testid={`pick-em-game-${game.roundNumber}-${game.matchNumber}-rank-${team.sportEventParticipantId}`} variant="caption">
          {displayString('page.contests.pollRank', { rank: pollRank })}
        </Text>
      )}
      <span className="truncate">{team.name}</span>
      {spread === null ? null : (
        <Text className="shrink-0 tabular-nums" data-testid={`pick-em-game-${game.roundNumber}-${game.matchNumber}-spread-${team.sportEventParticipantId}`} variant="caption">
          {spread}
        </Text>
      )}
    </span>
  );
}

/** A confidence pool's value for the game's pick: chosen while the game can change, shown after. */
function ConfidenceValue({
  canChange,
  game,
  gamePicks,
  isBusy,
  onChange,
}: {
  canChange: boolean;
  game: PickEmGame;
  /** The week, for its game count and the values its games already kicked off hold. */
  gamePicks: PickEmWeek;
  isBusy: boolean;
  onChange: (game: PickEmGame, value: number | null) => void;
}) {
  const value = game.pick?.confidence ?? null;
  if (!canChange || !game.pick) {
    return game.pick ? (
      <Text as="p" data-testid={`pick-em-game-${game.roundNumber}-${game.matchNumber}-confidence-value`}>
        {value === null ? displayString('page.contests.gamesNotRanked') : displayString('page.contests.gamesConfidenceValue', { n: value })}
      </Text>
    ) : null;
  }
  return (
    <FormField label={displayString('page.contests.gamesConfidence')}>
      <Select
        data-testid={`pick-em-game-${game.roundNumber}-${game.matchNumber}-confidence`}
        disabled={isBusy}
        onChange={(event) => onChange(game, event.target.value === '' ? null : Number(event.target.value))}
        value={value === null ? '' : String(value)}
      >
        <option value="">{displayString('page.contests.gamesChooseValue')}</option>
        {confidenceOptions(gamePicks, game).map((option) => (
          <option key={option} value={option}>{option}</option>
        ))}
      </Select>
    </FormField>
  );
}

/**
 * A game's two sides, side by side. In a pick'em week each game is its own answer, so its sides
 * are a set that takes one; a survivor week's one answer is among every game's teams, so the week
 * is the set and the game only lays its sides out.
 */
function GameSides({ children, game, isOwnSet }: { children: ReactNode; game: PickEmGame; isOwnSet: boolean }) {
  const sides = <div className="grid gap-2 sm:grid-cols-2">{children}</div>;
  return isOwnSet ? <PickChoiceSet label={describeMatchup(game)} selects="one">{sides}</PickChoiceSet> : sides;
}

/** The week a survivor team was used in, as the API names it ("Week 11", a playoff's round), or null for a team the entry has not used (#2634). */
function usedWeekName(gamePicks: PickEmWeek, team: PickEmTeam): string | null {
  return teamUsedInWeek(gamePicks, team)?.name ?? null;
}

/** What a press on a team does: the page's saving pick, or the setup preview's trial. */
type PressOf<TAnswer, TRequest, TShown> = (game: PickEmGame, team: PickEmTeam) => GameSidePress<TAnswer, TRequest, TShown>;

function PickEmGameCard<TAnswer, TRequest extends WriteRequest, TShown>({
  canChange,
  game,
  gamePicks,
  isRankHeld,
  onConfidence,
  pressOf,
}: {
  canChange: boolean;
  game: PickEmGame;
  gamePicks: PickEmWeek;
  isRankHeld: boolean;
  onConfidence: (game: PickEmGame, value: number | null) => void;
  pressOf: PressOf<TAnswer, TRequest, TShown>;
}) {
  const displayPreferences = useDisplayPreferences();
  // A game outside a ranked pick'em's slate takes no pick and counts for nothing (#2165).
  const choosable = canChange && !game.locked && game.inSlate;
  const pickedId = game.pick?.sportEventParticipantId ?? null;
  // A pick is only marked against the result once its game is under way.
  const markedPick = game.locked ? game.pick : null;
  const isTiebreakerGame = game.sportEventRoundMatchId === gamePicks.tiebreakerMatchId;
  const tiebreakerShown = gamePicks.tiebreakerValue !== null;
  return (
    <GameCard
      aside={(
        <>
          <EventScheduleChip status={game.status} testId={`pick-em-game-${game.roundNumber}-${game.matchNumber}-schedule`} />
          {isTiebreakerGame ? <Chip tone="info">{displayString('page.contests.gamesTiebreakerGame')}</Chip> : null}
          {!game.inSlate && gamePicks.slate?.setAt != null ? (
            <Chip data-testid={`pick-em-game-${game.roundNumber}-${game.matchNumber}-not-in-slate`} tone="neutral">{displayString('page.contests.notInSlate', { topN: gamePicks.slate.rankedTopN })}</Chip>
          ) : null}
          {game.locked ? (
            <span className="inline-flex items-center gap-1" data-testid={`pick-em-game-${game.roundNumber}-${game.matchNumber}-locked`}>
              <Lock aria-hidden size={13} />
              {displayString('page.contests.gamesLocked')}
            </span>
          ) : game.locksAt ? (
            <span data-testid={`pick-em-game-${game.roundNumber}-${game.matchNumber}-locks`}>
              {displayString('page.contests.gamesLocksAt', { when: formatDateTimeDisplay(game.locksAt, displayPreferences) })}
            </span>
          ) : null}
          {markedPick ? <PickOutcomeBadge gamePicks={gamePicks} pick={markedPick} testId={`pick-em-game-${game.roundNumber}-${game.matchNumber}-outcome`} /> : null}
        </>
      )}
      label={<span data-testid={`pick-em-game-${game.roundNumber}-${game.matchNumber}-kickoff`}>{formatDateTimeDisplay(game.kickoff, displayPreferences)}</span>}
      testId={`pick-em-game-${game.roundNumber}-${game.matchNumber}`}
    >
      {/* Who is at home, by the function the contest page names the game with (#3459). */}
      <Text as="p" data-testid={`pick-em-game-${game.roundNumber}-${game.matchNumber}-matchup`} variant="caption">
        {matchupLine(game)}
      </Text>
      <GameSides game={game} isOwnSet={choosable && !isSurvivorWeek(gamePicks)}>
        {gameTeams(game).map((team, index) => {
          if (!team) {
            return <EmptyPickSlot key={index}>{displayString('page.contests.gamesToBeDecided')}</EmptyPickSlot>;
          }
          const isPicked = team.sportEventParticipantId === pickedId;
          const spread = teamSpread(gamePicks, game, team);
          const testId = `pick-em-game-${game.roundNumber}-${game.matchNumber}-team-${team.sportEventParticipantId}`;
          return choosable ? (
            <PickOption
              isPicked={isPicked}
              key={team.sportEventParticipantId}
              press={pressOf(game, team)}
              testId={testId}
              usedIn={usedWeekName(gamePicks, team)}
            >
              <TeamName game={game} spread={spread} team={team} />
            </PickOption>
          ) : (
            <PickedLine isPicked={isPicked} key={team.sportEventParticipantId} testId={testId}>
              <TeamName game={game} spread={spread} team={team} />
            </PickedLine>
          );
        })}
      </GameSides>
      {gamePicks.mode === PickEmMode.CONFIDENCE && game.inSlate ? (
        <ConfidenceValue canChange={choosable} game={game} gamePicks={gamePicks} isBusy={isRankHeld} onChange={onConfidence} />
      ) : null}
      {/* While the game can be picked, its tiebreaker is typed in the Name and submit card (#1769). */}
      {isTiebreakerGame && !choosable ? (
        <Text as="p" data-testid="pick-em-tiebreaker-summary">
          {tiebreakerShown ? displayString('page.contests.gamesTiebreakerSaved', { n: gamePicks.tiebreakerValue ?? '' }) : displayString('page.contests.entryNoTiebreaker')}
        </Text>
      ) : null}
    </GameCard>
  );
}

/**
 * A pick'em week's games in kickoff order (#718): a tap on a team picks it, a confidence pool
 * ranks each pick, and the tiebreaker game is marked (its number is typed in the Name and submit card). A pool that takes tie picks (#792)
 * offers the tie between the two teams. In a survivor week (#719) the tap
 * replaces the entry's one pick, and a team it used in another week can't be tapped. A game that has kicked off is locked
 * and marked against its result.
 */
export function PickEmGames<TAnswer = never, TRequest extends WriteRequest = never, TShown = undefined>({
  canChange,
  gamePicks,
  isRankHeld,
  onConfidence,
  pressOf,
}: {
  /** Whether the viewer may change this week now: their own entry, before its games lock. */
  canChange: boolean;
  gamePicks: PickEmWeek;
  /** A write the confidence value waits for is on its way. */
  isRankHeld: boolean;
  onConfidence: (game: PickEmGame, value: number | null) => void;
  /** What a press on a team does: the pick it saves, or a setup preview's trial. */
  pressOf: PressOf<TAnswer, TRequest, TShown>;
}) {
  // The API sends the week's games in the order the screen lists them (#3140).
  const games = gamePicks.games;
  if (games.length === 0) {
    return <Text as="p" data-testid="pick-em-no-games" variant="meta">{displayString('page.contests.gamesNoGames')}</Text>;
  }
  const { slate } = gamePicks;
  const list = (
    <ul className="grid gap-3 lg:grid-cols-2" data-testid="pick-em-games">
      {games.map((game) => (
        <PickEmGameCard
          canChange={canChange}
          game={game}
          gamePicks={gamePicks}
          isRankHeld={isRankHeld}
          key={game.sportEventRoundMatchId}
          onConfidence={onConfidence}
          pressOf={pressOf}
        />
      ))}
    </ul>
  );
  return (
    <>
    {slate !== null && slate.setAt === null ? (
      <Notice className="mb-3" data-testid="pick-em-slate-waiting" tone="info">
        {displayString('page.contests.slateWaiting', { topN: slate.rankedTopN })}
      </Notice>
    ) : null}
    {slate !== null && slate.setAt !== null ? (
      <Text as="p" className="mb-3" data-testid="pick-em-slate-set" variant="meta">
        {displayString('page.contests.slateSet', { count: gamePicks.gameCount, topN: slate.rankedTopN })}
      </Text>
    ) : null}
    {/* A survivor week takes one team among all its games, so the week is the one set. */}
    {canChange && isSurvivorWeek(gamePicks)
      ? <PickChoiceSet label={displayString('page.contests.pickEmPickAWinner')} selects="one">{list}</PickChoiceSet>
      : list}
    </>
  );
}
