/**
 * The commissioner event emails (#845): "Coming up soon" (C1), "Ready for contests" (C2) and
 * "Your contest isn't open yet" (C4), queued by the scheduler's sweep. The contest world is in
 * memory; the email service is the real one over an in-memory outbox, so the tests assert on
 * the emails recorded.
 */
import { failFirstOutboxWrite } from '../../support/outbox-failures';
import type { CurrentSeasonSlot } from '../../../packages/core-api/src/modules/events/season-slot-events-reader';
import {
  JobSchedule,
  JobStartedAs,
  LeagueStatus,
  BackgroundJobStatus,
  BackgroundJobType,
  ContestOpening,
  ContestOpeningReason,
  ContestStatus,
  EventEmailDelivery,
  LeagueRole,
  EmailSubjectKind,
  EventNoticeStage,
  MatchFormat,
  ContestType,
  SlotKind,
  Sport,
  SeasonSlotStatus,
  SportEventStatus,
  TemplateCoverageMode,
  type ContestConfigTemplate,
  type ContestTemplateSlot,
  type EventPage,
  type League,
  type SportLeagueSeasonSlot,
} from '@poolmaster/shared/domain';
import type { ContestOffering } from '../../../packages/core-api/src/modules/contest-management/offerings';
import type { NoticeSetupsRead, OfferedNoticeSetup } from '../../../packages/core-api/src/modules/contest-management/notice-offerings-reader';
import { BackgroundJobQueue, BackgroundJobRunner, DISCARD_BACKGROUND_JOB, PermanentBackgroundJobError, QueuesJobs, type BackgroundJobAnswer } from '../../../packages/core-api/src/modules/background-jobs';
import { CommissionerNoticeJobPayloadSchema, CommissionerNoticeOf, CommissionerNoticesJobPayloadSchema, CommissionerNoticesPageJobPayloadSchema, type CommissionerNoticeJobPayload } from '../../../packages/core-api/src/modules/notifications/commissioner-notices-job';
import { commissionerNoticeJobHandler, commissionerNoticesJobHandler, commissionerNoticesPageJobHandler } from '../../../packages/core-api/src/modules/notifications/commissioner-notices-job-handler';
import { inMemoryBackgroundJobs, jobHandlers, testCurrentJobStart, testJobStarts, calledVia, viaJobHandler, viaSweep } from '../../support/in-memory-background-jobs';
import { EMAIL_SETTINGS, EmailService } from '../../../packages/core-api/src/modules/email';
import { CommissionerNotices, CommissionerNoticesSweep, type CommissionerNoticeDeps } from '../../../packages/core-api/src/modules/notifications';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { inMemoryEmailMessages, inMemoryEmailOptOuts, inMemoryEmailSuppressions, type InMemoryEmailMessages } from '../../support/in-memory-email-messages';
import { TEST_UNSUBSCRIBE, TEST_PLAN_ENTITLEMENTS } from '../../support/email-service';
import { noGames } from '../../support/in-memory-match-reads';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import type { WholeSportEvent } from '../../support/sport-event-reads';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { ofKind } from '../../support/slot-kind-definitions';
import { emailTemplateDefinitions, emailTemplateOf } from '../../support/email-template-definitions';
import { TEST_JOB_RUNNER_TUNING, TEST_TUNING } from '../../support/system-config';
import { scheduleDoorOf } from '../../support/job-schedule-doors';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

/** How many leagues one run of the sweep takes. */
const PAGE_SIZE = TEST_TUNING.size.workPage;

/** The tests' clock, a day after the world's contests were created. */
const NOW = new Date('2026-04-02T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const inDays = (days: number) => new Date(NOW.getTime() + days * DAY);
/** A Monday at 3am US Eastern (daylight time), when every weekly digest goes by default. */
const MONDAY = new Date('2026-04-06T07:00:00.000Z');
const mondayPlus = (days: number) => new Date(MONDAY.getTime() + days * DAY);
/** The event statuses a setup is offered on: not started, and not called off. */
const OFFERED_STATUSES: readonly SportEventStatus[] = [SportEventStatus.DRAFT, SportEventStatus.SCHEDULED];
const SPORT_LEAGUE_NAMES = Object.entries({ 'pga-tour': 'PGA Tour', lpga: 'LPGA Tour', nfl: 'NFL' });


/** The slot definition an event of this name plays: one per name, so each year's edition shares it. */
const slotOf = (name: string) => `definition-${name}`;
/** The PGA TOUR tournaments the tests' setups are offered on. */
const TOURNAMENTS = [
  'Already Started', 'Another Open', 'Called Off', 'Far Off', 'Next Week', 'On Hold', 'RBC Heritage', 'The Masters',
  'The Open', 'The Players', 'Too Far Open', 'Valero Texas Open', 'Valspar Championship', 'Winter Open',
];

describe('CommissionerNotices', () => {
  let world: InMemoryContestWorld;
  let outbox: InMemoryEmailMessages;
  let templates: ContestConfigTemplate[];
  let eventPages: Map<string, EventPage>;
  /** The events each read of the pages asked about. */
  let eventPageReads: string[][];
  /** How many reads name the events an email is about, with their sport leagues. */
  let noticeEventReads: number;
  /** Each league's favorite sport leagues (#2709); a league left out favors none. */
  let favorites: Map<string, Set<string>>;
  /** The sport leagues each read of only some sport leagues' setups was for. */
  let sportLeagueReadsAskedFor: string[][];
  /** The labels of the setups each check against their events' games was asked of. */
  let checksAsked: string[][];
  /** Each week slot definition's week number, as a weekly league's definitions carry it. */
  let weekNumbers: Map<string, number>;
  /** A slot definition's own name, where an event plays more than one; else its slot takes the event's. */
  let slotNames: Map<string, string>;

  beforeEach(() => {
    world = new InMemoryContestWorld();
    outbox = inMemoryEmailMessages();
    weekNumbers = new Map();
    slotNames = new Map();
    favorites = new Map();
    sportLeagueReadsAskedFor = [];
    checksAsked = [];
    // Each sport league's default setups: a golf tour's on its tournaments, the NFL's on its weeks.
    templates = [
      template({ id: 'pick-6', name: 'Tiered: Pick 6' }),
      template({ id: 'weekly', name: "Weekly Pick'em", sportLeagueId: 'nfl', contestType: ContestType.PICK_EM, slots: ['Week 1', 'Week 2'].map((name) => ({ id: slotOf(name), slotKind: SlotKind.WEEK }) as ContestTemplateSlot) }),
    ];
    eventPages = new Map();
    eventPageReads = [];
    noticeEventReads = 0;
    for (const [id, name] of SPORT_LEAGUE_NAMES) world.sportLeagueNames.set(id, name);
  });

  /**
   * The notices as the app runs them (#2850): `queueDue(now)` is one sweep at `now`, which queues
   * each due league's notices as a LEAGUE_COMMISSIONER_NOTICES job, then runs every job queued.
   */
  function notices(overrides: Partial<CommissionerNoticeDeps> = {}, wrapEmail: (email: EmailService) => CommissionerNoticeDeps['email'] = (email) => email) {
    const config = EMAIL_SETTINGS.defaults('prod');
    const logger = fakeLogger();
    const email = new EmailService({ emailTemplateDefinitions, now: () => new Date(),
      messages: outbox,
      providerName: 'smtp',
      readConfig: () => config,
      planEntitlements: TEST_PLAN_ENTITLEMENTS,
      senderAddress: 'noreply@poolmaster.test',
      suppressions: inMemoryEmailSuppressions(),
      optOuts: inMemoryEmailOptOuts(),
      unsubscribe: TEST_UNSUBSCRIBE,
      logger,
    });
    const jobRows = inMemoryBackgroundJobs();
    const jobs = scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }), JobSchedule.COMMISSIONER_NOTICES);
    const events = world.sportEventRepo();
    const deps: CommissionerNoticeDeps = {
      emailTemplateDefinitions,
      jobs,
      sportEvents: { ...events, findNoticeEvents: (ids) => { noticeEventReads += 1; return events.findNoticeEvents(ids); } },
      contests: world.contestRepo(),
      eventGames: noGames().eventGames,
      offerings: {
        readStartingBy: () => Promise.resolve(offeringsRead()),
        readSportLeaguesStartingBy: ({ sportLeagueIds }) => {
          sportLeagueReadsAskedFor.push([...sportLeagueIds]);
          return Promise.resolve(offeringsRead(sportLeagueIds));
        },
        readSlotSet: () => Promise.resolve(offeringsRead()),
      },
      leagues: world.leagueRepo(),
      favorites: { findByLeagues: async (ids) => new Map(ids.flatMap((id) => { const favored = favorites.get(id); return favored ? [[id, favored] as const] : []; })) },
      readConfig: () => config,
      pageSize: PAGE_SIZE,
      users: world.userRepo(),
      eventPages: { pagesByEvent: (ids) => { eventPageReads.push([...ids]); return Promise.resolve(new Map([...eventPages].filter(([id]) => ids.includes(id)))); } },
      standings: world.standingRepo(),
      email: wrapEmail(email),
      appBaseUrl: 'https://app.example.test/',
      logger,
      ...overrides,
    };
    // Each job's handler runs in the job's own scope, as the runner runs it (#3414).
    const service = calledVia(new CommissionerNotices(deps), viaJobHandler);
    // The sweep is built apart, from its due reads and the job starter only (#3415).
    const sweep = calledVia(new CommissionerNoticesSweep({ ...deps, jobs }), viaSweep);
    return {
      service,
      sweep,
      jobRows,
      logger,
      /** Runs every job queued, at `now`. */
      async runJobs(now: Date): Promise<void> {
        await new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: () => new Date(),
          unitOfWork: passThroughUnitOfWork,
          jobs: jobRows,
          handlers: jobHandlers({
            LEAGUE_COMMISSIONER_NOTICES: commissionerNoticesJobHandler(service, () => now),
            LEAGUE_COMMISSIONER_NOTICE: commissionerNoticeJobHandler(service, () => now),
            COMMISSIONER_NOTICES_PAGE: commissionerNoticesPageJobHandler(service),
          }),
          logger: fakeLogger(),
        }).drain();
      },
      async queueDue(now: Date): Promise<void> {
        await sweep.queueDue(now);
        await this.runJobs(now);
      },
    };
  }

  /**
   * The offerings as the API reads them (#2020): each active template on the Season slots of the
   * world's events it lists in its own sport league, one slot an offering under ONE_SLOT and all of
   * an event's listed slots under ALL_LISTED, named after the slots. A released event's can open
   * now, a draft's waits for its release, and a started or called-off event's is not offered.
   */
  function offeringsRead(sportLeagueIds?: readonly string[]): NoticeSetupsRead {
    const seasonSlots = [...world.seasonSlots].flatMap(([id, row]): CurrentSeasonSlot[] => {
      const sportEvent = world.sportEvents.get(row.sportEventId);
      const definition = sportEvent?.slotDefinitions.find((candidate) => candidate.id === row.slotDefinitionId);
      if (sportEvent === undefined || definition === undefined) return [];
      const slot = {
        id,
        slotDefinitionId: row.slotDefinitionId,
        key: row.slotDefinitionId,
        slotKind: definition.slotKind,
        weekNumber: weekNumbers.get(row.slotDefinitionId) ?? null,
        name: slotNames.get(row.slotDefinitionId) ?? sportEvent.name,
        startsAt: row.startsAt ?? sportEvent.startDate,
        endsAt: row.startsAt ?? sportEvent.startDate,
        status: row.status,
        label: null,
      } as SportLeagueSeasonSlot;
      return [{
        slot,
        sportLeagueId: sportEvent.sportLeagueId,
        sportLeagueSeasonId: sportEvent.sportLeagueSeasonId,
        seasonCompetitionId: `${sportEvent.sportLeagueSeasonId}-${sportEvent.sportLeagueId}`,
        sportEventId: sportEvent.id,
      }];
    });
    // The real read answers only the active default setups.
    const defaults = templates.filter((candidate) => candidate.active && candidate.isDefault && (sportLeagueIds?.includes(candidate.sportLeagueId) ?? true));
    const offerings = defaults.flatMap((offered) => {
      const listed = seasonSlots.filter((row) => {
        const sportEvent = world.sportEvents.get(row.sportEventId ?? '');
        return sportEvent !== undefined && row.sportLeagueId === offered.sportLeagueId
          && offered.slots.some((covered) => covered.id === row.slot.slotDefinitionId)
          && OFFERED_STATUSES.includes(sportEvent.status);
      });
      const covers = offered.coverageMode === TemplateCoverageMode.ALL_LISTED
        ? [...new Set(listed.map((row) => row.sportEventId))].map((sportEventId) => listed.filter((row) => row.sportEventId === sportEventId))
        : listed.map((row) => [row]);
      return covers.flatMap((covered): ContestOffering[] => {
        // The covered slots in play order: the offering starts at the first.
        const first = covered.find((row) => row.sportEventId !== null);
        const sportEvent = world.sportEvents.get(first?.sportEventId ?? '');
        if (first === undefined || sportEvent === undefined) return [];
        const released = sportEvent.status === SportEventStatus.SCHEDULED;
        const label = covered.map((row) => row.slot.name).join(' to ');
        return [{
          templateId: offered.id,
          contestType: offered.contestType,
          typeDefinition: typeDefinitionOf(offered.contestType),
          sportLeagueId: offered.sportLeagueId,
          sportLeagueSeasonId: sportEvent.sportLeagueSeasonId,
          sportEventId: sportEvent.id,
          startingSlotId: first.slot.id,
          seasonSlotIds: covered.map((row) => row.slot.id),
          coveredSlotDefinitionIds: covered.map((row) => row.slot.slotDefinitionId),
          games: { canEndTied: false, periods: null },
          label,
          suggestedName: `${label} ${offered.name}`,
          startsAt: first.slot.startsAt,
          endsAt: first.slot.endsAt,
          closesAt: first.slot.locksAt,
          opening: released ? ContestOpening.OPEN : ContestOpening.NOT_YET,
          openingReason: released ? null : ContestOpeningReason.EVENT_NOT_RELEASED,
        }];
      });
    });
    // Each competition's first week among the week slots any active setup lists, default or not, not cancelled: what the database answers (`findFirstSetUpWeekSlotIds`).
    const firstWeeks = new Map<string, (typeof seasonSlots)[number]>();
    for (const row of seasonSlots) {
      if (row.slot.slotKind !== SlotKind.WEEK || row.slot.status === SeasonSlotStatus.CANCELLED) continue;
      if (!templates.some((candidate) => candidate.active && candidate.slots.some((listed) => listed.id === row.slot.slotDefinitionId))) continue;
      const first = firstWeeks.get(row.seasonCompetitionId);
      if (first === undefined || (row.slot.weekNumber ?? 0) < (first.slot.weekNumber ?? 0)) firstWeeks.set(row.seasonCompetitionId, row);
    }
    // Each setup offered stands for its offering, as the real read's do.
    const offeringOf = new Map<OfferedNoticeSetup, ContestOffering>(offerings.map((offering) => [{ ...offering }, offering]));
    return {
      offered: [...offeringOf.keys()],
      templates: defaults,
      seasonSlots,
      firstWeekSlotIds: new Set([...firstWeeks.values()].map((row) => row.slot.id)),
      checked: async (setups) => {
        checksAsked.push(setups.map((setup) => setup.label));
        return setups.flatMap((setup) => {
          const offering = offeringOf.get(setup);
          return offering === undefined ? [] : [offering];
        });
      },
    };
  }

  /** The event's one Season slot, where a contest made from an email starts. */
  function seasonSlotOf(sportEvent: WholeSportEvent): string {
    return [...world.seasonSlots].find(([, row]) => row.sportEventId === sportEvent.id)?.[0] ?? '';
  }

  /** The repositories a run reads per event or league, each read spied on (#1255). */
  function spiedReads() {
    const contests = world.contestRepo();
    const users = world.userRepo();
    const reads = {
      contestsOnEvents: jest.spyOn(contests, 'findBySportEvents'),
      contestsOfLeague: jest.spyOn(contests, 'findLeagueContestsOnSportEvents'),
      commissioners: jest.spyOn(users, 'findActiveCommissioners'),
      toldByPrefix: jest.spyOn(outbox, 'findLeaguesTold'),
    };
    const counts = () => Object.fromEntries(Object.entries(reads).map(([name, read]) => [name, read.mock.calls.length]));
    /** The leagues each league-keyed read named, one list per call. */
    const leaguesNamed = () => ({
      contestsOfLeague: reads.contestsOfLeague.mock.calls.map(([leagueId]) => [leagueId]),
      commissioners: reads.commissioners.mock.calls.map(([leagueId]) => [leagueId]),
    });
    const reset = () => { for (const read of Object.values(reads)) read.mockClear(); };
    return { deps: { contests, users }, counts, leaguesNamed, reset };
  }

  function person(leagueId: string, firstName: string, role: LeagueRole = LeagueRole.COMMISSIONER) {
    const user = world.addUser({ firstName, lastName: 'Person' });
    world.addMember(leagueId, user.id, { role });
    return user;
  }

  /** An event in its own tournament slot, a definition per name: last year's edition of a name shares it (#2010). */
  function event(overrides: Partial<WholeSportEvent> & { startDate: Date }): WholeSportEvent {
    return world.addSportEvent({
      slotDefinitions: [{ id: slotOf(overrides.name ?? 'Open'), ...ofKind(SlotKind.TOURNAMENT), canEndTied: false, periods: null, matchFormat: MatchFormat.FIELD }],
      sportLeagueId: 'pga-tour',
      sportLeagueSeasonId: 'season-2026',
      championshipYear: 2026,
      ...overrides,
    });
  }

  /** A week of an NFL season, its own event on its own WEEK slot, numbered as its definition is. */
  function weekEvent(weekNumber: number, startDate: Date): WholeSportEvent {
    const name = `Week ${String(weekNumber)}`;
    weekNumbers.set(slotOf(name), weekNumber);
    return event({
      name,
      sport: Sport.FOOTBALL,
      roundCount: 1,
      slotDefinitions: [{ id: slotOf(name), ...ofKind(SlotKind.WEEK), canEndTied: false, periods: null, matchFormat: MatchFormat.HEAD_TO_HEAD }],
      sportLeagueId: 'nfl',
      sportLeagueSeasonId: 'season-2026',
      championshipYear: 2026,
      startDate,
    });
  }

  /** What an email told: an event notice's stage, or any other email's template. */
  function toldOf(row: InMemoryEmailMessages['rows'][number]): string {
    const about = outbox.abouts.get(row.id);
    return about?.kind === EmailSubjectKind.LEAGUE_SLOT_SET ? about.stage : row.templateKey;
  }

  function sent(told: string): Array<{ userId: string | undefined; leagueId: string | undefined; text: string }> {
    return outbox.rows
      .filter((row) => toldOf(row) === told)
      .map((row) => ({ userId: row.recipientUserId, leagueId: row.leagueId, text: row.textBody ?? '' }));
  }

  function textTo(told: string, userId: string, league: League): string {
    return sent(told).find((row) => row.userId === userId && row.leagueId === league.id)?.text ?? '';
  }

  describe('the sweep reaches the active leagues a page at a time (#2825)', () => {
    /** `count` active leagues, and the ids in the order the pages read them. */
    function leagues(count: number): string[] {
      return Array.from({ length: count }, () => world.addLeague().id).sort();
    }
    const leagueJobs = (rows: ReturnType<typeof notices>['jobRows']['rows']) => rows
      .filter((row) => row.type === BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES)
      .map((row) => CommissionerNoticesJobPayloadSchema.parse(row.payload).leagueId);
    const pageJobs = (rows: ReturnType<typeof notices>['jobRows']['rows']) => rows
      .filter((row) => row.type === BackgroundJobType.COMMISSIONER_NOTICES_PAGE)
      .map((row) => CommissionerNoticesPageJobPayloadSchema.parse(row.payload));

    it('reaches every active league exactly once across two full pages and a short last one, each later page at the sweep\'s own moment', async () => {
      const ids = leagues(2 * PAGE_SIZE + 50);
      event({ name: 'The Masters', status: SportEventStatus.DRAFT, startDate: inDays(9.5) });
      const run = notices();

      await run.queueDue(NOW);

      expect(leagueJobs(run.jobRows.rows).sort()).toEqual(ids);
      // A page job after each full page; the short last page queues none, so the chain ends there.
      expect(pageJobs(run.jobRows.rows)).toEqual([
        { at: NOW.toISOString(), afterLeagueId: ids[PAGE_SIZE - 1] },
        { at: NOW.toISOString(), afterLeagueId: ids[2 * PAGE_SIZE - 1] },
      ]);
    });

    it('skips a league that goes inactive before its page is read, and leaves one made active on a page already read to the next sweep', async () => {
      const ids = leagues(PAGE_SIZE + 10);
      event({ name: 'The Masters', status: SportEventStatus.DRAFT, startDate: inDays(9.5) });
      const run = notices();
      await run.sweep.queueDue(NOW);
      const closed = ids[PAGE_SIZE + 3] ?? '';
      world.leagues.set(closed, { ...expectDefined(world.leagues.get(closed)), status: LeagueStatus.INACTIVE });
      // Accepted: a league opened now with an id the first page already passed waits for the next sweep.
      const opened = world.addLeague({ id: 'aaa-opened' }).id;

      await run.runJobs(NOW);

      expect(leagueJobs(run.jobRows.rows)).not.toContain(closed);
      expect(leagueJobs(run.jobRows.rows)).not.toContain(opened);
      expect(leagueJobs(run.jobRows.rows)).toHaveLength(ids.length - 1);
    });

    it('reaches an active league after a full page of inactive ones: the chain ends and moves by the leagues read, never by those kept', async () => {
      const inactive = leagues(PAGE_SIZE);
      for (const id of inactive) world.leagues.set(id, { ...expectDefined(world.leagues.get(id)), status: LeagueStatus.INACTIVE });
      const active = world.addLeague({ id: 'zzz-active' }).id;
      event({ name: 'The Masters', status: SportEventStatus.DRAFT, startDate: inDays(9.5) });
      const run = notices();

      await run.queueDue(NOW);

      expect(leagueJobs(run.jobRows.rows)).toEqual([active]);
      expect(pageJobs(run.jobRows.rows)).toEqual([{ at: NOW.toISOString(), afterLeagueId: inactive.at(-1) }]);
    });

    it('[run-twice] queues each league\'s job and the next page once when a page runs twice before they run', async () => {
      const ids = leagues(2 * PAGE_SIZE + 5);
      event({ name: 'The Masters', status: SportEventStatus.DRAFT, startDate: inDays(9.5) });
      const run = notices();
      const page = { at: NOW.toISOString(), afterLeagueId: ids[PAGE_SIZE - 1] ?? '' };
      const handler = commissionerNoticesPageJobHandler(run.service);

      for (const answer of [await handler(page), await handler(page)]) {
        if (!(answer instanceof QueuesJobs)) throw new Error('A page with leagues due queues their jobs');
        await new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: run.jobRows, currentStart: testCurrentJobStart }).enqueueAll(answer.jobs);
      }

      expect(leagueJobs(run.jobRows.rows).sort()).toEqual(ids.slice(PAGE_SIZE, 2 * PAGE_SIZE));
      expect(pageJobs(run.jobRows.rows)).toEqual([{ at: NOW.toISOString(), afterLeagueId: ids[2 * PAGE_SIZE - 1] }]);
    });

    it('fails a page job for good, with no runner retry, when its page cannot be read: the next sweep starts from the first page again', async () => {
      const handler = commissionerNoticesPageJobHandler({ noticePage: () => Promise.reject(new Error('the page read failed')) });
      await expect(handler({ at: NOW.toISOString(), afterLeagueId: 'league-1' })).rejects.toThrow(PermanentBackgroundJobError);
    });

    it('reads no page of leagues, and so queues no page, on a sweep with nothing due', async () => {
      leagues(PAGE_SIZE + 1);
      const repo = world.leagueRepo();
      const findPage = jest.fn((afterLeagueId: string | null, limit: number) => repo.findPage(afterLeagueId, limit));
      const run = notices({ leagues: { ...repo, findPage } });

      await run.queueDue(NOW);

      expect(findPage).not.toHaveBeenCalled();
      expect(run.jobRows.rows).toEqual([]);
    });
  });

  describe('Coming up soon (C1)', () => {
    it("starts exactly the lead days the League settings read answers before an event, so the page's number is the one the email goes by", async () => {
      const office = world.addLeague({ name: 'Office League' });
      const casey = person(office.id, 'Casey');
      event({ name: 'The Masters', status: SportEventStatus.DRAFT, startDate: inDays(emailTemplateOf('EVENT_NOTICE').comingUpDays) });
      templates = [template({ id: 'pick-6', name: 'Tiered: Pick 6' })];

      await notices().queueDue(new Date(NOW.getTime() - 60_000));
      expect(sent(EventNoticeStage.COMING_UP)).toEqual([]);

      await notices().queueDue(NOW);
      expect(sent(EventNoticeStage.COMING_UP).map(({ userId }) => userId)).toEqual([casey.id]);
    });

    it("tells every active commissioner of every active league once, each league its own, 10 days before an event that is still a draft, with the ways to play it linking to the league's contest types page", async () => {
      const office = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
      const family = world.addLeague({ name: 'Family League' });
      const closed = world.addLeague({ status: LeagueStatus.INACTIVE });
      const casey = person(office.id, 'Casey');
      world.addMember(family.id, casey.id, { role: LeagueRole.COMMISSIONER });
      const jordan = person(family.id, 'Jordan');
      person(office.id, 'Morgan', LeagueRole.MEMBER);
      person(closed.id, 'Gone');
      event({ name: 'The Masters', status: SportEventStatus.DRAFT, startDate: inDays(9.5) });
      templates = [template({ id: 'pick-6', name: 'Tiered: Pick 6' })];

      await notices().queueDue(NOW);
      await notices().queueDue(new Date(NOW.getTime() + HOUR));

      expect(sent(EventNoticeStage.COMING_UP).map(({ userId, leagueId }) => `${userId}@${leagueId}`).sort())
        .toEqual([`${casey.id}@${office.id}`, `${casey.id}@${family.id}`, `${jordan.id}@${family.id}`].sort());
      const text = textTo(EventNoticeStage.COMING_UP, casey.id, office);
      expect(text).toContain("The Masters starts Sat, Apr 11, 2026. Get ready to set up Office League's contest.");
      expect(text).toContain("It isn't open for contests yet. We'll email you when it is.");
      expect(text).toContain('Coming up soon\nThe Masters (PGA Tour), Sat, Apr 11, 2026');
      expect(text).toContain('Ways to play:\nTiered: Pick 6: https://app.example.test/league/OFFICE24/admin/contest-types');
      expect(text).toContain('Plan your contest: https://app.example.test/league/OFFICE24/admin/contests');
      expect(text).not.toContain('See every way to play');
      expect(text).toContain('Not affiliated with PGA Tour or any sports league.');
      expect(text).not.toContain('Last year');
      const html = outbox.rows.find((row) => toldOf(row) === EventNoticeStage.COMING_UP && row.leagueId === office.id)?.htmlBody ?? '';
      expect(html).toContain('src="https://app.example.test/email/sports/golf.jpg"');
      expect(html).toContain('src="https://app.example.test/email/formats/tiered.png"');
    });

    it("names last year's winners of each league's own one-event contests on the event's previous edition, not a season contest that included it, and nothing for a league that had none", async () => {
      const office = world.addLeague({ name: 'Office League' });
      const family = world.addLeague({ name: 'Family League' });
      const casey = person(office.id, 'Casey');
      const jordan = person(family.id, 'Jordan');
      const previous = event({ name: 'The Masters', sportLeagueSeasonId: 'season-2025', championshipYear: 2025, status: SportEventStatus.COMPLETED, startDate: new Date('2025-04-10T12:00:00.000Z') });
      event({ name: 'Another Open', sportLeagueSeasonId: 'season-2025', championshipYear: 2025, status: SportEventStatus.COMPLETED, startDate: new Date('2025-04-17T12:00:00.000Z') });
      const pick6 = world.addContest(office.id, { name: 'Masters Pick 6', status: ContestStatus.COMPLETED, sportEventIds: [previous.id] });
      const tied = world.addContest(office.id, { name: 'Masters Salary Cap', status: ContestStatus.COMPLETED, sportEventIds: [previous.id] });
      settle(pick6.id, [['Green Jackets', 1], ['Amen Corner', 2]]);
      settle(tied.id, [['Azalea', 1], ['Magnolia', 1], ['Rae\'s Creek', 3]]);
      const otherMajor = event({ name: 'The Open', sportLeagueSeasonId: 'season-2025', championshipYear: 2025, status: SportEventStatus.COMPLETED, startDate: new Date('2025-07-17T12:00:00.000Z') });
      const season = world.addContest(office.id, { name: 'Majors Pool', status: ContestStatus.COMPLETED, sportEventIds: [previous.id, otherMajor.id] });
      settle(season.id, [['Season Champs', 1]]);
      event({ name: 'The Masters', startDate: inDays(9) });

      await notices().queueDue(NOW);

      const text = textTo(EventNoticeStage.COMING_UP, casey.id, office);
      expect(text).toContain('Last year in Office League:\nGreen Jackets won Masters Pick 6.\nAzalea and Magnolia tied for Masters Salary Cap.');
      expect(text).not.toContain('Majors Pool');
      expect(text).not.toContain("It isn't open for contests yet");
      expect(textTo(EventNoticeStage.COMING_UP, jordan.id, family)).not.toContain('Last year');
    });

    it("finds last year's edition in the league's previous Season, not in the event's own Season though one there started earlier, nor two Seasons back when the previous Season had none", async () => {
      const office = world.addLeague({ name: 'Office League' });
      const casey = person(office.id, 'Casey');
      const twoBack = event({ name: 'The Masters', sportLeagueSeasonId: 'season-2024', championshipYear: 2024, status: SportEventStatus.COMPLETED, startDate: new Date('2024-04-11T12:00:00.000Z') });
      event({ name: 'Another Open', sportLeagueSeasonId: 'season-2025', championshipYear: 2025, status: SportEventStatus.COMPLETED, startDate: new Date('2025-04-17T12:00:00.000Z') });
      const thisSeasonTest = event({ name: 'The Masters', status: SportEventStatus.COMPLETED, startDate: inDays(-20) });
      for (const [edition, name] of [[twoBack, 'Masters 2024'], [thisSeasonTest, 'Masters Test Run']] as const) {
        const contest = world.addContest(office.id, { name, status: ContestStatus.COMPLETED, sportEventIds: [edition.id] });
        settle(contest.id, [[`${name} Champs`, 1]]);
      }
      event({ name: 'The Masters', startDate: inDays(9) });

      await notices().queueDue(NOW);

      expect(textTo(EventNoticeStage.COMING_UP, casey.id, office)).not.toContain('Last year');
    });

    it("reads last year's winners of the league's contests on the previous edition in one read, however many contests (#1336)", async () => {
      const office = world.addLeague({ name: 'Office League' });
      const casey = person(office.id, 'Casey');
      const previous = event({ name: 'The Masters', sportLeagueSeasonId: 'season-2025', championshipYear: 2025, status: SportEventStatus.COMPLETED, startDate: new Date('2025-04-10T12:00:00.000Z') });
      for (const name of ['Pick 6', 'Salary Cap', 'Pick 4']) {
        const contest = world.addContest(office.id, { name: `Masters ${name}`, status: ContestStatus.COMPLETED, sportEventIds: [previous.id] });
        settle(contest.id, [[`${name} Champs`, 1], [`${name} Runners-up`, 2]]);
      }
      event({ name: 'The Masters', startDate: inDays(9) });
      const standings = world.standingRepo();
      const winnerReads = jest.spyOn(standings, 'findWinnersByContests');

      await notices({ standings }).queueDue(NOW);

      expect(winnerReads).toHaveBeenCalledTimes(1);
      expect(textTo(EventNoticeStage.COMING_UP, casey.id, office))
        .toContain('Pick 6 Champs won Masters Pick 6.\nSalary Cap Champs won Masters Salary Cap.\nPick 4 Champs won Masters Pick 4.');
    });

    it('sends nothing for an event more than 10 days out, within 7 days, or cancelled', async () => {
      const league = world.addLeague();
      person(league.id, 'Casey');
      event({ name: 'Far Off', startDate: inDays(10.5) });
      event({ name: 'Next Week', status: SportEventStatus.DRAFT, startDate: inDays(6) });
      event({ name: 'Called Off', status: SportEventStatus.CANCELLED, startDate: inDays(9) });

      await notices().queueDue(NOW);

      expect(outbox.rows).toEqual([]);
    });

    it("tells of a football season's first week only, not each later week", async () => {
      const league = world.addLeague();
      const casey = person(league.id, 'Casey');
      const week = (weekNumber: number, days: number) => weekEvent(weekNumber, inDays(days));
      week(1, 8);
      week(2, 15);
      await notices().queueDue(NOW);
      expect(sent(EventNoticeStage.COMING_UP).map(({ text }) => text.includes('Week 1 starts'))).toEqual([true]);

      await notices().queueDue(inDays(7));

      expect(sent(EventNoticeStage.COMING_UP)).toHaveLength(1);
      expect(sent(EventNoticeStage.COMING_UP)[0]?.userId).toBe(casey.id);
    });
  });

  describe('the first week a set of weeks is told of (#2020, #3955)', () => {
    function weekSetups(weekOneSetup: 'NOT_DEFAULT' | 'NONE') {
      templates = [
        template({ id: 'weekly', name: "Weekly Pick'em", sportLeagueId: 'nfl', contestType: ContestType.PICK_EM, slots: [{ id: slotOf('Week 2'), slotKind: SlotKind.WEEK } as ContestTemplateSlot] }),
        ...(weekOneSetup === 'NOT_DEFAULT'
          ? [template({ id: 'week-one', name: 'Opening Week', sportLeagueId: 'nfl', contestType: ContestType.PICK_EM, isDefault: false, slots: [{ id: slotOf('Week 1'), slotKind: SlotKind.WEEK } as ContestTemplateSlot] })]
          : []),
      ];
    }

    it('tells nothing of a default setup\'s week 2 when another active setup, not a default, lists week 1: week 1 is the competition\'s first week, as it was when every active setup\'s slots were read', async () => {
      const league = world.addLeague();
      person(league.id, 'Casey');
      weekSetups('NOT_DEFAULT');
      weekEvent(1, inDays(1));
      weekEvent(2, inDays(8));

      await notices().queueDue(NOW);

      expect(sent(EventNoticeStage.COMING_UP)).toEqual([]);
    });

    it('tells of a default setup\'s week 2 as the first week when no active setup lists week 1', async () => {
      const league = world.addLeague();
      const casey = person(league.id, 'Casey');
      weekSetups('NONE');
      weekEvent(1, inDays(1));
      weekEvent(2, inDays(8));

      await notices().queueDue(NOW);

      expect(sent(EventNoticeStage.COMING_UP).map(({ userId, text }) => [userId, text.includes('Week 2 starts')])).toEqual([[casey.id, true]]);
    });
  });

  describe('what is read before anyone is still to be told (#3955)', () => {
    it('checks no setup against its event\'s games in a sweep in which every league has been told, and checks only the sets a league is still to be told of', async () => {
      const league = world.addLeague({ name: 'Office League' });
      person(league.id, 'Casey');
      event({ name: 'The Masters', startDate: inDays(9.5) });
      event({ name: 'The Open', startDate: inDays(6) });
      await notices().queueDue(NOW);
      const firstLabels = checksAsked.flat();
      checksAsked = [];

      const run = notices();
      await run.sweep.queueDue(new Date(NOW.getTime() + HOUR));
      await run.runJobs(new Date(NOW.getTime() + HOUR));

      expect(firstLabels).toEqual(expect.arrayContaining(['The Masters', 'The Open']));
      expect(checksAsked).toEqual([]);
    });

    it('checks no setup against its games for a set of weeks that does not hold its competition\'s first week', async () => {
      const league = world.addLeague();
      person(league.id, 'Casey');
      templates = [template({ id: 'weekly', name: "Weekly Pick'em", sportLeagueId: 'nfl', contestType: ContestType.PICK_EM, slots: ['Week 1', 'Week 2'].map((name) => ({ id: slotOf(name), slotKind: SlotKind.WEEK }) as ContestTemplateSlot) })];
      weekEvent(1, inDays(-1));
      weekEvent(2, inDays(6));

      await notices().queueDue(NOW);

      expect(checksAsked.flat()).toEqual([]);
      expect(outbox.rows).toEqual([]);
    });

    it('reads, for a league that favors some sport leagues, only those sport leagues\' setups, and for one that favors none every sport league\'s', async () => {
      const racing = world.addLeague({ name: 'Racing League' });
      const open = world.addLeague({ name: 'Open League' });
      favorites.set(racing.id, new Set(['nascar']));
      person(racing.id, 'Casey');
      person(open.id, 'Riley');
      event({ name: 'The Masters', startDate: inDays(9.5) });
      const run = notices();

      await run.service.noticeLeague(racing.id, NOW);
      await run.service.noticeLeague(open.id, NOW);

      expect(sportLeagueReadsAskedFor).toEqual([['nascar']]);
    });
  });

  describe('Ready for contests (C2)', () => {
    it('reads the contests on every ready event and the leagues told of each event once for the sweep, reading no commissioner, then reads each league\'s contests, commissioners and told check in a job of its own naming only that league (#1255, #2850)', async () => {
      const leagues = [world.addLeague({ name: 'Office League' }), world.addLeague({ name: 'Club League' }), world.addLeague({ name: 'Busy League' })];
      const commissioners = leagues.map((league, index) => person(league.id, `Commissioner${index}`));
      const masters = event({ name: 'The Masters', startDate: inDays(5) });
      event({ name: 'RBC Heritage', startDate: inDays(6) });
      event({ name: 'Valspar Championship', startDate: inDays(9), status: SportEventStatus.DRAFT });
      world.addContest(expectDefined(leagues[2]).id, { status: ContestStatus.DRAFT, sportEventIds: [masters.id] });
      const { deps, counts, leaguesNamed, reset } = spiedReads();
      const run = notices(deps);

      await run.sweep.queueDue(NOW);
      expect(counts()).toEqual({ contestsOnEvents: 1, contestsOfLeague: 0, commissioners: 0, toldByPrefix: 1 });
      reset();
      await run.runJobs(NOW);

      // A job asks only whether its own league was told, never which leagues were (#2850).
      expect(counts()).toMatchObject({ contestsOnEvents: 0, toldByPrefix: 0 });
      const ownLeague = (named: string[][]) => named.every((ids) => ids.length === 1);
      const named = leaguesNamed();
      expect([ownLeague(named.contestsOfLeague), ownLeague(named.commissioners)]).toEqual([true, true]);
      expect(new Set(named.commissioners.flat())).toEqual(new Set(leagues.map((league) => league.id)));
      expect(sent(EventNoticeStage.READY)).toHaveLength(5);
      expect(new Set(sent(EventNoticeStage.COMING_UP).map(({ userId }) => userId))).toEqual(new Set(commissioners.map((user) => user.id)));
    });

    it('reads no members on a sweep where every league has already been told of every due event (#1255)', async () => {
      const office = world.addLeague({ name: 'Office League' });
      person(office.id, 'Casey');
      event({ name: 'The Masters', startDate: inDays(5) });
      event({ name: 'Valspar Championship', startDate: inDays(9), status: SportEventStatus.DRAFT });
      await notices().queueDue(NOW);
      const toldBefore = outbox.rows.length;
      const { deps, counts } = spiedReads();

      await notices(deps).queueDue(new Date(NOW.getTime() + HOUR));

      expect(outbox.rows).toHaveLength(toldBefore);
      expect(counts()).toMatchObject({ commissioners: 0 });
    });

    it('tells commissioners of leagues with no contest on a released event within 7 days, with its field and the default setups offered on it in their order, each opening Create contest with the setup and the event chosen', async () => {
      const office = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
      const busy = world.addLeague({ name: 'Busy League' });
      const casey = person(office.id, 'Casey');
      person(busy.id, 'Riley');
      const masters = event({ name: 'The Masters', startDate: inDays(6) });
      world.addContest(busy.id, { status: ContestStatus.DRAFT, sportEventIds: [masters.id] });
      templates = [
        template({ id: 'pick-6', name: 'Tiered: Pick 6', sortOrder: 2 }),
        template({ id: 'tour-salary', name: 'Budget Pick: Tour Salary Cap', sportLeagueId: 'pga-tour', contestType: ContestType.BUDGET_PICK, sortOrder: 1 }),
        template({ id: 'variation', name: 'Pick 4 Tiers', isDefault: false }),
        template({ id: 'other-tour', name: 'LPGA Pick 6', sportLeagueId: 'lpga' }),
        template({ id: 'football', name: 'Weekly Pick\'em', sportLeagueId: 'nfl', slots: [{ id: slotOf('Week 1'), slotKind: SlotKind.WEEK } as ContestTemplateSlot] }),
      ];

      await notices().queueDue(NOW);
      await notices().queueDue(new Date(NOW.getTime() + HOUR));

      expect(sent(EventNoticeStage.READY).map(({ userId }) => userId)).toEqual([casey.id]);
      expect(sent(EventNoticeStage.COMING_UP)).toEqual([]);
      const text = textTo(EventNoticeStage.READY, casey.id, office);
      expect(text).toContain('Ready for contests\nThe Masters (PGA Tour), Wed, Apr 8, 2026');
      expect(text).toContain("The Masters is ready. Pick a way to play and set up Office League's contest with it already chosen.");
      expect(text).toContain([
        'Choose a way to play:',
        `Budget Pick: Tour Salary Cap: https://app.example.test/league/OFFICE24/admin/contests/new/${masters.id}?template=tour-salary&slot=${seasonSlotOf(masters)}`,
        `Tiered: Pick 6: https://app.example.test/league/OFFICE24/admin/contests/new/${masters.id}?template=pick-6&slot=${seasonSlotOf(masters)}`,
        '',
      ].join('\n'));
      expect(text).toContain('See every way to play: https://app.example.test/league/OFFICE24/admin/contest-types\nField: 40 golfers');
    });

    it("sends C2's \"See every way to play\" and C1's tiles to the event's page when one offers it, and to the contest types page otherwise, reading the pages once in each notice's job", async () => {
      const office = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
      const casey = person(office.id, 'Casey');
      const masters = event({ name: 'The Masters', startDate: inDays(6) });
      event({ name: 'The Players', startDate: inDays(9.5) });
      const open = event({ name: 'The Open', status: SportEventStatus.DRAFT, startDate: inDays(9.5) });
      eventPages.set(masters.id, { id: 'page-masters', sport: Sport.GOLF, sportUrlSegment: 'golf', sportLeagueUrlSegment: 'pga', urlSegment: 'the-masters', displayOrder: 1, isActive: true, redirectTo: null, sportLeagueId: 'pga', sportLeagueName: 'PGA Tour', sportLeagueCompetitionSlotId: 'majors' });
      eventPages.set(open.id, { id: 'page-open', sport: Sport.GOLF, sportUrlSegment: 'golf', sportLeagueUrlSegment: 'pga', urlSegment: 'the-open', displayOrder: 2, isActive: true, redirectTo: null, sportLeagueId: 'pga', sportLeagueName: 'PGA Tour', sportLeagueCompetitionSlotId: 'majors' });

      templates = [template({ id: 'pick-6', name: 'Tiered: Pick 6' })];

      await notices().queueDue(NOW);

      expect(textTo(EventNoticeStage.READY, casey.id, office)).toContain('See every way to play: https://app.example.test/play/golf/pga/the-masters');
      const comingUp = sent(EventNoticeStage.COMING_UP).map(({ text }) => text);
      expect(comingUp.filter((text) => text.includes('Tiered: Pick 6: https://app.example.test/play/golf/pga/the-open'))).toHaveLength(1);
      expect(comingUp.filter((text) => text.includes('Tiered: Pick 6: https://app.example.test/league/OFFICE24/admin/contest-types'))).toHaveLength(1);
      expect(comingUp.some((text) => text.includes('See every way to play'))).toBe(false);
      // Three notices, each a job of its own (#3069) that asks only about its own event.
      expect(eventPageReads.map((ids) => ids.length)).toEqual([1, 1, 1]);
      expect(new Set(eventPageReads.flat()).size).toBe(3);
    });

    it("tells a league with favorite sports only of its favorites, coming up or ready, so a league favoring racing hears nothing of golf while one favoring golf is told", async () => {
      const racing = world.addLeague({ name: 'Racing League' });
      const golf = world.addLeague({ name: 'Golf League' });
      favorites.set(racing.id, new Set(['nascar']));
      favorites.set(golf.id, new Set(['pga-tour', 'nascar']));
      person(racing.id, 'Casey');
      const riley = person(golf.id, 'Riley');
      event({ name: 'The Masters', startDate: inDays(9.5) });
      event({ name: 'The Open', startDate: inDays(6) });

      await notices().queueDue(NOW);

      const told = outbox.rows.map((row) => [toldOf(row), row.recipientUserId]);
      expect(told).toHaveLength(2);
      expect(told).toEqual(expect.arrayContaining([
        [EventNoticeStage.COMING_UP, riley.id],
        [EventNoticeStage.READY, riley.id],
      ]));
    });

    it('waits for a draft event to be released, then tells at once', async () => {
      const league = world.addLeague();
      const casey = person(league.id, 'Casey');
      const masters = event({ name: 'The Masters', status: SportEventStatus.DRAFT, startDate: inDays(5) });

      await notices().queueDue(NOW);
      expect(outbox.rows).toEqual([]);

      masters.status = SportEventStatus.SCHEDULED;
      await notices().queueDue(new Date(NOW.getTime() + HOUR));

      expect(sent(EventNoticeStage.READY).map(({ userId }) => userId)).toEqual([casey.id]);
    });

    it('tells a league that joins after the others were told, and leaves out the field line while the field is empty', async () => {
      const first = world.addLeague();
      person(first.id, 'Casey');
      const masters = event({ name: 'The Masters', startDate: inDays(5) });
      world.fieldSizes.set(masters.id, 0);
      await notices().queueDue(NOW);

      const later = world.addLeague({ name: 'Later League' });
      const jordan = person(later.id, 'Jordan');
      await notices().queueDue(new Date(NOW.getTime() + HOUR));

      expect(sent(EventNoticeStage.READY)).toHaveLength(2);
      expect(textTo(EventNoticeStage.READY, jordan.id, later)).not.toContain('Field:');
    });
  });

  describe('By slot set (#2020)', () => {
    /**
     * An NFL postseason, one event of two slots, each starting on its own day: the conference
     * championships in 5 days and the Super Bowl in 6. Two default setups list both slots.
     */
    function playoffs(setups: Array<Partial<ContestConfigTemplate> & { id: string; name: string }>) {
      const conference = { id: 'definition-conference', ...ofKind(SlotKind.SEMIFINAL), canEndTied: false, periods: null, matchFormat: MatchFormat.HEAD_TO_HEAD };
      const superBowl = { id: 'definition-super-bowl', ...ofKind(SlotKind.FINAL), canEndTied: false, periods: null, matchFormat: MatchFormat.HEAD_TO_HEAD };
      slotNames.set(conference.id, 'Conference Championships');
      slotNames.set(superBowl.id, 'Super Bowl');
      const postseason = event({
        name: 'NFL Playoffs',
        sport: Sport.FOOTBALL,
        slotDefinitions: [conference, superBowl],
        sportLeagueId: 'nfl',
        startDate: inDays(5),
      });
      const slotIds = [...world.seasonSlots].filter(([, row]) => row.sportEventId === postseason.id).map(([id, row]) => {
        row.startsAt = row.slotDefinitionId === superBowl.id ? inDays(6) : inDays(5);
        return id;
      });
      const [conferenceSlot, superBowlSlot] = slotIds;
      templates = setups.map((setup) => template({ sportLeagueId: 'nfl', slots: [conference, superBowl].map(({ id, slotKind }) => ({ id, slotKind }) as ContestTemplateSlot), ...setup }));
      return { postseason, conferenceSlot: expectDefined(conferenceSlot), superBowlSlot: expectDefined(superBowlSlot) };
    }

    const subjects = (told: string) => outbox.rows.filter((row) => toldOf(row) === told).map((row) => row.subject ?? '').sort((left, right) => left.localeCompare(right));

    it('tells of each slot set of an event in an email of its own, listing every default setup covering exactly that set, each starting Create contest at its slot, and once', async () => {
      const office = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
      const casey = person(office.id, 'Casey');
      const { postseason, superBowlSlot } = playoffs([
        { id: 'squares', name: 'Squares: 10 x 10', contestType: ContestType.SQUARES, sortOrder: 2 },
        { id: 'bracket', name: 'Bracket: Pick every game', contestType: ContestType.BRACKET, sortOrder: 1 },
      ]);

      await notices().queueDue(NOW);
      await notices().queueDue(new Date(NOW.getTime() + HOUR));

      expect(subjects(EventNoticeStage.READY)).toEqual(['Ready for contests: Conference Championships', 'Ready for contests: Super Bowl']);
      const superBowlText = sent(EventNoticeStage.READY).find(({ text }) => text.includes('Super Bowl is ready'))?.text ?? '';
      expect(superBowlText).toContain([
        'Choose a way to play:',
        `Bracket: Pick every game: https://app.example.test/league/OFFICE24/admin/contests/new/${postseason.id}?template=bracket&slot=${superBowlSlot}`,
        `Squares: 10 x 10: https://app.example.test/league/OFFICE24/admin/contests/new/${postseason.id}?template=squares&slot=${superBowlSlot}`,
        '',
      ].join('\n'));
      expect(sent(EventNoticeStage.READY).map(({ userId }) => userId)).toEqual([casey.id, casey.id]);
    });

    it('skips a slot set the league already has a contest on, and still tells it of another set of the same event', async () => {
      const office = world.addLeague({ name: 'Office League' });
      person(office.id, 'Casey');
      const { conferenceSlot } = playoffs([{ id: 'squares', name: 'Squares: 10 x 10', contestType: ContestType.SQUARES }]);
      world.addContest(office.id, { status: ContestStatus.DRAFT, contestType: ContestType.SQUARES, coveredSeasonSlotIds: [conferenceSlot] });

      await notices().queueDue(NOW);

      expect(subjects(EventNoticeStage.READY)).toEqual(['Ready for contests: Super Bowl']);
    });

    it('takes a contest covering the same slots in another order as one on that set, so the league is not told of it', async () => {
      const office = world.addLeague({ name: 'Office League' });
      person(office.id, 'Casey');
      const { conferenceSlot, superBowlSlot } = playoffs([{ id: 'pool', name: 'Playoff Pool', coverageMode: TemplateCoverageMode.ALL_LISTED }]);

      await notices().queueDue(NOW);
      expect(subjects(EventNoticeStage.READY)).toEqual(['Ready for contests: Conference Championships to Super Bowl']);

      const later = world.addLeague({ name: 'Later League' });
      person(later.id, 'Jordan');
      world.addContest(later.id, { status: ContestStatus.DRAFT, coveredSeasonSlotIds: [superBowlSlot, conferenceSlot] });
      await notices().queueDue(new Date(NOW.getTime() + HOUR));

      expect(outbox.rows.filter((row) => row.leagueId === later.id)).toEqual([]);
    });

    it('lists setups of equal sort order by name, as the contest types page does', async () => {
      const office = world.addLeague({ name: 'Office League' });
      person(office.id, 'Casey');
      playoffs([
        { id: 'squares', name: 'Squares: 10 x 10', contestType: ContestType.SQUARES, sortOrder: 1 },
        { id: 'bracket', name: 'Bracket: Pick every game', contestType: ContestType.BRACKET, sortOrder: 1 },
      ]);

      await notices().queueDue(NOW);

      const superBowlText = sent(EventNoticeStage.READY).find(({ text }) => text.includes('Super Bowl is ready'))?.text ?? '';
      expect(superBowlText.indexOf('Bracket: Pick every game:')).toBeLessThan(superBowlText.indexOf('Squares: 10 x 10:'));
      expect(superBowlText.indexOf('Bracket: Pick every game:')).toBeGreaterThan(-1);
    });

    it('tells of nothing a setup that is not a default covers', async () => {
      const office = world.addLeague({ name: 'Office League' });
      person(office.id, 'Casey');
      playoffs([{ id: 'variation', name: 'Squares: 5 x 5', contestType: ContestType.SQUARES, isDefault: false }]);

      await notices().queueDue(NOW);

      expect(outbox.rows).toEqual([]);
    });
  });

  describe('Weekly digest', () => {
    it('reads no contest and no commissioner in the sweep, then each digest league\'s own contests, commissioners and told check in its own job, however many events (#1255, #2850)', async () => {
      for (const name of ['Office League', 'Club League']) {
        const league = world.addLeague({ name, eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });
        person(league.id, `${name} Commissioner`);
      }
      event({ name: 'The Masters', startDate: mondayPlus(2) });
      event({ name: 'RBC Heritage', startDate: mondayPlus(4) });
      event({ name: 'Valspar Championship', startDate: mondayPlus(6) });
      const { deps, counts, reset } = spiedReads();
      const run = notices(deps);

      await run.sweep.queueDue(MONDAY);
      expect(counts()).toMatchObject({ contestsOnEvents: 0, contestsOfLeague: 0, commissioners: 0 });
      reset();
      await run.runJobs(MONDAY);

      expect(sent('EVENT_WEEKLY_DIGEST')).toHaveLength(2);
      // One read of each per league's job, every one naming that league alone.
      expect(counts()).toMatchObject({ contestsOnEvents: 0, contestsOfLeague: 2, commissioners: 2, toldByPrefix: 0 });
    });

    it('reads no events, contests or commissioners on a later sweep of a Monday whose digests were all sent (#1169)', async () => {
      const office = world.addLeague({ name: 'Office League', eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });
      person(office.id, 'Casey');
      event({ name: 'The Masters', startDate: mondayPlus(2) });
      await notices().queueDue(MONDAY);
      const { deps, counts } = spiedReads();

      await notices(deps).queueDue(new Date(MONDAY.getTime() + 5 * 60_000));

      expect(sent('EVENT_WEEKLY_DIGEST')).toHaveLength(1);
      expect(counts()).toMatchObject({ contestsOnEvents: 0, commissioners: 0 });
    });

    it('names the sport leagues of every upcoming event from one read', async () => {
      const office = world.addLeague({ name: 'Office League', eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });
      person(office.id, 'Casey');
      event({ name: 'The Masters', startDate: mondayPlus(2) });
      event({ name: 'RBC Heritage', startDate: mondayPlus(4) });
      event({ name: 'Valspar Championship', startDate: mondayPlus(6) });

      await notices().queueDue(MONDAY);

      expect(sent('EVENT_WEEKLY_DIGEST')).toHaveLength(1);
      expect(noticeEventReads).toBe(1);
    });

    it("sends each commissioner of a league that chose the digest one email on Monday listing the next two weeks' events by week, with where the league stands on each and a link to the event's page when one offers it, instead of the per-event emails", async () => {
      const office = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24', eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });
      const perEvent = world.addLeague({ name: 'Per Event League' });
      const casey = person(office.id, 'Casey');
      person(office.id, 'Morgan', LeagueRole.MEMBER);
      const riley = person(perEvent.id, 'Riley');
      const masters = event({ name: 'The Masters', startDate: mondayPlus(2) });
      const heritage = event({ name: 'RBC Heritage', startDate: mondayPlus(4) });
      world.addContest(office.id, { status: ContestStatus.DRAFT, sportEventIds: [heritage.id] });
      eventPages.set(heritage.id, { id: 'page-heritage', sport: Sport.GOLF, sportUrlSegment: 'golf', sportLeagueUrlSegment: 'pga', urlSegment: 'rbc-heritage', displayOrder: 1, isActive: true, redirectTo: null, sportLeagueId: 'pga', sportLeagueName: 'PGA Tour', sportLeagueCompetitionSlotId: 'majors' });
      event({ name: 'Valero Texas Open', status: SportEventStatus.DRAFT, startDate: mondayPlus(9) });
      event({ name: 'Too Far Open', startDate: mondayPlus(15) });
      event({ name: 'Already Started', startDate: new Date(MONDAY.getTime() - HOUR) });
      event({ name: 'Called Off', status: SportEventStatus.CANCELLED, startDate: mondayPlus(3) });

      await notices().queueDue(MONDAY);
      await notices().queueDue(new Date(MONDAY.getTime() + HOUR));

      expect(sent('EVENT_WEEKLY_DIGEST').map(({ userId, leagueId }) => `${userId}@${leagueId}`)).toEqual([`${casey.id}@${office.id}`]);
      expect(outbox.rows.filter((row) => row.leagueId === office.id).map((row) => row.templateKey)).toEqual(['EVENT_WEEKLY_DIGEST']);
      expect(sent(EventNoticeStage.READY).map(({ userId }) => userId)).toEqual([riley.id, riley.id]);
      const text = textTo('EVENT_WEEKLY_DIGEST', casey.id, office);
      expect(text).toContain('3 events start in the next two weeks in the sport leagues you get event emails for.');
      expect(text).toContain([
        'This week:',
        '',
        'The Masters (PGA Tour), Wed, Apr 8, 2026',
        `Ready for contests. Create contest: https://app.example.test/league/OFFICE24/admin/contests/new/${masters.id}?slot=${seasonSlotOf(masters)}`,
        '',
        'RBC Heritage (PGA Tour), Fri, Apr 10, 2026',
        'Contest set up',
        'See every way to play: https://app.example.test/play/golf/pga/rbc-heritage',
        '',
        'Next week:',
        '',
        'Valero Texas Open (PGA Tour), Wed, Apr 15, 2026',
        'Not ready for contests yet',
      ].join('\n'));
      expect(text).not.toContain('Too Far Open');
      expect(text).not.toContain('Already Started');
      expect(text).not.toContain('Called Off');
    });

    it("goes to every league at once, from 3am on Monday US Eastern, and once a week", async () => {
      const office = world.addLeague({ eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });
      const family = world.addLeague({ eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });
      const casey = person(office.id, 'Casey');
      world.addMember(family.id, casey.id, { role: LeagueRole.COMMISSIONER });
      const kim = person(family.id, 'Kim');
      event({ name: 'The Masters', startDate: mondayPlus(3) });
      event({ name: 'RBC Heritage', startDate: mondayPlus(10) });
      const digests = () => sent('EVENT_WEEKLY_DIGEST').map(({ userId, leagueId }) => `${userId}@${leagueId}`).sort();
      const firstWeek = [`${casey.id}@${office.id}`, `${casey.id}@${family.id}`, `${kim.id}@${family.id}`].sort();

      // 2:30am Monday Eastern, and 3am on the Sunday before: not yet.
      await notices().queueDue(new Date('2026-04-06T06:30:00.000Z'));
      await notices().queueDue(new Date('2026-04-05T07:00:00.000Z'));
      expect(digests()).toEqual([]);
      await notices().queueDue(MONDAY);
      await notices().queueDue(new Date(MONDAY.getTime() + 5 * HOUR));
      expect(digests()).toEqual(firstWeek);
      await notices().queueDue(mondayPlus(7));

      expect(digests()).toHaveLength(6);

      // In winter (EST) 3am Eastern is 08:00 UTC.
      event({ name: 'Winter Open', startDate: new Date('2026-11-05T12:00:00.000Z') });
      await notices().queueDue(new Date('2026-11-02T07:30:00.000Z'));
      expect(digests()).toHaveLength(6);
      await notices().queueDue(new Date('2026-11-02T08:00:00.000Z'));
      expect(digests()).toHaveLength(9);
    });

    it("leaves out sport leagues a league with favorites does not favor, and a football season's later weeks, and sends nothing when no event is coming up", async () => {
      const league = world.addLeague({ eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });
      favorites.set(league.id, new Set(['pga-tour', 'nfl']));
      const casey = person(league.id, 'Casey');
      event({ name: 'LPGA Open', sportLeagueId: 'lpga', startDate: mondayPlus(3) });
      await notices().queueDue(MONDAY);
      expect(sent('EVENT_WEEKLY_DIGEST')).toEqual([]);

      const week = (weekNumber: number, days: number) => weekEvent(weekNumber, mondayPlus(days));
      week(1, 5);
      week(2, 12);
      await notices().queueDue(new Date(MONDAY.getTime() + HOUR));

      const text = textTo('EVENT_WEEKLY_DIGEST', casey.id, league);
      expect(text).toContain('Week 1 (NFL)');
      expect(text).not.toContain('Week 2');
      expect(text).not.toContain('LPGA Open');
    });
  });

  describe('Each league in a job of its own (#2850)', () => {
    /** The notices a league's job queues, one job each (#3069). */
    const noticesQueued = (answer: BackgroundJobAnswer): CommissionerNoticeJobPayload[] => (answer instanceof QueuesJobs
      ? answer.jobs.map((job) => CommissionerNoticeJobPayloadSchema.parse(job.payload))
      : []);

    it('fails a league\'s notice job for good when its email cannot be sent, logging it, with no runner retry, while another league\'s still sends: the next sweep is the retry', async () => {
      const failing = world.addLeague({ name: 'Failing League' });
      const fine = world.addLeague({ name: 'Fine League' });
      person(failing.id, 'Nora');
      const omar = person(fine.id, 'Omar');
      event({ name: 'The Masters', startDate: inDays(9), status: SportEventStatus.DRAFT });
      const users = world.userRepo();
      const run = notices({
        users: {
          ...users,
          findActiveCommissioners: async (leagueId) => {
            if (leagueId === failing.id) throw new Error('connection reset');
            return users.findActiveCommissioners(leagueId);
          },
        },
      });

      await run.queueDue(NOW);

      expect(sent(EventNoticeStage.COMING_UP).map(({ userId }) => userId)).toEqual([omar.id]);
      expect(run.jobRows.rows.filter((row) => row.type === BackgroundJobType.LEAGUE_COMMISSIONER_NOTICE).map(({ status, attempts, payload }) => ({ status, attempts, leagueId: CommissionerNoticeJobPayloadSchema.parse(payload).leagueId })))
        .toEqual(expect.arrayContaining([
          { status: BackgroundJobStatus.FAILED, attempts: 1, leagueId: failing.id },
          { status: BackgroundJobStatus.SUCCEEDED, attempts: 1, leagueId: fine.id },
        ]));
      expect(run.logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'email.commissionerEventNotices.failed' }), expect.any(String));
    });

    it('sends each of a league\'s notices in a job of its own, so one draft that keeps failing fails its own job for good and never holds back another draft\'s email (#3069)', async () => {
      const office = world.addLeague({ name: 'Office League' });
      const casey = person(office.id, 'Casey');
      const draft = (name: string) => {
        const sportEvent = event({ name, status: SportEventStatus.DRAFT, startDate: inDays(1.9) });
        const contest = world.addContest(office.id, { name, status: ContestStatus.DRAFT, sportEventIds: [sportEvent.id] });
        world.addConfiguration(contest.id);
        return contest;
      };
      const broken = draft('Broken Draft');
      const fine = draft('Fine Draft');
      const run = notices({}, (email) => ({
        toldAbout: email.toldAbout.bind(email),
        leaguesToldAbout: email.leaguesToldAbout.bind(email),
        sendMany: async (templateKey, messages) => {
          if (messages.some((message) => 'contestId' in message.about && message.about.contestId === broken.id)) throw new Error('connection reset');
          return email.sendMany(templateKey, messages);
        },
      }));

      await run.queueDue(NOW);

      expect(sent('CONTEST_NOT_OPEN').map(({ userId, text }) => ({ userId, aboutFine: text.includes(fine.name) }))).toEqual([{ userId: casey.id, aboutFine: true }]);
      expect(run.jobRows.rows.filter((row) => row.type === BackgroundJobType.LEAGUE_COMMISSIONER_NOTICES).map(({ status }) => status))
        .toEqual([BackgroundJobStatus.SUCCEEDED]);
      const noticeJobs = run.jobRows.rows.filter((row) => row.type === BackgroundJobType.LEAGUE_COMMISSIONER_NOTICE);
      expect(noticeJobs.map(({ status, attempts, payload }) => {
        const notice = CommissionerNoticeJobPayloadSchema.parse(payload);
        return { status, attempts, contestId: notice.of === CommissionerNoticeOf.CONTEST_NOT_OPEN ? notice.contestId : null };
      })).toEqual(expect.arrayContaining([
        { status: BackgroundJobStatus.FAILED, attempts: 1, contestId: broken.id },
        { status: BackgroundJobStatus.SUCCEEDED, attempts: 1, contestId: fine.id },
      ]));
      expect(noticeJobs).toHaveLength(2);
      expect(run.logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'email.contestNotOpen.failed' }), expect.any(String));
      expect(JSON.stringify(run.logger.error.mock.calls)).toContain(broken.id);
    });

    it('tells every commissioner on the next sweep when the outbox write fails part way, so none is lost to the told check, and a sweep after that tells nobody again', async () => {
      const office = world.addLeague({ name: 'Office League' });
      const casey = person(office.id, 'Casey');
      const robin = person(office.id, 'Robin');
      const sportEvent = event({ name: 'The Masters', status: SportEventStatus.DRAFT, startDate: inDays(1.9) });
      world.addConfiguration(world.addContest(office.id, { name: 'Masters Pool', status: ContestStatus.DRAFT, sportEventIds: [sportEvent.id] }).id);
      failFirstOutboxWrite(outbox);
      const run = notices();

      await run.queueDue(NOW);
      await run.queueDue(new Date(NOW.getTime() + 5 * 60_000));
      await run.queueDue(new Date(NOW.getTime() + 10 * 60_000));

      expect(sent('CONTEST_NOT_OPEN').map(({ userId }) => userId ?? '').sort((a, b) => a.localeCompare(b))).toEqual([casey.id, robin.id].sort((a, b) => a.localeCompare(b)));
    });

    it('sends every commissioner their weekly digest on the next sweep when the outbox write fails part way, so none is lost to the told check, and a sweep after that sends none again', async () => {
      const office = world.addLeague({ name: 'Office League', eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });
      const casey = person(office.id, 'Casey');
      const robin = person(office.id, 'Robin');
      event({ name: 'The Masters', startDate: mondayPlus(2) });
      failFirstOutboxWrite(outbox);
      const run = notices();

      await run.queueDue(MONDAY);
      await run.queueDue(new Date(MONDAY.getTime() + 5 * 60_000));
      await run.queueDue(new Date(MONDAY.getTime() + 10 * 60_000));

      expect(sent('EVENT_WEEKLY_DIGEST').map(({ userId }) => userId ?? '').sort((a, b) => a.localeCompare(b))).toEqual([casey.id, robin.id].sort((a, b) => a.localeCompare(b)));
    });

    it('answers a notice\'s job with no row when the league has no active commissioner to tell, rather than counting a notice no one was sent', async () => {
      const office = world.addLeague({ name: 'Office League' });
      person(office.id, 'Morgan', LeagueRole.MEMBER);
      const sportEvent = event({ name: 'The Masters', status: SportEventStatus.DRAFT, startDate: inDays(1.9) });
      world.addConfiguration(world.addContest(office.id, { status: ContestStatus.DRAFT, sportEventIds: [sportEvent.id] }).id);
      event({ name: 'RBC Heritage', startDate: inDays(9), status: SportEventStatus.DRAFT });
      const { service } = notices();

      const queued = noticesQueued(await service.noticeLeague(office.id, NOW));
      expect(queued).toHaveLength(2);
      for (const notice of queued) await expect(service.sendNotice(notice, NOW)).resolves.toBe(DISCARD_BACKGROUND_JOB);

      expect([...sent('CONTEST_NOT_OPEN'), ...sent(EventNoticeStage.COMING_UP)]).toEqual([]);
    });

    it('answers a digest league\'s Monday digest job with no row when nothing comes up in its two weeks, sending no empty digest', async () => {
      const office = world.addLeague({ name: 'Office League', eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });
      person(office.id, 'Casey');
      event({ name: 'The Masters', startDate: mondayPlus(20) });
      const { service } = notices();

      await expect(service.sendNotice({ of: CommissionerNoticeOf.WEEKLY_DIGEST, leagueId: office.id }, MONDAY)).resolves.toBe(DISCARD_BACKGROUND_JOB);

      expect(sent('EVENT_WEEKLY_DIGEST')).toEqual([]);
    });

    it('reads the events, sport leagues and pages only of the sets the digest league hears about, and sends nothing when it hears of none', async () => {
      const office = world.addLeague({ name: 'Office League', eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });
      person(office.id, 'Casey');
      favorites.set(office.id, new Set(['nascar']));
      event({ name: 'The Masters', startDate: mondayPlus(2) });
      const { service } = notices();

      await expect(service.sendNotice({ of: CommissionerNoticeOf.WEEKLY_DIGEST, leagueId: office.id }, MONDAY)).resolves.toBe(DISCARD_BACKGROUND_JOB);

      expect([noticeEventReads, eventPageReads.flat(), sent('EVENT_WEEKLY_DIGEST')]).toEqual([0, [], []]);
    });

    it('sends nothing from a league\'s job run again once it has been told, or after the league closed', async () => {
      const office = world.addLeague({ name: 'Office League' });
      person(office.id, 'Casey');
      event({ name: 'The Masters', startDate: inDays(9), status: SportEventStatus.DRAFT });
      const { service } = notices();

      const [notice] = noticesQueued(await service.noticeLeague(office.id, NOW));
      await expect(service.sendNotice(expectDefined(notice), NOW)).resolves.toMatchObject({ changedCount: 1 });
      await expect(service.sendNotice(expectDefined(notice), NOW)).resolves.toBe(DISCARD_BACKGROUND_JOB);
      await expect(service.noticeLeague(office.id, NOW)).resolves.toBe(DISCARD_BACKGROUND_JOB);
      office.status = LeagueStatus.INACTIVE;
      await expect(service.noticeLeague(office.id, NOW)).resolves.toBe(DISCARD_BACKGROUND_JOB);

      expect(sent(EventNoticeStage.COMING_UP)).toHaveLength(1);
    });
  });

  describe("Your contest isn't open yet (C4)", () => {
    it("tells only the contest's league's commissioners once, 48 hours before a draft contest's picks close", async () => {
      const office = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
      const other = world.addLeague();
      const casey = person(office.id, 'Casey');
      person(office.id, 'Morgan', LeagueRole.MEMBER);
      person(other.id, 'Riley');
      const masters = event({ name: 'The Masters', startDate: inDays(1.9) });
      const contest = world.addContest(office.id, { name: 'Masters Pick 6', status: ContestStatus.DRAFT, sportEventIds: [masters.id] });
      world.addConfiguration(contest.id);

      await notices().queueDue(NOW);
      await notices().queueDue(new Date(NOW.getTime() + HOUR));

      expect(sent('CONTEST_NOT_OPEN').map(({ userId }) => userId)).toEqual([casey.id]);
      const text = textTo('CONTEST_NOT_OPEN', casey.id, office);
      expect(text).toContain('Masters Pick 6 is still a draft, and its picks close Apr 4, 2026, 5:36 AM EDT.');
      expect(text).toContain("Members can't enter until you open it.");
      expect(text).toContain(`Open contest: https://app.example.test/league/OFFICE24/admin/contests/${contest.id}`);
    });

    it('reads every due draft contest\'s rules, told check and league in one read each for the sweep, then each league\'s own drafts and commissioners in its own job, reading no member who is not a commissioner (#1336, #2850)', async () => {
      const leagues = [world.addLeague({ name: 'Office League' }), world.addLeague({ name: 'Family League' }), world.addLeague({ name: 'Golf League' })];
      const commissioners = leagues.map((league, index) => person(league.id, `Commish${String(index)}`));
      for (const league of leagues) person(league.id, `${league.name} Member`, LeagueRole.MEMBER);
      for (const [index, league] of [...leagues, ...leagues].entries()) {
        // A draft event within 48 hours has no C1 or C2 due, so only C4 reads.
        const sportEvent = event({ name: `Event ${String(index)}`, status: SportEventStatus.DRAFT, startDate: inDays(1.9) });
        world.addConfiguration(world.addContest(league.id, { name: `Contest ${String(index)}`, status: ContestStatus.DRAFT, sportEventIds: [sportEvent.id] }).id);
      }
      const leagueRepo = world.leagueRepo();
      const users = world.userRepo();
      const contests = world.contestRepo();
      const reads = {
        drafts: jest.spyOn(contests, 'findDraftsLockingBy'),
        leagueDrafts: jest.spyOn(contests, 'findLeagueDraftsLockingBy'),
        leagues: jest.spyOn(leagueRepo, 'findByIds'),
        leagueById: jest.spyOn(leagueRepo, 'findById'),
        told: jest.spyOn(outbox, 'findLeaguesTold'),
        toldForContest: jest.spyOn(outbox, 'findTold'),
        commissioners: jest.spyOn(users, 'findActiveCommissioners'),
      };

      const run = notices({ contests, leagues: leagueRepo, users });
      const counts = () => Object.fromEntries(Object.entries(reads).map(([name, read]) => [name, read.mock.calls.length]));

      await run.sweep.queueDue(NOW);
      expect(counts()).toEqual({ drafts: 1, leagueDrafts: 0, leagues: 1, leagueById: 0, told: 0, toldForContest: 1, commissioners: 0 });
      for (const read of Object.values(reads)) read.mockClear();
      await run.runJobs(NOW);

      expect(sent('CONTEST_NOT_OPEN')).toHaveLength(6);
      // One of each read per league's job, for its own two drafts, and again in each draft's own
      // notice job (#3069), which alone reads the league's commissioners.
      expect(counts()).toEqual({ drafts: 0, leagueDrafts: 9, leagues: 9, leagueById: 0, told: 0, toldForContest: 9, commissioners: 6 });
      // Each job's read answers again for the same league, to see whom it read.
      const readUsers = (await Promise.all(reads.commissioners.mock.calls.map((args) => users.findActiveCommissioners(...args)))).flat();
      expect(new Set(readUsers.map((user) => user.id))).toEqual(new Set(commissioners.map((user) => user.id)));
    });

    it('reads nothing past the told check on a sweep where every due draft contest has already been told (#1336)', async () => {
      const office = world.addLeague({ name: 'Office League' });
      person(office.id, 'Casey');
      const masters = event({ name: 'The Masters', status: SportEventStatus.DRAFT, startDate: inDays(1.9) });
      world.addConfiguration(world.addContest(office.id, { status: ContestStatus.DRAFT, sportEventIds: [masters.id] }).id);
      await notices().queueDue(NOW);
      const leagueRepo = world.leagueRepo();
      const users = world.userRepo();
      const leagueReads = jest.spyOn(leagueRepo, 'findByIds');
      const memberReads = jest.spyOn(users, 'findActiveCommissioners');

      await notices({ leagues: leagueRepo, users }).queueDue(new Date(NOW.getTime() + HOUR));

      expect(sent('CONTEST_NOT_OPEN')).toHaveLength(1);
      expect([leagueReads.mock.calls.length, memberReads.mock.calls.length]).toEqual([0, 0]);
    });

    it('tells the commissioners of a draft on a later slot of an event already under way, 48 hours before that slot\'s first game', async () => {
      const office = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
      const casey = person(office.id, 'Casey');
      // The playoffs started three weeks ago; the draft covers only their last slot, which starts in 46 hours.
      const playoffs = event({ name: 'NFL Playoffs', status: SportEventStatus.IN_PROGRESS, startDate: inDays(-21) });
      const finalSlot = world.addSeasonSlot(playoffs.id, { startsAt: inDays(1.9), status: SeasonSlotStatus.SCHEDULED });
      const contest = world.addContest(office.id, { name: 'Final Squares', status: ContestStatus.DRAFT, coveredSeasonSlotIds: [finalSlot] });
      world.addConfiguration(contest.id);

      await notices().queueDue(NOW);

      expect(sent('CONTEST_NOT_OPEN').map(({ userId }) => userId)).toEqual([casey.id]);
      expect(textTo('CONTEST_NOT_OPEN', casey.id, office)).toContain('Final Squares is still a draft, and its picks close Apr 4, 2026, 5:36 AM EDT.');
    });

    it('sends nothing for a contest whose picks close more than 48 hours out or have closed, one that is open, or one created in the last 6 hours', async () => {
      const league = world.addLeague();
      person(league.id, 'Casey');
      const draft = (startDate: Date, overrides: { status?: ContestStatus; createdAt?: Date } = {}) => {
        const sportEvent = event({ name: `Event ${startDate.toISOString()}`, startDate });
        world.addConfiguration(world.addContest(league.id, { status: ContestStatus.DRAFT, sportEventIds: [sportEvent.id], ...overrides }).id);
      };
      draft(inDays(2.1));
      draft(new Date(NOW.getTime() - HOUR));
      draft(inDays(1), { status: ContestStatus.OPEN });
      draft(inDays(1), { createdAt: new Date(NOW.getTime() - 5 * HOUR) });

      await notices().queueDue(NOW);

      expect(sent('CONTEST_NOT_OPEN')).toEqual([]);
    });
  });

  /** Settles `contestId` with an entry of each name, in the order given, at each place. */
  function settle(contestId: string, places: Array<[string, number]>): void {
    for (const [index, [name, position]] of places.entries()) {
      const id = `${contestId}-entry-${String(index)}`;
      world.entries.set(id, { id, contestId, squadId: `${contestId}-squad-${String(index)}`, entryNumber: 1, name, slots: [], createdAt: NOW, updatedAt: NOW });
      world.standings.set(id, {
        id: `${id}-standing`,
        contestId,
        contestEntryId: id,
        position,
        displayPosition: String(position),
       
        scoredPickCount: 0,
        correctPickCount: null,
        asOf: null,
        settledAt: NOW,
        totalScore: null,
      });
    }
  }

  function template(overrides: Partial<ContestConfigTemplate> & { id: string; name: string }): ContestConfigTemplate {
    return {
      sportLeagueId: 'pga-tour',
      coverageMode: TemplateCoverageMode.ONE_SLOT,
      slots: TOURNAMENTS.map((name) => ({ id: slotOf(name), slotKind: SlotKind.TOURNAMENT }) as ContestTemplateSlot),
      contestType: ContestType.TIERED,
      description: 'Pick a golfer from each tier.',
      sortOrder: 0,
      isDefault: true,
      active: true,
      ...overrides,
    } as ContestConfigTemplate;
  }
});
