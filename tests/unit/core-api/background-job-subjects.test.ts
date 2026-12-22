/**
 * A failed job's subject (#3309): what a job's type definition reads from its typed payload, so a
 * newer success of the same subject replaces its failure; none for a type whose failure nothing, or
 * its next run, replaces. Never the dedupe key.
 */
import { expect } from '@jest/globals';
import { BackgroundJobSubjectKind, BackgroundJobType } from '@poolmaster/shared/domain';
import { backgroundJobSubjectOf } from '../../../packages/core-api/src/modules/background-jobs/background-job-payloads';
import { CrownDueCupsOf } from '../../../packages/core-api/src/modules/cups/cup-crowning-job-requests';
import { LeaderboardRebuildSubject } from '../../../packages/core-api/src/modules/contests/leaderboard-rebuild-job-requests';

describe('backgroundJobSubjectOf', () => {
  it('reads the contest of a Re-settle, the event of a go-live job and the league of a rating job, leaving out the request time each is keyed by', () => {
    expect([
      backgroundJobSubjectOf(BackgroundJobType.RESETTLE_CONTEST, { contestId: 'contest-1', seasonSlotId: 'slot-1', requestedAt: '2026-12-20T00:00:00.000Z' }),
      backgroundJobSubjectOf(BackgroundJobType.ACTIVATE_EVENT_CONTESTS, { sportEventId: 'event-1' }),
      backgroundJobSubjectOf(BackgroundJobType.RATE_LEAGUE_PLAYERS, { sportLeagueId: 'league-1' }),
    ]).toEqual([
      { kind: BackgroundJobSubjectKind.CONTEST, id: 'contest-1' },
      { kind: BackgroundJobSubjectKind.SPORT_EVENT, id: 'event-1' },
      { kind: BackgroundJobSubjectKind.SPORT_LEAGUE, id: 'league-1' },
    ]);
  });

  it('reads the subject a payload\'s case names: the event or contest of a board rebuild, and the contest, slot or cup a crowning is due on', () => {
    expect([
      backgroundJobSubjectOf(BackgroundJobType.REBUILD_LEADERBOARDS, { subject: LeaderboardRebuildSubject.EVENT, id: 'event-1' }),
      backgroundJobSubjectOf(BackgroundJobType.REBUILD_LEADERBOARDS, { subject: LeaderboardRebuildSubject.CONTEST, id: 'contest-1' }),
      backgroundJobSubjectOf(BackgroundJobType.CROWN_DUE_CUPS, { of: CrownDueCupsOf.SEASON_SLOT, sportLeagueId: 'league-1', seasonSlotId: 'slot-1' }),
      backgroundJobSubjectOf(BackgroundJobType.CROWN_DUE_CUPS, { of: CrownDueCupsOf.CUP, sportLeagueId: 'league-1', cupId: 'cup-1' }),
    ]).toEqual([
      { kind: BackgroundJobSubjectKind.SPORT_EVENT, id: 'event-1' },
      { kind: BackgroundJobSubjectKind.CONTEST, id: 'contest-1' },
      { kind: BackgroundJobSubjectKind.SEASON_SLOT, id: 'slot-1' },
      { kind: BackgroundJobSubjectKind.CUP, id: 'cup-1' },
    ]);
  });

  it('names no subject for a type whose failure nothing replaces (a per-correction email, a joins day) or whose next run replaces it (a sync)', () => {
    expect([
      backgroundJobSubjectOf(BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS, { contestId: 'contest-1', resettleJobId: 'job-1' }),
      backgroundJobSubjectOf(BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS, { leagueId: 'league-1', day: '2026-12-20' }),
      backgroundJobSubjectOf(BackgroundJobType.SYNC_LEAGUE_ROSTER, { sportLeagueId: 'league-1' }),
    ]).toEqual([undefined, undefined, undefined]);
  });
});
