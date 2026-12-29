/**
 * The commissioner notices' read of the default setups' offerings (#2020, #3955). C1, C2 and the
 * weekly digest are about the slot sets the default setups' offerings cover; each offering here is
 * built and checked by the steps Create contest's `ContestOfferingsReader` uses (`eventLevelOfferingsOf`,
 * `offeredOf`, `checkedAgainstEvents`), so a notice never names a setup Create contest would
 * refuse (#3836 rule A). What differs is only what is loaded, and when. A read answers the default
 * setups starting within the next two weeks, or on one slot set, built on their starting slots'
 * events alone; the checks Create contest makes of an event's games come after, asked only of the
 * sets someone is still to be told of (`NoticeSetupsRead.checked`). No teams and no events' next
 * slots: no notice shows them.
 */
import { SlotKind, type OfferedTemplate, type SportEventRoundMatchStructure } from '@poolmaster/shared/domain';
import type { ContestConfigTemplateRepository, SeasonSlotTeam, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import type { CurrentSeasonSlot, SeasonSlotEventsReads } from '../events/season-slot-events-reader';
import type { EventGamesReads } from '../events/event-games-reader';
import { eventLevelOfferingsOf, offeringEventChecks, withTeams, type ContestOffering } from './offerings';
import { checkedAgainstEvents, offeredOf, type OfferingStepDeps } from './offerings-reader';
import type { ContestCreateSportEventReader } from './service';
import { slotSetKey } from './slot-set';

export interface NoticeOfferingsReaderDeps extends OfferingStepDeps {
  templates: Pick<ContestConfigTemplateRepository, 'findActiveDefaultsListing'>;
  seasons: Pick<SeasonSlotEventsReads, 'findDefaultListedSlotsStartingBetween' | 'findDefaultListedSlotsOfSportLeaguesStartingBetween' | 'findCurrentSeasonSlots'>;
  /** Which slot definitions slots play, and a competition's first week an active setup lists (#3955). */
  slots: Pick<SportLeagueSeasonRepository, 'findFirstSetUpWeekSlotIds' | 'findDefinitionIdsOfSlots'>;
  sportEvents: Pick<ContestCreateSportEventReader, 'findByIds' | 'findBracketProblems' | 'findKnockoutProblems' | 'countEventGames'>;
  /** The checked events' matches as their shape, read once for the bracket and knockout checks: no Game and no slot team. */
  eventGames: Pick<EventGamesReads, 'eventShapes'>;
}

/** A default setup's offering as the commissioner notices tell of it: checked against its event as Create contest would take it, with no teams, which no notice shows. */
export type NoticeOffering = Omit<ContestOffering, 'teams'>;

/**
 * A default setup's offering before Create contest's checks of its event's games: the set it
 * covers and when it starts, which is all that decides whether anyone is still to be told of it.
 * Whether Create contest takes it, and whether it can open now, are its checked offering's
 * (`NoticeSetupsRead.checked`).
 */
export type OfferedNoticeSetup = Readonly<Pick<ContestOffering, 'templateId' | 'contestType' | 'sportLeagueId' | 'sportEventId' | 'seasonSlotIds' | 'label' | 'startsAt'>>;

/** What one notices read answers: the default setups offered, what they were built from, and the checks still to make. */
export interface NoticeSetupsRead {
  /** The default setups' offerings, before their events' checks. */
  offered: OfferedNoticeSetup[];
  /** The default templates they were built from. */
  templates: OfferedTemplate[];
  /** Those templates' current Season slots. */
  seasonSlots: CurrentSeasonSlot[];
  /**
   * Each competition's first week that an active setup lists, default or not, for the
   * competitions an offering of only week slots is in: a set of weeks is told of only when it
   * holds one (#2020).
   */
  firstWeekSlotIds: ReadonlySet<string>;
  /**
   * These setups' offerings as Create contest would take each on its event (`checkedAgainstEvents`,
   * #3836): one it would refuse is left out, and each says whether it can open now. One read of the
   * matches of only the events a bracket or knockout check is made of, and a database count of the
   * games of those a week-by-week check is made of. Use for: the sets someone is still to be told
   * of, and nothing else, since it reads games.
   */
  checked(setups: readonly OfferedNoticeSetup[]): Promise<NoticeOffering[]>;
}

/** No teams: the offerings are built without them. */
const NO_TEAMS: ReadonlyMap<string, readonly SeasonSlotTeam[]> = new Map();
/** No events' matches: what the checks are given when no offering needs one. */
const NO_SHAPES: readonly SportEventRoundMatchStructure[] = [];

function withoutTeams({ teams: _teams, ...offering }: ContestOffering): NoticeOffering {
  return offering;
}

export class NoticeOfferingsReader {
  constructor(private readonly deps: NoticeOfferingsReaderDeps) {}

  /**
   * Every sport league's default setups offered with a start after `now` and by `startsBy`, the
   * farthest ahead a notice looks: built only for the default templates listing a current Season
   * slot that starts in that window (an offering starts at the earliest slot it covers), asked of
   * the database as exactly those slots, then the templates listing them. No game is read.
   *
   * Use for: the commissioner notices sweep, and the job of a league that favors no sport league
   * and so hears about every one. Don't use for: a league that favors some
   * (`readSportLeaguesStartingBy`), one notice's own job (`readSlotSet`), or what Create contest
   * offers (`ContestOfferingsReader.readEventLevel` for its event list, `ofEvent` for one event's
   * Set up), which lists every setup, default or not, whenever it starts.
   */
  async readStartingBy({ now, startsBy }: { now: Date; startsBy: Date }): Promise<NoticeSetupsRead> {
    return this.readStarting(await this.deps.seasons.findDefaultListedSlotsStartingBetween(now, startsBy), now, startsBy);
  }

  /**
   * `readStartingBy`, of these sport leagues only, asked of the database as their slots alone.
   *
   * Use for: the notices job of a league that favors these sport leagues and hears about no other
   * (#2709). Don't use for: the sweep or a league that favors none (`readStartingBy`).
   */
  async readSportLeaguesStartingBy({ now, startsBy, sportLeagueIds }: { now: Date; startsBy: Date; sportLeagueIds: readonly string[] }): Promise<NoticeSetupsRead> {
    return this.readStarting(await this.deps.seasons.findDefaultListedSlotsOfSportLeaguesStartingBetween(sportLeagueIds, now, startsBy), now, startsBy);
  }

  /**
   * The default setups offered on exactly this set of Season slots: built only for the default
   * templates listing one of its slots, on its own events. Whether the set is due a notice now is
   * the notices' question.
   *
   * Use for: the job sending one C1 or C2 on one slot set. Don't use for: finding which sets are
   * due (`readStartingBy`), or what Create contest offers (`ContestOfferingsReader.readEventLevel`,
   * `ofEvent`).
   */
  async readSlotSet({ now, seasonSlotIds }: { now: Date; seasonSlotIds: readonly string[] }): Promise<NoticeSetupsRead> {
    const templates = await offeredOf(this.deps, await this.deps.templates.findActiveDefaultsListing(await this.deps.slots.findDefinitionIdsOfSlots(seasonSlotIds)));
    const seasonSlots = await this.seasonSlotsOf(templates);
    const inSet = new Set(seasonSlotIds);
    const key = slotSetKey(seasonSlotIds);
    return this.setupsStartingAt(templates, seasonSlots, seasonSlots.filter(({ slot }) => inSet.has(slot.id)), now, (offering) => slotSetKey(offering.seasonSlotIds) === key);
  }

  /** The default setups listing `starts`, offered with a start in (`now`, `startsBy`]. */
  private async readStarting(starts: CurrentSeasonSlot[], now: Date, startsBy: Date): Promise<NoticeSetupsRead> {
    const templates = await offeredOf(this.deps, await this.deps.templates.findActiveDefaultsListing([...new Set(starts.map(({ slot }) => slot.slotDefinitionId))]));
    const seasonSlots = await this.seasonSlotsOf(templates);
    return this.setupsStartingAt(templates, seasonSlots, starts, now, ({ startsAt }) => startsAt !== null && startsAt > now && startsAt <= startsBy);
  }

  /** The current Season slots the templates list. */
  private async seasonSlotsOf(templates: readonly OfferedTemplate[]): Promise<CurrentSeasonSlot[]> {
    return this.deps.seasons.findCurrentSeasonSlots([...new Set(templates.flatMap((template) => template.slots.map((slot) => slot.id)))]);
  }

  /**
   * The templates' offerings starting at one of `starts` that `kept` keeps, built as Create
   * contest's are: a template listing none of `starts`' definitions is not built, and only
   * `starts`' events are read (an offering's event is its starting slot's). Their events' games are
   * read only when `checked` is asked.
   */
  private async setupsStartingAt(
    templates: readonly OfferedTemplate[],
    seasonSlots: readonly CurrentSeasonSlot[],
    starts: readonly CurrentSeasonSlot[],
    now: Date,
    kept: (offering: ContestOffering) => boolean,
  ): Promise<NoticeSetupsRead> {
    const startDefinitions = new Set(starts.map(({ slot }) => slot.slotDefinitionId));
    // A slot definition is its own sport league's, so its Season slots are that league's too.
    const built = templates.filter((template) => template.slots.some((slot) => startDefinitions.has(slot.id)));
    const listed = new Set(built.flatMap((template) => template.slots.map((slot) => slot.id)));
    const builtSlots = seasonSlots.filter(({ slot }) => listed.has(slot.slotDefinitionId));
    const sportEventIds = [...new Set(starts.flatMap((row) => (row.sportEventId === null ? [] : [row.sportEventId])))];
    const events = sportEventIds.length === 0 ? [] : await this.deps.sportEvents.findByIds(sportEventIds);
    const unchecked = withTeams(eventLevelOfferingsOf(built, builtSlots, new Map(events.map((event) => [event.id, event])), now), NO_TEAMS).filter(kept);
    // Each setup offered stands for its offering, which `checked` takes on its event.
    const offeringOf = new Map<OfferedNoticeSetup, ContestOffering>(unchecked.map((offering) => [offeredSetupOf(offering), offering]));
    return {
      offered: [...offeringOf.keys()],
      templates: built,
      seasonSlots: builtSlots,
      firstWeekSlotIds: await this.firstWeeksOf(unchecked, builtSlots),
      checked: (setups) => this.checked(built, setups.flatMap((setup) => {
        const offering = offeringOf.get(setup);
        return offering === undefined ? [] : [offering];
      })),
    };
  }

  /** The offerings as Create contest would take them, from one read of the matches of the events a bracket or knockout check is made of. */
  private async checked(templates: readonly OfferedTemplate[], offerings: ContestOffering[]): Promise<NoticeOffering[]> {
    if (offerings.length === 0) return [];
    // The week-by-week games are counted by the database (`countEventGames`), so only the bracket and knockout checks read matches.
    const { bracketEventIds, knockoutEventIds } = offeringEventChecks(offerings, templates);
    const checkedEventIds = [...new Set([...bracketEventIds, ...knockoutEventIds])];
    const shapes = checkedEventIds.length === 0 ? NO_SHAPES : await this.deps.eventGames.eventShapes(checkedEventIds);
    return (await checkedAgainstEvents(this.deps, offerings, templates, shapes)).map(withoutTeams);
  }

  /** Each first week an active setup lists in the competitions an offering of only week slots is in; none read when there is no such offering. */
  private async firstWeeksOf(offerings: readonly ContestOffering[], seasonSlots: readonly CurrentSeasonSlot[]): Promise<ReadonlySet<string>> {
    const slotsById = new Map(seasonSlots.map((row) => [row.slot.id, row]));
    const competitionIds = [...new Set(offerings.flatMap((offering) => {
      const covered = offering.seasonSlotIds.map((id) => slotsById.get(id));
      return covered.every((row) => row?.slot.slotKind === SlotKind.WEEK) ? covered.flatMap((row) => (row === undefined ? [] : [row.seasonCompetitionId])) : [];
    }))];
    return new Set(competitionIds.length === 0 ? [] : await this.deps.slots.findFirstSetUpWeekSlotIds(competitionIds));
  }
}

/** What an offering says before its event's checks. */
function offeredSetupOf({ templateId, contestType, sportLeagueId, sportEventId, seasonSlotIds, label, startsAt }: ContestOffering): OfferedNoticeSetup {
  return { templateId, contestType, sportLeagueId, sportEventId, seasonSlotIds, label, startsAt };
}
