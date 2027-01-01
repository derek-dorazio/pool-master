import { displayString } from '@poolmaster/contract/display-strings';
import { PickEmMode, PickOutcome } from '@poolmaster/contract';
import type { WriteRequest } from '@/lib/api-writes';
import { Notice, PickChoiceSet, Text } from '@/features/shared/ui';
import { GameCard, type GameCardOutcome, type GameSide, type GameSidePress } from './game-card';
import { pickGameName, isSurvivorWeek, teamPollRank, teamSpread, type PickEmGame, type PickEmSide, type PickEmTeam, type PickEmWeek } from './pick-em-week';
import { gameNameLine, sideTeamLabel } from '@/lib/game-names';
import { billedPickSides } from '@/lib/match-sides';

/**
 * How a pick stands, as the API sends it once its game has locked. A survivor pick reads its week
 * as the API decides it (#1992); any other its outcome, a correct one with the points it earned.
 */
function pickOutcome(gamePicks: PickEmWeek, pick: PickEmGame['pick']): GameCardOutcome | null {
  if (pick === null || pick.outcome === null) return null;
  if (isSurvivorWeek(gamePicks) && pick.survivorOutcome !== null) return { enum: 'SurvivorWeekOutcome', value: pick.survivorOutcome };
  return { enum: 'PickOutcome', value: pick.outcome, points: pick.outcome === PickOutcome.CORRECT ? pick.points : null };
}

/** What a press on a team does: the page's saving pick, or the setup preview's trial. */
type PressOf<TAnswer, TRequest, TShown> = (game: PickEmGame, team: PickEmTeam) => GameSidePress<TAnswer, TRequest, TShown>;

/** A game's side as the card draws it; null while its team is not known. */
function gameSide<TAnswer, TRequest, TShown>(gamePicks: PickEmWeek, game: PickEmGame, side: PickEmSide | undefined, pressOf: PressOf<TAnswer, TRequest, TShown>): GameSide<TAnswer, TRequest, TShown> | null {
  const team = side?.predictedTeam ?? null;
  if (side === undefined || team === null) return null;
  return {
    id: team.sportEventParticipantId,
    name: team.name,
    pollRank: teamPollRank(game, team),
    spread: teamSpread(gamePicks, game, team),
    isChosen: team.sportEventParticipantId === game.pick?.sportEventParticipantId,
    pickRefusal: side.pickRefusal,
    usedIn: side.usedInSlot?.name,
    press: game.canPick ? pressOf(game, team) : undefined,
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
export function PickEmGames<TAnswer = never, TRequest extends WriteRequest = never, TShown = undefined>({ gamePicks, pressOf }: {
  gamePicks: PickEmWeek;
  /** What a press on a team does: the pick it saves, or a setup preview's trial. */
  pressOf: PressOf<TAnswer, TRequest, TShown>;
}) {
  // The API sends the week's games in the order the screen lists them (#3140).
  const { games, slate } = gamePicks;
  if (games.length === 0) {
    return <Text as="p" data-testid="pick-em-no-games" variant="meta">{displayString('page.contests.gamesNoGames')}</Text>;
  }
  // A survivor week takes one team among all its games, so the week is the one set; any other game is its own.
  const isOneSet = isSurvivorWeek(gamePicks);
  const list = (
    <ul className="grid gap-3 lg:grid-cols-2" data-testid="pick-em-games">
      {games.map((game) => {
        const { first, second } = billedPickSides(game);
        const isTiebreakerGame = game.sportEventRoundMatchId === gamePicks.tiebreakerMatchId;
        return (
          <GameCard
            footnote={isTiebreakerGame && !game.canPick ? savedTiebreaker(gamePicks) : null}
            isTiebreakerGame={isTiebreakerGame}
            key={game.sportEventRoundMatchId}
            lock={{ isLocked: game.locked, locksAt: game.locksAt }}
            matchup={gameNameLine(game, sideTeamLabel)}
            notInSlate={!game.inSlate && slate !== null && slate.setAt !== null ? { topN: slate.rankedTopN } : null}
            outcome={pickOutcome(gamePicks, game.pick)}
            pickName={game.canPick && !isOneSet ? pickGameName(game) : undefined}
            sides={[first, second].map((side) => gameSide(gamePicks, game, side, pressOf))}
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
