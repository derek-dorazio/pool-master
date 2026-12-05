import { displayString, enumLabel } from '@poolmaster/shared/display-strings';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import {
  ContestEntryStatus,
  PickEmMode,
  SlotKind,
  formatPickEmRulesName,
  formatContestTypeName,
} from '@poolmaster/shared/domain';
import type { ContestDto, SaveGamePicksRequest } from '@/lib/api';
import {
  Notice,
  ErrorState,
  formatDateTimeDisplay,
  LoadingState,
  SectionCard,
  StatStrip,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { buildHowToPlayFormatPath } from '@/features/event-pages/event-page-paths';
import { extractErrorMessage } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';
import { formatEntryScore } from './bracket-layout';
import { ContestSlotSwitcher } from './contest-event-switcher';
import { currentSlot, entrySlotStatus, eventOfSlot } from './contest-events';
import { ContestEntryFrame } from './contest-header';
import { EntryFinishCard } from './entry-finish-card';
import { entryFinishStatus, entryStatusLine } from './entry-status-line';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { useContestLeagueCode } from './use-contest-league';
import { contestEventStart, contestMatchNoun, contestParticipantNoun, contestScoreUnit, gamePickErrorValues } from './contest-sport';
import {
  canRenameEntries,
} from './contest-status';
import { PickEmGames } from './pick-em-games';
import {
  canChangeWeek,
  confidencePicks,
  firstKickoff,
  isPlayoffSurvivor,
  isSurvivorWeek,
  missedWeek,
  seasonWeeks,
  survivorPickTeam,
  teamPick,
  tiebreakerLabel,
  weekSubmitHint,
  type PickEmGame,
  type PickEmTeam,
} from './pick-em-week';
import { useContestEntryQuery } from './use-contest-entries';
import { gameEntryFinish, SUBMIT_CLOSED } from './game-entry-finish';
import { useEntryName } from './use-entry-name';
import { useGamePicks } from './use-game-picks';
import { TiebreakerNumberField } from './tiebreaker-number-field';

/**
 * A pick'em contest's entry page (#718): one week at a time, with a switcher for the season's
 * weeks. The entry's own week takes a pick on each game, a confidence value in a confidence pool,
 * the tiebreaker on the week's last game, and a submit before the first kickoff; after that its
 * picks lock game by game. Another entry's week shows each pick from its game's kickoff.
 *
 * A survivor contest's week (#719) is the same screen with one pick: a tap picks the team, in
 * place of the entry's other pick; teams used in another week can't be picked, there is no
 * tiebreaker, and an entry that is out picks no more weeks. Each week is a covered slot (18.A0),
 * picked and submitted on its own: a ONE_EVENT season's weeks and a playoff's rounds (#785) are
 * each a week of the switcher.
 */
export function PickEmEntryPage({ contest }: { contest: ContestDto }) {
  const displayPreferences = useDisplayPreferences();
  const { entryId = '' } = useParams<{ entryId: string }>();
  const contestId = contest.id;
  // The week on screen: a covered slot an event plays (18.A0), the one the contest's pages open on
  // until the member switches.
  const [requestedSlotId, setRequestedSlotId] = useState<string | null>(null);
  const weekSlots = contest.coveredSlots.filter((slot) => slot.sportEventId !== null);
  const shownSlot = weekSlots.find((slot) => slot.contestSeasonSlotId === requestedSlotId) ?? currentSlot(contest) ?? weekSlots.at(0) ?? null;
  const match = contestMatchNoun(contest.sport);
  const participant = contestParticipantNoun(contest.sport);
  const eventStart = contestEventStart(contest.sport);

  const { gamePicksQuery, saveMutation, setTiebreakerDraft, submitMutation, tiebreakerDraft } = useGamePicks({
    action: 'pickEm',
    contest,
    entryId,
    feature: 'pick-em-entry-page',
    contestSeasonSlotId: shownSlot?.entrySlotId ?? '',
    submitInvalidates: [
      QueryKeys.contests.pickEmLeaderboard(contestId),
      QueryKeys.contests.survivorLeaderboard(contestId),
    ],
  });
  const entryQuery = useContestEntryQuery(contestId, entryId);
  const leagueCode = useContestLeagueCode();
  const navigate = useNavigate();
  const name = useEntryName({ contestId, entryId, savedName: gamePicksQuery.data?.entryName ?? '' });

  const switchWeek = (next: string) => {
    saveMutation.reset();
    submitMutation.reset();
    setTiebreakerDraft(null);
    setRequestedSlotId(next);
  };

  if (gamePicksQuery.isLoading || entryQuery.isLoading) {
    return <LoadingState body="Loading picks..." />;
  }
  if (gamePicksQuery.isError || !gamePicksQuery.data) {
    return (
      <ErrorState
        body="We couldn't load these picks."
        onRetry={() => void gamePicksQuery.refetch()}
        testId="pick-em-entry-error"
      />
    );
  }

  const gamePicks = gamePicksQuery.data;
  // A survivor playoff's round is one of several weeks of its event that is no regular-season week.
  const isPlayoff = isPlayoffSurvivor(gamePicks) && shownSlot?.slotKind !== SlotKind.WEEK;
  const weeks = seasonWeeks(gamePicks);
  /** What one pick covers: a week, or a playoff's round. */
  const period = isPlayoff ? 'round' : 'week';
  const entrySummary = entryQuery.data?.entry ?? null;
  const canChange = canChangeWeek(gamePicks);
  const isSubmitted = gamePicks.status === ContestEntryStatus.SUBMITTED;
  const kickoff = firstKickoff(gamePicks.games);
  const isSurvivor = isSurvivorWeek(gamePicks);
  const eliminatedInWeek = gamePicks.survivor?.eliminatedInWeek ?? null;
  // A week that is one of several of its event (a playoff's round, a season played as one event)
  // goes by the name the API gives it; any other by its number.
  const weekOfNumber = (weekNumber: number | null) => weeks.find((each) => each.weekNumber === weekNumber && each.roundOfEvent) ?? null;
  const eliminatedWeek = weekOfNumber(eliminatedInWeek);
  // A used team names the week it was picked in.
  const usedWeekName = (weekNumber: number) => {
    const used = weekOfNumber(weekNumber);
    return used === null ? displayString('word.weekNumber', { n: weekNumber }) : used.name;
  };
  // A playoff's round reads "the Conference Championship"; a week of a season played as one event, "Week 5".
  const eliminatedSlot = contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === eliminatedWeek?.contestSeasonSlotId);
  const eliminatedIn = eliminatedWeek === null
    ? `week ${eliminatedInWeek ?? ''}`
    : `${eliminatedSlot !== undefined && eliminatedSlot.slotKind !== SlotKind.WEEK ? 'the ' : ''}${eliminatedWeek.name}`;
  const survivorTeam = isSurvivor ? survivorPickTeam(gamePicks) : null;

  const save = (body: SaveGamePicksRequest) => {
    saveMutation.reset();
    saveMutation.mutate(body);
  };
  const pick = (game: PickEmGame, team: PickEmTeam) => save({ picks: [teamPick(game, team, gamePicks.mode)] });
  const pickInstruction = 'Tap the team you think wins each game';
  const rank = (game: PickEmGame, value: number | null) => {
    const picks = confidencePicks(gamePicks.games, game, value);
    if (picks.length) {
      save({ picks });
    }
  };
  const errorMessage = (error: Error | null, fallback: string) => (error
    ? extractErrorMessage(error, { context: ['pickEm', 'gamePicks'], values: gamePickErrorValues(contest.sport), fallback })
    : null);
  // A save with no picks is the tiebreaker's, from the Name and submit card.
  const pickError = saveMutation.variables?.picks.length === 0 ? null : errorMessage(saveMutation.error, 'We could not save that pick. Please try again.');

  // Each pick locks at its own game's kickoff, so a submitted week says that rather than one time.
  const locks = isSurvivor ? 'your pick locks at its kickoff' : 'each pick locks at its kickoff';
  // When the week's picks close, in the words the status line and the card use.
  const closes = kickoff ? formatDateTimeDisplay(kickoff, displayPreferences) : `the ${eventStart}`;
  const statusLine = !gamePicks.ownEntry
    ? entryStatusLine({ closes, isOpen: false, status: gamePicks.status })
    : eliminatedInWeek !== null
    ? `Out in ${eliminatedIn}`
    : missedWeek(gamePicks)
    ? `Not submitted before the ${eventStart} · ${isSurvivor ? 'out' : 'scores nothing'}`
    : entryStatusLine({ closes, isOpen: canChange, locks, status: gamePicks.status });

  // The Name and submit card: the name, the tiebreaker while its game is open, and one button.
  const tiebreakerGameOpen = canChange && gamePicks.games.some((game) => game.sportEventRoundMatchId === gamePicks.tiebreakerMatchId && !game.locked);
  const tiebreakerFieldLabel = tiebreakerGameOpen ? tiebreakerLabel(gamePicks, contestScoreUnit(contest.sport)) : null;
  const submits = canChange && !isSubmitted;
  const {
    canSubmit, finish, finishError, isChanged, isFinishing, tiebreakerInvalid, tiebreakerText, typedTiebreaker,
  } = gameEntryFinish({
    canSubmit: gamePicks.canSubmit,
    errorMessage,
    name,
    // A submitted week returns to the contest's page (#1739).
    onSubmitted: () => void navigate(buildLeagueContestPath(leagueCode, contestId)),
    savedTiebreaker: gamePicks.tiebreakerValue,
    submitFallback: 'We could not submit this week. Please try again.',
    submits,
    tiebreaker: gamePicks.tiebreaker,
    writes: { saveMutation, submitMutation, tiebreakerDraft },
  });
  // What still blocks Submit, counting a tiebreaker typed but not yet saved: the button saves it first.
  const hint = weekSubmitHint(
    { ...gamePicks, tiebreakerValue: typedTiebreaker ?? gamePicks.tiebreakerValue },
    { tiebreakerOpen: tiebreakerGameOpen },
  ) ?? (canSubmit ? null : SUBMIT_CLOSED);
  const nameEditable = gamePicks.ownEntry && canRenameEntries(contest);

  return (
    <ContestEntryFrame
      contest={contest}
      entry={entrySummary}
      leagueCode={leagueCode}
      phaseLabel={enumLabel('ContestStatus', contest.status)}
      rules={[
        ...(gamePicks.mode ? [formatPickEmRulesName({ mode: gamePicks.mode, againstTheSpread: gamePicks.againstTheSpread, rankedTopN: gamePicks.slate?.rankedTopN ?? null })] : []),
        ...(isSurvivor ? [formatContestTypeName(gamePicks.contestType)] : []),
      ]}
      status={gamePicks.status}
      statusLine={statusLine}
      testId="pick-em-entry-page"
      title={gamePicks.entryName}
    >

      <ContestSlotSwitcher
        describe={(slot) => (entrySummary ? enumLabel('ContestEntryStatus', entrySlotStatus(entrySummary, slot)) : null)}
        eventStartOf={(slot) => eventOfSlot(contest, slot)?.startDate ?? null}
        label={displayString('word.week')}
        onChange={switchWeek}
        slots={weekSlots}
        testId="pick-em-week-switcher"
        value={shownSlot?.contestSeasonSlotId ?? ''}
      />

      <StatStrip
        items={isSurvivor ? [
          { label: 'Your pick', value: survivorTeam?.name ?? 'None yet', testId: 'survivor-pick' },
          { label: 'Status', value: eliminatedInWeek === null ? 'In' : 'Out', testId: 'survivor-status' },
        ] : [
          { label: 'Picked', value: `${gamePicks.pickedCount} of ${gamePicks.gameCount}`, testId: 'pick-em-picked-count' },
          { label: 'Points', value: formatEntryScore(gamePicks.points), testId: 'pick-em-points' },
          { label: 'Max', value: formatEntryScore(gamePicks.maxPossiblePoints), testId: 'pick-em-max-possible' },
        ]}
        testId="pick-em-progress"
      />

      {pickError ? <Notice data-testid="pick-em-pick-error" tone="danger">{pickError}</Notice> : null}

      {gamePicks.voidedPicks.length > 0 ? (
        <Notice data-testid="pick-em-voided-picks" tone="warning">
          {gamePicks.voidedPicks.map((voided) => (
            <span className="block" data-testid={`pick-em-voided-pick-${voided.sportEventRoundMatchId}`} key={voided.sportEventRoundMatchId}>
              {`Voided: your pick of ${voided.team?.name ?? `a ${participant.one}`}. ${voided.movedToSlotName === null ? enumLabel('PredictionVoidReason', voided.reason) : `Game moved to ${voided.movedToSlotName}`}, so it doesn't count${isSurvivor ? ` and the ${participant.one} isn't used` : ''}.`}
            </span>
          ))}
        </Notice>
      ) : null}

      <SectionCard
        headingLevel={3}
        help={canChange ? (isSurvivor
          ? `Tap the one ${participant.one} you think wins this ${period}. If that pick loses, the entry is out. A ${participant.one} you picked in another ${period} can't be picked again. Your pick locks when its ${match.one} starts.`
          : gamePicks.mode === PickEmMode.CONFIDENCE
          ? `${pickInstruction}, then rank your picks from ${gamePicks.gameCount}, the one you're surest of, down to 1. A correct pick scores its value. Each pick locks at its game's kickoff.`
          : `${pickInstruction}. Each correct pick scores 1 point. Each pick locks at its game's kickoff.`) : undefined}
        helpLink={canChange ? { label: 'How to play', to: buildHowToPlayFormatPath(contest.sportUrlSegment ?? null, contest.contestType) } : undefined}
        padded
        testId="pick-em-picks"
        title={canChange ? (isSurvivor ? 'Pick a winner' : 'Pick each game') : 'Picks'}
        titleTestId="contest-entry-builder-heading"
      >
        <PickEmGames
          canChange={canChange}
          gamePicks={gamePicks}
          isBusy={saveMutation.isPending}
          onConfidence={rank}
          onPick={pick}
          weekName={usedWeekName}
        />
      </SectionCard>

      {gamePicks.ownEntry && (submits || isSubmitted || nameEditable) ? (
        <EntryFinishCard
          action={submits ? {
            disabled: hint !== null || !canSubmit || tiebreakerInvalid || !name.isValid || isFinishing,
            isBusy: isFinishing,
            label: isPlayoff ? 'Submit round' : 'Submit week',
            onClick: () => void finish(),
            testId: 'pick-em-submit',
          } : isChanged ? {
            disabled: tiebreakerInvalid || !name.isValid || isFinishing,
            isBusy: isFinishing,
            label: 'Save',
            onClick: () => void finish(),
            testId: 'pick-em-save',
          } : null}
          error={finishError}
          errorTestId="pick-em-submit-error"
          name={nameEditable ? { disabled: isFinishing, onChange: name.onChange, testId: 'contest-entry-name-input', value: name.value } : null}
          status={canChange || isSubmitted ? entryFinishStatus({ closes, hint, isSubmitted, locks }) : enumLabel('ContestEntryStatus', gamePicks.status)}
          statusTestId="pick-em-finish-status"
          testId="pick-em-finish"
          title="Name and submit"
        >
          {tiebreakerFieldLabel && gamePicks.tiebreaker ? (
            <TiebreakerNumberField
              disabled={isFinishing}
              label={tiebreakerFieldLabel}
              range={gamePicks.tiebreaker}
              onChange={setTiebreakerDraft}
              testId="pick-em-tiebreaker-input"
              text={tiebreakerText}
            />
          ) : null}
        </EntryFinishCard>
      ) : null}
    </ContestEntryFrame>
  );
}
