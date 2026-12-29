import { ContestEntryStatus, ContestFormat, ContestType, LeaderboardKind, PickOutcome } from '@poolmaster/contract';
import { displayString, eventNameLabel, slotLabel } from '@poolmaster/contract/display-strings';
import type { ContestDetailDto, ContestEntryDetailDto, ContestEntryStandingDetailDto } from '@/lib/api';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { ErrorState, LinkButton, LoadingState, Notice, SectionCard, StatStrip, TeamLine, formatPlace, type StatStripItem } from '@/features/shared/ui';
import { errorCodeMessage, extractErrorMessage, hasErrorCode } from '@/lib/errors';
import { entrySlotStatus, eventOfSlot, type ContestCoveredSlot } from './contest-events';
import { LEADERBOARD_REFUSAL_CODES } from './contest-leaderboard';
import { EntryStandingBody } from './entry-standing-body';
import { useContestEntryStandingQuery } from './use-contest-leaderboard';
import { useContestLeagueCode } from './use-contest-league';

const NOTHING_YET = '—';

/** What the entry's contest type shows beside its place. */
function typeStats({ standing, totalText }: ContestEntryStandingDetailDto): StatStripItem[] {
  const total = totalText ?? NOTHING_YET;
  switch (standing.kind) {
    case LeaderboardKind.ROSTER:
      return [{ label: displayString('page.contests.scoreTotal'), value: total, testId: 'entry-result-total' }];
    case LeaderboardKind.PICK_EM:
      return [
        { label: displayString('page.contests.entryPoints'), value: total, testId: 'entry-result-total' },
        { label: displayString('page.contests.lbRight'), value: standing.correctPickCount, testId: 'entry-result-right' },
      ];
    case LeaderboardKind.SURVIVOR:
      return [
        { label: displayString('page.contests.lbWeeks'), value: total, testId: 'entry-result-total' },
        { label: displayString('page.contests.lbStatus'), value: displayString(standing.alive ? 'page.contests.survIn' : 'page.contests.survOut'), testId: 'entry-result-status' },
      ];
    case LeaderboardKind.BRACKET: {
      const { champion, maxPossiblePoints } = standing;
      return [
        { label: displayString('page.contests.entryPoints'), value: total, testId: 'entry-result-total' },
        { label: displayString('page.contests.entryMax'), value: maxPossiblePoints, testId: 'entry-result-max' },
        {
          label: displayString('page.contests.boardChampion'),
          value: champion === null ? NOTHING_YET : (
            <TeamLine mark={champion.outcome === PickOutcome.BUSTED ? 'wrong' : 'none'} name={champion.name} seed={champion.seedNumber} testId="entry-result-champion" />
          ),
        },
      ];
    }
  }
}

/** The shown slot's own place and total, in a contest of several weeks or events; none for one, whose they are the contest's. */
function slotStats(contest: ContestDetailDto, slot: ContestCoveredSlot, { slotResult }: ContestEntryStandingDetailDto): StatStripItem[] {
  if (slotResult === null || contest.sportEvents.length < 2) return [];
  const event = eventOfSlot(contest, slot);
  const label = contest.contestFormat === ContestFormat.ROSTER && event ? eventNameLabel(event) : slotLabel(slot);
  const value = [slotResult.displayPosition, slotResult.totalText].filter((part) => part !== null).join(' · ');
  return [{ label, value: value || NOTHING_YET, testId: 'entry-result-slot' }];
}

function EntryStanding({ contest, isMine, isMissedWeek, slot, standing }: {
  contest: ContestDetailDto;
  isMine: boolean;
  /** A pick'em week that closed before the entry submitted it. */
  isMissedWeek: boolean;
  slot: ContestCoveredSlot;
  standing: ContestEntryStandingDetailDto;
}) {
  const isBracket = standing.standing.kind === LeaderboardKind.BRACKET;
  return (
    <>
      <StatStrip
        items={[
          { label: displayString('page.contests.lbPlace'), value: standing.position === null ? NOTHING_YET : formatPlace({ position: standing.position, tied: standing.tied }), testId: 'entry-result-place' },
          ...typeStats(standing),
          ...slotStats(contest, slot, standing),
        ]}
        testId="entry-result-stats"
      />
      {isMissedWeek ? <Notice data-testid="entry-result-missed-week">{displayString('page.contests.pickEmMissedNothing')}</Notice> : (
        <SectionCard className="[--lineup-surface:var(--card)]" headingLevel={3} testId="entry-result-picks" title={displayString(isBracket ? 'page.contests.bracketTitle' : 'page.contests.pickEmPicks')}>
          <EntryStandingBody contest={contest} entry={standing} isMine={isMine} />
        </SectionCard>
      )}
    </>
  );
}

/** The slot's results while their read has no answer: loading, or why there is none. */
function StandingPending({ contestId, error, onRetry }: { contestId: string; error: unknown; onRetry: () => void }) {
  const leagueCode = useContestLeagueCode();
  if (error === null) return <LoadingState body={displayString('page.contests.standingLoading')} testId="entry-result-loading" />;
  // The entry itself was just read, so a standing without it means it was never submitted.
  if (hasErrorCode(error, 'CONTEST_ENTRY_NOT_FOUND')) return <Notice data-testid="entry-result-not-submitted">{displayString('page.contests.standingNotSubmitted')}</Notice>;
  // Reading again cannot reveal picks before their time.
  const refusal = LEADERBOARD_REFUSAL_CODES.find((code) => hasErrorCode(error, code));
  return (
    <ErrorState
      action={refusal ? <LinkButton to={buildLeagueContestPath(leagueCode, contestId)} variant="subtle">{displayString('page.contests.standingBackToBoard')}</LinkButton> : undefined}
      body={refusal ? errorCodeMessage(refusal) : extractErrorMessage(error, { fallback: displayString('page.contests.standingLoadFailed') })}
      onRetry={refusal ? null : onRetry}
      testId="entry-result-error"
    />
  );
}

/** Where the entry stands in the contest and in the shown slot, then its picks there, from the one read that opens any leaderboard row. */
export function EntryResultStandingSection({ contest, entry, isMine, slot }: {
  contest: ContestDetailDto;
  entry: ContestEntryDetailDto;
  isMine: boolean;
  slot: ContestCoveredSlot;
}) {
  const { data, error, refetch } = useContestEntryStandingQuery({ contestId: contest.id, entryId: entry.id, contestSeasonSlotId: slot.contestSeasonSlotId });
  if (!data) return <StandingPending contestId={contest.id} error={error} onRetry={() => void refetch()} />;
  const isMissedWeek = contest.contestType === ContestType.PICK_EM && slot.isRevealed && entrySlotStatus(entry, slot) === ContestEntryStatus.DRAFT;
  return <EntryStanding contest={contest} isMine={isMine} isMissedWeek={isMissedWeek} slot={slot} standing={data} />;
}
