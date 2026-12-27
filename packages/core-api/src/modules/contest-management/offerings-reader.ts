/**
 * Reads a league's offerings (#2020): the one read behind Create contest's event list and Set up,
 * Change event, an event page's offer and the commissioner notices, so what a commissioner is told
 * of and what Create contest offers cannot differ.
 */
import { offeredTemplates, picksFromSeasonPool, playerPickLeagueIds, type ContestConfigTemplate, type SportLeagueSeasonSlot } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import type { ClutchCardOfferingReader, ContestConfigTemplateRepository, CurrentSeasonSlot, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { eventLevelOfferingsOf, offeringEventChecks, offeringEventsOf, offeringsCheckedAgainstEvents, withTeams, type ContestOffering, type EventLevelOffering, type OfferingEvent } from './offerings';
import type { ContestCreateSportEventReader, ContestCreateSportEventState } from './service';
import type { SeasonPoolRequest, SeasonPoolValue } from '../events/sport-event-tier-service';
import type { EventGames } from './event-games';

export interface ContestOfferingsReaderDeps {
  templates: Pick<ContestConfigTemplateRepository, 'findActive' | 'findActiveOfLeagues'>;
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

/** An event-level read: the templates, their current Season slots, the events read, and the offerings. */
interface EventLevelRead {
  templates: ContestConfigTemplate[];
  seasonSlots: CurrentSeasonSlot[];
  events: ReadonlyMap<string, ContestCreateSportEventState>;
  offerings: EventLevelOffering[];
}

/** One sport league's offerings by the event-level step alone (#3960), and the events they are made on. */
export interface EventLevelOfferingsRead {
  offerings: EventLevelOffering[];
  /** The events the Season slots hold, by id: each offering's event among them. */
  events: ReadonlyMap<string, ContestCreateSportEventState>;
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
   * only this event's slots and games.
   * Don't use for the event list (`readEventLevel`: no game is read for a list), an event page's
   * Start (`ofTemplateAtSlot`: one template on one slot), or a contest in Set up moving to another
   * start (`listContestStarts` checks by Set Coverage's own checks and builds no offering).
   */
  async ofEvent(event: ContestCreateSportEventState, now: Date = this.now()): Promise<ContestOfferingsRead> {
    const templates = await this.offered(await this.deps.templates.findActiveOfLeagues([event.sportLeagueId]));
    return this.checked(await this.eventLevelOf(templates, () => Promise.resolve(new Map([[event.id, event]])), now), null, now);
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
    const templates = await this.offered([template]);
    const read = await this.eventLevelOf(templates, (seasonSlots) => this.eventsOf(seasonSlots), now);
    return this.checked(read, (offering) => offering.startingSlotId === seasonSlotId || offering.seasonSlotIds.includes(seasonSlotId), now);
  }

  /**
   * Every sport league's offerings, checked as creating a contest would check them, for the
   * commissioner notices sweep, which names the slot sets a new contest could cover (#3955 narrows
   * it). Offered as of the sweep's own clock.
   * Don't use for anything one office league's commissioner opens: every screen asks about one
   * sport league, one event or one template (`readEventLevel`, `ofEvent`, `ofTemplateAtSlot`).
   */
  async ofEveryLeague(now: Date): Promise<ContestOfferingsRead> {
    return this.checked(await this.eventLevel(null, now), null, now);
  }

  /**
   * The offerings of an event-level read (`eventLevelOf`), those `keep` takes (all for `null`), with the teams seated in them and each of their events' next slot to
   * start (`offeringEventsOf`), each as Create contest would take it on its event
   * (`offeringsCheckedAgainstEvents`, #3836). The same reads however many templates, slots and
   * events: the templates, their slots in the current Seasons, those slots' events, the kept
   * offerings' events' own slots, and one read of the matches of the events the kept offerings cover
   * as their shape (#3953), with no Game and no score: the slots' teams, the bracket check of the
   * open brackets' events, the knockout check of the knockout-scored offerings' events and the
   * games of the open survivor and pick'em offerings' events (#3851) are all answered from it.
   */
  private async checked(read: EventLevelRead, keep: ((offering: EventLevelOffering) => boolean) | null, now: Date): Promise<ContestOfferingsRead> {
    const { templates, seasonSlots, events, offerings: eventLevel } = read;
    const kept = keep === null ? eventLevel : eventLevel.filter(keep);
    // The events the kept offerings cover: their games name the teams and answer the checks.
    const eventOfSlot = new Map(seasonSlots.map((row) => [row.slot.id, row.sportEventId]));
    const coveredEventIds = [...new Set(kept.flatMap((offering) => offering.seasonSlotIds.flatMap((id) => {
      const sportEventId = eventOfSlot.get(id);
      return sportEventId === undefined || sportEventId === null ? [] : [sportEventId];
    })))];
    const offeredEventIds = [...new Set(kept.map((offering) => offering.sportEventId))];
    const eventSlots = offeredEventIds.length === 0 ? new Map<string, SportLeagueSeasonSlot[]>() : await this.deps.sportEvents.findSlots(offeredEventIds);
    const structures = await this.deps.sportEvents.findMatchStructures(coveredEventIds);
    const offered = withTeams(kept, structures.slotTeams);
    const { bracketEventIds, knockoutEventIds, gamesEventIds } = offeringEventChecks(offered, templates);
    const [bracketProblems, knockoutProblems, eventGames] = await Promise.all([
      bracketEventIds.length === 0 ? new Map<string, string | null>() : this.deps.sportEvents.findBracketProblems(bracketEventIds, structures),
      knockoutEventIds.length === 0 ? new Map<string, string | null>() : this.deps.sportEvents.findKnockoutProblems(knockoutEventIds, structures),
      gamesEventIds.length === 0 ? new Map<string, EventGames>() : this.deps.sportEvents.countEventGames(gamesEventIds, structures),
    ]);
    const offerings = await this.withValuedSeasonPools(offeringsCheckedAgainstEvents(offered, templates, bracketProblems, knockoutProblems, eventGames), templates);
    return { offerings, events: offeringEventsOf(offerings, eventSlots, events, now), templates, seasonSlots };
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

  /** One sport league's (or, for `null`, every league's) offered templates, their current Season slots and those slots' events, and the offerings by the event-level step. */
  private async eventLevel(sportLeagueId: string | null, now: Date): Promise<EventLevelRead> {
    const active = sportLeagueId === null ? await this.deps.templates.findActive() : await this.deps.templates.findActiveOfLeagues([sportLeagueId]);
    return this.eventLevelOf(await this.offered(active), (seasonSlots) => this.eventsOf(seasonSlots), now);
  }

  /** The templates a league is offered: a player-pick template only where its sport league offers the Clutch Card (#2030). */
  private async offered(active: readonly ContestConfigTemplate[]): Promise<ContestConfigTemplate[]> {
    return offeredTemplates(active, await this.deps.clutchCardOffering.findOfferingLeagueIds(playerPickLeagueIds(active)));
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
