import { ContestType, LeaderboardKind, PickOutcome } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { Navigate, useParams } from 'react-router';
import type { ContestDetailDto, ContestEntryStandingDetailDto } from '@/lib/api';
import { buildLeagueContestEntryLinkPath, buildLeagueContestPath } from '@/features/leagues/league-routing';
import { ErrorState, LinkButton, LoadingState, SectionCard, StatStrip, TeamLine, formatPlace } from '@/features/shared/ui';
import { errorCodeMessage, extractErrorMessage, hasErrorCode } from '@/lib/errors';
import { describeBracketTiebreaker } from './bracket-layout';
import { BracketView } from './bracket-view';
import { drawBracket } from './bracket-view-model';
import { currentSlot } from './contest-events';
import { LEADERBOARD_REFUSAL_CODES } from './contest-leaderboard';
import { ContestPageFrame } from './contest-header';
import { ContestPagePending } from './contest-page-pending';
import { contestScoreUnit } from './contest-sport';
import { isMySquadsEntry } from './leaderboard-columns';
import { MineMarker } from './mine-marker';
import { leaderboardReads, useContestEntryStandingQuery } from './use-contest-leaderboard';
import { useContestLeague } from './use-contest-league';
import { useLiveContestQuery } from './use-contest-query';

const NOTHING_YET = '—';

/** The entry's place, points, the most it can still reach and its champion, then its bracket drawn read-only. */
function BracketStanding({ contest, entry, isMine }: { contest: ContestDetailDto; entry: ContestEntryStandingDetailDto; isMine: boolean }) {
  // The API answers a bracket contest with its bracket arms alone.
  if (entry.standing.kind !== LeaderboardKind.BRACKET || entry.picks.kind !== LeaderboardKind.BRACKET) return null;
  const { champion, maxPossiblePoints } = entry.standing;
  return (
    <>
      <StatStrip
        items={[
          { label: displayString('page.contests.lbPlace'), value: entry.position === null ? NOTHING_YET : formatPlace({ position: entry.position, tied: entry.tied }), testId: 'bracket-standing-place' },
          { label: displayString('page.contests.entryPoints'), value: entry.totalText ?? NOTHING_YET, testId: 'bracket-standing-points' },
          { label: displayString('page.contests.entryMax'), value: maxPossiblePoints, testId: 'bracket-standing-max' },
          {
            label: displayString('page.contests.boardChampion'),
            value: champion === null ? NOTHING_YET : (
              <TeamLine mark={champion.outcome === PickOutcome.BUSTED ? 'wrong' : 'none'} name={champion.name} seed={champion.seedNumber} testId="bracket-standing-champion" />
            ),
          },
        ]}
        testId="bracket-standing"
      />
      <SectionCard headingLevel={3} padded testId="bracket-standing-picks" title={displayString('page.contests.bracketTitle')}>
        <BracketView
          drawing={drawBracket(entry.picks.games)}
          isOwnEntry={isMine}
          picking={null}
          tiebreaker={describeBracketTiebreaker(entry.picks.tiebreakerValue, contestScoreUnit(contest.sport))}
        />
      </SectionCard>
    </>
  );
}

/** The page's body while its entry's read has no answer: loading, or why there is none. */
function StandingPending({ contestId, error, leagueCode, onRetry }: { contestId: string; error: unknown; leagueCode: string; onRetry: () => void }) {
  if (error === null) return <LoadingState body={displayString('page.contests.bracketLoading')} testId="bracket-standing-loading" />;
  // Reading again cannot find an entry the contest does not have, or reveal picks before their time.
  const refusal = [...LEADERBOARD_REFUSAL_CODES, 'CONTEST_ENTRY_NOT_FOUND' as const].find((code) => hasErrorCode(error, code));
  return (
    <ErrorState
      action={refusal ? <LinkButton to={buildLeagueContestPath(leagueCode, contestId)} variant="subtle">{displayString('page.contests.standingBackToBoard')}</LinkButton> : undefined}
      body={refusal ? errorCodeMessage(refusal) : extractErrorMessage(error, { fallback: displayString('page.contests.standingLoadFailed') })}
      onRetry={refusal ? null : onRetry}
      testId="bracket-standing-error"
    />
  );
}

/**
 * One entry's bracket opened from the leaderboard, on its own page since a bracket is too large
 * for a row (#4096): where it stands, then every game with its pick and how it came out, from
 * the one read that opens any leaderboard row. Read-only; picks are made on the entry page.
 * Any other contest type opens its rows on the leaderboard, so its address goes there.
 */
export function BracketStandingPage() {
  const { contestId = '', entryId = '' } = useParams<{ contestId: string; entryId: string }>();
  const contestQuery = useLiveContestQuery(contestId, () => leaderboardReads(contestId));
  const contest = contestQuery.data;
  const isBracket = contest?.contestType === ContestType.BRACKET;
  const standingQuery = useContestEntryStandingQuery({
    contestId,
    entryId,
    // A bracket is one pick sheet, so the slot its pages open on shows all of it.
    contestSeasonSlotId: contest && isBracket ? currentSlot(contest)?.contestSeasonSlotId ?? null : null,
    status: contest?.status,
  });
  const { leagueCode, viewer } = useContestLeague(contest?.leagueId);

  if (!contest) return <ContestPagePending error={contestQuery.error} onRetry={() => void contestQuery.refetch()} />;
  if (!isBracket) return <Navigate replace to={buildLeagueContestEntryLinkPath(leagueCode, contestId, entryId)} />;

  const entry = standingQuery.data;
  const isMine = entry !== undefined && isMySquadsEntry(viewer.mySquadId)({ squadId: entry.squad.id });
  return (
    <ContestPageFrame
      contest={contest}
      entryName={entry?.name ?? ''}
      headerTestId="bracket-standing-header"
      leagueCode={leagueCode}
      summary={entry ? <span data-testid="bracket-standing-team">{entry.squad.name}</span> : undefined}
      testId="bracket-standing-page"
      title={entry?.name ?? displayString('page.contests.headerEntry')}
      titleAside={isMine ? <MineMarker /> : undefined}
    >
      {entry
        ? <BracketStanding contest={contest} entry={entry} isMine={isMine} />
        : <StandingPending contestId={contestId} error={standingQuery.error} leagueCode={leagueCode} onRetry={() => void standingQuery.refetch()} />}
    </ContestPageFrame>
  );
}
