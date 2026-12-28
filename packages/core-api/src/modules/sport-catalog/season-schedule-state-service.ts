/**
 * SeasonScheduleStateService — the one owner of whether a Season's schedule is complete (#2644;
 * rules/domain-model-conventions-rules.md §17 *A fed value and an admin's override*). An all-slots
 * cup crowns only once its Season's schedule is complete (`CupService`), since a Season's slots can
 * be made as its feed names them, and no feed's list of events says the list is whole.
 *
 * A feed that states it writes it (the push provider's EVENTS document); otherwise a root admin
 * enters it as a fill (`AdminOverrideFact.SEASON_SCHEDULE_STATE`, keyed by the Season), and may
 * enter COMPLETE only: nothing reads an entered INCOMPLETE apart from none, and undo is the
 * override's Remove. Nothing works the fact out from slot definitions, counts or dates.
 *
 * Every write that changes the value raises SEASON_SCHEDULE_STATE_CHANGED in its unit of work, so a
 * Season stated complete after its last slot finished crowns its cups (`crownSeasonCupsHandler`).
 * The fact's lock is the Season's row (its policy's `lockScope`): an entry takes it before it reads.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { AdminOverrideRepository, CupRepository, SeasonScheduleStateFacts, SportLeagueSeasonRepository, UnitOfWork } from '@poolmaster/shared/db';
import { AdminEntryReach, AdminOverrideFact, SeasonScheduleState, type AdminOverrideSeasonLocation, type AdminOverrideSyncEffect, type EnterableFactsWrite, type FactSource, type StandingAdminOverride } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import { AdminEntryRefusal, decideAdminEntry, refusalError, type AdminEntryDecision, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import type { SeasonScheduleCompleteConsequence, SeasonScheduleEntryConsequence } from '../admin-overrides/admin-entry-consequence';
import { AutoWriteDecision, decideAutoWrite, type AutoWriteOutcome } from '../admin-overrides/decide-auto-write';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../admin-overrides/fact-policies';
import { standingOverridesToWrite } from '../admin-overrides/scope-locks';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { SportCatalogError } from './errors';
import type { ChampionshipYearFrozenRead } from '../championship/year-open';

const SCHEDULE_STATE = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.SEASON_SCHEDULE_STATE];

type AdminSource = Extract<FactSource, { kind: 'ADMIN' }>;
type FeedSource = Extract<FactSource, { kind: 'FEED' }>;

/** What a feed's statement of a Season's schedule did (#2644): the value before and after, and the standing override it met with its decision. */
export interface SeasonScheduleFeedWrite {
  from: SeasonScheduleState | null;
  to: SeasonScheduleState | null;
  /** The root admin's override standing on the Season when the feed stated it, and what the write did to it; null where none stood. */
  override: { id: string; outcome: AutoWriteOutcome } | null;
}

/** A Season's schedule state as a root admin reads it: the value, the override holding it, and what stating it complete would do. */
export interface SeasonScheduleStateView {
  scheduleState: SeasonScheduleState | null;
  /** The standing override holding it, a root admin's entry; null where the value (if any) is the feed's. */
  adminOverrideId: string | null;
  /** What stating it complete would do; null where that is not offered (it is COMPLETE, or the feed states INCOMPLETE). */
  completeConsequence: SeasonScheduleCompleteConsequence | null;
}

/** A root admin's statement that a Season's schedule is complete, as it was written. */
export interface SeasonScheduleCompleteEntry {
  scheduleState: typeof SeasonScheduleState.COMPLETE;
  adminOverrideId: string;
  /** What the entry did, as the Season member of every entry's one answer (#3284): the counts `read` offered. */
  entry: SeasonScheduleEntryConsequence;
}

export interface SeasonScheduleStateServiceDeps {
  /** Whether the row's championship year takes no change any more (#4017): nothing is offered then. */
  years: ChampionshipYearFrozenRead;
  seasons: Pick<SportLeagueSeasonRepository, 'findScheduleStateFacts' | 'findScheduleStates' | 'writeScheduleState'>;
  cups: Pick<CupRepository, 'countOpenAllSlotsCupsOfSeason'>;
  overrides: Pick<AdminOverrideRepository, 'standingOverride' | 'standingOverridesToWrite'>;
  entries: Pick<AdminOverrideEntries, 'lockFor' | 'record'>;
  unitOfWork: Pick<UnitOfWork, 'run'>;
  domainEvents: Pick<DomainEvents, 'collect'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

export class SeasonScheduleStateService {
  constructor(private readonly deps: SeasonScheduleStateServiceDeps) {}

  /**
   * The Season's schedule state, the override holding it and what stating it complete would do
   * (null once the Season's championship year is closing or settled, #4017).
   * 404 SPORT_LEAGUE_NOT_FOUND, SPORT_LEAGUE_SEASON_NOT_FOUND for a Season not of the league.
   */
  async read(sportLeagueId: string, sportLeagueSeasonId: string): Promise<SeasonScheduleStateView> {
    const season = await this.requireSeason(sportLeagueId, sportLeagueSeasonId);
    const standing = await this.standingOf(sportLeagueSeasonId);
    const decision = entryOf(standing, season);
    return {
      scheduleState: season.scheduleState,
      adminOverrideId: standing?.id ?? null,
      completeConsequence: decision.refused === null && !(await this.deps.years.isFrozen({ sportLeagueSeasonId })) ? await this.consequenceOf(sportLeagueSeasonId, season) : null,
    };
  }

  /**
   * A root admin states the Season's schedule complete, a fill with their note: the value and its
   * override in one unit of work, the Season's lock taken first. 404 SPORT_LEAGUE_NOT_FOUND,
   * SPORT_LEAGUE_SEASON_NOT_FOUND; 409 ADMIN_OVERRIDE_SAME_AS_FEED when it is COMPLETE already;
   * 409 SEASON_SCHEDULE_STATE_FED when the feed states INCOMPLETE (its document is then the way to
   * change it). Answers the consequence `read` offered, worked out by the same function.
   */
  async enterComplete(sportLeagueId: string, sportLeagueSeasonId: string, source: AdminSource): Promise<SeasonScheduleCompleteEntry> {
    // The Season's lock first, before the value is read (#3501): the feed's write of it waits for the entry, or the entry for it.
    const lock = await this.deps.entries.lockFor([AdminOverrideFact.SEASON_SCHEDULE_STATE], { sportLeagueSeasonId });
    const season = await this.requireSeason(sportLeagueId, sportLeagueSeasonId);
    const decision = entryOf(await this.standingOf(sportLeagueSeasonId), season);
    if (decision.refused !== null) {
      throw refusalError(decision.refused, {
        [AdminEntryRefusal.FEED_STATES_IT]: () => new SportCatalogError(`The feed states ${season.name}'s schedule is not complete: change it through the feed's document.`, 'SEASON_SCHEDULE_STATE_FED', 409),
        [AdminEntryRefusal.SAME_VALUE]: () => new SportCatalogError(`${season.name}'s schedule is complete already.`, 'ADMIN_OVERRIDE_SAME_AS_FEED', 409),
        [AdminEntryRefusal.REMOVE_TO_RESTORE]: () => new SportCatalogError(`${season.name}'s schedule entered is what removing its standing entry writes: remove the entry instead.`, 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE', 409),
      });
    }
    const consequence = await this.consequenceOf(sportLeagueSeasonId, season);
    const at = this.deps.now();
    await this.write({ sportLeagueId, sportLeagueSeasonId }, season.scheduleState, SeasonScheduleState.COMPLETE, source, at);
    const override = await this.deps.entries.record(lock, { fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, subjectId: sportLeagueSeasonId }, decision, source, at);
    this.deps.logger?.info(
      { action: 'sportLeagues.season.scheduleComplete', sportLeagueId, sportLeagueSeasonId, adminOverrideId: override.id, userId: source.userId, ...consequence },
      'A root admin stated a Season\'s schedule complete',
    );
    return { scheduleState: SeasonScheduleState.COMPLETE, adminOverrideId: override.id, entry: { reach: AdminEntryReach.SEASON_SCHEDULE, ...consequence } };
  }

  /**
   * What the feed states of the Season's schedule (#2644), decided against the root admin's
   * standing fill by the one decision of every automatic write (`decideAutoWrite`): with none
   * standing the feed's value is written when it differs; a fill the feed agrees with closes, and
   * one it differs from is replaced and flagged. A feed that does not say (null) changes nothing.
   * One unit of work: the Season's lock, the standing override read under it, the write. Answers
   * what it did, null when the feed did not say; the caller raises the override's findings after it.
   */
  async fromFeed(season: Pick<AdminOverrideSeasonLocation, 'sportLeagueId' | 'sportLeagueSeasonId'>, incoming: SeasonScheduleState | null, source: FeedSource): Promise<SeasonScheduleFeedWrite | null> {
    if (incoming === null) return null;
    const { sportLeagueSeasonId } = season;
    return this.deps.unitOfWork.run(async () => {
      const [standing = null] = await standingOverridesToWrite(this.deps.overrides, [AdminOverrideFact.SEASON_SCHEDULE_STATE], { sportLeagueSeasonId });
      const from = (await this.deps.seasons.findScheduleStates([sportLeagueSeasonId])).get(sportLeagueSeasonId);
      if (from === undefined) throw new SportCatalogError(`Season ${sportLeagueSeasonId} was not found.`, 'SPORT_LEAGUE_SEASON_NOT_FOUND', 404);
      const outcome = decideAutoWrite(SCHEDULE_STATE, standing, from, incoming);
      const effects = outcome.effect === null ? [] : [outcome.effect];
      const writes = outcome.decision === AutoWriteDecision.CLOSE_ENTRY_AND_WRITE || (outcome.decision === AutoWriteDecision.WRITE && from !== incoming);
      const to = writes ? incoming : from;
      if (writes || effects.length > 0) await this.write(season, from, to, source, this.deps.now(), effects);
      return { from, to, override: standing === null ? null : { id: standing.id, outcome } };
    });
  }

  /**
   * Writes the Season's schedule state in a root admin's name, null clearing it: what an override's
   * actions write it with (a removed fill clears it). The override is the caller's. Writes nothing
   * when the value is already that.
   */
  async writeByAdmin(where: AdminOverrideSeasonLocation, value: SeasonScheduleState | null, source: AdminSource, at: Date): Promise<void> {
    const states = await this.deps.seasons.findScheduleStates([where.sportLeagueSeasonId]);
    const from = states.get(where.sportLeagueSeasonId);
    if (from === undefined) throw new SportCatalogError(`Season ${where.sportLeagueSeasonId} was not found.`, 'SPORT_LEAGUE_SEASON_NOT_FOUND', 404);
    if (from === value) return;
    await this.write(where, from, value, source, at);
  }

  /**
   * The one write: the value and what it does to the standing override, with
   * SEASON_SCHEDULE_STATE_CHANGED's follow-ups when the value changes, in one write. A feed's write
   * that changes only the override (a fill it agrees with closes) raises no event.
   */
  private async write(season: Pick<AdminOverrideSeasonLocation, 'sportLeagueId' | 'sportLeagueSeasonId'>, from: SeasonScheduleState | null, to: SeasonScheduleState | null, source: AdminSource | FeedSource, at: Date, overrideEffects: readonly AdminOverrideSyncEffect[] = []): Promise<void> {
    const enterableFacts: EnterableFactsWrite = source.kind === 'FEED' ? { source, at, overrideEffects } : { source, at, overrideEffects: [] };
    if (from === to) {
      await this.deps.seasons.writeScheduleState({ sportLeagueSeasonId: season.sportLeagueSeasonId, scheduleState: to, enterableFacts }, []);
      return;
    }
    const followUps = await this.deps.domainEvents.collect({ type: DomainEventType.SEASON_SCHEDULE_STATE_CHANGED, sportLeagueId: season.sportLeagueId, sportLeagueSeasonId: season.sportLeagueSeasonId, from, to, changedAt: at });
    await this.deps.seasons.writeScheduleState({ sportLeagueSeasonId: season.sportLeagueSeasonId, scheduleState: to, enterableFacts }, followUps.jobs);
    followUps.queued();
  }

  /** What stating the Season complete does: two bounded counts. */
  private async consequenceOf(sportLeagueSeasonId: string, season: NonNullable<SeasonScheduleStateFacts['season']>): Promise<SeasonScheduleCompleteConsequence> {
    return { openCupCount: await this.deps.cups.countOpenAllSlotsCupsOfSeason(sportLeagueSeasonId), unfinishedSlotCount: season.unfinishedSlotCount };
  }

  private standingOf(sportLeagueSeasonId: string): Promise<StandingAdminOverride | null> {
    return this.deps.overrides.standingOverride({ fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, subjectId: sportLeagueSeasonId });
  }

  private async requireSeason(sportLeagueId: string, sportLeagueSeasonId: string): Promise<NonNullable<SeasonScheduleStateFacts['season']>> {
    const facts = await this.deps.seasons.findScheduleStateFacts(sportLeagueId, sportLeagueSeasonId);
    if (facts === null) throw new SportCatalogError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND', 404);
    if (facts.season === null) throw new SportCatalogError(`Sport league ${sportLeagueId} has no Season ${sportLeagueSeasonId}.`, 'SPORT_LEAGUE_SEASON_NOT_FOUND', 404);
    return facts.season;
  }
}

/** Whether a root admin's COMPLETE is taken now, by the one decision of every admin entry (`decideAdminEntry`). */
function entryOf(standing: StandingAdminOverride | null, season: Pick<NonNullable<SeasonScheduleStateFacts['season']>, 'scheduleState'>): AdminEntryDecision {
  return decideAdminEntry(SCHEDULE_STATE, standing, season.scheduleState, SeasonScheduleState.COMPLETE, null);
}
