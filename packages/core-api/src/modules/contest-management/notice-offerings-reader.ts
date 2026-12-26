/**
 * The commissioner notices' read of the default setups' offerings (#2020, #3955). C1, C2 and the
 * weekly digest are about the slot sets the default setups' offerings cover; each offering here is
 * built and checked by the steps Create contest's `ContestOfferingsReader` uses (`offeringsOf`,
 * `offeredOf`, `checkedAgainstEvents`), so a notice never names a setup Create contest would
 * refuse (#3836 rule A). What differs is only what is loaded: the notices are about the default
 * setups starting within the next two weeks, or one slot set, so only those are built, only their
 * starting slots' events are read, and the events' matches only for the checks they need. No
 * teams and no events' next slots: no notice shows them.
 */
import { SlotKind, type ContestConfigTemplate } from '@poolmaster/shared/domain';
import type { ContestConfigTemplateRepository, CurrentSeasonSlot, EventMatchStructures, SeasonSlotTeam, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { offeringEventChecks, offeringsOf, type ContestOffering } from './offerings';
import { checkedAgainstEvents, offeredOf, type OfferingStepDeps } from './offerings-reader';
import type { ContestCreateSportEventReader } from './service';
import { slotSetKey } from './slot-set';

export interface NoticeOfferingsReaderDeps extends OfferingStepDeps {
  templates: Pick<ContestConfigTemplateRepository, 'findActiveDefaultsListing'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findDefaultListedSlotsStartingBetween' | 'findCurrentSeasonSlots' | 'findSlotsByIds' | 'findSetUpWeekSlots'>;
  sportEvents: Pick<ContestCreateSportEventReader, 'findByIds' | 'findMatchStructures' | 'findBracketProblems' | 'findKnockoutProblems' | 'countEventGames'>;
}

/** A default setup's offering as the commissioner notices read it: no teams, which no notice shows. */
export type NoticeOffering = Omit<ContestOffering, 'teams'>;

/** What one notices read answers: the offerings, what they were built from, and the weeks a first week is found among. */
export interface NoticeOfferingsRead {
  offerings: NoticeOffering[];
  /** The default templates the offerings were built from. */
  templates: ContestConfigTemplate[];
  /** Those templates' current Season slots. */
  seasonSlots: CurrentSeasonSlot[];
  /**
   * The current week slots any active setup lists, in each competition an offering of only week
   * slots is in: what the notices find a competition's first week among (#2020), as they did when
   * they read every active setup's slots.
   */
  setUpWeekSlots: CurrentSeasonSlot[];
}

/** No teams: the offerings are built without them. */
const NO_TEAMS: ReadonlyMap<string, readonly SeasonSlotTeam[]> = new Map();
/** No events' matches: what the checks are given when no offering needs one. */
const NO_STRUCTURES: EventMatchStructures = { matches: [], slotTeams: new Map() };

function withoutTeams({ teams: _teams, ...offering }: ContestOffering): NoticeOffering {
  return offering;
}

export class NoticeOfferingsReader {
  constructor(private readonly deps: NoticeOfferingsReaderDeps) {}

  /**
   * Every sport league's default setups' offerings starting after `now` and by `startsBy`, the
   * farthest ahead a notice looks: built only for the default templates listing a current Season
   * slot that starts in that window (an offering starts at the earliest slot it covers), asked of
   * the database as exactly those slots, then the templates listing them.
   *
   * Use for: the commissioner notices sweep and a league's notices job (C1, C2, the weekly
   * digest). Don't use for: one notice's own job (`readSlotSet`), or what Create contest offers
   * (`ContestOfferingsReader.read`), which lists every setup, default or not, whenever it starts.
   */
  async readStartingBy({ now, startsBy }: { now: Date; startsBy: Date }): Promise<NoticeOfferingsRead> {
    const starts = await this.deps.seasons.findDefaultListedSlotsStartingBetween(now, startsBy);
    const templates = await offeredOf(this.deps, await this.deps.templates.findActiveDefaultsListing([...new Set(starts.map(({ slot }) => slot.slotDefinitionId))]));
    const seasonSlots = await this.seasonSlotsOf(templates);
    const startsIn = (startsAt: Date | null) => startsAt !== null && startsAt > now && startsAt <= startsBy;
    return this.offeringsStartingAt(templates, seasonSlots, starts, now, (offering) => startsIn(offering.startsAt));
  }

  /**
   * The default setups' offerings covering exactly this set of Season slots: built only for the
   * default templates listing one of its slots, on its own events. Whether the set is due a notice
   * now is the notices' question.
   *
   * Use for: the job sending one C1 or C2 on one slot set. Don't use for: finding which sets are
   * due (`readStartingBy`), or what Create contest offers (`ContestOfferingsReader.read`).
   */
  async readSlotSet({ now, seasonSlotIds }: { now: Date; seasonSlotIds: readonly string[] }): Promise<NoticeOfferingsRead> {
    const setSlots = await this.deps.seasons.findSlotsByIds(seasonSlotIds);
    const templates = await offeredOf(this.deps, await this.deps.templates.findActiveDefaultsListing([...new Set(setSlots.map(({ slot }) => slot.slotDefinitionId))]));
    const seasonSlots = await this.seasonSlotsOf(templates);
    const inSet = new Set(seasonSlotIds);
    const key = slotSetKey(seasonSlotIds);
    return this.offeringsStartingAt(templates, seasonSlots, seasonSlots.filter(({ slot }) => inSet.has(slot.id)), now, (offering) => slotSetKey(offering.seasonSlotIds) === key);
  }

  /** The current Season slots the templates list. */
  private async seasonSlotsOf(templates: readonly ContestConfigTemplate[]): Promise<CurrentSeasonSlot[]> {
    return this.deps.seasons.findCurrentSeasonSlots([...new Set(templates.flatMap((template) => template.slots.map((slot) => slot.id)))]);
  }

  /**
   * The templates' offerings starting at one of `starts` that `kept` keeps, built and checked as
   * Create contest's are: a template listing none of `starts`' definitions is not built, only
   * `starts`' events are read (an offering's event is its starting slot's), and matches only for
   * the checks the kept offerings need.
   */
  private async offeringsStartingAt(
    templates: readonly ContestConfigTemplate[],
    seasonSlots: readonly CurrentSeasonSlot[],
    starts: readonly CurrentSeasonSlot[],
    now: Date,
    kept: (offering: ContestOffering) => boolean,
  ): Promise<NoticeOfferingsRead> {
    const startDefinitions = new Set(starts.map(({ slot }) => slot.slotDefinitionId));
    // A slot definition is its own sport league's, so its Season slots are that league's too.
    const built = templates.filter((template) => template.slots.some((slot) => startDefinitions.has(slot.id)));
    const listed = new Set(built.flatMap((template) => template.slots.map((slot) => slot.id)));
    const builtSlots = seasonSlots.filter(({ slot }) => listed.has(slot.slotDefinitionId));
    const sportEventIds = [...new Set(starts.flatMap((row) => (row.sportEventId === null ? [] : [row.sportEventId])))];
    const events = sportEventIds.length === 0 ? [] : await this.deps.sportEvents.findByIds(sportEventIds);
    const offered = offeringsOf(built, builtSlots, new Map(events.map((event) => [event.id, event])), NO_TEAMS, now).filter(kept);
    const { bracketEventIds, knockoutEventIds, gamesEventIds } = offeringEventChecks(offered, built);
    const checkedEventIds = [...new Set([...bracketEventIds, ...knockoutEventIds, ...gamesEventIds])];
    const structures = checkedEventIds.length === 0 ? NO_STRUCTURES : await this.deps.sportEvents.findMatchStructures(checkedEventIds);
    const offerings = await checkedAgainstEvents(this.deps, offered, built, structures);
    return { offerings: offerings.map(withoutTeams), templates: built, seasonSlots: builtSlots, setUpWeekSlots: await this.setUpWeekSlotsOf(offerings, builtSlots) };
  }

  /** The week slots an active setup lists in each competition an offering of only week slots is in; none read when there is no such offering. */
  private async setUpWeekSlotsOf(offerings: readonly ContestOffering[], seasonSlots: readonly CurrentSeasonSlot[]): Promise<CurrentSeasonSlot[]> {
    const slotsById = new Map(seasonSlots.map((row) => [row.slot.id, row]));
    const competitionIds = [...new Set(offerings.flatMap((offering) => {
      const covered = offering.seasonSlotIds.map((id) => slotsById.get(id));
      return covered.every((row) => row?.slot.slotKind === SlotKind.WEEK) ? covered.flatMap((row) => (row === undefined ? [] : [row.seasonCompetitionId])) : [];
    }))];
    return competitionIds.length === 0 ? [] : this.deps.seasons.findSetUpWeekSlots(competitionIds);
  }
}
