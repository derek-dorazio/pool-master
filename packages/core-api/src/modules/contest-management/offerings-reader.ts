/**
 * Reads a league's offerings (#2020): the one read behind List offerings. The commissioner notices
 * read theirs by `NoticeOfferingsReader`, which builds and checks each offering by the same steps
 * exported here (`offeredOf`, `checkedAgainstEvents`), so what a commissioner is told of and what
 * Create contest offers cannot differ.
 */
import { offeredTemplates, picksFromSeasonPool, playerPickLeagueIds, type ContestConfigTemplate, type OfferedTemplate, type Sport, type SportEventRoundMatchStructure, type SportLeagueSeasonSlot } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import type { ClutchCardOfferingReader, ContestConfigTemplateRepository, CurrentSeasonSlot, SportLeagueRepository, SportLeagueSeasonRepository, SportRepository } from '@poolmaster/shared/db';
import { requireSport } from '../sport-catalog/sport-row';
import { offeringEventChecks, offeringEventsOf, offeringsCheckedAgainstEvents, offeringsOf, type ContestOffering, type OfferingEvent } from './offerings';
import type { ContestCreateSportEventReader } from './service';
import type { SeasonPoolRequest, SeasonPoolValue } from '../events/sport-event-tier-service';
import type { EventGames } from './event-games';

export interface ContestOfferingsReaderDeps extends OfferingStepDeps {
  templates: Pick<ContestConfigTemplateRepository, 'findActiveOfLeagues'>;
  /** A sport's sport leagues (#3953): one sport's offerings are its leagues'. */
  sports: Pick<SportRepository, 'findBySport'>;
  sportLeagues: Pick<SportLeagueRepository, 'findAll'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findCurrentSeasonSlots'>;
  sportEvents: Pick<ContestCreateSportEventReader, 'findByIds' | 'findSlots' | 'findMatchStructures' | 'findBracketProblems' | 'findKnockoutProblems' | 'countEventGames'>;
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
 * Whose offerings are read: one sport's sport leagues' (Create contest, #3953) or one sport
 * league's (a setup's offer at one slot). The commissioner notices read theirs by
 * `NoticeOfferingsReader` (#3955).
 */
export type OfferingsScope =
  | { sport: Sport; sportLeagueId?: never }
  | { sportLeagueId: string; sport?: never };

/** What the shared offering steps read: the clutch card leagues, the events' checks and the Season pools. */
export interface OfferingStepDeps {
  sportEvents: Pick<ContestCreateSportEventReader, 'findBracketProblems' | 'findKnockoutProblems' | 'countEventGames'>;
  /** Which leagues offer the Clutch Card (#2030): a player-pick template of any other is not offered. */
  clutchCardOffering: Pick<ClutchCardOfferingReader, 'findOfferingLeagueIds'>;
  /** Whether a whole-Season tiered or budget offering's pool is valued (#3075), the answer contest creation reads too. */
  seasonPools: { seasonPoolValues<Request extends SeasonPoolRequest>(requests: readonly Request[]): Promise<Array<SeasonPoolValue & { request: Request }>> };
}

/** The templates offered of those read: a player-pick one only in a league offering the Clutch Card (#2030). */
export async function offeredOf<Template extends OfferedTemplate>(deps: OfferingStepDeps, active: Template[]): Promise<Template[]> {
  return offeredTemplates(active, await deps.clutchCardOffering.findOfferingLeagueIds(playerPickLeagueIds(active)));
}

/**
 * The offerings as Create contest would take each on its event (`offeringsCheckedAgainstEvents`,
 * #3836), answered from `shapes`, the matches of every event a check is made of, less any whole-
 * Season tiered or budget one whose Season teams are not all valued in its first covered slot's
 * set (#3075): contest creation refuses those, by the same answer, so they are never offered.
 * Only the checks some offering needs are made (`offeringEventChecks`), and no Season pool is
 * read when no offering picks from one.
 */
export async function checkedAgainstEvents(deps: OfferingStepDeps, offered: ContestOffering[], templates: readonly OfferedTemplate[], shapes: readonly SportEventRoundMatchStructure[]): Promise<ContestOffering[]> {
  const { bracketEventIds, knockoutEventIds, gamesEventIds } = offeringEventChecks(offered, templates);
  const [bracketProblems, knockoutProblems, eventGames] = await Promise.all([
    bracketEventIds.length === 0 ? new Map<string, string | null>() : deps.sportEvents.findBracketProblems(bracketEventIds, shapes),
    knockoutEventIds.length === 0 ? new Map<string, string | null>() : deps.sportEvents.findKnockoutProblems(knockoutEventIds, shapes),
    gamesEventIds.length === 0 ? new Map<string, EventGames>() : deps.sportEvents.countEventGames(gamesEventIds),
  ]);
  return withValuedSeasonPools(deps, offeringsCheckedAgainstEvents(offered, templates, bracketProblems, knockoutProblems, eventGames), templates);
}

async function withValuedSeasonPools(deps: OfferingStepDeps, offerings: ContestOffering[], templates: readonly OfferedTemplate[]): Promise<ContestOffering[]> {
  const templatesById = new Map(templates.map((template) => [template.id, template]));
  const asked = offerings.flatMap((offering) => {
    const template = templatesById.get(offering.templateId);
    return template !== undefined && picksFromSeasonPool(template.coverageMode, template.contestType)
      ? [{ offering, sportEventId: offering.sportEventId, coveredSlotDefinitionIds: template.slots.map((slot) => slot.id), contestType: template.contestType }]
      : [];
  });
  if (asked.length === 0) return offerings;
  const pools = await deps.seasonPools.seasonPoolValues(asked);
  const unvalued = new Set(pools.filter((pool) => !pool.valued).map((pool) => pool.request.offering));
  return offerings.filter((offering) => !unvalued.has(offering));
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
   * Use for: Create contest's offerings of one sport, and a setup's offer at one slot in one sport
   * league. Don't use for: the commissioner notices (`NoticeOfferingsReader`), which tell of only
   * the default setups starting soon; or the starts one contest in Set up can move to: Change
   * event's list (`listContestStarts`) checks its template's starts by Set Coverage's own checks
   * and builds no offering.
   */
  async read(input: OfferingsScope & { now?: Date }): Promise<ContestOfferingsRead> {
    const sportLeagueIds = await this.sportLeagueIdsOf(input);
    const templates = await offeredOf(this.deps, await this.deps.templates.findActiveOfLeagues(sportLeagueIds));
    const seasonSlots = await this.deps.seasons.findCurrentSeasonSlots([...new Set(templates.flatMap((template) => template.slots.map((slot) => slot.id)))]);
    const sportEventIds = [...new Set(seasonSlots.flatMap((row) => (row.sportEventId === null ? [] : [row.sportEventId])))];
    const events = sportEventIds.length === 0 ? [] : await this.deps.sportEvents.findByIds(sportEventIds);
    const eventSlots = sportEventIds.length === 0 ? new Map<string, SportLeagueSeasonSlot[]>() : await this.deps.sportEvents.findSlots(sportEventIds);
    const structures = await this.deps.sportEvents.findMatchStructures(sportEventIds);
    const eventsById = new Map(events.map((event) => [event.id, event]));
    const now = input.now ?? this.now();
    const offerings = await checkedAgainstEvents(this.deps, offeringsOf(templates, seasonSlots, eventsById, structures.slotTeams, now), templates, structures.matches);
    return { offerings, events: offeringEventsOf(offerings, eventSlots, eventsById, now), templates, seasonSlots };
  }

  /** The sport leagues whose offerings are read, the sport's from the model. */
  private async sportLeagueIdsOf(scope: OfferingsScope): Promise<readonly string[]> {
    if (scope.sportLeagueId !== undefined) return [scope.sportLeagueId];
    const sport = await requireSport(this.deps.sports, scope.sport);
    return (await this.deps.sportLeagues.findAll({ sportId: sport.id })).map((sportLeague) => sportLeague.id);
  }
}
