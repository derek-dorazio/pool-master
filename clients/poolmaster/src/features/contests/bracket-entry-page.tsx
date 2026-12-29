import { useNavigate } from 'react-router';
import { ContestEntryStatus } from '@poolmaster/contract';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import type { ContestDto, ContestEntryDetailDto } from '@/lib/api';
import {
  formatDateTimeDisplay,
  useDisplayPreferences,
  Notice,
  ErrorState,
  LoadingState,
  SectionCard,
  StatStrip,
} from '@/features/shared/ui';
import { buildHowToPlayFormatPath } from '@/features/event-pages/event-page-paths';
import { extractErrorMessage } from '@/lib/errors';
import { describeBracketTiebreaker, formatEntryScore, type BracketGame, type BracketTeam } from './bracket-layout';
import { BracketView } from './bracket-view';
import { drawBracket } from './bracket-view-model';
import { ContestEntryFrame } from './contest-header';
import { EntryFinishCard } from './entry-finish-card';
import { entryFinishStatus, entryStatusLine } from './entry-status-line';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { useContestLeagueCode } from './use-contest-league';
import { contestMatchNoun, contestParticipantNoun, contestScoreUnit, gamePickErrorValues } from './contest-sport';
import { gameEntryFinish, submitClosed } from './game-entry-finish';
import { useEntryName } from './use-entry-name';
import { useGamePicks } from './use-game-picks';
import { TiebreakerNumberField } from './tiebreaker-number-field';

/**
 * A bracket contest's pick screen (#721): the viewer's own bracket to fill in and submit before
 * the event starts. Every pick answers with the whole bracket, which replaces the view: a changed pick may
 * have cleared later picks that no longer follow from it.
 */
export function BracketEntryPage({ contest, entry }: { contest: ContestDto; entry: ContestEntryDetailDto }) {
  const entryId = entry.id;
  const contestId = contest.id;
  const displayPreferences = useDisplayPreferences();
  // A bracket covers one event (#721) and is picked once, on the contest's one entry slot (#2016).
  const contestSeasonSlotId = contest.coveredSlots.at(0)?.entrySlotId ?? '';

  const { gamePicksQuery, saveMutation, setTiebreakerDraft, submitMutation, tiebreakerDraft } = useGamePicks({
    action: 'bracket',
    contest,
    entryId,
    feature: 'bracket-entry-page',
    contestSeasonSlotId,
  });
  const leagueCode = useContestLeagueCode();
  const navigate = useNavigate();
  const name = useEntryName({ contest, entryId, savedName: gamePicksQuery.data?.entryName ?? '' });

  if (gamePicksQuery.isLoading) {
    return <LoadingState body={displayString('page.contests.bracketLoading')} />;
  }
  if (gamePicksQuery.isError || !gamePicksQuery.data) {
    return (
      <ErrorState
        body={displayString('page.contests.bracketLoadFailed')}
        onRetry={() => void gamePicksQuery.refetch()}
        testId="bracket-entry-error"
      />
    );
  }

  const gamePicks = gamePicksQuery.data;
  const match = contestMatchNoun(contest.sport);
  const participant = contestParticipantNoun(contest.sport);
  // The bracket closes at the contest's lock, as the API gives it (#3079).
  const closesAt = contest.locksAt ? formatDateTimeDisplay(contest.locksAt, displayPreferences) : displayString('word.opensOnceGameTimeSet');
  const canPick = gamePicks.games.some((game) => !game.locked);

  const pick = (game: BracketGame, team: BracketTeam) => {
    saveMutation.reset();
    saveMutation.mutate({
      picks: [{ sportEventRoundMatchId: game.sportEventRoundMatchId, ...team.write }],
    });
  };
  const errorMessage = (error: Error | null, fallback: string) => (error
    ? extractErrorMessage(error, { context: ['bracketEntry', 'gamePicks'], values: gamePickErrorValues(contest.sport), fallback })
    : null);
  const isSubmitted = gamePicks.status === ContestEntryStatus.SUBMITTED;
  const scoreUnit = contestScoreUnit(contest.sport);
  const submits = canPick && !isSubmitted;
  const {
    canSubmit, finish, finishError, isChanged, isFinishing, isTiebreakerSave, tiebreakerInvalid, tiebreakerText, typedTiebreaker,
  } = gameEntryFinish({
    canSubmit: gamePicks.canSubmit,
    errorMessage,
    name,
    // A submitted bracket returns to the contest's page (#1739).
    onSubmitted: () => void navigate(buildLeagueContestPath(leagueCode, contestId)),
    savedTiebreaker: gamePicks.tiebreakerValue,
    submitFallback: displayString('page.contests.bracketSubmitFailed'),
    submits,
    tiebreaker: gamePicks.tiebreaker,
    writes: { saveMutation, submitMutation, tiebreakerDraft },
  });
  const pickError = isTiebreakerSave ? null : errorMessage(saveMutation.error, displayString('page.contests.entrySaveFailed'));
  const stillToPick = gamePicks.gameCount - gamePicks.pickedCount;
  // What still blocks Submit, counting a tiebreaker typed but not yet saved: the button saves it first.
  const hint = stillToPick > 0
    ? displayString('page.contests.bracketPickEvery', { match: match.one, n: stillToPick })
    : gamePicks.tiebreaker !== null && (typedTiebreaker ?? gamePicks.tiebreakerValue) === null ? displayString('page.contests.bracketEnterTiebreaker')
    : canSubmit ? null : submitClosed();
  const nameEditable = contest.entriesOpen === true;

  return (
    <ContestEntryFrame
      contest={contest}
      entry={entry}
      leagueCode={leagueCode}
      phaseLabel={canPick ? displayString('page.contests.bracketOpenUntil', { closes: closesAt }) : enumLabel('ContestStatus', contest.status)}
      status={gamePicks.status}
      statusLine={entryStatusLine({ closes: closesAt, isOpen: canPick, status: gamePicks.status })}
      testId="bracket-entry-page"
      title={gamePicks.entryName}
    >

      <StatStrip
        items={[
          { label: displayString('page.contests.entryPicked'), value: displayString('page.contests.entryPickedOf', { picked: gamePicks.pickedCount, total: gamePicks.gameCount }), testId: 'bracket-picked-count' },
          { label: displayString('page.contests.entryPoints'), value: formatEntryScore(gamePicks.points), testId: 'bracket-points' },
          { label: displayString('page.contests.entryMax'), value: formatEntryScore(gamePicks.maxPossiblePoints), testId: 'bracket-max-possible' },
        ]}
        testId="bracket-progress"
      />

      {pickError ? <Notice data-testid="bracket-pick-error" tone="danger">{pickError}</Notice> : null}

      <SectionCard
        headingLevel={3}
        help={canPick ? displayString('page.contests.bracketHelp', { match: match.one, participants: participant.many, closes: closesAt }) : undefined}
        helpLink={canPick ? { label: displayString('page.contests.entryHowToPlay'), to: buildHowToPlayFormatPath(contest.sportUrlSegment ?? null, contest.contestType) } : undefined}
        padded
        testId="bracket-picks"
        title={canPick ? displayString('page.contests.bracketFillIn') : displayString('page.contests.bracketTitle')}
        titleTestId="contest-entry-builder-heading"
      >
        <BracketView
          drawing={drawBracket(gamePicks.games)}
          isOwnEntry
          picking={canPick ? { isBusy: saveMutation.isPending, onPick: pick } : null}
          tiebreaker={canPick ? undefined : describeBracketTiebreaker(gamePicks.tiebreakerValue, scoreUnit)}
        />
      </SectionCard>

      {canPick || nameEditable ? (
        <EntryFinishCard
          action={submits ? {
            disabled: hint !== null || !canSubmit || tiebreakerInvalid || !name.isValid || isFinishing,
            isBusy: isFinishing,
            label: displayString('page.contests.bracketSubmit'),
            onClick: () => void finish(),
            testId: 'bracket-submit',
          } : isChanged ? {
            disabled: tiebreakerInvalid || !name.isValid || isFinishing,
            isBusy: isFinishing,
            label: displayString('page.contests.entrySave'),
            onClick: () => void finish(),
            testId: 'bracket-save',
          } : null}
          error={finishError}
          errorTestId="bracket-submit-error"
          name={nameEditable ? { disabled: isFinishing, onChange: name.onChange, testId: 'contest-entry-name-input', value: name.value } : null}
          status={canPick ? entryFinishStatus({ closes: closesAt, hint, isSubmitted }) : enumLabel('ContestEntryStatus', gamePicks.status)}
          statusTestId="bracket-finish-status"
          testId="bracket-finish"
        >
          {canPick && gamePicks.tiebreaker ? (
            <TiebreakerNumberField
              disabled={isFinishing}
              label={displayString('page.contests.bracketTiebreaker', { unit: scoreUnit })}
              range={gamePicks.tiebreaker}
              onChange={setTiebreakerDraft}
              testId="bracket-tiebreaker-input"
              text={tiebreakerText}
            />
          ) : null}
        </EntryFinishCard>
      ) : null}
    </ContestEntryFrame>
  );
}
