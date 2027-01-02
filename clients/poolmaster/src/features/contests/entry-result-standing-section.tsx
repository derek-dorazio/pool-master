import { assertNever, LeaderboardKind, type PickOutcome } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestDetailDto, ContestEntryDetailDto, ContestEntryStandingDetailDto } from '@/lib/api';
import { Notice, QueryState, SectionCard, StatStrip, TeamLine, formatPlace, type StatStripItem } from '@/features/shared/ui';
import type { ContestCoveredSlot } from './contest-events';
import { slotResultOf } from './entry-slot-result';
import { EntryStandingBody } from './components';
import { useContestEntryStandingQuery } from './use-contest-leaderboard';

const NOTHING_YET = '—';

/** How the champion an entry picked is marked, by how that pick has gone. */
const CHAMPION_MARK: Record<PickOutcome, 'wrong' | 'none'> = { BUSTED: 'wrong', CORRECT: 'none', PENDING: 'none', PUSH: 'none' };

/** What the entry's picks are headed, by the kind of board it stands on. */
function picksHeading(kind: LeaderboardKind): string {
  switch (kind) {
    case LeaderboardKind.ROSTER:
    case LeaderboardKind.PICK_EM:
    case LeaderboardKind.SURVIVOR:
      return displayString('page.contests.pickEmPicks');
    case LeaderboardKind.BRACKET:
      return displayString('page.contests.bracketTitle');
    default:
      return assertNever(kind, 'leaderboard kind');
  }
}

/** What stands in place of the picks of a week the API says the entry missed (#4381); null where the picks show. A survivor's missed week says so in its own body, as the week that cost it. */
function missedWeekWords({ slotMissed, standing }: ContestEntryStandingDetailDto): string | null {
  switch (standing.kind) {
    case LeaderboardKind.PICK_EM:
      return slotMissed ? displayString('page.contests.pickEmMissedNothing') : null;
    case LeaderboardKind.ROSTER:
    case LeaderboardKind.SURVIVOR:
    case LeaderboardKind.BRACKET:
      return null;
    default:
      return assertNever(standing, 'leaderboard kind');
  }
}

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
            <TeamLine mark={CHAMPION_MARK[champion.outcome]} name={champion.name} seed={champion.seedNumber} testId="entry-result-champion" />
          ),
        },
      ];
    }
  }
}

function EntryStanding({ contest, isMine, slot, standing }: {
  contest: ContestDetailDto;
  isMine: boolean;
  slot: ContestCoveredSlot;
  standing: ContestEntryStandingDetailDto;
}) {
  const missedWords = missedWeekWords(standing);
  const slotResult = slotResultOf(contest, slot, standing);
  return (
    <>
      <StatStrip
        items={[
          { label: displayString('page.contests.lbPlace'), value: standing.position === null ? NOTHING_YET : formatPlace({ position: standing.position, tied: standing.tied }), testId: 'entry-result-place' },
          ...typeStats(standing),
          ...(slotResult === null ? [] : [{ label: slotResult.slot, value: slotResult.standing, testId: 'entry-result-slot' }]),
        ]}
        testId="entry-result-stats"
      />
      {missedWords !== null ? <Notice data-testid="entry-result-missed-week">{missedWords}</Notice> : (
        <SectionCard headingLevel={3} testId="entry-result-picks" title={picksHeading(standing.standing.kind)}>
          <EntryStandingBody contest={contest} entry={standing} isMine={isMine} />
        </SectionCard>
      )}
    </>
  );
}

/** Where the entry stands in the contest and in the shown slot, then its picks there, from the one read that opens any leaderboard row. */
export function EntryResultStandingSection({ contest, entry, isMine, slot }: {
  contest: ContestDetailDto;
  entry: ContestEntryDetailDto;
  isMine: boolean;
  slot: ContestCoveredSlot;
}) {
  const query = useContestEntryStandingQuery({ contestId: contest.id, entryId: entry.id, contestSeasonSlotId: slot.contestSeasonSlotId });
  return (
    <QueryState
      error={displayString('page.contests.standingLoadFailed')}
      loading={displayString('page.contests.standingLoading')}
      // The entry itself was just read, so a standing that is not there is most likely one never submitted.
      notFound={displayString('page.contests.standingNotSubmitted')}
      query={query}
      size="tile"
      testId="entry-result"
    >
      {(standing) => <EntryStanding contest={contest} isMine={isMine} slot={slot} standing={standing} />}
    </QueryState>
  );
}
