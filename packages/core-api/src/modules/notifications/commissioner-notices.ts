/**
 * The clock-driven emails that help a commissioner set up contests (#845): "Coming up soon" (C1)
 * about 10 days before an event starts, "Ready for contests" (C2) once it is released and starts
 * within 7 days, and "Your contest isn't open yet" (C4) when a contest is still a draft 48 hours
 * before its picks close.
 *
 * C1 and C2 are about a set of Season slots (#2020): the slots the default setups' offerings cover
 * (`ContestOfferingsReader`, the read Create contest offers from), so the Super Bowl is told of on
 * its own, apart from the rest of the playoffs. One email per league per slot set lists every
 * default setup covering exactly that set; C2 lists those that can open now. They go to every
 * active commissioner of every active league, for the slot sets of every sport league the league
 * favors, or every one while it favors none (#851, #2709); each league sends its own, so a commissioner of two leagues gets one from
 * each. C2 skips a league that already has a contest on that slot set. A set of week slots is told
 * of only when it holds its competition's first week (`firstWeekSlotIds`), not every week. C4 goes
 * to the contest's league's commissioners.
 *
 * A league whose commissioners chose the weekly digest (#851) gets neither C1 nor C2. Instead its
 * commissioners get one email on Monday, every league's at the same hour in US Eastern time
 * (EMAIL_CONFIG.weeklyDigestHour, 3am by default, so it is waiting in the morning), listing the
 * slot sets of the next two weeks the league would have heard about, by week, with whether the
 * league has a contest on each. A week with nothing coming up sends nothing.
 *
 * Its sweep (`DueNotificationsScheduler`) calls `queueDue` every five minutes. Each email
 * is queued once: its outbox idempotency key is the slot set and league (C1, C2), the contest (C4)
 * or the Monday and the league (the digest) and the person, and a league or contest already told is skipped before any work. So if a
 * send fails partway through a league's commissioners, the rest of that league is not told.
 */

import { createHash } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type {
  ContestConfigurationRepository,
  ContestEntryStandingRepository,
  ContestRepository,
  LeagueFavoriteSportLeagueRepository,
  LeagueRepository,
  SportEventRoundMatchRepository,
  SportEventRepository,
  SportLeagueRepository,
} from '@poolmaster/shared/db';
import {
  formatPersonName,
  type Contest,
  type ContestConfigTemplate,
  ContestOpening,
  ContestOpeningReason,
  ContestStatus,
  DigestEventState,
  formatParticipantCount,
  EventEmailDelivery,
  type EventPage,
  eventSportDefinition,
  firstWeekSlotIds,
  formatContestTypeName,
  type League,
  type SportEvent,
  type SportEventRoundMatch,
  SlotKind,
  SportEventStatus,
  sportVocabulary,
  type User,
  EmailSubjectKind,
  emailDay,
  emailSlotSet,
  type EmailSlotSet,
} from '@poolmaster/shared/domain';
import type { EventPageService } from '../event-pages/service';
import { easternDayOf } from './overnight-day';
import type { ContestOffering } from '../contest-management/offerings';
import type { ContestOfferingsRead, ContestOfferingsReader } from '../contest-management/offerings-reader';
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
import type { DueNotifications } from './due-notifications-scheduler';
import type { EmailConfig } from '@poolmaster/shared/dto';
import { closesOnAGame, contestClosesAtGiven } from './contest-summary';
import { activeCommissionersByLeague, type LeagueMemberDeps } from './league-members';
import { errorMessage } from '../../core/error-message';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** C1 goes this long before an event starts. */
const COMING_UP_MS = 10 * DAY_MS;
/** C2 goes once an event starts within this long, and C1 no longer does. */
const READY_MS = 7 * DAY_MS;
/** C4 goes this long before a draft contest's picks close. */
const NOT_OPEN_MS = 48 * HOUR_MS;
/** A contest created this recently is being set up right now; C4 leaves its commissioner alone. */
const JUST_CREATED_MS = 6 * HOUR_MS;
/** The digest lists the events starting within this long, the first 7 days as "This week". */
const DIGEST_WINDOW_MS = 14 * DAY_MS;
const DIGEST_WEEK_MS = 7 * DAY_MS;

/** The events a draft contest's C4 is about: not yet started, and not called off or on hold. */
const UPCOMING_STATUSES: readonly SportEventStatus[] = [SportEventStatus.DRAFT, SportEventStatus.SCHEDULED];

/** Whether a league hears about a sport league's events (#2709): its favorites while it has any, else every one. */
function hearsAbout(favorites: ReadonlyMap<string, ReadonlySet<string>>, leagueId: string, sportLeagueId: string): boolean {
  const favored = favorites.get(leagueId);
  return favored === undefined || favored.has(sportLeagueId);
}

export interface CommissionerNoticeDeps extends LeagueMemberDeps {
  /** A draft contest's first event's games, for a contest whose picks close at one of them. */
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvents'>;
  sportEvents: Pick<SportEventRepository, 'findAll' | 'findByIds' | 'countParticipants'>;
  contests: Pick<ContestRepository, 'findBySportEvent' | 'findBySportEvents' | 'findDraftsStartingBy'>;
  /** A draft contest's rules, for when its picks close. */
  configurations: Pick<ContestConfigurationRepository, 'findByContests'>;
  /** The leagues' offerings, which C1, C2 and the digest are about: the read Create contest offers from. */
  offerings: Pick<ContestOfferingsReader, 'read'>;
  leagues: Pick<LeagueRepository, 'findByIds' | 'findActive'>;
  /**
   * Each league's favorite sport leagues (#2709): a league with any hears about those only, one
   * with none about every sport league.
   */
  favorites: Pick<LeagueFavoriteSportLeagueRepository, 'findByLeagues'>;
  /** C1, C2 and the digest name each slot set's sport league. */
  sportLeagues: Pick<SportLeagueRepository, 'findByIds'>;
  readConfig: () => Pick<EmailConfig, 'weeklyDigestHour'>;
  /** The event page offering each slot set's event, which C1, C2 and the digest link to. */
  eventPages: Pick<EventPageService, 'pagesByEvent'>;
  /** Last year's contests' winners. */
  standings: Pick<ContestEntryStandingRepository, 'findWinnersByContests'>;
  email: Pick<EmailService, 'send' | 'toldAbout' | 'leaguesToldAbout'>;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}

/**
 * The default offerings covering one set of Season slots (#2020): what one C1, C2 or digest line is
 * about.
 */
interface SlotSet {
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
  /** The default setups covering exactly these slots, each with its offering, in the order the contest types page shows them. */
  setups: SlotSetSetup[];
}

/** A default setup and its offering on a slot set. */
interface SlotSetSetup {
  template: ContestConfigTemplate;
  offering: ContestOffering;
}

/** A slot set an email is about, with its event and its sport league's name. */
interface SlotSetAbout {
  set: SlotSet;
  sportEvent: SportEvent;
  sportLeagueName: string;
}

/** A slot set as a map key in memory: the same for any order of the same slots, never stored or parsed. */
function slotSetKey(seasonSlotIds: readonly string[]): string {
  return createHash('sha256').update([...seasonSlotIds].sort().join(',')).digest('hex');
}

/**
 * The slot sets the default setups' offerings cover, each once, in the offerings' order (soonest
 * first). A set with no dates yet is left out, and so is a set of week slots that does not hold
 * its competition's first week.
 */
function slotSetsOf(read: ContestOfferingsRead): SlotSet[] {
  const defaults = new Map(read.templates.filter((template) => template.isDefault).map((template) => [template.id, template]));
  const firstWeeks = firstWeekSlotIds(read.seasonSlots.map((row) => ({ ...row.slot, seasonCompetitionId: row.seasonCompetitionId })));
  const kinds = new Map(read.seasonSlots.map((row) => [row.slot.id, row.slot.slotKind]));
  const sets = new Map<string, SlotSet>();
  for (const offering of read.offerings) {
    const template = defaults.get(offering.templateId);
    if (template === undefined || offering.startsAt === null) continue;
    const weeksOnly = offering.seasonSlotIds.every((id) => kinds.get(id) === SlotKind.WEEK);
    if (weeksOnly && !offering.seasonSlotIds.some((id) => firstWeeks.has(id))) continue;
    const key = slotSetKey(offering.seasonSlotIds);
    const set = sets.get(key);
    if (set) {
      set.setups.push({ template, offering });
    } else {
      sets.set(key, {
        seasonSlotIds: emailSlotSet(offering.seasonSlotIds),
        key,
        sportLeagueId: offering.sportLeagueId,
        sportEventId: offering.sportEventId,
        label: offering.label,
        startsAt: offering.startsAt,
        setups: [{ template, offering }],
      });
    }
  }
  // The contest types page's order, as the template list gives it: sort order, then name, then key.
  for (const set of sets.values()) {
    set.setups.sort((left, right) => left.template.sortOrder - right.template.sortOrder
      || left.template.name.localeCompare(right.template.name)
      || left.template.templateKey.localeCompare(right.template.templateKey));
  }
  return [...sets.values()];
}

/** By slot set, the leagues with one of `contests` covering exactly it. */
function leagueIdsBySlotSet(contests: readonly Contest[]): Map<string, Set<string>> {
  const bySet = new Map<string, Set<string>>();
  for (const contest of contests) {
    const key = slotSetKey(contest.coveredSeasonSlotIds);
    bySet.set(key, (bySet.get(key) ?? new Set<string>()).add(contest.leagueId));
  }
  return bySet;
}

/** Which slot set email is due: C1 while the set is more than 7 days out, then C2 once a setup can open. */
type EventNoticeKey = 'EVENT_COMING_UP' | 'EVENT_READY_FOR_CONTESTS';

/** The slot set email due for `set` now, or null. */
function dueSlotSetNotice(set: SlotSet, now: Date): EventNoticeKey | null {
  const startsIn = set.startsAt.getTime() - now.getTime();
  if (startsIn <= 0 || startsIn > COMING_UP_MS) return null;
  if (startsIn > READY_MS) return 'EVENT_COMING_UP';
  return set.setups.some(isOpen) ? 'EVENT_READY_FOR_CONTESTS' : null;
}

function isOpen({ offering }: SlotSetSetup): boolean {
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

/** Each league's commissioners, read for many leagues at once and remembered for the run (#1255). */
class LeagueCommissioners {
  private readonly known = new Map<string, Promise<User[]>>();

  constructor(private readonly deps: LeagueMemberDeps) {}

  /** Reads the commissioners of every league named that is not read yet, in one read of each kind. */
  async load(leagueIds: readonly string[]): Promise<void> {
    const missing = [...new Set(leagueIds)].filter((leagueId) => !this.known.has(leagueId));
    if (missing.length === 0) return;
    const read = activeCommissionersByLeague(this.deps, missing);
    for (const leagueId of missing) this.known.set(leagueId, read.then((byLeague) => byLeague.get(leagueId) ?? []));
    await read;
  }

  async of(leagueId: string): Promise<User[]> {
    await this.load([leagueId]);
    return await this.known.get(leagueId) ?? [];
  }
}

export class CommissionerNotices implements DueNotifications {
  constructor(private readonly deps: CommissionerNoticeDeps) {}

  async queueDue(now: Date): Promise<void> {
    const commissioners = new LeagueCommissioners(this.deps);
    // Read once a run, and only when needed.
    let pages: Promise<Map<string, EventPage>> | undefined;
    const eventPages = (): Promise<Map<string, EventPage>> => (pages ??= this.deps.eventPages.pagesByEvent());
    let sets: Promise<SlotSet[]> | undefined;
    const slotSets = (): Promise<SlotSet[]> => (sets ??= this.deps.offerings.read({ now }).then(slotSetsOf));
    await this.queueEventNotices(now, commissioners, slotSets, eventPages);
    await this.queueWeeklyDigests(now, commissioners, slotSets, eventPages);
    await this.queueContestsNotOpen(now, commissioners);
  }

  /** C1 and C2, for every slot set starting within 10 days. */
  private async queueEventNotices(
    now: Date,
    commissioners: LeagueCommissioners,
    slotSets: () => Promise<SlotSet[]>,
    eventPages: () => Promise<Map<string, EventPage>>,
  ): Promise<void> {
    const due = (await slotSets()).flatMap((set) => {
      const templateKey = dueSlotSetNotice(set, now);
      return templateKey === null ? [] : [{ set, templateKey }];
    });
    if (due.length === 0) return;
    // The leagues told of each due set, and the leagues with a contest on each set ready for
    // contests, are read once for the run, not once per set (#1255).
    const ready = due.filter(({ templateKey }) => templateKey === 'EVENT_READY_FOR_CONTESTS').map(({ set }) => set);
    const comingUp = due.filter(({ templateKey }) => templateKey === 'EVENT_COMING_UP').map(({ set }) => set);
    const leaguesTold = async (templateKey: EventNoticeKey, sets: readonly SlotSet[]) => {
      const told = await this.deps.email.leaguesToldAbout(templateKey, sets.map((set) => ({ kind: EmailSubjectKind.LEAGUE_SLOT_SET, seasonSlotIds: set.seasonSlotIds })));
      return new Map(sets.map((set, index) => [set.key, told[index]]));
    };
    const [toldComingUp, toldReady] = await Promise.all([leaguesTold('EVENT_COMING_UP', comingUp), leaguesTold('EVENT_READY_FOR_CONTESTS', ready)]);
    const leagues = (await this.deps.leagues.findActive())
      .filter((league) => league.eventEmailDelivery === EventEmailDelivery.PER_EVENT);
    if (leagues.length === 0) return;
    const favorites = await this.deps.favorites.findByLeagues(leagues.map((league) => league.id));
    // Read at the first ready set a league is still to be told of, for every ready set.
    let leagueIdsWithContest: Promise<Map<string, Set<string>>> | undefined;
    const sends: Array<{ set: SlotSet; templateKey: EventNoticeKey; untold: League[] }> = [];
    for (const { set, templateKey } of due) {
      try {
        const told = (templateKey === 'EVENT_COMING_UP' ? toldComingUp : toldReady).get(set.key) ?? new Set<string>();
        let untold = leagues.filter((league) => !told.has(league.id) && hearsAbout(favorites, league.id, set.sportLeagueId));
        if (templateKey === 'EVENT_READY_FOR_CONTESTS' && untold.length > 0) {
          leagueIdsWithContest ??= this.deps.contests.findBySportEvents([...new Set(ready.map((readySet) => readySet.sportEventId))]).then(leagueIdsBySlotSet);
          const withContest = (await leagueIdsWithContest).get(set.key);
          untold = untold.filter((league) => !withContest?.has(league.id));
        }
        if (untold.length > 0) sends.push({ set, templateKey, untold });
      } catch (error) {
        this.failedEventNotices(set, templateKey, error);
      }
    }
    if (sends.length === 0) return;
    // The commissioners of every league still to be told of any set, and the sets' events and
    // sport leagues, are read once for the run, and not at all once every league has been told (#1255).
    await commissioners.load(sends.flatMap(({ untold }) => untold.map((league) => league.id)));
    const { sportEvents, sportLeagueNames } = await this.eventsOf(sends.map(({ set }) => set));
    for (const { set, templateKey, untold } of sends) {
      try {
        const sportEvent = sportEvents.get(set.sportEventId);
        if (sportEvent === undefined) continue;
        const about = { set, sportEvent, sportLeagueName: sportLeagueNames.get(set.sportLeagueId) ?? '' };
        if (templateKey === 'EVENT_COMING_UP') {
          await this.sendComingUp(about, untold, commissioners, await eventPages());
        } else {
          await this.sendReadyForContests(about, untold, commissioners, await eventPages());
        }
      } catch (error) {
        this.failedEventNotices(set, templateKey, error);
      }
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

  /** The digest, for each league that chose it and hasn't had this week's, once Monday's digest hour has come. */
  private async queueWeeklyDigests(
    now: Date,
    commissioners: LeagueCommissioners,
    slotSets: () => Promise<SlotSet[]>,
    eventPages: () => Promise<Map<string, EventPage>>,
  ): Promise<void> {
    const monday = digestMondayOf(now, this.deps.readConfig().weeklyDigestHour);
    if (monday === null) return;
    const [told] = await this.deps.email.leaguesToldAbout('EVENT_WEEKLY_DIGEST', [{ kind: EmailSubjectKind.LEAGUE_DAY, day: emailDay(monday) }]);
    const due = (await this.deps.leagues.findActive())
      .filter((league) => league.eventEmailDelivery === EventEmailDelivery.WEEKLY_DIGEST && !told.has(league.id));
    if (due.length === 0) return;
    const favorites = await this.deps.favorites.findByLeagues(due.map((league) => league.id));

    const windowEnd = now.getTime() + DIGEST_WINDOW_MS;
    const upcoming = (await slotSets())
      .filter((set) => set.startsAt > now && set.startsAt.getTime() < windowEnd)
      .sort((left, right) => left.startsAt.getTime() - right.startsAt.getTime());
    // Every upcoming set's contests in one read, not one per set (#1255).
    const contestLeagues = leagueIdsBySlotSet(upcoming.length === 0 ? [] : await this.deps.contests.findBySportEvents([...new Set(upcoming.map((set) => set.sportEventId))]));
    const { sportEvents, sportLeagueNames } = await this.eventsOf(upcoming);

    const pages = await eventPages();
    const nextWeekFrom = now.getTime() + DIGEST_WEEK_MS;
    await commissioners.load(due.map((league) => league.id));
    for (const league of due) {
      try {
        const listed = upcoming
          .filter((set) => hearsAbout(favorites, league.id, set.sportLeagueId))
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
        if (listed.length === 0) continue;
        const thisWeek = listed.filter((listedEvent) => listedEvent.startsAt.getTime() < nextWeekFrom);
        const nextWeek = listed.filter((listedEvent) => listedEvent.startsAt.getTime() >= nextWeekFrom);
        const contestsUrl = buildLeagueAdminContestsUrl(this.deps.appBaseUrl, league.leagueCode);
        for (const user of await commissioners.of(league.id)) {
          await this.deps.email.send('EVENT_WEEKLY_DIGEST', {
            to: emailRecipientOf(user),
            about: { kind: EmailSubjectKind.LEAGUE_DAY, leagueId: league.id, day: emailDay(monday) },
            league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
            data: { userName: formatPersonName(user), leagueName: league.name, thisWeek, nextWeek, contestsUrl },
          });
        }
      } catch (error) {
        this.deps.logger?.error({
          action: 'email.weeklyDigest.failed',
          data: { leagueId: league.id, error: errorMessage(error) },
        }, 'Failed to queue the weekly event digest');
      }
    }
  }

  /** C1: the slot set, the default setups covering it, and each league's contests on last year's edition with their winners. */
  private async sendComingUp(
    { set, sportEvent, sportLeagueName }: SlotSetAbout,
    leagues: League[],
    commissioners: LeagueCommissioners,
    pages: Map<string, EventPage>,
  ): Promise<void> {
    const lastYear = await this.lastYearWinners(sportEvent, new Set(leagues.map((league) => league.id)));
    const event = this.slotSetHeader(set, sportEvent, sportLeagueName);
    const eventPageUrl = this.eventPageUrl(pages, sportEvent);
    // Released once one of its setups waits for nothing but its field, or can open now.
    const released = set.setups.some(({ offering }) => offering.openingReason !== ContestOpeningReason.EVENT_NOT_RELEASED);
    for (const league of leagues) {
      const contestsUrl = buildLeagueAdminContestsUrl(this.deps.appBaseUrl, league.leagueCode);
      // The set may not be released yet, so a tile explains the way to play rather than starting
      // one: on the event's page when it has one, else on the league's contest types page.
      const howItWorksUrl = eventPageUrl ?? buildLeagueContestTypesUrl(this.deps.appBaseUrl, league.leagueCode);
      const setups = set.setups.map(({ template }) => this.setupTile(template, howItWorksUrl));
      for (const user of await commissioners.of(league.id)) {
        await this.deps.email.send('EVENT_COMING_UP', {
          to: emailRecipientOf(user),
          about: { kind: EmailSubjectKind.LEAGUE_SLOT_SET, leagueId: league.id, seasonSlotIds: set.seasonSlotIds },
          league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
          data: {
            userName: formatPersonName(user),
            leagueName: league.name,
            event,
            released,
            setups,
            lastYear: lastYear.get(league.id) ?? [],
            contestsUrl,
          },
        });
      }
    }
  }

  /** The top of an email about a slot set: its sport's picture, sport league, the slots' name and start. */
  private slotSetHeader(set: SlotSet, sportEvent: SportEvent, sportLeagueName: string): EmailEventHeader {
    return buildEmailEventHeader(this.deps.appBaseUrl, { name: set.label, weekName: null, startDate: set.startsAt, sportUrlSegment: sportEvent.sportUrlSegment }, sportLeagueName);
  }

  private eventPageUrl(pages: Map<string, EventPage>, sportEvent: SportEvent): string | null {
    const page = pages.get(sportEvent.id);
    return page ? buildEventPageUrl(this.deps.appBaseUrl, page) : null;
  }

  private setupTile(template: ContestConfigTemplate, url: string): ContestSetupTile {
    return {
      formatName: formatContestTypeName(template.contestType),
      name: template.name,
      description: template.description,
      imageUrl: buildEmailFormatImageUrl(this.deps.appBaseUrl, template.contestType),
      url,
    };
  }

  /** Each of `leagueIds`' settled one-event contests on the event's previous edition, with their winners. */
  private async lastYearWinners(sportEvent: SportEvent, leagueIds: Set<string>): Promise<Map<string, PreviousContestWinners[]>> {
    // The latest event before this one on one of its slot definitions (#2010): last Season's, or
    // the last World Cup's. An event with no Season slot has none.
    const slotDefinitionIds = sportEvent.slotDefinitions.map((definition) => definition.id);
    const byLeague = new Map<string, PreviousContestWinners[]>();
    if (slotDefinitionIds.length === 0) return byLeague;
    const previous = (await this.deps.sportEvents.findAll({ sportLeagueId: sportEvent.sportLeagueId, slotDefinitionIds, startsBefore: sportEvent.startDate }))
      .reduce<SportEvent | undefined>((latest, edition) => (latest === undefined || edition.startDate > latest.startDate ? edition : latest), undefined);
    if (!previous) return byLeague;
    const contests = (await this.deps.contests.findBySportEvent(previous.id, { statuses: [ContestStatus.COMPLETED] }))
      // A season contest that included the edition didn't make anyone its winner.
      .filter((contest) => leagueIds.has(contest.leagueId) && contest.sportEventIds.length === 1);
    if (contests.length === 0) return byLeague;
    // Every contest's winners in one read, not one per contest (#1336).
    const winnersByContest = new Map<string, string[]>();
    for (const { contestId, entryName } of await this.deps.standings.findWinnersByContests(contests.map((contest) => contest.id))) {
      winnersByContest.set(contestId, [...(winnersByContest.get(contestId) ?? []), entryName]);
    }
    for (const contest of contests) {
      const winners = winnersByContest.get(contest.id);
      if (winners === undefined) continue;
      byLeague.set(contest.leagueId, [...(byLeague.get(contest.leagueId) ?? []), { contestName: contest.name, winners }]);
    }
    return byLeague;
  }

  /** C2: the slot set, its event's field, the default setups that can open on it and last year's winners. */
  private async sendReadyForContests(
    { set, sportEvent, sportLeagueName }: SlotSetAbout,
    leagues: League[],
    commissioners: LeagueCommissioners,
    pages: Map<string, EventPage>,
  ): Promise<void> {
    const [fieldSizes, lastYear] = await Promise.all([
      this.deps.sportEvents.countParticipants([sportEvent.id]),
      this.lastYearWinners(sportEvent, new Set(leagues.map((league) => league.id))),
    ]);
    const event = this.slotSetHeader(set, sportEvent, sportLeagueName);
    const eventPageUrl = this.eventPageUrl(pages, sportEvent);
    const fieldSize = fieldSizes.get(sportEvent.id) ?? 0;
    const sportDefinition = eventSportDefinition(sportEvent);
    const open = set.setups.filter(isOpen);
    for (const league of leagues) {
      // Each tile opens Create contest on its setup, at the slot its offering starts at.
      const setups = open.map(({ template, offering }) => this.setupTile(
        template,
        buildCreateContestUrl(this.deps.appBaseUrl, league.leagueCode, { templateId: template.id, sportEventId: offering.sportEventId, startingSlotId: offering.startingSlotId }),
      ));
      const contestTypesUrl = buildLeagueContestTypesUrl(this.deps.appBaseUrl, league.leagueCode);
      for (const user of await commissioners.of(league.id)) {
        await this.deps.email.send('EVENT_READY_FOR_CONTESTS', {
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
            lastYear: lastYear.get(league.id) ?? [],
            eventPageUrl,
            contestTypesUrl,
          },
        });
      }
    }
  }

  /**
   * C4, for every draft contest whose picks close within 48 hours. The contests' rules, games,
   * told checks, leagues and commissioners are each read once for the run, not once per contest
   * (#1336).
   */
  private async queueContestsNotOpen(now: Date, commissioners: LeagueCommissioners): Promise<void> {
    // Only the drafts past their first hour whose first event starts within 48 hours are read
    // (#1170), never every draft ever left unopened.
    const drafts = await this.deps.contests.findDraftsStartingBy({
      firstStartsBy: new Date(now.getTime() + NOT_OPEN_MS),
      createdBy: new Date(now.getTime() - JUST_CREATED_MS),
      firstStatuses: UPCOMING_STATUSES,
    });
    if (drafts.length === 0) return;
    const sportEvents = new Map((await this.deps.sportEvents.findByIds(
      [...new Set(drafts.flatMap((contest) => contest.sportEventIds.slice(0, 1)))],
    )).map((sportEvent) => [sportEvent.id, sportEvent]));
    // Picks never close before the first event starts, so a contest whose first event starts later
    // than 48 hours from now has nothing due yet.
    const starting = drafts.flatMap((contest) => {
      const first = sportEvents.get(contest.sportEventIds[0] ?? '');
      return first && UPCOMING_STATUSES.includes(first.status) && first.startDate.getTime() - now.getTime() <= NOT_OPEN_MS
        ? [{ contest, first }]
        : [];
    });
    if (starting.length === 0) return;
    const rulesByContest = new Map((await this.deps.configurations.findByContests(starting.map(({ contest }) => contest.id)))
      .map((configuration) => [configuration.contestId, configuration.rules]));
    const ruled = starting.flatMap(({ contest, first }) => {
      const rules = rulesByContest.get(contest.id);
      return rules ? [{ contest, first, rules }] : [];
    });
    const onAGame = [...new Set(ruled.filter(({ contest, rules }) => closesOnAGame(contest, rules)).map(({ first }) => first.id))];
    const gamesByEvent = new Map<string, SportEventRoundMatch[]>();
    for (const game of onAGame.length === 0 ? [] : await this.deps.matches.findBySportEvents(onAGame)) {
      gamesByEvent.set(game.sportEventId, [...(gamesByEvent.get(game.sportEventId) ?? []), game]);
    }
    const closing = ruled.flatMap(({ contest, first, rules }) => {
      const closesAt = contestClosesAtGiven(contest, rules, first, gamesByEvent.get(first.id) ?? [], now);
      // A draft whose slot is not scheduled yet has no close to warn of.
      if (closesAt === null) return [];
      const closesIn = closesAt.getTime() - now.getTime();
      return closesIn > 0 && closesIn <= NOT_OPEN_MS ? [{ contest, closesAt }] : [];
    });
    if (closing.length === 0) return;
    const told = await this.deps.email.toldAbout('CONTEST_NOT_OPEN', closing.map(({ contest }) => ({ kind: EmailSubjectKind.CONTEST, contestId: contest.id })));
    const untold = closing.filter((_closing, index) => !told[index]);
    if (untold.length === 0) return;
    const leagues = new Map((await this.deps.leagues.findByIds([...new Set(untold.map(({ contest }) => contest.leagueId))]))
      .filter((league) => league.isActive)
      .map((league) => [league.id, league]));
    const sends = untold.flatMap(({ contest, closesAt }) => {
      const league = leagues.get(contest.leagueId);
      return league ? [{ contest, closesAt, league }] : [];
    });
    if (sends.length === 0) return;
    await commissioners.load(sends.map(({ league }) => league.id));
    for (const send of sends) {
      try {
        await this.sendContestNotOpen(send, commissioners);
      } catch (error) {
        this.deps.logger?.error({
          action: 'email.contestNotOpen.failed',
          data: { contestId: send.contest.id, leagueId: send.contest.leagueId, error: errorMessage(error) },
        }, 'Failed to queue the contest not open email');
      }
    }
  }

  private async sendContestNotOpen(
    { contest, closesAt, league }: { contest: Contest; closesAt: Date; league: League },
    commissioners: LeagueCommissioners,
  ): Promise<void> {
    const contestAdminUrl = buildContestAdminUrl(this.deps.appBaseUrl, league.leagueCode, contest.id);
    for (const user of await commissioners.of(league.id)) {
      await this.deps.email.send('CONTEST_NOT_OPEN', {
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
      });
    }
  }
}
