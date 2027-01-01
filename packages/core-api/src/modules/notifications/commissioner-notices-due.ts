/**
 * Who is due a commissioner notice (#845, #2850, #3415): the reads that find the leagues due C1,
 * C2, the weekly digest or C4, apart from the emails. The commissioner notices sweep
 * (`CommissionerNoticesSweep`) asks for every league and queues one LEAGUE_COMMISSIONER_NOTICES job
 * per league due one; a league's job (`CommissionerNotices.noticeLeague`) asks for its own league
 * and sends what is still due. Both ask the same questions here, so the sweep and the job never
 * disagree on what is due, and this holds no email sender and no writer.
 */

import type {
  ContestConfigurationRepository,
  ContestRepository,
  LeagueFavoriteSportLeagueRepository,
  LeagueRepository,
  SportEventRepository,
  EmailTemplateDefinitionReader,
} from '@poolmaster/shared/db';
import { isActiveLeague,
  type ContestRow,
  type ContestWithCoverage,
  ContestOpening,
  EventEmailDelivery,
  type League,
  type OfferedTemplate,
  SlotKind,
  EmailSubjectKind,
  emailDay,
  emailSlotSet,
  type EmailSlotSet,
  itemAt,
  onlyOne,
  startingSlotOf,
  DAY_MS,
  HOUR_MS,
  type EmailTemplateDefinitionOf,
} from '@poolmaster/shared/domain';
import type { EmailConfig } from '@poolmaster/shared/dto';
import type { EmailService } from '../email';
import { easternDayOf } from './overnight-day';
import { slotSetKey } from '../contest-management/slot-set';
import type { ContestOffering } from '../contest-management/offerings';
import type { NoticeOfferingsReader, NoticeSetupsRead, OfferedNoticeSetup } from '../contest-management/notice-offerings-reader';
import { readCutoffLocks } from '../contests/cutoff-locks';
import { contestCutoff, cutoffTiming } from '../contests/entry-window';
import type { EventGamesReads } from '../events/event-games-reader';
import { COMMISSIONER_NOTICES_PAGE_SIZE } from './commissioner-notices-job';

/** Whether a league hears about a sport league's events (#2709): its favorites while it has any, else every one. */
export function hearsAbout(favorites: ReadonlyMap<string, ReadonlySet<string>>, leagueId: string, sportLeagueId: string): boolean {
  const favored = favorites.get(leagueId);
  return favored === undefined || favored.has(sportLeagueId);
}

/** The reads that find who is due a notice: every league's for the sweep, a league's own for its job. */
export interface CommissionerNoticesDueDeps {
  /** When each notice goes: how long before a start or a close, and the digest's window (#4441). */
  emailTemplateDefinitions: Pick<EmailTemplateDefinitionReader, 'definitionOf'>;
  /** The lock of the Game a draft squares contest closes at. */
  eventGames: Pick<EventGamesReads, 'gameLocks'>;
  /** A draft contest's first event. */
  sportEvents: Pick<SportEventRepository, 'findRowsByIds'>;
  /** The sweep reads every league's; a league's job reads its own league's only (#2850). */
  contests: Pick<ContestRepository, 'findBySportEvents' | 'findLeagueContestsOnSportEvents' | 'findLeagueCompletedOneEventContests' | 'findDraftsLockingBy' | 'findLeagueDraftsLockingBy'>;
  /** A draft contest's rules, for when its picks close. */
  configurations: Pick<ContestConfigurationRepository, 'findRulesByContests'>;
  /**
   * The default setups' offerings, which C1, C2 and the digest are about (#2020): built by the
   * steps Create contest's offerings are, for only the slot sets starting soon enough to be told
   * of, of the sport leagues a league's job hears about, or one notice's own set; their events'
   * games read only for the sets someone is still to be told of (#3955).
   */
  offerings: Pick<NoticeOfferingsReader, 'readStartingBy' | 'readSportLeaguesStartingBy' | 'readSlotSet'>;
  /** The sweep reads the active leagues a page at a time (#2825); a league's job reads its own. */
  leagues: Pick<LeagueRepository, 'findByIds' | 'findPage'>;
  /**
   * Each league's favorite sport leagues (#2709): a league with any hears about those only, one
   * with none about every sport league.
   */
  favorites: Pick<LeagueFavoriteSportLeagueRepository, 'findByLeagues'>;
  readConfig: () => Pick<EmailConfig, 'weeklyDigestHour'>;
  /** Who was told: the sweep reads every league told at once, a league's job asks after its own. */
  email: Pick<EmailService, 'toldAbout' | 'leaguesToldAbout'>;
}

/** One set of Season slots the default setups are offered on (#2020): what one C1, C2 or digest line is about. */
interface SlotSetFacts {
  /** The set's Season slots, as its emails are about them (#2418). */
  seasonSlotIds: EmailSlotSet;
  /** The set, as an in-memory map key: its slot ids, sorted then hashed. Never stored or parsed. */
  key: string;
  sportLeagueId: string;
  /** The event a contest on the set is made on. */
  sportEventId: string;
  /** What the slots are called together, as the offerings name them: "Super Bowl". */
  label: string;
  startsAt: Date;
}

/**
 * A slot set as first read (#3955): the default setups offered on it before their events' checks,
 * which is enough to say whether anyone is still to be told of it. Its games are read only once
 * that is so (`DueRun.checked`).
 */
export interface OfferedSlotSet extends SlotSetFacts {
  offered: Array<{ template: OfferedTemplate; setup: OfferedNoticeSetup }>;
}

/** A slot set whose setups have been checked against its event as Create contest would take them: what a notice names. */
export interface SlotSet extends SlotSetFacts {
  /** The default setups covering exactly these slots, each with its offering, in the order the contest types page shows them. */
  setups: SlotSetSetup[];
}

/** A default setup and its offering on a slot set. */
export interface SlotSetSetup {
  template: OfferedTemplate;
  offering: ContestOffering;
}

/** The contest types page's order, as the template list gives it: sort order, then name, then key. */
function byTemplateOrder(left: { template: OfferedTemplate }, right: { template: OfferedTemplate }): number {
  return left.template.sortOrder - right.template.sortOrder
    || left.template.name.localeCompare(right.template.name)
    || left.template.templateKey.localeCompare(right.template.templateKey);
}

/**
 * The slot sets the default setups are offered on, each once, in the offerings' order (soonest
 * first). A set with no dates yet is left out, and so is a set of week slots that does not hold
 * its competition's first week.
 */
function offeredSlotSetsOf(read: NoticeSetupsRead): OfferedSlotSet[] {
  const templates = new Map(read.templates.map((template) => [template.id, template]));
  const kinds = new Map(read.seasonSlots.map((row) => [row.slot.id, row.slot.slotKind]));
  const sets = new Map<string, OfferedSlotSet>();
  for (const setup of read.offered) {
    const template = templates.get(setup.templateId);
    if (template === undefined || setup.startsAt === null) continue;
    const weeksOnly = setup.seasonSlotIds.every((id) => kinds.get(id) === SlotKind.WEEK);
    if (weeksOnly && !setup.seasonSlotIds.some((id) => read.firstWeekSlotIds.has(id))) continue;
    const key = slotSetKey(setup.seasonSlotIds);
    const set = sets.get(key);
    if (set) {
      set.offered.push({ template, setup });
    } else {
      sets.set(key, {
        seasonSlotIds: emailSlotSet(setup.seasonSlotIds),
        key,
        sportLeagueId: setup.sportLeagueId,
        sportEventId: setup.sportEventId,
        label: setup.label,
        startsAt: setup.startsAt,
        offered: [{ template, setup }],
      });
    }
  }
  for (const set of sets.values()) set.offered.sort(byTemplateOrder);
  return [...sets.values()];
}

/** The set with the setups `checked` keeps of those offered on it, or null when it keeps none. */
function checkedSetOf({ offered, ...facts }: OfferedSlotSet, checked: readonly ContestOffering[]): SlotSet | null {
  const setups = offered.flatMap(({ template }) => {
    const offering = checked.find((each) => each.templateId === template.id && slotSetKey(each.seasonSlotIds) === facts.key);
    return offering === undefined ? [] : [{ template, offering }];
  });
  return setups.length === 0 ? null : { ...facts, setups };
}

/** By slot set, the leagues with one of `contests` covering exactly it. */
export function leagueIdsBySlotSet(contests: readonly ContestWithCoverage[]): Map<string, Set<string>> {
  const bySet = new Map<string, Set<string>>();
  for (const contest of contests) {
    const key = slotSetKey(contest.coveredSeasonSlotIds);
    bySet.set(key, (bySet.get(key) ?? new Set<string>()).add(contest.leagueId));
  }
  return bySet;
}

/** Which slot set email is due: C1 until the set is within C2's days of its start, then C2 once a setup can open. */
export type EventNoticeKey = 'EVENT_COMING_UP' | 'EVENT_READY_FOR_CONTESTS';

/**
 * The slot set email `set`'s start makes due now, or null: C1 while it is further out than C2's
 * days, C2 after. A C2 is sent only once a setup can open, which its checked offerings say.
 */
function noticeByStart(
  set: SlotSetFacts,
  now: Date,
  comingUp: EmailTemplateDefinitionOf<'EVENT_COMING_UP'>,
  ready: EmailTemplateDefinitionOf<'EVENT_READY_FOR_CONTESTS'>,
): EventNoticeKey | null {
  const startsIn = set.startsAt.getTime() - now.getTime();
  if (startsIn <= 0 || startsIn > comingUp.comingUpDays * DAY_MS) return null;
  return startsIn > ready.readyDays * DAY_MS ? comingUp.code : ready.code;
}

export function isOpen({ offering }: SlotSetSetup): boolean {
  return offering.opening === ContestOpening.OPEN;
}

/**
 * Monday's date in US Eastern time, as YYYY-MM-DD, once its digest hour has come; otherwise null.
 * The digest hour (EMAIL_CONFIG.weeklyDigestHour) is in that zone, so it follows daylight saving.
 */
function digestMondayOf(now: Date, digestHour: number): string | null {
  const day = easternDayOf(now, digestHour);
  // getUTCDay of the day's UTC midnight is its weekday: Monday is 1.
  return day !== null && new Date(`${day}T00:00:00.000Z`).getUTCDay() === 1 ? day : null;
}

/** Who a run is for: the sweep (`leagueId` null), or one league's job (#2850). */
export interface DueRun {
  now: Date;
  /** The one league the job is for, or null for the sweep. */
  leagueId: string | null;
  /** The slot sets the default setups are offered on, before their events' checks: read once a run and only when needed. */
  offeredSets: () => Promise<OfferedSlotSet[]>;
  /**
   * These sets with their setups checked against their events as Create contest would take them
   * (#3836 rule A): a setup it would refuse is left out, and a set with none left too. Each set is
   * checked once a run, in one read of the games of the sets not yet checked.
   */
  checked: (sets: readonly OfferedSlotSet[]) => Promise<SlotSet[]>;
  /** The favorite sport leagues of these leagues (#2709): the job's own league's read once a run. */
  favoritesOf: (leagueIds: readonly string[]) => Promise<ReadonlyMap<string, ReadonlySet<string>>>;
  /** The active leagues the run looks at, read once and only when needed: the sweep's page, or the job's own league. */
  leagues: () => Promise<League[]>;
  /** The leagues the run read, active or not, if it has read them. */
  leaguesRead: () => Promise<League[]> | undefined;
}

/** One sweep page's answer: the leagues on it due a notice, and the id the next page starts after, or null when it was the last. */
export interface NoticesPageDue {
  leagueIds: string[];
  nextAfterLeagueId: string | null;
}

/** C1 or C2 due on one slot set, to the leagues not told of it yet. */
export interface EventNoticeDue {
  set: SlotSet;
  templateKey: EventNoticeKey;
  untold: League[];
}

/** This Monday's digest, due to the leagues that chose it and haven't had it, with the slot sets coming up. */
export interface DigestsDue {
  monday: string;
  due: League[];
  favorites: ReadonlyMap<string, ReadonlySet<string>>;
  /** The slot sets starting within the digest's two weeks that a due league hears about, soonest first, before their events' checks. */
  upcoming: OfferedSlotSet[];
}

/** C4 due on one draft contest, in its active league. */
export interface ContestNotOpenDue {
  contest: ContestRow;
  closesAt: Date;
  league: League;
}

export class CommissionerNoticesDue {
  constructor(private readonly deps: CommissionerNoticesDueDeps) {}

  /**
   * A run at `now`, for one league's job, or for the sweep (`leagueId` null): the sweep's run looks
   * at one page of the active leagues, those after `afterLeagueId` in id order (#2825).
   */
  runFor(now: Date, leagueId: string | null, afterLeagueId: string | null = null): DueRun {
    // The farthest ahead any of C1, C2 and the digest looks: a slot set starting later is told of by none yet (#3955).
    const { comingUpDays } = this.deps.emailTemplateDefinitions.definitionOf('EVENT_COMING_UP');
    const { windowDays } = this.deps.emailTemplateDefinitions.definitionOf('EVENT_WEEKLY_DIGEST');
    const startsBy = new Date(now.getTime() + Math.max(comingUpDays, windowDays) * DAY_MS);
    // Only the default setups' offerings that can start within the notices' look-ahead (#3955):
    // the sweep's of every sport league, a league's job's of only the sport leagues it hears about.
    return this.run(now, leagueId, afterLeagueId, async (favoritesOf) => {
      const favored = leagueId === null ? undefined : (await favoritesOf([leagueId])).get(leagueId);
      return favored === undefined
        ? this.deps.offerings.readStartingBy({ now, startsBy })
        : this.deps.offerings.readSportLeaguesStartingBy({ now, startsBy, sportLeagueIds: [...favored] });
    });
  }

  /**
   * A run for one league's job about one slot set (#3955): it reads only that set's default
   * setups' offerings, so one C1 or C2 job never builds every set coming up.
   */
  runForSlotSet(now: Date, leagueId: string, seasonSlotIds: readonly string[]): DueRun {
    return this.run(now, leagueId, null, () => this.deps.offerings.readSlotSet({ now, seasonSlotIds }));
  }

  private run(
    now: Date,
    leagueId: string | null,
    afterLeagueId: string | null,
    readOfferings: (favoritesOf: DueRun['favoritesOf']) => Promise<NoticeSetupsRead>,
  ): DueRun {
    let read: Promise<NoticeSetupsRead> | undefined;
    let sets: Promise<OfferedSlotSet[]> | undefined;
    // Each set's checked setups, by its key, once a run.
    const checkedSets = new Map<string, Promise<SlotSet | null>>();
    // The leagues read, before only the active ones are kept: a page's length says whether another follows.
    let leaguesRead: Promise<League[]> | undefined;
    let ownFavorites: Promise<ReadonlyMap<string, ReadonlySet<string>>> | undefined;
    const readLeagues = () => (leaguesRead ??= leagueId === null
      ? this.deps.leagues.findPage(afterLeagueId, COMMISSIONER_NOTICES_PAGE_SIZE)
      : this.deps.leagues.findByIds([leagueId]));
    const favoritesOf = (leagueIds: readonly string[]) => (leagueId !== null && leagueIds.length === 1 && leagueIds[0] === leagueId
      ? (ownFavorites ??= this.deps.favorites.findByLeagues([leagueId]))
      : this.deps.favorites.findByLeagues(leagueIds));
    const readOnce = () => (read ??= readOfferings(favoritesOf));
    return {
      now,
      leagueId,
      offeredSets: () => (sets ??= readOnce().then(offeredSlotSetsOf)),
      checked: async (asked) => {
        const unchecked = asked.filter((set) => !checkedSets.has(set.key));
        if (unchecked.length > 0) {
          const offerings = (await readOnce()).checked(unchecked.flatMap((set) => set.offered.map(({ setup }) => setup)));
          for (const set of unchecked) checkedSets.set(set.key, offerings.then((checked) => checkedSetOf(set, checked)));
        }
        const found = await Promise.all(asked.map((set) => checkedSets.get(set.key) ?? Promise.resolve(null)));
        return found.flatMap((set) => (set === null ? [] : [set]));
      },
      favoritesOf,
      leagues: () => readLeagues().then((found) => found.filter(isActiveLeague)),
      leaguesRead: () => leaguesRead,
    };
  }

  /**
   * The sweep's page of active leagues after `afterLeagueId` (#2825): the leagues on it due C1, C2
   * or the digest at `now`, and the last league's id when the page was read and full, which the
   * next page starts after. A run with nothing due reads no page, so the chain stops there. C4 is
   * not here: its drafts are read by their close, never by league.
   */
  async pageDue(now: Date, afterLeagueId: string | null): Promise<NoticesPageDue> {
    const run = this.runFor(now, null, afterLeagueId);
    const eventNotices = await this.eventNotices(run);
    const digests = await this.digests(run);
    const leagueIds = new Set([
      ...eventNotices.flatMap(({ untold }) => untold.map((league) => league.id)),
      // A league hearing of no set coming up is queued no job for a digest. The sets are the offered
      // ones, not yet checked: a league whose only coming set is one Create contest refuses (a
      // knockout setup on an event playing none) is still queued a job, which checks it and sends nothing.
      ...(digests === null ? [] : digests.due
        .filter((league) => digests.upcoming.some((set) => hearsAbout(digests.favorites, league.id, set.sportLeagueId)))
        .map((league) => league.id)),
    ]);
    const page = await run.leaguesRead();
    const last = page === undefined || page.length < COMMISSIONER_NOTICES_PAGE_SIZE ? undefined : page.at(-1);
    return { leagueIds: [...leagueIds], nextAfterLeagueId: last?.id ?? null };
  }

  /** The contests on the events a run looks at: every league's for the sweep, the job's own league's for a job. */
  async contestsOn(run: DueRun, sportEventIds: readonly string[]): Promise<ContestWithCoverage[]> {
    if (sportEventIds.length === 0) return [];
    return run.leagueId === null
      ? this.deps.contests.findBySportEvents(sportEventIds)
      : this.deps.contests.findLeagueContestsOnSportEvents(run.leagueId, sportEventIds);
  }

  /**
   * C1 and C2, for every slot set starting within C1's days, each with the leagues not told of it
   * yet: every league for the sweep, the job's own for a job.
   */
  async eventNotices(run: DueRun): Promise<EventNoticeDue[]> {
    const { now, leagueId } = run;
    const comingUpEmail = this.deps.emailTemplateDefinitions.definitionOf('EVENT_COMING_UP');
    const readyEmail = this.deps.emailTemplateDefinitions.definitionOf('EVENT_READY_FOR_CONTESTS');
    // Who is still to be told is asked before any game is read (#3955): only the sets left are
    // checked against their events, which decides what each names and whether a C2 can go.
    const due = (await run.offeredSets()).flatMap((set) => {
      const templateKey = noticeByStart(set, now, comingUpEmail, readyEmail);
      return templateKey === null ? [] : [{ set, templateKey }];
    });
    if (due.length === 0) return [];
    // The leagues told of each due set, and the leagues with a contest on each set ready for
    // contests, are read once for the run, not once per set (#1255).
    const ready = due.filter(({ templateKey }) => templateKey === 'EVENT_READY_FOR_CONTESTS').map(({ set }) => set);
    const comingUp = due.filter(({ templateKey }) => templateKey === 'EVENT_COMING_UP').map(({ set }) => set);
    // The sweep reads every league told of each set; a job only whether its own league was (#2850).
    const leaguesTold = async (templateKey: EventNoticeKey, sets: readonly OfferedSlotSet[]): Promise<Map<string, ReadonlySet<string>>> => {
      if (sets.length === 0) return new Map();
      if (leagueId === null) {
        const told = await this.deps.email.leaguesToldAbout(templateKey, sets.map((set) => ({ kind: EmailSubjectKind.LEAGUE_SLOT_SET, seasonSlotIds: set.seasonSlotIds })));
        return new Map(sets.map((set, index) => [set.key, itemAt(told, index, 'leagues told')]));
      }
      const told = await this.deps.email.toldAbout(templateKey, sets.map((set) => ({ kind: EmailSubjectKind.LEAGUE_SLOT_SET, leagueId, seasonSlotIds: set.seasonSlotIds })));
      return new Map(sets.map((set, index) => [set.key, new Set(itemAt(told, index, 'told answer') ? [leagueId] : [])]));
    };
    const [toldComingUp, toldReady] = await Promise.all([leaguesTold('EVENT_COMING_UP', comingUp), leaguesTold('EVENT_READY_FOR_CONTESTS', ready)]);
    const leagues = (await run.leagues())
      .filter((league) => league.eventEmailDelivery === EventEmailDelivery.PER_EVENT);
    if (leagues.length === 0) return [];
    const favorites = await run.favoritesOf(leagues.map((league) => league.id));
    // Read at the first ready set a league is still to be told of, for every ready set.
    let leagueIdsWithContest: Promise<Map<string, Set<string>>> | undefined;
    const untoldOf: Array<{ set: OfferedSlotSet; templateKey: EventNoticeKey; untold: League[] }> = [];
    for (const { set, templateKey } of due) {
      const told = (templateKey === 'EVENT_COMING_UP' ? toldComingUp : toldReady).get(set.key) ?? new Set<string>();
      let untold = leagues.filter((league) => !told.has(league.id) && hearsAbout(favorites, league.id, set.sportLeagueId));
      if (templateKey === 'EVENT_READY_FOR_CONTESTS' && untold.length > 0) {
        leagueIdsWithContest ??= this.contestsOn(run, [...new Set(ready.map((readySet) => readySet.sportEventId))]).then(leagueIdsBySlotSet);
        const withContest = (await leagueIdsWithContest).get(set.key);
        untold = untold.filter((league) => !withContest?.has(league.id));
      }
      if (untold.length > 0) untoldOf.push({ set, templateKey, untold });
    }
    if (untoldOf.length === 0) return [];
    const checked = new Map((await run.checked(untoldOf.map(({ set }) => set))).map((set) => [set.key, set]));
    return untoldOf.flatMap(({ set: offered, templateKey, untold }) => {
      const set = checked.get(offered.key);
      // C2 goes once one of the set's setups can open.
      if (set === undefined || (templateKey === 'EVENT_READY_FOR_CONTESTS' && !set.setups.some(isOpen))) return [];
      return [{ set, templateKey, untold }];
    });
  }

  /**
   * This Monday's digest, once its digest hour has come, for each league that chose it and hasn't
   * had it: every league for the sweep, the job's own for a job. Null when none is due.
   */
  async digests(run: DueRun): Promise<DigestsDue | null> {
    const { now } = run;
    const monday = digestMondayOf(now, this.deps.readConfig().weeklyDigestHour);
    if (monday === null) return null;
    const told = await this.digestToldTo(run, monday);
    const due = (await run.leagues())
      .filter((league) => league.eventEmailDelivery === EventEmailDelivery.WEEKLY_DIGEST && !told.has(league.id));
    if (due.length === 0) return null;
    const favorites = await run.favoritesOf(due.map((league) => league.id));
    const windowEnd = now.getTime() + this.deps.emailTemplateDefinitions.definitionOf('EVENT_WEEKLY_DIGEST').windowDays * DAY_MS;
    const upcoming = (await run.offeredSets())
      .filter((set) => set.startsAt > now && set.startsAt.getTime() < windowEnd)
      .filter((set) => due.some((league) => hearsAbout(favorites, league.id, set.sportLeagueId)))
      .sort((left, right) => left.startsAt.getTime() - right.startsAt.getTime());
    return { monday, due, favorites, upcoming };
  }

  /** The leagues told this Monday's digest: every one for the sweep, the job's own league's only for a job (#2850). */
  private async digestToldTo(run: DueRun, monday: string): Promise<ReadonlySet<string>> {
    const { leagueId } = run;
    if (leagueId === null) {
      return onlyOne(await this.deps.email.leaguesToldAbout('EVENT_WEEKLY_DIGEST', [{ kind: EmailSubjectKind.LEAGUE_DAY, day: emailDay(monday) }]), 'leagues told');
    }
    const [told] = await this.deps.email.toldAbout('EVENT_WEEKLY_DIGEST', [{ kind: EmailSubjectKind.LEAGUE_DAY, leagueId, day: emailDay(monday) }]);
    return new Set(told ? [leagueId] : []);
  }

  /**
   * C4, for every draft contest whose picks close within its email's `hoursBeforeClose` and whose league is active and
   * not told yet: every league's for the sweep, the job's own for a job. The contests' rules,
   * games, told checks and leagues are each read once for the run, not once per contest (#1336).
   */
  async contestsNotOpen(run: DueRun): Promise<ContestNotOpenDue[]> {
    const { now } = run;
    const { hoursBeforeClose, quietHoursAfterCreated } = this.deps.emailTemplateDefinitions.definitionOf('CONTEST_NOT_OPEN');
    const warnWithinMs = hoursBeforeClose * HOUR_MS;
    // Only the drafts past their quiet hours covering a slot that locks within the warning's are read
    // (#1170, #2694, #3078), never every draft ever left unopened.
    const query = {
      locksAfter: now,
      locksBy: new Date(now.getTime() + warnWithinMs),
      createdBy: new Date(now.getTime() - quietHoursAfterCreated * HOUR_MS),
    };
    const drafts = run.leagueId === null
      ? await this.deps.contests.findDraftsLockingBy(query)
      : await this.deps.contests.findLeagueDraftsLockingBy(run.leagueId, query);
    if (drafts.length === 0) return [];
    const sportEvents = new Map((await this.deps.sportEvents.findRowsByIds(
      [...new Set(drafts.flatMap((contest) => startingSlotOf(contest)?.sportEventId ?? []))],
    )).map((sportEvent) => [sportEvent.id, sportEvent]));
    // The draft closes on its starting slot (#2694), on that slot's event; the close below is the
    // contest's own, so the event's start and status are not asked here.
    const starting = drafts.flatMap((contest) => {
      const first = sportEvents.get(startingSlotOf(contest)?.sportEventId ?? '');
      return first ? [{ contest, first }] : [];
    });
    if (starting.length === 0) return [];
    const rulesByContest = await this.deps.configurations.findRulesByContests(starting.map(({ contest }) => contest.id));
    const ruled = starting.flatMap(({ contest, first }) => {
      const rules = rulesByContest.get(contest.id);
      return rules ? [{ contest, first, cutoff: contestCutoff(rules, contest) }] : [];
    });
    const locks = await readCutoffLocks(this.deps.eventGames, ruled.map(({ cutoff }) => cutoff));
    const closing = ruled.flatMap(({ contest, first, cutoff }) => {
      const closesAt = cutoffTiming(cutoff, first, locks).startDate;
      // A draft whose slot is not scheduled yet has no close to warn of.
      if (closesAt === null) return [];
      const closesIn = closesAt.getTime() - now.getTime();
      return closesIn > 0 && closesIn <= warnWithinMs ? [{ contest, closesAt }] : [];
    });
    if (closing.length === 0) return [];
    const told = await this.deps.email.toldAbout('CONTEST_NOT_OPEN', closing.map(({ contest }) => ({ kind: EmailSubjectKind.CONTEST, contestId: contest.id })));
    const untold = closing.filter((_closing, index) => !told[index]);
    if (untold.length === 0) return [];
    const leagues = new Map((await this.deps.leagues.findByIds([...new Set(untold.map(({ contest }) => contest.leagueId))]))
      .filter(isActiveLeague)
      .map((league) => [league.id, league]));
    return untold.flatMap(({ contest, closesAt }) => {
      const league = leagues.get(contest.leagueId);
      return league ? [{ contest, closesAt, league }] : [];
    });
  }
}
