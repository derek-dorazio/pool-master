/**
 * A root admin's writes to a sport league's Seasons: adding its next Season (#1995), and entering
 * a Season's id at another provider league of the league (#2596).
 *
 * A root admin adds a sport league's next Season (#1995), so a new year never waits on a
 * migration. The admin enters the Season's real-world facts (its name, championship year, dates
 * and the provider's id for it); everything else is copied from the league's definitions in one
 * write (`SportLeagueSeasonRepository.createNextSeason`). The proposal only prefills the form: the
 * previous Season's championship year and dates moved on by the gap between the last two Seasons,
 * and the previous name and provider id shown for reference, never parsed into new ones.
 */

import type { Clock } from '../../core/clock';
import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { NextSeasonFacts, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { currentSeasonOf } from '@poolmaster/shared/domain';
import type { DomainEvents } from '../domain-events/domain-events';
import { DomainEventType } from '../domain-events/domain-event';
import { SportCatalogError } from './errors';

export interface SeasonAdminServiceDeps {
  seasons: Pick<SportLeagueSeasonRepository, 'findNextSeasonFacts' | 'findCurrentSeasonFactsOfLeague' | 'createNextSeason' | 'findSeasonProviderIdFacts' | 'addSeasonProviderId'>;
  domainEvents: Pick<DomainEvents, 'collect'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** What the next Season's form starts from; every proposed value null where nothing is proposed. */
export interface NextSeasonProposal {
  /** The latest Season's name, for reference: the admin types the new one. */
  previousName: string | null;
  /** The latest Season's id at the selected provider mapping, for reference. */
  previousProviderSeasonId: string | null;
  championshipYear: number | null;
  startsAt: Date | null;
  endsAt: Date | null;
}

export interface NextSeasonInput {
  name: string;
  championshipYear: number;
  startsAt: Date;
  endsAt: Date;
  providerSeasonId: string;
}

/** `at` moved by whole years in UTC, as a Season's dates move from one year to the next. */
function yearsLater(at: Date, years: number): Date {
  const moved = new Date(at.getTime());
  // poolmaster-allow-clock-year: moves a Season's own dates by the gap between its championship years, never reads the current year.
  moved.setUTCFullYear(at.getUTCFullYear() + years);
  return moved;
}

export class SeasonAdminService {
  constructor(private readonly deps: SeasonAdminServiceDeps) {}

  /** 404 SPORT_LEAGUE_NOT_FOUND. With fewer than two Seasons there is no gap, so nothing is proposed. */
  async propose(sportLeagueId: string): Promise<NextSeasonProposal> {
    const facts = await this.requireFacts(sportLeagueId);
    if (facts.seasons.length === 0) return { previousName: null, previousProviderSeasonId: null, championshipYear: null, startsAt: null, endsAt: null };
    // Latest first, by start: the order is the meaning.
    const [latest, before] = facts.seasons;
    const gap = facts.seasons.length < 2 ? 0 : latest.championshipYear - before.championshipYear;
    return {
      previousName: latest.name,
      previousProviderSeasonId: latest.providerSeasonId,
      championshipYear: gap > 0 ? latest.championshipYear + gap : null,
      startsAt: gap > 0 ? yearsLater(latest.startsAt, gap) : null,
      endsAt: gap > 0 ? yearsLater(latest.endsAt, gap) : null,
    };
  }

  /**
   * Adds the Season after the league's latest, with its follow-up events sync in the same write.
   * 404 SPORT_LEAGUE_NOT_FOUND; 422 SPORT_LEAGUE_NOT_SYNCED for a league with no feed,
   * SEASON_DATES_INVALID when it does not end after it starts, SEASON_NOT_AFTER_LATEST when its
   * championship year or start is not after the latest Season's, SEASON_OVERLAPS when it starts
   * before the latest Season ends; 409 PROVIDER_SEASON_ID_TAKEN when
   * another Season has the provider id, SEASON_EXISTS when a Season written meanwhile took either.
   */
  async create(sportLeagueId: string, input: NextSeasonInput, userId: string): Promise<string> {
    const facts = await this.requireFacts(sportLeagueId);
    const mappingId = facts.selectedProviderMappingId;
    const syncStart = facts.selectedProviderSyncStart;
    if (mappingId === null || syncStart === null) {
      throw new SportCatalogError(`${facts.sportLeagueName} has no feed, so it takes no Season.`, 'SPORT_LEAGUE_NOT_SYNCED', 422);
    }
    if (input.endsAt.getTime() <= input.startsAt.getTime()) {
      throw new SportCatalogError('A Season must end after it starts.', 'SEASON_DATES_INVALID', 422);
    }
    // A Season is added at the end only: the championship year and the start order Seasons alike,
    // so no later Season's slots or contests are ever re-ordered under it.
    const [latest] = facts.seasons;
    if (facts.seasons.length > 0 && (input.championshipYear <= latest.championshipYear || input.startsAt.getTime() <= latest.startsAt.getTime())) {
      throw new SportCatalogError(
        `The next Season must come after ${latest.name}: a later championship year than ${latest.championshipYear} and a later start.`,
        'SEASON_NOT_AFTER_LATEST',
        422,
      );
    }
    // Nor may it start before the latest has ended: two Seasons under way at once would leave the
    // league's current Season (and so the team list its events sync reads) to the earlier of them.
    if (facts.seasons.length > 0 && input.startsAt.getTime() <= latest.endsAt.getTime()) {
      throw new SportCatalogError(
        `The next Season must start after ${latest.name} ends on ${latest.endsAt.toISOString()}.`,
        'SEASON_OVERLAPS',
        422,
      );
    }
    const holder = facts.seasons.find((season) => season.providerSeasonId === input.providerSeasonId);
    if (holder !== undefined) {
      throw new SportCatalogError(`${holder.name} already has provider season id ${input.providerSeasonId}.`, 'PROVIDER_SEASON_ID_TAKEN', 409);
    }

    const sportLeagueSeasonId = randomUUID();
    const currentSeasonId = await this.currentSeasonAfter(sportLeagueId, { id: sportLeagueSeasonId, startsAt: input.startsAt, endsAt: input.endsAt });
    const followUps = await this.deps.domainEvents.collect({ type: DomainEventType.SPORT_LEAGUE_SEASON_CREATED, sportLeagueId, sportLeagueSeasonId, syncStart });
    const outcome = await this.deps.seasons.createNextSeason({
      id: sportLeagueSeasonId,
      sportLeagueId,
      sportLeagueProviderMappingId: mappingId,
      ...input,
      ...(currentSeasonId === undefined ? {} : { currentSeasonId }),
      createdAt: this.deps.now(),
    }, followUps.jobs);
    if (outcome === 'CONFLICT') {
      throw new SportCatalogError(`A Season of ${facts.sportLeagueName} with that championship year or provider id was added meanwhile.`, 'SEASON_EXISTS', 409);
    }
    followUps.queued();
    this.deps.logger?.info(
      { action: 'sportLeagues.season.created', sportLeagueId, sportLeagueSeasonId, userId, championshipYear: input.championshipYear, providerSeasonId: input.providerSeasonId },
      'A root admin added a sport league\'s next Season',
    );
    return sportLeagueSeasonId;
  }

  /**
   * A root admin enters a Season's id at one of the league's provider leagues that has none for it
   * (#2596): a Season added by #1995 gets an id at the selected provider league only, and a re-map
   * onto another provider league refuses the switch (REMAP_MAPPING_MISSING) until the id is there.
   * The id is entered, never derived, and written once. 404 SPORT_LEAGUE_NOT_FOUND,
   * SPORT_LEAGUE_SEASON_NOT_FOUND for a Season not of the league, PROVIDER_LEAGUE_NOT_FOUND for a
   * provider league the league is not mapped to; 409 PROVIDER_SEASON_ID_SET when the Season has an
   * id there already, PROVIDER_SEASON_ID_TAKEN when another Season has that id there.
   */
  async addProviderSeasonId(
    sportLeagueId: string,
    sportLeagueSeasonId: string,
    input: { providerLeagueId: string; providerSeasonId: string },
    userId: string,
  ): Promise<string> {
    const facts = await this.deps.seasons.findSeasonProviderIdFacts({ sportLeagueId, sportLeagueSeasonId, ...input });
    if (facts === null) throw new SportCatalogError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    if (facts.seasonName === null) {
      throw new SportCatalogError(`${facts.sportLeagueName} has no Season ${sportLeagueSeasonId}.`, 'SPORT_LEAGUE_SEASON_NOT_FOUND', 404);
    }
    const mappingId = facts.sportLeagueProviderMappingId;
    if (mappingId === null) {
      throw new SportCatalogError(`${facts.sportLeagueName} is not mapped to provider league ${input.providerLeagueId}.`, 'PROVIDER_LEAGUE_NOT_FOUND', 404);
    }
    if (facts.providerSeasonIdThere !== null) {
      throw new SportCatalogError(`${facts.seasonName} already has id ${facts.providerSeasonIdThere} at that provider league.`, 'PROVIDER_SEASON_ID_SET', 409);
    }
    if (facts.holderName !== null) {
      throw new SportCatalogError(`${facts.holderName} already has provider season id ${input.providerSeasonId} there.`, 'PROVIDER_SEASON_ID_TAKEN', 409);
    }
    const added = await this.deps.seasons.addSeasonProviderId({ sportLeagueId, sportLeagueSeasonId, sportLeagueProviderMappingId: mappingId, providerSeasonId: input.providerSeasonId });
    if (added.outcome === 'CONFLICT') {
      throw new SportCatalogError(`An id for ${facts.seasonName}, or id ${input.providerSeasonId} for another Season, was added there meanwhile.`, 'PROVIDER_SEASON_ID_SET', 409);
    }
    this.deps.logger?.info(
      { action: 'sportLeagues.season.providerIdAdded', sportLeagueId, sportLeagueSeasonId, sportLeagueProviderMappingId: mappingId, userId, providerSeasonId: input.providerSeasonId },
      'A root admin entered a Season\'s id at a provider league',
    );
    return added.sportLeagueSeasonProviderMappingId;
  }

  private async requireFacts(sportLeagueId: string): Promise<NextSeasonFacts> {
    const facts = await this.deps.seasons.findNextSeasonFacts(sportLeagueId);
    if (facts === null) throw new SportCatalogError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    return facts;
  }

  /**
   * The league's current Season once the new one exists, by the one rule (`currentSeasonOf`), when
   * it moves: a Season already under way is current at once, not after the nightly recompute.
   */
  private async currentSeasonAfter(sportLeagueId: string, added: { id: string; startsAt: Date; endsAt: Date }): Promise<string | undefined> {
    const league = await this.deps.seasons.findCurrentSeasonFactsOfLeague(sportLeagueId);
    if (league === null) return undefined;
    const next = currentSeasonOf([...league.seasons, { ...added, hasSyncedEvent: false }], this.deps.now());
    return next === null || next === league.currentSeasonId ? undefined : next;
  }
}
