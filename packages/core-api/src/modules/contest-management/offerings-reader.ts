/**
 * Reads a league's offerings (#2020): the one read behind Create contest's event list and Set up
 * and an event page's offer. The commissioner notices read theirs by `NoticeOfferingsReader`,
 * which builds and checks each offering by the same steps exported here (`offeredOf`,
 * `checkedAgainstEvents`), so what a commissioner is told of and what Create contest offers cannot
 * differ.
 */
import { ContestOpening, ContestOpeningReason, offeredTemplates, picksByPrice, picksFromSeasonPool, playerPickLeagueIds, type ContestConfigTemplate, type OfferedTemplate, type SportEventRoundMatchStructure, type SportLeagueSeasonSlot } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import type { ContestSetupRepository } from '@poolmaster/shared/db';
import type { CurrentSeasonSlot, SeasonSlotEventsReads } from '../events/season-slot-events-reader';
import type { ClutchCardOfferingReader } from '../sport-catalog/clutch-card-offering-reader';
import { eventLevelOfferingsOf, offeringEventChecks, offeringEventsOf, offeringsCheckedAgainstEvents, type ContestOffering, type OfferingEvent, type SetUpOffering } from './offerings';
import { setUpOfferingsOf, setUpSetAsks } from './set-up-offerings';
import type { ContestCreateSportEventReader, ContestCreateSportEventState } from './service';
import type { SeasonPoolRequest, SeasonPoolValue, SportEventTierService } from '../events/sport-event-tier-service';
import type { EventGames } from './event-games';
import type { OfferingParticipantsReader } from './offering-participants-reader';

export interface ContestOfferingsReaderDeps extends OfferingStepDeps {
  templates: Pick<ContestSetupRepository, 'findActiveSetupsOfLeagues'>;
  seasons: Pick<SeasonSlotEventsReads, 'findCurrentSeasonSlots'>;
  sportEvents: Pick<ContestCreateSportEventReader, 'findByIds' | 'findSlots' | 'findEventShapes' | 'findBracketProblems' | 'findKnockoutProblems' | 'countEventGames' | 'areSetsPriced'>;
  /** The sets the event's offerings pick from, their tiers and whether they are priced (#4378): read for Set up alone. */
  sets: Pick<SportEventTierService, 'contestSets'>;
  /** Who a contest of an offering covers (#3453): counted for Set up alone. */
  participants: Pick<OfferingParticipantsReader, 'counted'>;
  now: Clock;
}

/** The offerings, their events' next slots, and what they were made from. */
export interface ContestOfferingsRead<Offering extends ContestOffering = ContestOffering> {
  offerings: Offering[];
  events: OfferingEvent[];
  /** The active templates read, in their order: an offering names its template by id. */
  templates: ContestConfigTemplate[];
  /** The current Season slots the templates list, each with its competition and event. */
  seasonSlots: CurrentSeasonSlot[];
}

/** An event-level read: the templates, their current Season slots, the events read, and the offerings. */
interface EventLevelRead {
  templates: ContestConfigTemplate[];
  seasonSlots: CurrentSeasonSlot[];
  events: ReadonlyMap<string, ContestCreateSportEventState>;
  offerings: ContestOffering[];
}

/** One sport league's offerings by the event-level step alone (#3960), and the events they are made on. */
export interface EventLevelOfferingsRead {
  offerings: ContestOffering[];
  /** The events the Season slots hold, by id: each offering's event among them. */
  events: ReadonlyMap<string, ContestCreateSportEventState>;
}

/** What the shared offering steps read: the clutch card leagues, the events' checks and the Season pools. */
export interface OfferingStepDeps {
  sportEvents: Pick<ContestCreateSportEventReader, 'findBracketProblems' | 'findKnockoutProblems' | 'countEventGames' | 'areSetsPriced'>;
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
 * An open budget offering whose set has no prices waits as NOT_YET, FIELD_NOT_PRICED (#4378), as
 * contest creation refuses it. Only the checks some offering needs are made (`offeringEventChecks`),
 * no Season pool is read when no offering picks from one, and no pricing when none is a budget one.
 */
export async function checkedAgainstEvents(deps: OfferingStepDeps, offered: ContestOffering[], templates: readonly OfferedTemplate[], shapes: readonly SportEventRoundMatchStructure[]): Promise<ContestOffering[]> {
  const { bracketEventIds, knockoutEventIds, gamesEventIds } = offeringEventChecks(offered, templates);
  const [bracketProblems, knockoutProblems, eventGames] = await Promise.all([
    bracketEventIds.length === 0 ? new Map<string, string | null>() : deps.sportEvents.findBracketProblems(bracketEventIds, shapes),
    knockoutEventIds.length === 0 ? new Map<string, string | null>() : deps.sportEvents.findKnockoutProblems(knockoutEventIds, shapes),
    gamesEventIds.length === 0 ? new Map<string, EventGames>() : deps.sportEvents.countEventGames(gamesEventIds),
  ]);
  return withPricedSets(deps, await withValuedSeasonPools(deps, offeringsCheckedAgainstEvents(offered, templates, bracketProblems, knockoutProblems, eventGames), templates), templates);
}

/**
 * The offerings with each open budget one waiting (FIELD_NOT_PRICED) while the set its create asks
 * the salary cap of, by its template's listed slots, is not priced (`areSetsPriced`).
 */
async function withPricedSets(deps: OfferingStepDeps, offerings: ContestOffering[], templates: readonly OfferedTemplate[]): Promise<ContestOffering[]> {
  const slotsByTemplate = new Map(templates.map((template) => [template.id, template.slots]));
  const asked = offerings.filter((offering) => offering.opening === ContestOpening.OPEN && picksByPrice(offering.contestType));
  if (asked.length === 0) return offerings;
  const priced = await deps.sportEvents.areSetsPriced(asked.map(({ sportEventId, templateId }) => ({
    sportEventId, coveredSlotDefinitionIds: (slotsByTemplate.get(templateId) ?? []).map((slot) => slot.id),
  })));
  const unpriced = new Set(asked.filter((_offering, index) => priced.at(index) !== true));
  return offerings.map((offering) => (unpriced.has(offering) ? { ...offering, opening: ContestOpening.NOT_YET, openingReason: ContestOpeningReason.FIELD_NOT_PRICED } : offering));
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
   * One event's offerings, as Create contest's Set up page shows them (#3960): every active template
   * of the event's sport league offered on it, checked as creating a contest of it would check it
   * (`checked`), with the event's next slot to start. The caller has read the event; it is not read
   * again, and no other event of the Season is read: the Season's slots are read for coverage, and
   * only this event's slots and games. Each offering says how many a contest of it covers
   * (`OfferingParticipantsReader.counted`), and what Set up shows of it (`setUpOfferingsOf`, #4378):
   * whether it is its contest type's default, whether it needs a game chosen, the tiers it picks
   * from and whether its picks can be previewed. The sets behind the last two are read once for
   * them all (`SportEventTierService.contestSets`), and not at all when no offering picks from one.
   * Don't use for the event list (`readEventLevel`: no game is read for a list), an event page's
   * Start (`ofTemplateAtSlot`: one template on one slot), or a contest in Set up moving to another
   * start (`listContestStarts` checks by Set Coverage's own checks and builds no offering).
   */
  async ofEvent(event: ContestCreateSportEventState, now: Date = this.now()): Promise<ContestOfferingsRead<SetUpOffering>> {
    const templates = await offeredOf(this.deps, await this.deps.templates.findActiveSetupsOfLeagues([event.sportLeagueId]));
    const { read, shapes } = await this.checked(await this.eventLevelOf(templates, () => Promise.resolve(new Map([[event.id, event]])), now), null, now);
    const seasonSlotIds = new Set(read.seasonSlots.filter((row) => row.sportEventId === event.id).map((row) => row.slot.id));
    const [counted, sets] = await Promise.all([
      this.deps.participants.counted(event, read.offerings, { seasonSlotIds, shapes }),
      this.deps.sets.contestSets(setUpSetAsks(event.id, read.offerings, read.seasonSlots)),
    ]);
    return { ...read, offerings: setUpOfferingsOf(event, counted, templates, sets) };
  }

  /**
   * One template's offerings starting on, or covering, one Season slot, as an event page's Start
   * names it (#2693, #3960), checked as creating a contest of it would check it (`checked`). The
   * caller has read the template; only its slots, their events, and those offerings' events' slots
   * and games are read.
   * Don't use for Set up's whole list of an event's offerings (`ofEvent`) or Change event's starts
   * (`listContestStarts`).
   */
  async ofTemplateAtSlot(template: ContestConfigTemplate, seasonSlotId: string, now: Date = this.now()): Promise<ContestOfferingsRead> {
    const templates = await offeredOf(this.deps, [template]);
    const eventLevel = await this.eventLevelOf(templates, (seasonSlots) => this.eventsOf(seasonSlots), now);
    return (await this.checked(eventLevel, (offering) => offering.startingSlotId === seasonSlotId || offering.seasonSlotIds.includes(seasonSlotId), now)).read;
  }

  /**
   * The offerings of an event-level read (`eventLevelOf`), those `keep` takes (all for `null`), with
   * each of their events' next slot to start (`offeringEventsOf`), each as Create contest would take it on its event
   * (`offeringsCheckedAgainstEvents`, #3836). The same reads however many templates, slots and
   * events: the templates, their slots in the current Seasons, those slots' events, the kept
   * offerings' events' own slots, and one read of the matches of the events the kept offerings are
   * made on as their shape (#3953), with no Game and no score: the bracket check of the
   * open brackets' events and the knockout check of the knockout-scored offerings' events are
   * answered from it (and it is handed back, for the count of who is covered), and the games of the
   * open survivor and pick'em offerings' events (#3851) are counted by the database (`checkedAgainstEvents`).
   */
  private async checked(eventLevelRead: EventLevelRead, keep: ((offering: ContestOffering) => boolean) | null, now: Date): Promise<{ read: ContestOfferingsRead; shapes: SportEventRoundMatchStructure[] }> {
    const { templates, seasonSlots, events, offerings: eventLevel } = eventLevelRead;
    const kept = keep === null ? eventLevel : eventLevel.filter(keep);
    const offeredEventIds = [...new Set(kept.map((offering) => offering.sportEventId))];
    const eventSlots = offeredEventIds.length === 0 ? new Map<string, SportLeagueSeasonSlot[]>() : await this.deps.sportEvents.findSlots(offeredEventIds);
    // Every check is of the event an offering is made on, so no other covered event's games are read.
    const shapes = offeredEventIds.length === 0 ? [] : await this.deps.sportEvents.findEventShapes(offeredEventIds);
    const offerings = await checkedAgainstEvents(this.deps, kept, templates, shapes);
    return { read: { offerings, events: offeringEventsOf(offerings, eventSlots, events, now), templates, seasonSlots }, shapes };
  }

  /**
   * One sport league's offerings by the event-level step alone (#3960): the templates, their slots
   * in the current Season and those slots' events, four reads however many, and no game. What
   * Create contest's event list lists each event's contest types from.
   * Don't use for what a contest can be on one event (`ofEvent`): the event-level step leaves out
   * the game checks, so an offering here can still be refused at create.
   */
  async readEventLevel(sportLeagueId: string, now: Date): Promise<EventLevelOfferingsRead> {
    const { offerings, events } = await this.eventLevel(sportLeagueId, now);
    return { offerings, events };
  }

  /** One sport league's offered templates, their current Season slots and those slots' events, and the offerings by the event-level step. */
  private async eventLevel(sportLeagueId: string, now: Date): Promise<EventLevelRead> {
    const active = await this.deps.templates.findActiveSetupsOfLeagues([sportLeagueId]);
    return this.eventLevelOf(await offeredOf(this.deps, active), (seasonSlots) => this.eventsOf(seasonSlots), now);
  }

  /** The events the Season slots hold, read in one call; none when no slot has one yet. */
  private async eventsOf(seasonSlots: readonly CurrentSeasonSlot[]): Promise<Map<string, ContestCreateSportEventState>> {
    const sportEventIds = [...new Set(seasonSlots.flatMap((row) => (row.sportEventId === null ? [] : [row.sportEventId])))];
    return new Map((sportEventIds.length === 0 ? [] : await this.deps.sportEvents.findByIds(sportEventIds)).map((event) => [event.id, event]));
  }

  /**
   * The templates' current Season slots, the events `eventsFor` gives for them, and the offerings by
   * the event-level step: an offering is made only on an event in the map, so a map of one event
   * gives that event's offerings alone.
   */
  private async eventLevelOf(
    templates: ContestConfigTemplate[],
    eventsFor: (seasonSlots: readonly CurrentSeasonSlot[]) => Promise<ReadonlyMap<string, ContestCreateSportEventState>>,
    now: Date,
  ): Promise<EventLevelRead> {
    const seasonSlots = await this.deps.seasons.findCurrentSeasonSlots([...new Set(templates.flatMap((template) => template.slots.map((slot) => slot.id)))]);
    const events = await eventsFor(seasonSlots);
    return { templates, seasonSlots, events, offerings: eventLevelOfferingsOf(templates, seasonSlots, events, now) };
  }
}
