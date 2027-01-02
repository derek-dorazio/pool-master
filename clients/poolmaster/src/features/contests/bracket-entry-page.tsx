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
import { BracketView } from './components';
import type { ContestCoveredSlot } from './contest-events';
import { ContestEntryFrame } from './contest-header';
import { entryStatusLine } from './entry-status-line';
import { contestMatchNoun, contestParticipantNoun } from './contest-sport';
import { GamePicksFinishSection } from './game-picks-finish-section';
import { bracketLinePick, gamePicksQueryOptions, saveGamePicksWrite } from './use-game-picks';
import { bracketTiebreakerLabel } from './tiebreaker-words';

/**
 * A bracket contest's pick screen (#721): the viewer's own bracket to fill in and submit before
 * the event starts. Each line the entry can still pick saves on its press (`BracketView` in its
 * `pick` mode). Every pick answers with the whole bracket, which replaces the view: a changed pick may
 * have cleared later picks that no longer follow from it.
 */
export function BracketEntryPage({ contest, entry, slot }: {
  contest: ContestDetailDto;
  entry: ContestEntryDetailDto;
  /** The one slot a bracket is picked on: a bracket covers one event (#721, #2016). */
  slot: ContestCoveredSlot;
}) {
  const displayPreferences = useDisplayPreferences();
  // The bracket closes at the contest's lock, as the API gives it (#3079).
  const closesAt = contest.locksAt ? formatDateTimeDisplay(contest.locksAt, displayPreferences) : displayString('word.opensOnceGameTimeSet');

  return (
    <ContestEntryFrame
      contest={contest}
      entry={entry}
      failed={displayString('page.contests.bracketLoadFailed')}
      header={(gamePicks) => {
        // Whether the picks can still change is the API's answer.
        return {
          phaseLabel: gamePicks.canEdit ? displayString('page.contests.bracketOpenUntil', { closes: closesAt }) : enumLabel('ContestStatus', contest.status),
          status: gamePicks.status,
          statusLine: entryStatusLine({ closes: closesAt, isOpen: gamePicks.canEdit, status: gamePicks.status }),
          title: gamePicks.entryName,
        };
      }}
      loading={displayString('page.contests.bracketLoading')}
      reads={gamePicksQueryOptions(contest, entry.id, slot.entrySlotId)}
      testId="bracket-entry-page"
    >
      {(gamePicks) => <BracketPicks closesAt={closesAt} contest={contest} contestSeasonSlotId={slot.entrySlotId} entryId={entry.id} gamePicks={gamePicks} />}
    </ContestEntryFrame>
  );
}

/** The bracket to fill in, how far it is, and the Name and submit section. */
function BracketPicks({ closesAt, contest, contestSeasonSlotId, entryId, gamePicks }: {
  /** When the bracket closes, as the page words it. */
  closesAt: string;
  contest: ContestDetailDto;
  contestSeasonSlotId: string;
  entryId: string;
  gamePicks: GamePicksResponse;
}) {
  const match = contestMatchNoun(contest.sport);
  const participant = contestParticipantNoun(contest.sport);
  const canPick = gamePicks.canEdit;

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

      <GamePicksFinishSection
        contest={contest}
        contestSeasonSlotId={contestSeasonSlotId}
        entryId={entryId}
        gamePicks={gamePicks}
        submitLabel={displayString('page.contests.bracketSubmit')}
        testId="bracket-finish"
        tiebreakerLabel={gamePicks.tiebreakerSeriesFormat === null ? null : bracketTiebreakerLabel(gamePicks.tiebreakerSeriesFormat, contest.sport)}
      />
    </>
  );
}
