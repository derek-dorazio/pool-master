/**
 * "New member joined" (#903 B6): a league's commissioners hear when someone accepts an invitation.
 *
 * Someone joins by accepting a league invitation or by being added as a squad's co-owner. The first
 * three people to join a league on a day (US Eastern) are each told at once. A busy day's rest are
 * told together the next day, in one email listing everyone not told at once, so a league filling
 * up from a shared invite link doesn't flood its commissioners. Its sweep
 * (`DueNotificationsScheduler`) calls `queueDue` every five minutes, which queues one
 * LEAGUE_MEMBER_JOINED_EMAILS job per league due one (#2851); the next day's email goes once the
 * overnight hour (EMAIL_CONFIG.weeklyDigestHour, 3am Eastern by default) has come, once per league,
 * its outbox idempotency key being the day and the league and the person.
 *
 * Joins are the league's active MEMBER memberships by when they joined: a commissioner (the league's
 * creator) is not a join, and someone who left again the same day no longer counts toward the
 * three. The outbox records who was told at once, and the next day's email lists the rest.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { LeagueMembershipRepository, LeagueRepository, SquadMembershipRepository } from '@poolmaster/shared/db';
import { EmailSubjectKind, emailDay, LeagueRole, type EmailSubjectOf, type League, type LeagueMembership, formatPersonName } from '@poolmaster/shared/domain';
import type { EmailSubjectByTemplate } from '../email/email-subjects';
import {
  emailRecipientOf,
  buildLeagueMembersAdminUrl,
  MemberJoinedTiming,
  type EmailService,
  type JoinedMember,
} from '../email';
import type { EmailConfig } from '@poolmaster/shared/dto';
import type { DueNotifications } from './due-notifications-scheduler';
import { leagueMembersOf, type LeagueMemberDeps, type LeagueMemberWithRole } from './league-members';
import { easternDateOf, easternDayOf } from './overnight-day';
import { errorMessage } from '../../core/error-message';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import { memberJoinedNextDayJob } from './member-joined-job';

/** The first this many joins of a league's day are told at once; the rest wait for the next day. */
const AT_ONCE_PER_DAY = 3;
/** Far enough back to cover all of yesterday in US Eastern time. */
const LOOKBACK_MS = 72 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** What the routes that add someone to a league are given: the one instance the scheduler sweeps too. */
export interface MemberJoinedModuleOptions {
  memberJoined: Pick<MemberJoinedNotices, 'tellJoined'>;
}

export interface MemberJoinedNoticeDeps extends LeagueMemberDeps {
  memberships: Pick<LeagueMembershipRepository, 'findByLeagues' | 'findActiveJoinedSince' | 'countActiveByLeagues'>;
  leagues: Pick<LeagueRepository, 'findById'>;
  /** Each joiner's squad, by name. */
  squadMemberships: Pick<SquadMembershipRepository, 'findByLeagueUsersWithSquadName'>;
  email: Pick<EmailService, 'sendMany' | 'toldAbout' | 'leaguesToldAbout'>;
  /** Where the sweep queues each league's next day email (#2851). */
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  /** The next day's email goes at the overnight hour every scheduled league email uses. */
  readConfig: () => Pick<EmailConfig, 'weeklyDigestHour'>;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}

/** One email due to a league's commissioners: who joined, and when they are told. */
interface JoinNotice {
  league: League;
  timing: MemberJoinedTiming;
  joins: LeagueMembership[];
  /** The join for an at-once email, the day for the next day's (#2418). */
  about: EmailSubjectByTemplate['LEAGUE_MEMBER_JOINED'];
}

/** The at-once email's subject for one join: the membership and when it joined, as a rejoin is a new join. */
function atOnceAbout(membership: LeagueMembership): EmailSubjectOf<typeof EmailSubjectKind.LEAGUE_MEMBERSHIP> {
  return { kind: EmailSubjectKind.LEAGUE_MEMBERSHIP, leagueMembershipId: membership.id, joinedAt: membership.joinedAt };
}

/** The day before `date` (YYYY-MM-DD), as YYYY-MM-DD. */
function dayBefore(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) - DAY_MS).toISOString().slice(0, 10);
}

/** The memberships among `memberships` that count as joins on `date`, in the order they joined. */
function joinsOn(memberships: LeagueMembership[], date: string): LeagueMembership[] {
  return memberships
    .filter((membership) => membership.role === LeagueRole.MEMBER && easternDateOf(membership.joinedAt) === date)
    .sort((left, right) => left.joinedAt.getTime() - right.joinedAt.getTime() || left.id.localeCompare(right.id));
}

export class MemberJoinedNotices implements DueNotifications {
  constructor(private readonly deps: MemberJoinedNoticeDeps) {}

  /**
   * Tells the league's commissioners of `membership`'s join at once, if it is one of the day's
   * first three. The member has already joined, so a failure is logged rather than thrown.
   */
  async tellJoined(membership: LeagueMembership): Promise<void> {
    try {
      const league = await this.deps.leagues.findById(membership.leagueId);
      if (!league?.isActive) return;
      // The league's memberships say whether this join is one of the day's first three, and then
      // name the members the email goes to, so they are read once (#1355).
      const memberships = await this.deps.memberships.findByLeagues([league.id]);
      const today = joinsOn(memberships, easternDateOf(membership.joinedAt));
      const position = today.findIndex((join) => join.id === membership.id);
      if (position < 0 || position >= AT_ONCE_PER_DAY) return;
      const members = leagueMembersOf([league.id], memberships, await this.deps.users.findActiveByLeagues([league.id]));
      await this.sendEach(
        [{ league, timing: MemberJoinedTiming.AT_ONCE, joins: [membership], about: atOnceAbout(membership) }],
        (_notice, error) => this.failedAtOnce(membership, error),
        members,
      );
    } catch (error) {
      this.failedAtOnce(membership, error);
    }
  }

  private failedAtOnce(membership: LeagueMembership, error: unknown): void {
    this.deps.logger?.error({
      action: 'email.memberJoined.failed',
      data: { leagueId: membership.leagueId, membershipId: membership.id, error: errorMessage(error) },
    }, 'Failed to queue the new member joined email');
  }

  /**
   * Queues one LEAGUE_MEMBER_JOINED_EMAILS job per league with joins yesterday that weren't told
   * at once and that hasn't been told (#2851), in one insert, once the overnight hour has come in
   * US Eastern time, and sends none itself. Who was told, the day's email and each join's own, is
   * one read for the sweep (#1169), and a league whose joins were all told at once costs nothing
   * more.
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
    const due = await this.untoldJoins(busy, yesterday);
    if (due.length === 0) return;
    // poolmaster-allow-direct-job: the member joined sweep's timer starts each league's next day email
    await this.deps.jobs.enqueueAll(due.map(({ leagueId }) => memberJoinedNextDayJob(this.deps.jobs, { leagueId, day: yesterday })));
  }

  /**
   * One league's email of `day`'s joins not told at once, the LEAGUE_MEMBER_JOINED_EMAILS job
   * (#2851). The outbox is the record of who was told at once, so someone leaving later that day,
   * or a join committing after a later one, never drops or repeats anyone. A league already told
   * that day, no longer active, or whose joins were all told at once leaves no row.
   */
  async tellNextDay(leagueId: string, day: string): Promise<BackgroundJobAnswer> {
    try {
      const [league, memberships] = await Promise.all([
        this.deps.leagues.findById(leagueId),
        this.deps.memberships.findByLeagues([leagueId]),
      ]);
      if (!league?.isActive) return DISCARD_BACKGROUND_JOB;
      const due = (await this.untoldJoins([{ leagueId, joins: joinsOn(memberships, day) }], day)).at(0);
      if (due === undefined) return DISCARD_BACKGROUND_JOB;
      const notice: JoinNotice = { league, timing: MemberJoinedTiming.NEXT_DAY, joins: due.untold, about: { kind: EmailSubjectKind.LEAGUE_DAY, leagueId, day: emailDay(day) } };
      const members = leagueMembersOf([leagueId], memberships, await this.deps.users.findActiveByLeagues([leagueId]));
      await this.sendEach([notice], (_notice, error) => { throw error; }, members);
      return { changedCount: due.untold.length, result: { joins: due.untold.length } };
    } catch (error) {
      this.deps.logger?.error({
        action: 'email.memberJoined.nextDayFailed',
        data: { leagueId, day, error: errorMessage(error) },
      }, 'Failed to queue the next day\'s new member joined email');
      throw error;
    }
  }

  /**
   * Of each league's joins on `day`, the leagues not yet told that day with joins not told at
   * once, and those joins: who was told, the day's email and each join's own, read once for all
   * the leagues given.
   */
  private async untoldJoins(
    busy: ReadonlyArray<{ leagueId: string; joins: LeagueMembership[] }>,
    day: string,
  ): Promise<Array<{ leagueId: string; untold: LeagueMembership[] }>> {
    const joins = busy.flatMap(({ joins: leagueJoins }) => leagueJoins);
    if (joins.length === 0) return [];
    const [[toldThatDay], toldAtOnce] = await Promise.all([
      this.deps.email.leaguesToldAbout('LEAGUE_MEMBER_JOINED', [{ kind: EmailSubjectKind.LEAGUE_DAY, day: emailDay(day) }]),
      this.deps.email.toldAbout('LEAGUE_MEMBER_JOINED', joins.map(atOnceAbout)),
    ]);
    const toldJoins = new Set(joins.filter((_join, index) => toldAtOnce[index]).map((join) => join.id));
    return busy
      .filter(({ leagueId }) => !toldThatDay.has(leagueId))
      .map(({ leagueId, joins: leagueJoins }) => ({ leagueId, untold: leagueJoins.filter((join) => !toldJoins.has(join.id)) }))
      .filter(({ untold }) => untold.length > 0);
  }

  /**
   * Each notice's email to its league's commissioners, given each league's members. Member counts
   * and joiners' squads are read once for all of them, not once per league or joiner (#1336); a
   * notice whose email fails goes to `failed`, and the rest still go.
   */
  private async sendEach(
    notices: readonly JoinNotice[],
    failed: (notice: JoinNotice, error: unknown) => void,
    membersByLeague: ReadonlyMap<string, LeagueMemberWithRole[]>,
  ): Promise<void> {
    const leagueIds = notices.map(({ league }) => league.id);
    const [counts, squads] = await Promise.all([
      this.deps.memberships.countActiveByLeagues([...new Set(leagueIds)]),
      this.deps.squadMemberships.findByLeagueUsersWithSquadName(notices.flatMap(({ league, joins }) =>
        joins.map((join) => ({ leagueId: league.id, userId: join.userId })))),
    ]);
    const squadNames = new Map(squads.map((squad) => [`${squad.leagueId}:${squad.userId}`, squad.squadName]));
    for (const notice of notices) {
      try {
        await this.send(notice, membersByLeague.get(notice.league.id) ?? [], counts.get(notice.league.id) ?? 0, squadNames);
      } catch (error) {
        failed(notice, error);
      }
    }
  }

  private async send(
    { league, timing, joins, about }: JoinNotice,
    members: readonly LeagueMemberWithRole[],
    memberCount: number,
    squadNames: ReadonlyMap<string, string>,
  ): Promise<void> {
    const names = new Map(members.map(({ user }) => [user.id, formatPersonName(user)]));
    const joined = joins.map((join): JoinedMember => ({
      name: names.get(join.userId) ?? '',
      squadName: squadNames.get(`${league.id}:${join.userId}`) ?? null,
    }));
    const membersUrl = buildLeagueMembersAdminUrl(this.deps.appBaseUrl, league.leagueCode);
    // Every commissioner's email in one write (#3003): all are recorded or none is, so a failure
    // never leaves the notice told to some and the rest lost to the told check.
    await this.deps.email.sendMany('LEAGUE_MEMBER_JOINED', members.filter(({ role }) => role === LeagueRole.COMMISSIONER).map(({ user }) => ({
      to: emailRecipientOf(user),
      about,
      league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
      data: {
        userName: formatPersonName(user),
        leagueName: league.name,
        timing,
        joined,
        memberCount,
        membersUrl,
      },
    })));
  }
}
