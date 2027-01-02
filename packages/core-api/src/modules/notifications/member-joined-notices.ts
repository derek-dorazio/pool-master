/**
 * "New member joined" (#903 B6): a league's commissioners hear when someone accepts an invitation.
 *
 * Someone joins by accepting a league invitation or by being added as a squad's co-owner. The first
 * three people to join a league on a day (US Eastern) are each told at once. A busy day's rest are
 * told together the next day, in one email listing everyone not told at once, so a league filling
 * up from a shared invite link doesn't flood its commissioners. Its sweep
 * (`MemberJoinedNoticesSweep`, on a `DueNotificationsScheduler`) queues one
 * LEAGUE_MEMBER_JOINED_EMAILS job per league due one every five minutes (#2851), and this class
 * runs it (`tellNextDay`); the next day's email goes once the
 * overnight hour (EMAIL_CONFIG.weeklyDigestHour, 3am Eastern by default) has come, once per league,
 * its outbox idempotency key being the day and the league and the person.
 *
 * Joins are the league's active MEMBER memberships by when they joined: a commissioner (the league's
 * creator) is not a join, and someone who left again the same day no longer counts toward the
 * three. The outbox records who was told at once, and the next day's email lists the rest.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { EmailTemplateDefinitionReader, LeagueMembershipRepository, LeagueRepository, SquadMembershipRepository, UserRepository } from '@poolmaster/shared/db';
import {
  isActiveMembership,
  isActiveLeague,
  EmailSubjectKind,
  emailDay,
  LeagueRole,
  type EmailSubjectOf,
  type League,
  type LeagueMembership,
  formatPersonName,
  itemAt,
  onlyOne,
  MemberJoinedTiming,
} from '@poolmaster/shared/domain';
import type { EmailSubjectByTemplate } from '../email/email-subjects';
import {
  emailRecipientOf,
  buildLeagueMembersAdminUrl,
  type EmailService,
  type JoinedMember,
} from '../email';
import { easternDateOf, easternDayBounds } from '../../core/eastern-day';
import { errorMessage } from '../../core/error-message';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';

/** The at-once emails a join sends, and the next day's job's handler (#2851). The sweep is `MemberJoinedNoticesSweep`. */
export interface MemberJoinedNoticeDeps {
  /** How many of a league's joins in a day are told at once; the rest wait for the next day (#4441). */
  emailTemplateDefinitions: Pick<EmailTemplateDefinitionReader, 'definitionOf'>;
  /**
   * `lockLeague` comes before each job's told read: the at-once job and the next day job each
   * decide what to send from what the other sent, so whichever runs second waits for the first to
   * commit and sees its email (#3526). Joins take the same lock.
   */
  memberships: Pick<LeagueMembershipRepository, 'findByLeagueAndUser' | 'countMemberJoinsBefore' | 'findLeagueMembersJoinedBetween' | 'countActiveByLeagues' | 'lockLeague'>;
  /** The league's commissioners, whom the email goes to, and the joiners, whom it names. */
  users: Pick<UserRepository, 'findActiveCommissioners' | 'findByIds'>;
  leagues: Pick<LeagueRepository, 'findById'>;
  /** Each joiner's squad, by name. */
  squadMemberships: Pick<SquadMembershipRepository, 'findByLeagueUsersWithSquadName'>;
  email: Pick<EmailService, 'sendMany' | 'toldAbout' | 'leaguesToldAbout'>;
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

/**
 * Of each league's joins on `day`, the leagues not yet told that day with joins not told at once,
 * and those joins: who was told, the day's email and each join's own, read once for all the
 * leagues given. The sweep asks for every busy league, a league's job for its own.
 */
export async function untoldJoins(
  email: Pick<EmailService, 'toldAbout' | 'leaguesToldAbout'>,
  busy: ReadonlyArray<{ leagueId: string; joins: LeagueMembership[] }>,
  day: string,
): Promise<Array<{ leagueId: string; untold: LeagueMembership[] }>> {
  const joins = busy.flatMap(({ joins: leagueJoins }) => leagueJoins);
  if (joins.length === 0) return [];
  const [toldEachDay, toldAtOnce] = await Promise.all([
    email.leaguesToldAbout('LEAGUE_MEMBER_JOINED', [{ kind: EmailSubjectKind.LEAGUE_DAY, day: emailDay(day) }]),
    email.toldAbout('LEAGUE_MEMBER_JOINED', joins.map(atOnceAbout)),
  ]);
  const toldThatDay = onlyOne(toldEachDay, 'leagues told that day');
  const toldJoins = new Set(joins.filter((_join, index) => itemAt(toldAtOnce, index, 'told answer')).map((join) => join.id));
  return busy
    .filter(({ leagueId }) => !toldThatDay.has(leagueId))
    .map(({ leagueId, joins: leagueJoins }) => ({ leagueId, untold: leagueJoins.filter((join) => !toldJoins.has(join.id)) }))
    .filter(({ untold }) => untold.length > 0);
}

export class MemberJoinedNotices {
  constructor(private readonly deps: MemberJoinedNoticeDeps) {}

  /**
   * The LEAGUE_MEMBER_JOINED_EMAIL job (#3446): tells the league's commissioners of the joiner's
   * join at once, if it is one of the day's first `atOncePerDay` and nobody was told of it yet. The join
   * queued the job in its own transaction, so the member has joined; a failure throws, failing this
   * job alone, and the runner tries it again. A league no longer active, a joiner who left again,
   * a join past those or one told already leaves no row.
   */
  async tellJoined(leagueId: string, userId: string): Promise<BackgroundJobAnswer> {
    const league = await this.deps.leagues.findById(leagueId);
    if (!league || !isActiveLeague(league)) return DISCARD_BACKGROUND_JOB;
    // Before the told read, so a next day job running at the same moment waits for this one (#3526).
    await this.deps.memberships.lockLeague(league.id);
    // Behind the lock, so never the task's remembered membership.
    const membership = await this.deps.memberships.findByLeagueAndUser(league.id, userId, { fresh: true });
    if (!isActiveMembership(membership) || membership.role !== LeagueRole.MEMBER) return DISCARD_BACKGROUND_JOB;
    const joinedBefore = await this.deps.memberships.countMemberJoinsBefore(membership, easternDayBounds(easternDateOf(membership.joinedAt)).from);
    if (joinedBefore >= this.deps.emailTemplateDefinitions.definitionOf('LEAGUE_MEMBER_JOINED').atOncePerDay) return DISCARD_BACKGROUND_JOB;
    const about = atOnceAbout(membership);
    // A retry that comes after the day's next day email listed this join, as not told at once,
    // tells nobody twice.
    const nextDay = { kind: EmailSubjectKind.LEAGUE_DAY, leagueId: league.id, day: emailDay(easternDateOf(membership.joinedAt)) } as const;
    if ((await this.deps.email.toldAbout('LEAGUE_MEMBER_JOINED', [about, nextDay])).some(Boolean)) return DISCARD_BACKGROUND_JOB;
    await this.sendNotice({ league, timing: MemberJoinedTiming.AT_ONCE, joins: [membership], about });
    return { changedCount: 1, result: { joins: 1 } };
  }

  /**
   * One league's email of `day`'s joins not told at once, the LEAGUE_MEMBER_JOINED_EMAILS job
   * (#2851). The outbox is the record of who was told at once, so someone leaving later that day,
   * or a join committing after a later one, never drops or repeats anyone. A league already told
   * that day, no longer active, or whose joins were all told at once leaves no row.
   */
  async tellNextDay(leagueId: string, day: string): Promise<BackgroundJobAnswer> {
    try {
      // Before the told read, so an at-once job running at the same moment waits for this one, or
      // this one for it (#3526).
      await this.deps.memberships.lockLeague(leagueId);
      const [league, joins] = await Promise.all([
        this.deps.leagues.findById(leagueId),
        this.deps.memberships.findLeagueMembersJoinedBetween(leagueId, easternDayBounds(day)),
      ]);
      if (!league || !isActiveLeague(league)) return DISCARD_BACKGROUND_JOB;
      const due = (await untoldJoins(this.deps.email, [{ leagueId, joins }], day)).at(0);
      if (due === undefined) return DISCARD_BACKGROUND_JOB;
      const notice: JoinNotice = { league, timing: MemberJoinedTiming.NEXT_DAY, joins: due.untold, about: { kind: EmailSubjectKind.LEAGUE_DAY, leagueId, day: emailDay(day) } };
      await this.sendNotice(notice);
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
   * One notice's email to its league's commissioners. The commissioners, the member count and the
   * joiners' accounts and squads are each read once for it, not once per joiner (#1336). A send
   * that fails throws to the caller (#3069).
   */
  private async sendNotice({ league, timing, joins, about }: JoinNotice): Promise<void> {
    const joinerIds = joins.map((join) => join.userId);
    const [commissioners, joiners, counts, squads] = await Promise.all([
      this.deps.users.findActiveCommissioners(league.id),
      this.deps.users.findByIds(joinerIds),
      this.deps.memberships.countActiveByLeagues([league.id]),
      this.deps.squadMemberships.findByLeagueUsersWithSquadName(joinerIds.map((userId) => ({ leagueId: league.id, userId }))),
    ]);
    const names = new Map(joiners.map((user) => [user.id, formatPersonName(user)]));
    // One notice is one league's, so a joiner's team is found by who they are.
    const squadNames = new Map(squads.map((squad) => [squad.userId, squad.squadName]));
    const joined = joins.map((join): JoinedMember => ({
      name: names.get(join.userId) ?? '',
      squadName: squadNames.get(join.userId) ?? null,
    }));
    const membersUrl = buildLeagueMembersAdminUrl(this.deps.appBaseUrl, league.leagueCode);
    // Every commissioner's email in one write (#3003): all are recorded or none is, so a failure
    // never leaves the notice told to some and the rest lost to the told check.
    await this.deps.email.sendMany('LEAGUE_MEMBER_JOINED', commissioners.map((user) => ({
      to: emailRecipientOf(user),
      about,
      league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
      data: {
        userName: formatPersonName(user),
        leagueName: league.name,
        timing,
        joined,
        memberCount: counts.get(league.id) ?? 0,
        membersUrl,
      },
    })));
  }
}
