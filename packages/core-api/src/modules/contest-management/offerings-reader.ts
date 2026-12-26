/**
 * Reads a league's offerings (#2020): the one read behind List offerings and the commissioner
 * notices, so what a commissioner is told of and what Create contest offers cannot differ.
 */
import { offeredTemplates, picksFromSeasonPool, playerPickLeagueIds, type ContestConfigTemplate, type Sport, type SportLeagueSeasonSlot } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import type { ClutchCardOfferingReader, ContestConfigTemplateRepository, CurrentSeasonSlot, SportLeagueRepository, SportLeagueSeasonRepository, SportRepository } from '@poolmaster/shared/db';
import { requireSport } from '../sport-catalog/sport-row';
import { offeringEventChecks, offeringEventsOf, offeringsCheckedAgainstEvents, offeringsOf, type ContestOffering, type OfferingEvent } from './offerings';
import type { ContestCreateSportEventReader } from './service';
import type { SeasonPoolRequest, SeasonPoolValue } from '../events/sport-event-tier-service';
import type { EventGames } from './event-games';

export interface ContestOfferingsReaderDeps {
  templates: Pick<ContestConfigTemplateRepository, 'findActive' | 'findActiveOfLeagues'>;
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
 * Whose offerings are read: one sport's sport leagues' (Create contest, #3953), one sport league's
 * (an event page's offer), or every sport league's (the commissioner notices).
 */
export type OfferingsScope =
  | { sport: Sport; sportLeagueId?: never }
  | { sportLeagueId: string; sport?: never }
  | { sport?: never; sportLeagueId?: never };

export class ContestOfferingsReader {
  private readonly now: Clock;

  constructor(private readonly deps: ContestOfferingsReaderDeps) {
    this.now = deps.now;
  }

  /**
   * Every active template of the scope's sport leagues (one sport's, one league's, or all), with the slots of its league's current
   * Season a contest of it would cover (`offeringsOf`) and the teams seated in them, and each of
   * their events' next slot to start (`offeringEventsOf`), each as Create contest would take it on
   * its event (`offeringsCheckedAgainstEvents`, #3836). The same reads however many templates,
   * slots and events: the templates, their slots in the current Seasons, those slots' events, the
   * events' own slots, and one read of the events' matches as their shape (#3953), with no Game and
   * no score: the slots' teams, the bracket check of the open brackets' events, the knockout check
   * of the knockout-scored offerings' events and the games of the open survivor and pick'em
   * offerings' events (#3851) are all answered from it. Offered as of `now`, the reader's clock by
   * default; a sweep passes its own. Not for one preset's offerings: `offeringsOfTemplate` builds
   * only that template's, where this builds every preset of the scope.
   */
  async read(input: OfferingsScope & { now?: Date }): Promise<ContestOfferingsRead> {
    const sportLeagueIds = await this.sportLeagueIdsOf(input);
    const active = sportLeagueIds === null ? await this.deps.templates.findActive() : await this.deps.templates.findActiveOfLeagues(sportLeagueIds);
    return this.offeringsOf(active, input.now);
  }

  /**
   * One template's offerings (#3960), as `read` makes them, for Change event's starts: the
   * template is already read, so no other preset's offerings, slots or events are built. None for
   * a template no longer active, or a player-pick one its league does not offer. The same reads
   * however many of its slots and events. Not for Create contest or an event page's Start, which
   * choose among every preset of a scope (`read`).
   */
  async offeringsOfTemplate(template: ContestConfigTemplate, now?: Date): Promise<ContestOfferingsRead> {
    return this.offeringsOf(template.active ? [template] : [], now);
  }

  /** The offerings of these active templates, as `read` describes them. */
  private async offeringsOf(active: readonly ContestConfigTemplate[], at: Date | undefined): Promise<ContestOfferingsRead> {
    const templates = active.length === 0 ? [] : offeredTemplates(active, await this.deps.clutchCardOffering.findOfferingLeagueIds(playerPickLeagueIds(active)));
    const seasonSlots = await this.deps.seasons.findCurrentSeasonSlots([...new Set(templates.flatMap((template) => template.slots.map((slot) => slot.id)))]);
    const sportEventIds = [...new Set(seasonSlots.flatMap((row) => (row.sportEventId === null ? [] : [row.sportEventId])))];
    const events = sportEventIds.length === 0 ? [] : await this.deps.sportEvents.findByIds(sportEventIds);
    const eventSlots = sportEventIds.length === 0 ? new Map<string, SportLeagueSeasonSlot[]>() : await this.deps.sportEvents.findSlots(sportEventIds);
    const structures = await this.deps.sportEvents.findMatchStructures(sportEventIds);
    const eventsById = new Map(events.map((event) => [event.id, event]));
    const now = at ?? this.now();
    const offered = offeringsOf(templates, seasonSlots, eventsById, structures.slotTeams, now);
    const { bracketEventIds, knockoutEventIds, gamesEventIds } = offeringEventChecks(offered, templates);
    const [bracketProblems, knockoutProblems, eventGames] = await Promise.all([
      bracketEventIds.length === 0 ? new Map<string, string | null>() : this.deps.sportEvents.findBracketProblems(bracketEventIds, structures),
      knockoutEventIds.length === 0 ? new Map<string, string | null>() : this.deps.sportEvents.findKnockoutProblems(knockoutEventIds, structures),
      gamesEventIds.length === 0 ? new Map<string, EventGames>() : this.deps.sportEvents.countEventGames(gamesEventIds, structures),
    ]);
    const offerings = await this.withValuedSeasonPools(offeringsCheckedAgainstEvents(offered, templates, bracketProblems, knockoutProblems, eventGames), templates);
    return { offerings, events: offeringEventsOf(offerings, eventSlots, eventsById, now), templates, seasonSlots };
  }

  /** The sport leagues whose offerings are read, the sport's from the model; null for every one. */
  private async sportLeagueIdsOf(scope: OfferingsScope): Promise<readonly string[] | null> {
    if (scope.sportLeagueId !== undefined) return [scope.sportLeagueId];
    if (scope.sport === undefined) return null;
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
