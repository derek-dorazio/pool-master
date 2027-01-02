import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { ReactNode } from 'react';
import { PickEmMode, type PredictionVoidReason, formatPickEmRulesName, formatContestTypeName } from '@poolmaster/contract';
import type { ContestDetailDto, ContestEntryDetailDto, GamePicksResponse } from '@/lib/api';
import {
  Notice,
  formatDateTimeDisplay,
  formatScoredPoints,
  PicksSavedLine,
  PlainList,
  SectionCard,
  StatStrip,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { buildHowToPlayFormatPath } from '@/features/event-pages/event-page-paths';
import type { ContestCoveredSlot } from './contest-events';
import { ContestEntryFrame } from './contest-header';
import { entryStatusLine } from './entry-status-line';
import { contestMatchNoun, contestParticipantNoun, contestScoreUnit } from './contest-sport';
import { GamePicksFinishSection } from './game-picks-finish-section';
import { PickEmGames } from './components';
import {
  isPlayoffSurvivor,
  isSurvivorWeek,
  survivorPickTeam,
  tiebreakerLabel,
} from './pick-em-week';
import { gamePicksQueryOptions, gameSidePick, saveGamePicksWrite } from './use-game-picks';

/** Why a voided pick no longer counts: the API's reason, or the slot its game moved to. */
function voidedPickText(
  voided: { team: { name: string } | null; reason: PredictionVoidReason; movedToSlotName: string | null },
  participant: string,
  isSurvivor: boolean,
) {
  const team = voided.team?.name ?? displayString('page.contests.pickEmAParticipant', { participant });
  const reason = voided.movedToSlotName === null
    ? enumLabel('PredictionVoidReason', voided.reason)
    : displayString('page.contests.pickEmGameMoved', { slot: voided.movedToSlotName });
  return isSurvivor
    ? displayString('page.contests.pickEmVoidedSurvivor', { team, reason, participant })
    : displayString('page.contests.pickEmVoided', { team, reason });
}

/**
 * A pick'em contest's pick screen (#718): one week of the viewer's own entry, which takes a pick on
 * each game, a confidence value in a confidence pool, the tiebreaker on the week's last game, and a
 * submit before the first kickoff (the last section, the page's one form); after that its picks lock game by game.
 *
 * A survivor contest's week (#719) is the same screen with one pick: a tap picks the team, in
 * place of the entry's other pick; teams used in another week can't be picked, and there is no
 * tiebreaker. Each week is a covered slot (18.A0), picked and submitted on its own: a ONE_EVENT
 * season's weeks and a playoff's rounds (#785) are each a week of the switcher.
 */
export function PickEmEntryPage({ contest, entry, slot, switcher }: {
  contest: ContestDetailDto;
  entry: ContestEntryDetailDto;
  /** The week on screen: a covered slot an event plays (18.A0). */
  slot: ContestCoveredSlot;
  /** What turns the page to another week. */
  switcher: ReactNode;
}) {
  const displayPreferences = useDisplayPreferences();
  // When the week's picks close: the shown week's lock, as the API gives it (#3079), in the words the status line and the card use.
  const closes = slot.closesAt ? formatDateTimeDisplay(slot.closesAt, displayPreferences) : displayString('word.opensOnceGameTimeSet');

  return (
    <ContestEntryFrame
      contest={contest}
      entry={entry}
      failed={displayString('page.contests.pickEmLoadFailed')}
      header={(gamePicks) => ({
        phaseLabel: enumLabel('ContestStatus', contest.status),
        rules: [
          ...(gamePicks.mode ? [formatPickEmRulesName({ mode: gamePicks.mode, againstTheSpread: gamePicks.againstTheSpread, rankedTopN: gamePicks.slate?.rankedTopN ?? null })] : []),
          ...(isSurvivorWeek(gamePicks) ? [formatContestTypeName(gamePicks.contestType)] : []),
        ],
        status: gamePicks.status,
        statusLine: entryStatusLine({ closes, isOpen: gamePicks.canEdit, locks: picksLock(gamePicks), status: gamePicks.status }),
        title: gamePicks.entryName,
      })}
      loading={displayString('page.contests.pickEmLoading')}
      reads={gamePicksQueryOptions(contest, entry.id, slot.entrySlotId)}
      testId="pick-em-entry-page"
    >
      {(gamePicks) => <WeekPicks contest={contest} entryId={entry.id} gamePicks={gamePicks} slot={slot} switcher={switcher} />}
    </ContestEntryFrame>
  );
}

/** How a submitted week's picks lock: each at its own game's lock, so the page says that rather than one time. */
function picksLock(gamePicks: GamePicksResponse): string {
  return isSurvivorWeek(gamePicks) ? displayString('page.contests.pickEmYourPickLocks') : displayString('page.contests.pickEmEachPickLocks');
}

/** How to pick, by the pool's way of scoring a pick: words only. */
const HELP_BY_MODE: Record<PickEmMode, (week: { instruction: string; n: number }) => string> = {
  [PickEmMode.STRAIGHT_UP]: ({ instruction }) => displayString('page.contests.pickEmStraightHelp', { instruction }),
  [PickEmMode.CONFIDENCE]: (week) => displayString('page.contests.pickEmConfidenceHelp', week),
};

/** The week's games to pick, how far the entry is, and the Name and submit section. */
function WeekPicks({ contest, entryId, gamePicks, slot, switcher }: {
  contest: ContestDetailDto;
  entryId: string;
  gamePicks: GamePicksResponse;
  slot: ContestCoveredSlot;
  switcher: ReactNode;
}) {
  const match = contestMatchNoun(contest.sport);
  const participant = contestParticipantNoun(contest.sport);
  // A survivor playoff's round is a round of its event, which the API says of the week (`roundOfEvent`).
  const isPlayoff = isPlayoffSurvivor(gamePicks);
  /** What one pick covers: a week, or a playoff's round. */
  const period = isPlayoff ? displayString('page.contests.pickEmPeriodRound') : displayString('page.contests.pickEmPeriodWeek');
  // Whether the week can still change is the API's answer (#2633).
  const canChange = gamePicks.canEdit;
  const isSurvivor = isSurvivorWeek(gamePicks);
  const survivorTeam = isSurvivor ? survivorPickTeam(gamePicks) : null;
  const help = isSurvivor
    ? displayString('page.contests.pickEmSurvivorHelp', { participant: participant.one, period, match: match.one })
    : gamePicks.mode === null ? undefined
    : HELP_BY_MODE[gamePicks.mode]({ instruction: displayString('page.contests.pickEmTapEachGame'), n: gamePicks.confidenceCount ?? gamePicks.gameCount });

  return (
    <>
      {switcher}

      <StatStrip
        items={isSurvivor ? [
          { label: displayString('page.contests.pickEmYourPick'), value: survivorTeam?.name ?? displayString('page.contests.pickEmNoneYet'), testId: 'survivor-pick' },
          { label: displayString('page.contests.pickEmStatus'), value: displayString('page.contests.pickEmIn'), testId: 'survivor-status' },
        ] : [
          { label: displayString('page.contests.entryPicked'), value: displayString('page.contests.entryPickedOf', { picked: gamePicks.pickedCount, total: gamePicks.gameCount }), testId: 'pick-em-picked-count' },
          { label: displayString('page.contests.entryPoints'), value: formatScoredPoints(gamePicks.points), testId: 'pick-em-points' },
          { label: displayString('page.contests.entryMax'), value: formatScoredPoints(gamePicks.maxPossiblePoints), testId: 'pick-em-max-possible' },
        ]}
        testId="pick-em-progress"
      />

      {gamePicks.voidedPicks.length > 0 ? (
        <Notice data-testid="pick-em-voided-picks" tone="warning">
          <PlainList items={gamePicks.voidedPicks.map((voided) => voidedPickText(voided, participant.one, isSurvivor))} marker="none" />
        </Notice>
      ) : null}

      <SectionCard
        headingLevel={3}
        help={canChange ? help : undefined}
        helpLink={canChange ? { label: displayString('page.contests.entryHowToPlay'), to: buildHowToPlayFormatPath(contest.sportUrlSegment, contest.contestType) } : undefined}
        padded
        testId="pick-em-picks"
        title={canChange ? (isSurvivor ? displayString('page.contests.pickEmPickAWinner') : displayString('page.contests.pickEmPickEachGame')) : displayString('page.contests.pickEmPicks')}
        titleTestId="contest-entry-builder-heading"
        trailing={canChange ? <PicksSavedLine testId="pick-em-picks-saved" write={saveGamePicksWrite} /> : undefined}
      >
        <PickEmGames
          gamePicks={gamePicks}
          isOneSet={isSurvivor}
          pressOf={(game, team) => gameSidePick(contest, { entryId, contestSeasonSlotId: slot.entrySlotId }, gamePicks, game, team)}
        />
      </SectionCard>

      <GamePicksFinishSection
        contest={contest}
        contestSeasonSlotId={slot.entrySlotId}
        entryId={entryId}
        gamePicks={gamePicks}
        submitLabel={isPlayoff ? displayString('page.contests.pickEmSubmitRound') : displayString('page.contests.pickEmSubmitWeek')}
        testId="pick-em-finish"
        tiebreakerLabel={tiebreakerLabel(gamePicks, contestScoreUnit(contest.sport))}
      />
    </>
  );
}
