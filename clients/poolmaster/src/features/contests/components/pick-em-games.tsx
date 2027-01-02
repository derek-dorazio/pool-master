import { displayString } from '@poolmaster/contract/display-strings';
import { PickEmMode, PickOutcome } from '@poolmaster/contract';
import type { WriteRequest } from '@/lib/api-writes';
import { Notice, PickChoiceSet, Text } from '@/features/shared/ui';
import { GameCard, type GameCardOutcome, type GameSide, type GameSidePress } from './game-card';
import { pickGameName, teamPollRank, teamSpread, type PickEmGame, type PickEmSide, type PickEmTeam, type PickEmWeek, type PickHolder } from '../pick-em-week';
import { gameNameLine, sideTeamLabel } from '@/lib/game-names';

/**
 * How a pick stands, as the API sends it once its game has locked. A survivor pick reads its week
 * as the API decides it (#1992); any other its outcome, a correct one with the points it earned.
 */
function pickOutcome(pick: PickEmGame['pick']): GameCardOutcome | null {
  if (pick === null || pick.outcome === null) return null;
  if (pick.survivorOutcome !== null) return { enum: 'SurvivorWeekOutcome', value: pick.survivorOutcome };
  return { enum: 'PickOutcome', value: pick.outcome, points: pick.outcome === PickOutcome.CORRECT ? pick.points : null };
}

/** What a press on a game's side does, the page's saving pick or the setup preview's trial. It is given the side's team and the holder the API says a pick of the side names, which the press sends back. */
type PressOf<TAnswer, TRequest, TShown> = (game: PickEmGame, team: PickEmTeam, holder: PickHolder) => GameSidePress<TAnswer, TRequest, TShown>;

/** A game's side as the card draws it; null while its team is not known. */
function gameSide<TAnswer, TRequest, TShown>(gamePicks: PickEmWeek, game: PickEmGame, side: PickEmSide, pressOf: PressOf<TAnswer, TRequest, TShown>): GameSide<TAnswer, TRequest, TShown> | null {
  const team = side.predictedTeam;
  if (team === null) return null;
  return {
    id: team.sportEventParticipantId,
    name: team.name,
    pollRank: teamPollRank(game, team),
    spread: teamSpread(gamePicks, game, team),
    isChosen: side.sideNumber === game.pick?.sideNumber,
    pickRefusal: side.pickRefusal,
    usedIn: side.usedInSlot?.name,
    press: game.canPick && side.pickHolder !== null ? pressOf(game, team, side.pickHolder) : undefined,
    savedNumber: gamePicks.mode === PickEmMode.CONFIDENCE ? game.pick?.confidence ?? null : undefined,
  };
}

/** The saved tiebreaker on its game, once it is no longer typed in the Name and submit card (#1769). */
function savedTiebreaker({ tiebreakerValue }: Pick<PickEmWeek, 'tiebreakerValue'>): string {
  return tiebreakerValue === null ? displayString('page.contests.entryNoTiebreaker') : displayString('page.contests.gamesTiebreakerSaved', { n: tiebreakerValue });
}

/**
 * A pick'em week's games in kickoff order (#718), each a `GameCard`: a tap on a team picks it, a
 * confidence pool ranks each pick on its team, and the tiebreaker game is marked (its number is
 * typed in the Name and submit card). In a survivor week (#719) the tap replaces the entry's one
 * pick, and a team it used in another week can't be tapped. The API says which games take a pick,
 * and marks a locked one against its result.
 */
export function PickEmGames<TAnswer = never, TRequest extends WriteRequest = never, TShown = undefined>({ gamePicks, isOneSet, pressOf }: {
  gamePicks: PickEmWeek;
  /** Whether the week takes one team among all its games, as a survivor's does, so the week is the one set; otherwise each game is its own. */
  isOneSet: boolean;
  /** What a press on a team does: the pick it saves, or a setup preview's trial. */
  pressOf: PressOf<TAnswer, TRequest, TShown>;
}) {
  // The API sends the week's games in the order the screen lists them (#3140), and each game's sides in the order a schedule names them (#4406).
  const { games, slate } = gamePicks;
  if (games.length === 0) {
    return <Text as="p" data-testid="pick-em-no-games" variant="meta">{displayString('page.contests.gamesNoGames')}</Text>;
  }
  const list = (
    <ul className="grid gap-3 lg:grid-cols-2" data-testid="pick-em-games">
      {games.map((game) => {
        const isTiebreakerGame = game.sportEventRoundMatchId === gamePicks.tiebreakerMatchId;
        return (
          <GameCard
            footnote={isTiebreakerGame && !game.canPick ? savedTiebreaker(gamePicks) : null}
            isTiebreakerGame={isTiebreakerGame}
            key={game.sportEventRoundMatchId}
            lock={{ isLocked: game.locked, locksAt: game.locksAt }}
            matchup={gameNameLine(game, sideTeamLabel)}
            notInSlate={!game.inSlate && slate !== null && slate.setAt !== null ? { topN: slate.rankedTopN } : null}
            outcome={pickOutcome(game.pick)}
            pickName={game.canPick && !isOneSet ? pickGameName(game) : undefined}
            sides={game.sides.map((side) => gameSide(gamePicks, game, side, pressOf))}
            startsAt={game.kickoff}
            status={game.status}
            testId={`pick-em-game-${game.roundNumber}-${game.matchNumber}`}
          />
        );
      })}
    </ul>
  );
  return (
    <>
    {slate !== null && slate.setAt === null ? (
      <div className="mb-3">
        <Notice data-testid="pick-em-slate-waiting" tone="info">
          {displayString('page.contests.slateWaiting', { topN: slate.rankedTopN })}
        </Notice>
      </div>
    ) : null}
    {slate !== null && slate.setAt !== null ? (
      <div className="mb-3">
        <Text as="p" data-testid="pick-em-slate-set" variant="meta">
          {displayString('page.contests.slateSet', { count: gamePicks.gameCount, topN: slate.rankedTopN })}
        </Text>
      </div>
    ) : null}
    {isOneSet && games.some((game) => game.canPick)
      ? <PickChoiceSet label={displayString('page.contests.pickEmPickAWinner')} selects="one">{list}</PickChoiceSet>
      : list}
    </>
  );
}
