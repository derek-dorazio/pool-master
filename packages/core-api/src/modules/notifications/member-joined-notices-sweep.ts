/**
 * The member joined sweep (#903 B6, #2851, #3415): once the overnight hour has come in US Eastern
 * time, every five minutes it finds the leagues with joins yesterday that weren't told at once and
 * that haven't had the day's email, and queues one LEAGUE_MEMBER_JOINED_EMAILS job per league, in
 * one insert. It sends nothing itself: each job (`MemberJoinedNotices.tellNextDay`) tells one
 * league. Who was told, the day's email and each join's own, is one read for the sweep (#1169), and
 * a league whose joins were all told at once costs nothing more. Its root hands it its due reads
 * and the job starter only (architecture-rules §4).
 */

import type { LeagueMembershipRepository } from '@poolmaster/shared/db';
import type { LeagueMembership } from '@poolmaster/shared/domain';
import type { EmailConfig } from '@poolmaster/shared/dto';
import type { EmailService } from '../email';
import type { JobRequests, JobStarter } from '../background-jobs/background-job-queue';
import type { DueNotifications } from './due-notifications-scheduler';
import { easternDayOf } from './overnight-day';
import { dayBefore, joinsOn, LOOKBACK_MS, untoldJoins } from './member-joined-notices';
import { memberJoinedNextDayJob } from './member-joined-job';

export interface MemberJoinedNoticesSweepDeps {
  memberships: Pick<LeagueMembershipRepository, 'findActiveJoinedSince'>;
  email: Pick<EmailService, 'toldAbout' | 'leaguesToldAbout'>;
  /** The next day's email goes at the overnight hour every scheduled league email uses. */
  readConfig: () => Pick<EmailConfig, 'weeklyDigestHour'>;
  /** The sweep's timer starts each league's next day email (#3152). */
  jobs: JobRequests & Pick<JobStarter, 'enqueueAll'>;
}

export class MemberJoinedNoticesSweep implements DueNotifications {
  constructor(private readonly deps: MemberJoinedNoticesSweepDeps) {}

  /**
   * Queues one email per league for the members who joined yesterday and that no one was told
   * about, once the day's overnight hour has come.
   */
  async queueDue(now: Date): Promise<void> {
    const today = easternDayOf(now, this.deps.readConfig().weeklyDigestHour);
    if (today === null) return;
    const yesterday = dayBefore(today);
    const byLeague = new Map<string, LeagueMembership[]>();
    for (const membership of await this.deps.memberships.findActiveJoinedSince(new Date(now.getTime() - LOOKBACK_MS))) {
      const memberships = byLeague.get(membership.leagueId) ?? [];
      memberships.push(membership);
      byLeague.set(membership.leagueId, memberships);
    }
    const busy = [...byLeague]
      .map(([leagueId, memberships]) => ({ leagueId, joins: joinsOn(memberships, yesterday) }))
      .filter(({ joins }) => joins.length > 0);
    if (busy.length === 0) return;
    const due = await untoldJoins(this.deps.email, busy, yesterday);
    if (due.length === 0) return;
    await this.deps.jobs.enqueueAll(due.map(({ leagueId }) => memberJoinedNextDayJob(this.deps.jobs, { leagueId, day: yesterday })));
  }
}
