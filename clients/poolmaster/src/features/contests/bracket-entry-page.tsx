import { ContestEntryStatus, PicksSubmitRefusal } from '@poolmaster/contract';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import type { ContestDetailDto, ContestEntryDetailDto, GamePicksResponse } from '@/lib/api';
import {
  formatDateTimeDisplay,
  formatScoredPoints,
  useDisplayPreferences,
  PicksSavedLine,
  SectionCard,
  StatStrip,
} from '@/features/shared/ui';
import { buildHowToPlayFormatPath } from '@/features/event-pages/event-page-paths';
import { extractErrorMessage } from '@/lib/errors';
import { BracketView } from './components';
import { ContestEntryFrame } from './contest-header';
import { EntryFinishCard } from './entry-finish-card';
import { entryFinishStatus, entryStatusLine } from './entry-status-line';
import { contestMatchNoun, contestParticipantNoun, gamePickErrorValues } from './contest-sport';
import { gameEntryFinish } from './game-entry-finish';
import { bracketLinePick, gamePicksQueryOptions, saveGamePicksWrite, useGamePicks } from './use-game-picks';
import { TiebreakerNumberField } from './tiebreaker-number-field';
import { bracketTiebreakerLabel } from './tiebreaker-words';

/**
 * A bracket contest's pick screen (#721): the viewer's own bracket to fill in and submit before
 * the event starts. Each line the entry can still pick saves on its press (`BracketView` in its
 * `pick` mode). Every pick answers with the whole bracket, which replaces the view: a changed pick may
 * have cleared later picks that no longer follow from it.
 */
export function BracketEntryPage({ contest, entry }: { contest: ContestDetailDto; entry: ContestEntryDetailDto }) {
  const displayPreferences = useDisplayPreferences();
  // A bracket covers one event (#721) and is picked once, on the contest's one entry slot (#2016).
  const contestSeasonSlotId = contest.coveredSlots.at(0)?.entrySlotId ?? '';
  // The bracket closes at the contest's lock, as the API gives it (#3079).
  const closesAt = contest.locksAt ? formatDateTimeDisplay(contest.locksAt, displayPreferences) : displayString('word.opensOnceGameTimeSet');

  return (
    <ContestEntryFrame
      contest={contest}
      entry={entry}
      failed={displayString('page.contests.bracketLoadFailed')}
      header={(gamePicks) => {
        const canPick = canPickAny(gamePicks);
        return {
          phaseLabel: canPick ? displayString('page.contests.bracketOpenUntil', { closes: closesAt }) : enumLabel('ContestStatus', contest.status),
          status: gamePicks.status,
          statusLine: entryStatusLine({ closes: closesAt, isOpen: canPick, status: gamePicks.status }),
          title: gamePicks.entryName,
        };
      }}
      loading={displayString('page.contests.bracketLoading')}
      reads={gamePicksQueryOptions(contest, entry.id, contestSeasonSlotId)}
      testId="bracket-entry-page"
    >
      {(gamePicks) => <BracketPicks closesAt={closesAt} contest={contest} contestSeasonSlotId={contestSeasonSlotId} entryId={entry.id} gamePicks={gamePicks} />}
    </ContestEntryFrame>
  );
}

/** Whether any line of the bracket still takes a pick, which is the API's answer game by game. */
function canPickAny(gamePicks: GamePicksResponse): boolean {
  return gamePicks.games.some((game) => game.canPick);
}

/** The bracket to fill in, how far it is, and the Name and submit card. */
function BracketPicks({ closesAt, contest, contestSeasonSlotId, entryId, gamePicks }: {
  /** When the bracket closes, as the page words it. */
  closesAt: string;
  contest: ContestDetailDto;
  contestSeasonSlotId: string;
  entryId: string;
  gamePicks: GamePicksResponse;
}) {
  const { card, name, tiebreaker } = useGamePicks({ contest, entryId, contestSeasonSlotId, savedName: gamePicks.entryName });
  const match = contestMatchNoun(contest.sport);
  const participant = contestParticipantNoun(contest.sport);
  const canPick = canPickAny(gamePicks);

  const errorMessage = (error: Error | null, fallback: string) => (error
    ? extractErrorMessage(error, { context: ['bracketEntry', 'gamePicks'], values: gamePickErrorValues(contest.sport), fallback })
    : null);
  const isSubmitted = gamePicks.status === ContestEntryStatus.SUBMITTED;
  const submits = canPick && !isSubmitted;
  const {
    cardError, hint, isChanged, press, tiebreakerInvalid, tiebreakerText,
  } = gameEntryFinish({
    card,
    errorMessage,
    gamePicks,
    name,
    refusalHint: (refusal) => (refusal === PicksSubmitRefusal.PICKS_INCOMPLETE
      ? displayString('page.contests.bracketPickEvery', { match: match.one, n: gamePicks.gameCount - gamePicks.pickedCount })
      : enumLabel('PicksSubmitRefusal', refusal)),
    submitFallback: displayString('page.contests.bracketSubmitFailed'),
    submits,
    tiebreakerDraft: canPick ? tiebreaker.draft : null,
    tiebreakerOpen: canPick,
  });
  const nameEditable = contest.entriesOpen;

  return (
    <>
      <StatStrip
        items={[
          { label: displayString('page.contests.entryPicked'), value: displayString('page.contests.entryPickedOf', { picked: gamePicks.pickedCount, total: gamePicks.gameCount }), testId: 'bracket-picked-count' },
          { label: displayString('page.contests.entryPoints'), value: formatScoredPoints(gamePicks.points), testId: 'bracket-points' },
          { label: displayString('page.contests.entryMax'), value: formatScoredPoints(gamePicks.maxPossiblePoints), testId: 'bracket-max-possible' },
        ]}
        testId="bracket-progress"
      />

      <SectionCard
        headingLevel={3}
        help={canPick ? displayString('page.contests.bracketHelp', { match: match.one, participants: participant.many, closes: closesAt }) : undefined}
        helpLink={canPick ? { label: displayString('page.contests.entryHowToPlay'), to: buildHowToPlayFormatPath(contest.sportUrlSegment, contest.contestType) } : undefined}
        padded
        testId="bracket-picks"
        title={canPick ? displayString('page.contests.bracketFillIn') : displayString('page.contests.bracketTitle')}
        titleTestId="contest-entry-builder-heading"
        trailing={canPick ? <PicksSavedLine testId="bracket-picks-saved" write={saveGamePicksWrite} /> : undefined}
      >
        <BracketView
          champion={gamePicks.bracket?.champion ?? null}
          currentRoundNumber={gamePicks.bracket?.currentRoundNumber ?? null}
          games={gamePicks.games}
          isOwnEntry
          mode={canPick ? { kind: 'pick', pressOf: (game, team) => ({ pick: bracketLinePick(contest, { entryId, contestSeasonSlotId }, game, team) }) } : undefined}
          tiebreaker={canPick ? undefined : { value: gamePicks.tiebreakerValue, format: gamePicks.tiebreakerSeriesFormat, sport: contest.sport }}
        />
      </SectionCard>

      {canPick || nameEditable ? (
        <EntryFinishCard
          action={submits ? {
            disabled: hint !== null || tiebreakerInvalid || !name.isValid || card.isBusy,
            isBusy: card.isBusy,
            label: displayString('page.contests.bracketSubmit'),
            onClick: press,
            testId: 'bracket-submit',
          } : isChanged ? {
            disabled: tiebreakerInvalid || !name.isValid || card.isBusy,
            isBusy: card.isBusy,
            label: displayString('page.contests.entrySave'),
            onClick: press,
            testId: 'bracket-save',
          } : null}
          error={cardError}
          errorTestId="bracket-submit-error"
          name={nameEditable ? { disabled: card.isBusy, onChange: name.onChange, testId: 'contest-entry-name-input', value: name.value } : null}
          status={canPick ? entryFinishStatus({ closes: closesAt, hint, isSubmitted }) : enumLabel('ContestEntryStatus', gamePicks.status)}
          statusTestId="bracket-finish-status"
          testId="bracket-finish"
        >
          {canPick && gamePicks.tiebreaker && gamePicks.tiebreakerSeriesFormat ? (
            <TiebreakerNumberField
              disabled={card.isBusy}
              label={bracketTiebreakerLabel(gamePicks.tiebreakerSeriesFormat, contest.sport)}
              range={gamePicks.tiebreaker}
              onChange={tiebreaker.setDraft}
              testId="bracket-tiebreaker-input"
              text={tiebreakerText}
            />
          ) : null}
        </EntryFinishCard>
      ) : null}
    </>
  );
}
