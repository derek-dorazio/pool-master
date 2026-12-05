import { useNavigate, useParams } from 'react-router';
import { ContestEntryStatus } from '@poolmaster/shared/domain';
import { enumLabel, displayString } from '@poolmaster/shared/display-strings';
import type { ContestDto } from '@/lib/api';
import {
  Notice,
  ErrorState,
  LoadingState,
  SectionCard,
  StatStrip,
} from '@/features/shared/ui';
import { buildHowToPlayFormatPath } from '@/features/event-pages/event-page-paths';
import { extractErrorMessage } from '@/lib/errors';
import { buildBracketRounds, describeBracketClose, describeBracketTiebreaker, formatEntryScore, type BracketGame, type BracketTeam } from './bracket-layout';
import { BracketView } from './bracket-view';
import { drawBracket } from './bracket-view-model';
import { ContestEntryFrame } from './contest-header';
import { EntryFinishCard } from './entry-finish-card';
import { entryFinishStatus, entryStatusLine } from './entry-status-line';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { useContestLeagueCode } from './use-contest-league';
import { contestEventStart, contestMatchNoun, contestParticipantNoun, contestScoreUnit, gamePickErrorValues } from './contest-sport';
import { canRenameEntries } from './contest-status';
import { useContestEntryQuery } from './use-contest-entries';
import { gameEntryFinish, SUBMIT_CLOSED } from './game-entry-finish';
import { useEntryName } from './use-entry-name';
import { useGamePicks } from './use-game-picks';
import { TiebreakerNumberField } from './tiebreaker-number-field';

/**
 * A bracket contest's entry page (#721): the entry's own bracket to fill in and submit before the
 * event starts, and afterwards, for any entry of the league, the filled bracket with each pick
 * marked. Every pick answers with the whole bracket, which replaces the view: a changed pick may
 * have cleared later picks that no longer follow from it.
 */
export function BracketEntryPage({ contest }: { contest: ContestDto }) {
  const { entryId = '' } = useParams<{ entryId: string }>();
  const contestId = contest.id;
  // A bracket covers one event (#721) and is picked once, on the contest's one entry slot (#2016).
  const contestSeasonSlotId = contest.coveredSlots.at(0)?.entrySlotId ?? '';

  const { gamePicksQuery, saveMutation, setTiebreakerDraft, submitMutation, tiebreakerDraft } = useGamePicks({
    action: 'bracket',
    contest,
    entryId,
    feature: 'bracket-entry-page',
    contestSeasonSlotId,
  });
  const entryQuery = useContestEntryQuery(contestId, entryId);
  const leagueCode = useContestLeagueCode();
  const navigate = useNavigate();
  const name = useEntryName({ contestId, entryId, savedName: gamePicksQuery.data?.entryName ?? '' });

  if (gamePicksQuery.isLoading || entryQuery.isLoading) {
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
  const eventStart = contestEventStart(contest.sport);
  const match = contestMatchNoun(contest.sport);
  const participant = contestParticipantNoun(contest.sport);
  const entrySummary = entryQuery.data?.entry ?? null;
  const rounds = buildBracketRounds(gamePicks.games);
  // A full bracket closes at the event's start; a second-chance one at its first round's first game.
  const closesAt = describeBracketClose(rounds, eventStart);
  const isOpen = gamePicks.games.some((game) => !game.locked);
  const canPick = gamePicks.ownEntry && isOpen;
  // Another entry's picks come back hidden until its games are revealed.
  const picksHidden = !gamePicks.ownEntry && !gamePicks.games.some((game) => game.revealed);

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
    : canSubmit ? null : SUBMIT_CLOSED;
  const nameEditable = gamePicks.ownEntry && canRenameEntries(contest);
  const status = picksHidden ? null : gamePicks.status;

  return (
    <ContestEntryFrame
      contest={contest}
      entry={entrySummary}
      leagueCode={leagueCode}
      phaseLabel={isOpen ? displayString('page.contests.bracketOpenUntil', { closes: closesAt }) : enumLabel('ContestStatus', contest.status)}
      status={status}
      statusLine={entryStatusLine({ closes: closesAt, isOpen: canPick, status })}
      testId="bracket-entry-page"
      title={gamePicks.entryName}
    >

      {picksHidden ? (
        <Notice data-testid="bracket-picks-hidden">
          {displayString('page.contests.bracketHidden', { closes: closesAt })}
        </Notice>
      ) : (
        <>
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
              isOwnEntry={gamePicks.ownEntry}
              picking={canPick ? { isBusy: saveMutation.isPending, onPick: pick } : null}
              tiebreaker={canPick ? undefined : describeBracketTiebreaker(gamePicks.tiebreakerValue, scoreUnit)}
            />
          </SectionCard>

          {gamePicks.ownEntry && (canPick || nameEditable) ? (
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
        </>
      )}
    </ContestEntryFrame>
  );
}
