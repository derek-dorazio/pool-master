/**
 * The clock-driven emails that help a commissioner set up contests (#845): "Coming up soon" (C1)
 * about 10 days before an event starts, "Ready for contests" (C2) once it is released and starts
 * within 7 days, and "Your contest isn't open yet" (C4) when a contest is still a draft 48 hours
 * before its picks close.
 *
 * C1 and C2 are about a set of Season slots (#2020): the slots the default setups' offerings cover
 * (`NoticeOfferingsReader`, built and checked by the steps Create contest's offerings are, #3955),
 * so the Super Bowl is told of on
 * its own, apart from the rest of the playoffs. One email per league per slot set lists every
 * default setup covering exactly that set; C2 lists those that can open now. They go to every
 * active commissioner of every active league, for the slot sets of every sport league the league
 * favors, or every one while it favors none (#851, #2709); each league sends its own, so a commissioner of two leagues gets one from
 * each. C2 skips a league that already has a contest on that slot set. A set of week slots is told
 * of only when it holds its competition's first week (`NoticeSetupsRead.firstWeekSlotIds`), not every week. C4 goes
 * to the contest's league's commissioners.
 *
 * A league whose commissioners chose the weekly digest (#851) gets neither C1 nor C2. Instead its
 * commissioners get one email on Monday, every league's at the same hour in US Eastern time
 * (EMAIL_CONFIG.weeklyDigestHour, 3am by default, so it is waiting in the morning), listing the
 * slot sets of the next two weeks the league would have heard about, by week, with whether the
 * league has a contest on each. A week with nothing coming up sends nothing.
 *
 * Its sweep (`CommissionerNoticesSweep`, on a `DueNotificationsScheduler`) works out the leagues due
 * any of them every five minutes and queues one LEAGUE_COMMISSIONER_NOTICES job per league (#2850);
 * the job, this class, reads and sends that league's own. Both find what is due through
 * `CommissionerNoticesDue` (#3415). Each email
 * is queued once: its outbox idempotency key is the slot set and league (C1, C2), the contest (C4)
 * or the Monday and the league (the digest) and the person, and a league or contest already told is skipped before any work. So if a
 * send fails partway through a league's commissioners, the rest of that league is not told.
 */

import type { FastifyBaseLogger } from 'fastify';
import type {
  ContestEntryStandingRepository,
  SportEventRepository,
  SportLeagueRepository,
} from '@poolmaster/shared/db';
import {
  formatPersonName,
  type OfferedTemplate,
  ContestOpeningReason,
  DigestEventState,
  formatParticipantCount,
  type EventPage,
  eventSportDefinition,
  formatContestTypeName,
  type League,
  type SportEvent,
  sportVocabulary,
  type User,
  EmailSubjectKind,
  emailDay,
  emailSlotSet,
  onlyOne,
} from '@poolmaster/shared/domain';
import type { EventPageService } from '../event-pages/service';
import {
  emailRecipientOf,
  buildContestAdminUrl,
  buildCreateContestUrl,
  buildEmailEventHeader,
  buildEmailFormatImageUrl,
  buildEmailSportImageUrl,
  buildEventPageUrl,
  buildLeagueAdminContestsUrl,
  buildLeagueContestTypesUrl,
  type ContestSetupTile,
  type EmailEventHeader,
  type EmailService,
  type PreviousContestWinners,
  type WeeklyDigestEvent,
} from '../email';
import { activeCommissionersByLeague, type LeagueMemberDeps } from './league-members';
import { errorMessage } from '../../core/error-message';
import { DISCARD_BACKGROUND_JOB, QueuesJobs, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import type { JobRequests } from '../background-jobs/background-job-queue';
import { CommissionerNoticeOf, commissionerNoticeJob, noticesPageRequests, type CommissionerNoticeJobPayload, type CommissionerNoticesPageJobPayload } from './commissioner-notices-job';
import {
  CommissionerNoticesDue,
  DIGEST_WEEK_MS,
  hearsAbout,
  isOpen,
  leagueIdsBySlotSet,
  type CommissionerNoticesDueDeps,
  type ContestNotOpenDue,
  type DueRun,
  type EventNoticeKey,
  type SlotSet,
} from './commissioner-notices-due';

/** One league's job's handler (#2850): what is due (`CommissionerNoticesDue`) and the emails. The sweep is `CommissionerNoticesSweep`. */
export interface CommissionerNoticeDeps extends CommissionerNoticesDueDeps, LeagueMemberDeps {
  /** The due draft's event, and C1 and C2's event, field and last edition. */
  sportEvents: Pick<SportEventRepository, 'findByIds' | 'countParticipants' | 'findPreviousEditionIds'>;
  /** C1, C2 and the digest name each slot set's sport league. */
  sportLeagues: Pick<SportLeagueRepository, 'findByIds'>;
  /** The event page offering each slot set's event, which C1, C2 and the digest link to. */
  eventPages: Pick<EventPageService, 'pagesByEvent'>;
  /** Last year's contests' winners. */
  standings: Pick<ContestEntryStandingRepository, 'findWinnersByContests'>;
  email: Pick<EmailService, 'sendMany' | 'toldAbout' | 'leaguesToldAbout'>;
  /** Where the league's job queues one job per notice due (#3069). */
  jobs: JobRequests;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}

/** A slot set an email is about, with its event and its sport league's name. */
interface SlotSetAbout {
  set: SlotSet;
  sportEvent: SportEvent;
  sportLeagueName: string;
}

/** Each league's commissioners, read for many leagues at once and remembered for the run (#1255). */
class LeagueCommissioners {
  private readonly known = new Map<string, Promise<User[]>>();

  constructor(private readonly deps: LeagueMemberDeps) {}

  /** Reads the commissioners of every league named that is not read yet, in one read of each kind. */
  async load(leagueIds: readonly string[]): Promise<void> {
    const missing = [...new Set(leagueIds)].filter((leagueId) => !this.known.has(leagueId));
    if (missing.length === 0) return;
    const read = activeCommissionersByLeague(this.deps, missing);
    for (const leagueId of missing) {
      const commissioners = read.then((byLeague) => byLeague.get(leagueId) ?? []);
      // The read's failure is thrown by the await below; each league's copy must not also go unhandled.
      commissioners.catch(() => undefined);
      this.known.set(leagueId, commissioners);
    }
    await read;
  }

  async of(leagueId: string): Promise<User[]> {
    await this.load([leagueId]);
    return await this.known.get(leagueId) ?? [];
  }
}

/** One league's job's run (#2850): what is due to it, and what it sends. */
interface NoticeRun extends DueRun {
  leagueId: string;
  commissioners: LeagueCommissioners;
  eventPages: () => Promise<Map<string, EventPage>>;
}

export class CommissionerNotices {
  private readonly due: CommissionerNoticesDue;

  constructor(private readonly deps: CommissionerNoticeDeps) {
    this.due = new CommissionerNoticesDue(deps);
  }

  /**
   * One league's C1, C2, digest and C4 due now, the LEAGUE_COMMISSIONER_NOTICES job (#2850), read
   * for that league alone and queued as one LEAGUE_COMMISSIONER_NOTICE job per notice (#3069), so a
   * notice that fails never holds back the league's others. It sends none itself. A league no
   * longer due any (told since, closed, or with no active commissioner) leaves no row.
   */
  async noticeLeague(leagueId: string, now: Date): Promise<BackgroundJobAnswer> {
    const run = this.runFor(now, leagueId);
    const [eventNotices, digests, notOpen] = [await this.due.eventNotices(run), await this.due.digests(run), await this.due.contestsNotOpen(run)];
    const notices: CommissionerNoticeJobPayload[] = [
      ...eventNotices.map(({ set }): CommissionerNoticeJobPayload => ({ of: CommissionerNoticeOf.SLOT_SET, leagueId, seasonSlotIds: [...set.seasonSlotIds] })),
      ...(digests?.due.some((league) => league.id === leagueId) ? [{ of: CommissionerNoticeOf.WEEKLY_DIGEST, leagueId } satisfies CommissionerNoticeJobPayload] : []),
      ...notOpen.map(({ contest }): CommissionerNoticeJobPayload => ({ of: CommissionerNoticeOf.CONTEST_NOT_OPEN, leagueId, contestId: contest.id })),
    ];
    if (notices.length === 0) return DISCARD_BACKGROUND_JOB;
    return new QueuesJobs(
      notices.map((notice) => commissionerNoticeJob(this.deps.jobs, notice)),
      (queuedCount) => ({ changedCount: queuedCount, result: { notices: notices.length } }),
    );
  }

  /**
   * One page of the sweep's active leagues, the COMMISSIONER_NOTICES_PAGE job (#2825): the leagues
   * on it due C1, C2 or the digest at the sweep's moment, each queued its league job, and the next
   * page when this one was full. A league gone inactive since the sweep began is not on the page; one
   * made active on a page already passed is told by the next sweep.
   */
  async noticePage({ at, afterLeagueId }: CommissionerNoticesPageJobPayload): Promise<BackgroundJobAnswer> {
    const moment = new Date(at);
    const page = await this.due.pageDue(moment, afterLeagueId);
    const requests = noticesPageRequests(this.deps.jobs, moment, page);
    if (requests.length === 0) return DISCARD_BACKGROUND_JOB;
    return new QueuesJobs(requests, (queuedCount) => ({ changedCount: queuedCount, result: { leagues: page.leagueIds.length } }));
  }

  /**
   * One notice due to one league, the LEAGUE_COMMISSIONER_NOTICE job (#3069), worked out again as
   * it runs: one told since, or no longer due, sends nothing and leaves no row. A send that fails
   * fails this job alone.
   */
  async sendNotice(notice: CommissionerNoticeJobPayload, now: Date): Promise<BackgroundJobAnswer> {
    // A C1 or C2 job reads only its own slot set's setups (#3955).
    const run = notice.of === CommissionerNoticeOf.SLOT_SET
      ? this.runFor(now, notice.leagueId, notice.seasonSlotIds)
      : this.runFor(now, notice.leagueId);
    const emails = await this.sendOne(run, notice);
    return emails === 0 ? DISCARD_BACKGROUND_JOB : { changedCount: emails, result: { emails } };
  }

  private async sendOne(run: NoticeRun, notice: CommissionerNoticeJobPayload): Promise<number> {
    switch (notice.of) {
      case CommissionerNoticeOf.SLOT_SET: {
        const seasonSlotIds = emailSlotSet(notice.seasonSlotIds);
        return this.sendEventNotices(run, (set) => set.seasonSlotIds.length === seasonSlotIds.length
          && set.seasonSlotIds.every((id, index) => id === seasonSlotIds[index]));
      }
      case CommissionerNoticeOf.WEEKLY_DIGEST:
        return this.sendWeeklyDigest(run);
      case CommissionerNoticeOf.CONTEST_NOT_OPEN:
        return this.sendContestsNotOpen(run, notice.contestId);
    }
  }

  /** A league's run, about every slot set coming up, or with `seasonSlotIds` about that one set only. */
  private runFor(now: Date, leagueId: string, seasonSlotIds?: readonly string[]): NoticeRun {
    // Read once a run, and only when needed.
    let pages: Promise<Map<string, EventPage>> | undefined;
    return {
      ...(seasonSlotIds === undefined ? this.due.runFor(now, leagueId) : this.due.runForSlotSet(now, leagueId, seasonSlotIds)),
      leagueId,
      commissioners: new LeagueCommissioners(this.deps),
      eventPages: () => (pages ??= this.deps.eventPages.pagesByEvent()),
    };
  }

  /** C1 or C2 due to the job's league on the slot set `isTheSet` names, sent; how many emails went. */
  private async sendEventNotices(run: NoticeRun, isTheSet: (set: SlotSet) => boolean): Promise<number> {
    const send = (await this.due.eventNotices(run)).find(({ set }) => isTheSet(set));
    if (send === undefined) return 0;
    const { set, templateKey, untold } = send;
    try {
      // The job's league's commissioners, and the set's event and sport league, are read once for
      // the job, and not at all once the league has been told (#1255).
      const { sportEvents, sportLeagueNames } = await this.eventsOf([set]);
      await run.commissioners.load([run.leagueId]);
      const sportEvent = sportEvents.get(set.sportEventId);
      if (sportEvent === undefined) return 0;
      const about = { set, sportEvent, sportLeagueName: sportLeagueNames.get(set.sportLeagueId) ?? '' };
      // A job's run has its one league to tell.
      const league = onlyOne(untold, 'league to tell');
      // One per email sent, not per notice: a league with no active commissioner sends none.
      return templateKey === 'EVENT_COMING_UP'
        ? await this.sendComingUp(about, league, run.commissioners, await run.eventPages())
        : await this.sendReadyForContests(about, league, run.commissioners, await run.eventPages());
    } catch (error) {
      this.failedEventNotices(set, templateKey, error);
      throw error;
    }
  }

  /** The events the slot sets are on and their sport leagues' names, one read of each. */
  private async eventsOf(sets: readonly SlotSet[]): Promise<{ sportEvents: Map<string, SportEvent>; sportLeagueNames: Map<string, string> }> {
    const sportEventIds = [...new Set(sets.map((set) => set.sportEventId))];
    const sportLeagueIds = [...new Set(sets.map((set) => set.sportLeagueId))];
    const [sportEvents, sportLeagues] = await Promise.all([
      sportEventIds.length === 0 ? [] : this.deps.sportEvents.findByIds(sportEventIds),
      sportLeagueIds.length === 0 ? [] : this.deps.sportLeagues.findByIds(sportLeagueIds),
    ]);
    return {
      sportEvents: new Map(sportEvents.map((sportEvent) => [sportEvent.id, sportEvent])),
      sportLeagueNames: new Map(sportLeagues.map((sportLeague) => [sportLeague.id, sportLeague.name])),
    };
  }

  private failedEventNotices(set: SlotSet, templateKey: EventNoticeKey, error: unknown): void {
    this.deps.logger?.error({
      action: 'email.commissionerEventNotices.failed',
      data: { slotSet: set.key, sportEventId: set.sportEventId, templateKey, error: errorMessage(error) },
    }, 'Failed to queue commissioner emails for a slot set');
  }

  /** This Monday's digest due to the job's league, sent; how many emails went. */
  private async sendWeeklyDigest(run: NoticeRun): Promise<number> {
    const found = await this.due.digests(run);
    if (found === null) return 0;
    const { now } = run;
    const { monday, due, favorites } = found;
    const league = due.find((dueLeague) => dueLeague.id === run.leagueId);
    if (league === undefined) return 0;
    // The sets the league hears about, checked against their events only now that it is to be told (#3955).
    const upcoming = await run.checked(found.upcoming.filter((set) => hearsAbout(favorites, league.id, set.sportLeagueId)));
    // Every upcoming set's contests in one read, not one per set (#1255).
    const contestLeagues = leagueIdsBySlotSet(await this.due.contestsOn(run, [...new Set(upcoming.map((set) => set.sportEventId))]));
    const { sportEvents, sportLeagueNames } = await this.eventsOf(upcoming);

    const pages = await run.eventPages();
    const nextWeekFrom = now.getTime() + DIGEST_WEEK_MS;
    try {
      const listed = upcoming
        .flatMap((set): WeeklyDigestEvent[] => {
          const sportEvent = sportEvents.get(set.sportEventId);
          if (sportEvent === undefined) return [];
          const base = {
            eventName: set.label,
            sportLeagueName: sportLeagueNames.get(set.sportLeagueId) ?? '',
            startsAt: set.startsAt,
            imageUrl: buildEmailSportImageUrl(this.deps.appBaseUrl, sportEvent.sportUrlSegment),
            eventPageUrl: this.eventPageUrl(pages, sportEvent),
          };
          if (contestLeagues.get(set.key)?.has(league.id)) return [{ ...base, state: DigestEventState.CONTEST_SET_UP }];
          const open = set.setups.find(isOpen)?.offering;
          return [open === undefined
            ? { ...base, state: DigestEventState.NOT_READY }
            : {
              ...base,
              state: DigestEventState.READY,
              createContestUrl: buildCreateContestUrl(this.deps.appBaseUrl, league.leagueCode, { sportEventId: set.sportEventId, startingSlotId: open.startingSlotId }),
            }];
        });
      if (listed.length === 0) return 0;
      const thisWeek = listed.filter((listedEvent) => listedEvent.startsAt.getTime() < nextWeekFrom);
      const nextWeek = listed.filter((listedEvent) => listedEvent.startsAt.getTime() >= nextWeekFrom);
      const contestsUrl = buildLeagueAdminContestsUrl(this.deps.appBaseUrl, league.leagueCode);
      const users = await run.commissioners.of(league.id);
      // Every commissioner's email in one write (#3003): all are recorded or none is, so a failure
      // never leaves the notice told to some and the rest lost to the told check.
      await this.deps.email.sendMany('EVENT_WEEKLY_DIGEST', users.map((user) => ({
        to: emailRecipientOf(user),
        about: { kind: EmailSubjectKind.LEAGUE_DAY, leagueId: league.id, day: emailDay(monday) },
        league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
        data: { userName: formatPersonName(user), leagueName: league.name, thisWeek, nextWeek, contestsUrl },
      })));
      return users.length;
    } catch (error) {
      this.deps.logger?.error({
        action: 'email.weeklyDigest.failed',
        data: { leagueId: league.id, error: errorMessage(error) },
      }, 'Failed to queue the weekly event digest');
      throw error;
    }
  }

  /** C4 due on the job's league's draft `contestId`, sent; how many emails went. */
  private async sendContestsNotOpen(run: NoticeRun, contestId: string): Promise<number> {
    const send = (await this.due.contestsNotOpen(run)).find(({ contest }) => contest.id === contestId);
    if (send === undefined) return 0;
    await run.commissioners.load([run.leagueId]);
    try {
      // One per email sent, not per contest: a league with no active commissioner sends none.
      return await this.sendContestNotOpen(send, run.commissioners);
    } catch (error) {
      this.deps.logger?.error({
        action: 'email.contestNotOpen.failed',
        data: { contestId: send.contest.id, leagueId: send.contest.leagueId, error: errorMessage(error) },
      }, 'Failed to queue the contest not open email');
      throw error;
    }
  }

  /** C1 to one league: the slot set, the default setups covering it, and the league's contests on last year's edition with their winners. */
  private async sendComingUp(
    { set, sportEvent, sportLeagueName }: SlotSetAbout,
    league: League,
    commissioners: LeagueCommissioners,
    pages: Map<string, EventPage>,
  ): Promise<number> {
    const lastYear = await this.lastYearWinners(sportEvent, league.id);
    const event = this.slotSetHeader(set, sportEvent, sportLeagueName);
    const eventPageUrl = this.eventPageUrl(pages, sportEvent);
    // Released once one of its setups waits for nothing but its field, or can open now.
    const released = set.setups.some(({ offering }) => offering.openingReason !== ContestOpeningReason.EVENT_NOT_RELEASED);
    const contestsUrl = buildLeagueAdminContestsUrl(this.deps.appBaseUrl, league.leagueCode);
    // The set may not be released yet, so a tile explains the way to play rather than starting
    // one: on the event's page when it has one, else on the league's contest types page.
    const howItWorksUrl = eventPageUrl ?? buildLeagueContestTypesUrl(this.deps.appBaseUrl, league.leagueCode);
    const setups = set.setups.map(({ template }) => this.setupTile(template, howItWorksUrl));
    const users = await commissioners.of(league.id);
    // Every commissioner's email in one write (#3003): all are recorded or none is, so a failure
    // never leaves the notice told to some and the rest lost to the told check.
    await this.deps.email.sendMany('EVENT_COMING_UP', users.map((user) => ({
      to: emailRecipientOf(user),
      about: { kind: EmailSubjectKind.LEAGUE_SLOT_SET, leagueId: league.id, seasonSlotIds: set.seasonSlotIds },
      league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
      data: {
        userName: formatPersonName(user),
        leagueName: league.name,
        event,
        released,
        setups,
        lastYear,
        contestsUrl,
      },
    })));
    return users.length;
  }

  /** The top of an email about a slot set: its sport's picture, sport league, the slots' name and start. */
  private slotSetHeader(set: SlotSet, sportEvent: SportEvent, sportLeagueName: string): EmailEventHeader {
    return buildEmailEventHeader(this.deps.appBaseUrl, { name: set.label, weekName: null, startDate: set.startsAt, sportUrlSegment: sportEvent.sportUrlSegment }, sportLeagueName);
  }

  private eventPageUrl(pages: Map<string, EventPage>, sportEvent: SportEvent): string | null {
    const page = pages.get(sportEvent.id);
    return page ? buildEventPageUrl(this.deps.appBaseUrl, page) : null;
  }

  private setupTile(template: OfferedTemplate, url: string): ContestSetupTile {
    return {
      formatName: formatContestTypeName(template.contestType),
      name: template.name,
      description: template.description,
      imageUrl: buildEmailFormatImageUrl(this.deps.appBaseUrl, template.contestType),
      url,
    };
  }

  /** The league's settled one-event contests on the event's previous edition, with their winners. */
  private async lastYearWinners(sportEvent: SportEvent, leagueId: string): Promise<PreviousContestWinners[]> {
    // The events on its slot definitions in its league's previous Season (#2975): last Season's, or
    // the last World Cup's, never the latest that started before it. None without one.
    const previous = await this.deps.sportEvents.findPreviousEditionIds(sportEvent.id);
    if (previous.length === 0) return [];
    // Only the job's league's (#2850), and only its completed contests on one of those events alone:
    // a season contest that included the edition didn't make anyone its winner.
    const contests = await this.deps.contests.findLeagueCompletedOneEventContests(leagueId, previous);
    if (contests.length === 0) return [];
    // Every contest's winners in one read, not one per contest (#1336).
    const winnersByContest = new Map<string, string[]>();
    for (const { contestId, entryName } of await this.deps.standings.findWinnersByContests(contests.map((contest) => contest.id))) {
      winnersByContest.set(contestId, [...(winnersByContest.get(contestId) ?? []), entryName]);
    }
    return contests.flatMap((contest) => {
      const winners = winnersByContest.get(contest.id);
      return winners === undefined ? [] : [{ contestName: contest.name, winners }];
    });
  }

  /** C2 to one league: the slot set, its event's field, the default setups that can open on it and last year's winners. */
  private async sendReadyForContests(
    { set, sportEvent, sportLeagueName }: SlotSetAbout,
    league: League,
    commissioners: LeagueCommissioners,
    pages: Map<string, EventPage>,
  ): Promise<number> {
    const [fieldSizes, lastYear] = await Promise.all([
      this.deps.sportEvents.countParticipants([sportEvent.id]),
      this.lastYearWinners(sportEvent, league.id),
    ]);
    const event = this.slotSetHeader(set, sportEvent, sportLeagueName);
    const eventPageUrl = this.eventPageUrl(pages, sportEvent);
    const fieldSize = fieldSizes.get(sportEvent.id) ?? 0;
    const sportDefinition = eventSportDefinition(sportEvent);
    const open = set.setups.filter(isOpen);
    // Each tile opens Create contest on its setup, at the slot its offering starts at.
    const setups = open.map(({ template, offering }) => this.setupTile(
      template,
      buildCreateContestUrl(this.deps.appBaseUrl, league.leagueCode, { templateId: template.id, sportEventId: offering.sportEventId, startingSlotId: offering.startingSlotId }),
    ));
    const contestTypesUrl = buildLeagueContestTypesUrl(this.deps.appBaseUrl, league.leagueCode);
    const users = await commissioners.of(league.id);
    // Every commissioner's email in one write (#3003): all are recorded or none is, so a failure
    // never leaves the notice told to some and the rest lost to the told check.
    await this.deps.email.sendMany('EVENT_READY_FOR_CONTESTS', users.map((user) => ({
      to: emailRecipientOf(user),
      about: { kind: EmailSubjectKind.LEAGUE_SLOT_SET, leagueId: league.id, seasonSlotIds: set.seasonSlotIds },
      league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
      data: {
        userName: formatPersonName(user),
        leagueName: league.name,
        event,
        // The field's size in the commissioner's locale (#1962).
        field: fieldSize > 0 ? formatParticipantCount(fieldSize, sportVocabulary(sportDefinition, user.locale).participant, user.locale) : null,
        setups,
        lastYear,
        eventPageUrl,
        contestTypesUrl,
      },
    })));
    return users.length;
  }

  private async sendContestNotOpen(
    { contest, closesAt, league }: ContestNotOpenDue,
    commissioners: LeagueCommissioners,
  ): Promise<number> {
    const contestAdminUrl = buildContestAdminUrl(this.deps.appBaseUrl, league.leagueCode, contest.id);
    const users = await commissioners.of(league.id);
    // Every commissioner's email in one write (#3003): all are recorded or none is, so a failure
    // never leaves the notice told to some and the rest lost to the told check.
    await this.deps.email.sendMany('CONTEST_NOT_OPEN', users.map((user) => ({
      to: emailRecipientOf(user),
      about: { kind: EmailSubjectKind.CONTEST, contestId: contest.id },
      league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
      data: {
        userName: formatPersonName(user),
        leagueName: league.name,
        contestName: contest.name,
        closesAt,
        contestAdminUrl,
      },
    })));
    return users.length;
  }
}
