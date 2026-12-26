/**
 * Reads a league's offerings (#2020): the one read behind List offerings and the commissioner
 * notices, so what a commissioner is told of and what Create contest offers cannot differ.
 */
import { offeredTemplates, picksFromSeasonPool, playerPickLeagueIds, type ContestConfigTemplate, type Sport, type SportLeagueSeasonSlot } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import type { ClutchCardOfferingReader, ContestConfigTemplateRepository, CurrentSeasonSlot, EventMatchStructures, SportLeagueRepository, SportLeagueSeasonRepository, SportRepository } from '@poolmaster/shared/db';
import { requireSport } from '../sport-catalog/sport-row';
import { offeringEventChecks, offeringEventsOf, offeringsCheckedAgainstEvents, offeringsOf, type ContestOffering, type OfferingEvent } from './offerings';
import type { ContestCreateSportEventReader, ContestCreateSportEventState } from './service';
import type { SeasonPoolRequest, SeasonPoolValue } from '../events/sport-event-tier-service';
import type { EventGames } from './event-games';

export interface ContestOfferingsReaderDeps {
  templates: Pick<ContestConfigTemplateRepository, 'findActiveOfLeagues' | 'findActiveDefaults'>;
  /** A sport's sport leagues (#3953): one sport's offerings are its leagues'. */
  sports: Pick<SportRepository, 'findBySport'>;
  sportLeagues: Pick<SportLeagueRepository, 'findAll'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findCurrentSeasonSlots'>;
  sportEvents: Pick<ContestCreateSportEventReader, 'findByIds' | 'findSlots' | 'findMatchStructures' | 'findBracketProblems' | 'findKnockoutProblems' | 'countEventGames'>;
  /** Which leagues offer the Clutch Card (#2030): a player-pick template of any other is not offered. */
  clutchCardOffering: Pick<ClutchCardOfferingReader, 'findOfferingLeagueIds'>;
  /** Whether a whole-Season tiered or budget offering's pool is valued (#3075), the answer contest creation reads too. */
  seasonPools: { seasonPoolValues<Request extends SeasonPoolRequest>(requests: readonly Request[]): Promise<Array<SeasonPoolValue & { request: Request }>> };
  now: Clock;
}

/** The offerings, their events' next slots, and what they were made from. */
export interface ContestOfferingsRead {
  offerings: ContestOffering[];
  events: OfferingEvent[];
  /** The active templates read, in their order: an offering names its template by id. */
  templates: ContestConfigTemplate[];
  /** The current Season slots the templates list, each with its competition and event. */
  seasonSlots: CurrentSeasonSlot[];
}

/**
 * The commissioner notices' read (#3955): the default setups' offerings starting soon, with every
 * default template and its current Season slots. No events' next slots: no notice shows them.
 */
export type DefaultOfferingsRead = Omit<ContestOfferingsRead, 'events'>;

/**
 * Whose offerings are read: one sport's sport leagues' (Create contest, #3953) or one sport
 * league's (an event page's offer). The commissioner notices read theirs by
 * `readDefaultsStartingBy` (#3955).
 */
export type OfferingsScope =
  | { sport: Sport; sportLeagueId?: never }
  | { sportLeagueId: string; sport?: never };

/** The events the Season slots are on, each once. */
function eventIdsOf(seasonSlots: readonly CurrentSeasonSlot[]): string[] {
  return [...new Set(seasonSlots.flatMap((row) => (row.sportEventId === null ? [] : [row.sportEventId])))];
}

/** The events of the offerings' covered Season slots, each once: where their teams and checks are read from. */
function coveredEventIdsOf(offerings: readonly ContestOffering[], seasonSlots: readonly CurrentSeasonSlot[]): string[] {
  const eventOfSlot = new Map(seasonSlots.map((row) => [row.slot.id, row.sportEventId]));
  return [...new Set(offerings.flatMap((offering) => [offering.sportEventId, ...offering.seasonSlotIds.flatMap((id) => {
    const sportEventId = eventOfSlot.get(id);
    return sportEventId === undefined || sportEventId === null ? [] : [sportEventId];
  })]))];
}

export class ContestOfferingsReader {
  private readonly now: Clock;

  constructor(private readonly deps: ContestOfferingsReaderDeps) {
    this.now = deps.now;
  }

  /**
   * Every active template of the scope's sport leagues (one sport's or one league's), with the slots of its league's current
   * Season a contest of it would cover (`offeringsOf`) and the teams seated in them, and each of
   * their events' next slot to start (`offeringEventsOf`), each as Create contest would take it on
   * its event (`offeringsCheckedAgainstEvents`, #3836). The same reads however many templates,
   * slots and events: the templates, their slots in the current Seasons, those slots' events, the
   * events' own slots, and one read of the events' matches as their shape (#3953), with no Game and
   * no score: the slots' teams, the bracket check of the open brackets' events, the knockout check
   * of the knockout-scored offerings' events and the games of the open survivor and pick'em
   * offerings' events (#3851) are all answered from it. Offered as of `now`, the reader's clock by
   * default.
   *
   * Use for: Create contest's offerings of one sport, and an event page's or a setup's offer in one
   * sport league. Don't use for: the commissioner notices (`readDefaultsStartingBy`), or one
   * setup's offering at one slot (`ContestManagementService` reads that from this league's answer).
   */
  async read(input: OfferingsScope & { now?: Date }): Promise<ContestOfferingsRead> {
    const sportLeagueIds = await this.sportLeagueIdsOf(input);
    const templates = await this.offeredOf(await this.deps.templates.findActiveOfLeagues(sportLeagueIds));
    const seasonSlots = await this.seasonSlotsOf(templates);
    const now = input.now ?? this.now();
    const sportEventIds = eventIdsOf(seasonSlots);
    const eventsById = await this.eventsOf(sportEventIds);
    const eventSlots = sportEventIds.length === 0 ? new Map<string, SportLeagueSeasonSlot[]>() : await this.deps.sportEvents.findSlots(sportEventIds);
    const structures = await this.deps.sportEvents.findMatchStructures(sportEventIds);
    const offerings = await this.checkedAgainstEvents(offeringsOf(templates, seasonSlots, eventsById, structures.slotTeams, now), templates, structures);
    return { offerings, events: offeringEventsOf(offerings, eventSlots, eventsById, now), templates, seasonSlots };
  }

  /**
   * The commissioner notices' read (#3955): every sport league's default setups' offerings that
   * start after `now` and by `startsBy`, the farthest ahead a notice looks, each built and checked
   * as `read` builds it. Only the default templates are read; only those listing a current Season
   * slot that starts in that window are built (an offering starts at the earliest slot it covers,
   * so a template with none there has none in it); and the events' matches are read only for the
   * offerings starting in it. `templates` and `seasonSlots` hold every default template and its
   * current slots, as `read`'s hold every template it read and their slots.
   *
   * Use for: the commissioner notices (C1, C2, the weekly digest) only. Don't use for: what Create
   * contest offers (`read`), which lists every setup, default or not, whenever it starts.
   */
  async readDefaultsStartingBy({ now, startsBy }: { now: Date; startsBy: Date }): Promise<DefaultOfferingsRead> {
    const templates = await this.offeredOf(await this.deps.templates.findActiveDefaults());
    const seasonSlots = await this.seasonSlotsOf(templates);
    const startsIn = (startsAt: Date | null) => startsAt !== null && startsAt > now && startsAt <= startsBy;
    const startingIn = new Set(seasonSlots.filter(({ slot }) => startsIn(slot.startsAt)).map(({ slot }) => slot.slotDefinitionId));
    // A slot definition is its own sport league's, so its Season slots are that league's too.
    const built = templates.filter((template) => template.slots.some((slot) => startingIn.has(slot.id)));
    const listed = new Set(built.flatMap((template) => template.slots.map((slot) => slot.id)));
    const builtSlots = seasonSlots.filter(({ slot }) => listed.has(slot.slotDefinitionId));
    const eventsById = await this.eventsOf(eventIdsOf(builtSlots));
    // Built once with no teams to know which start in the window, so only their events' matches
    // are read; then again with those matches' teams, by the same rules.
    const starting = offeringsOf(built, builtSlots, eventsById, new Map(), now).filter((offering) => startsIn(offering.startsAt));
    const structures = await this.deps.sportEvents.findMatchStructures(coveredEventIdsOf(starting, builtSlots));
    const offered = offeringsOf(built, builtSlots, eventsById, structures.slotTeams, now).filter((offering) => startsIn(offering.startsAt));
    return { offerings: await this.checkedAgainstEvents(offered, built, structures), templates, seasonSlots };
  }

  /** The templates offered of those read: a player-pick one only in a league offering the Clutch Card (#2030). */
  private async offeredOf(active: ContestConfigTemplate[]): Promise<ContestConfigTemplate[]> {
    return offeredTemplates(active, await this.deps.clutchCardOffering.findOfferingLeagueIds(playerPickLeagueIds(active)));
  }

  /** The current Season slots the templates list. */
  private async seasonSlotsOf(templates: readonly ContestConfigTemplate[]): Promise<CurrentSeasonSlot[]> {
    return this.deps.seasons.findCurrentSeasonSlots([...new Set(templates.flatMap((template) => template.slots.map((slot) => slot.id)))]);
  }

  /** The events, by id, read once; none is read for no ids. */
  private async eventsOf(sportEventIds: readonly string[]): Promise<Map<string, ContestCreateSportEventState>> {
    const events = sportEventIds.length === 0 ? [] : await this.deps.sportEvents.findByIds(sportEventIds);
    return new Map(events.map((event) => [event.id, event]));
  }

  /**
   * The offerings as Create contest would take each on its event (`offeringsCheckedAgainstEvents`,
   * #3836), answered from `structures`, which hold every one of their events, less any whose
   * Season pool is not valued. Only the checks some offering needs are made.
   */
  private async checkedAgainstEvents(offered: ContestOffering[], templates: readonly ContestConfigTemplate[], structures: EventMatchStructures): Promise<ContestOffering[]> {
    const { bracketEventIds, knockoutEventIds, gamesEventIds } = offeringEventChecks(offered, templates);
    const [bracketProblems, knockoutProblems, eventGames] = await Promise.all([
      bracketEventIds.length === 0 ? new Map<string, string | null>() : this.deps.sportEvents.findBracketProblems(bracketEventIds, structures),
      knockoutEventIds.length === 0 ? new Map<string, string | null>() : this.deps.sportEvents.findKnockoutProblems(knockoutEventIds, structures),
      gamesEventIds.length === 0 ? new Map<string, EventGames>() : this.deps.sportEvents.countEventGames(gamesEventIds, structures),
    ]);
    return this.withValuedSeasonPools(offeringsCheckedAgainstEvents(offered, templates, bracketProblems, knockoutProblems, eventGames), templates);
  }

  /** The sport leagues whose offerings are read, the sport's from the model. */
  private async sportLeagueIdsOf(scope: OfferingsScope): Promise<readonly string[]> {
    if (scope.sportLeagueId !== undefined) return [scope.sportLeagueId];
    const sport = await requireSport(this.deps.sports, scope.sport);
    return (await this.deps.sportLeagues.findAll({ sportId: sport.id })).map((sportLeague) => sportLeague.id);
  }

  /**
   * The offerings, less any whole-Season tiered or budget one whose Season teams are not all
   * valued in its first covered slot's set (#3075): contest creation refuses those, by the same
   * answer, so they are never offered. One batched answer for all of them; none is read when no
   * offering picks from a Season pool.
   */
  private async withValuedSeasonPools(offerings: ContestOffering[], templates: readonly ContestConfigTemplate[]): Promise<ContestOffering[]> {
    const templatesById = new Map(templates.map((template) => [template.id, template]));
    const asked = offerings.flatMap((offering) => {
      const template = templatesById.get(offering.templateId);
      return template !== undefined && picksFromSeasonPool(template.coverageMode, template.contestType)
        ? [{ offering, sportEventId: offering.sportEventId, coveredSlotDefinitionIds: template.slots.map((slot) => slot.id), contestType: template.contestType }]
        : [];
    });
    if (asked.length === 0) return offerings;
    const pools = await this.deps.seasonPools.seasonPoolValues(asked);
    const unvalued = new Set(pools.filter((pool) => !pool.valued).map((pool) => pool.request.offering));
    return offerings.filter((offering) => !unvalued.has(offering));
  }
}
