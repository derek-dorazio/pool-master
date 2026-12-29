/**
 * SeasonSlotStartService — a root admin's start for a Season slot whose feed sent none, or a day
 * only, where no Game can carry one (#3498; rules/domain-model-conventions-rules.md §17 *A fed value
 * and an admin's override*): a golf tournament or a race, whose Games are made only with its first
 * results. A Season slot's start has one order of sources: its placed Games' kickoffs where a Game
 * has one (`SeasonSlotDatesService`), else the feed's start for it (the events sync), with this
 * fill standing in for the fed start. A slot with a Game takes the Game's kickoff entry instead
 * (#3497), so the two never date one slot differently (`slotStartEntryRefusalOf`, the one offer rule).
 *
 * The fill is the slot's start, a time of day (DATE_TIME), written by the slot's start writer with
 * an AdminOverride on the Season slot in the same unit of work; its locks follow as for any start
 * (`EventDerivations.afterSlotStartEntered`). The feed's first timed start replaces it and closes the
 * override, flagged where it differs (`fedSlotStarts`); so does a placed Game's timed kickoff, the
 * slot's one source once it has one. A day only from either leaves the fill standing.
 *
 * The fact's lock is its Season's row (its policy's `lockScope`, the 12-22 lock-scope ruling): the
 * events sync writes a Season's slots together. An entry also takes the slot's event's lock, after
 * the Season's (`architecture-rules.md` §5, the lock order), which every writer of the event's Games
 * holds: so no Game is placed between the entry's check and its write, and a Game placed before it
 * is seen and the entry refused.
 */
import type { SeasonSlotStartTarget, SlotStartTargetsReads } from './slot-start-targets-reader';
import type { FastifyBaseLogger } from 'fastify';
import type { AdminOverrideRepository, ScopeLocks, SlotPlayReader, SlotStartFillEffect, SportEventRepository, SportLeagueSeasonRepository, SyncedSlotsWritten } from '@poolmaster/shared/db';
import {
  AdminOverrideFact,
  AdminOverrideLockScope,
  playKeepingFilledStart,
  slotStartEntryRefusalOf,
  SlotStartEntryRefusal,
  StartPrecision,
  type AdminOverrideSeasonSlotLocation,
  type FactSource,
  type ProviderSlotPlay,
  type StandingAdminOverride,
  type StartWithPrecision,
} from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import { AdminEntryRefusal, decideAdminEntry, type AdminEntryDecision, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import { AutoWriteDecision, decideAutoWrite, type AdminOverrideFlagRaise } from '../admin-overrides/decide-auto-write';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../admin-overrides/fact-policies';
import { SportEventError } from './errors';
import type { EventDerivations } from './event-derivations';
import { DomainEventType, type DomainEvents } from '../domain-events';
import type { EventLocksReads } from './event-locks-reader';
import { slotLockWithStart } from './lock-time-service';
import { requireYearOpen, type ChampionshipYearFrozenRead } from '../championship/year-open';

const SLOT_START = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.SEASON_SLOT_START];

type AdminSource = Extract<FactSource, { kind: 'ADMIN' }>;

/** What entering a Season slot's start does (#3498, consequence first, #3300): what the confirm words. */
export interface SeasonSlotStartConsequence {
  /** The contests run on the slot's event, which lock at `locksAt`; 0 while no event plays the slot. */
  contestCount: number;
  /** When the slot locks with the entered start, by the one lock rule; null while no event plays it. */
  locksAt: Date | null;
  /** Whether that is now or already past: the slot's contests lock at once. */
  locksAtOnce: boolean;
}

/** A root admin's start of a Season slot, as it was written. */
export interface SeasonSlotStartEntry {
  seasonSlotId: string;
  start: StartWithPrecision;
  adminOverrideId: string;
  consequence: SeasonSlotStartConsequence;
}

export interface SeasonSlotStartServiceDeps {
  /** Whether the row's championship year takes no change any more (#4017): nothing is offered then. */
  years: ChampionshipYearFrozenRead;
  seasons: Pick<SportLeagueSeasonRepository, 'writeSlotStart' | 'findSlotStartFacts' | 'findSlotLockTimes'>;
  /** The event on the slot, named before its lock is taken. */
  slotPlays: Pick<SlotPlayReader, 'findEventOnSlot' | 'findEventIdOnSlot'>;
  /** The slot with the event on it and whether a feed dates it. */
  slotTargets: Pick<SlotStartTargetsReads, 'findTarget'>;
  /** What the slot's lock is worked out from, for what a new start will do to it. */
  eventLocks: Pick<EventLocksReads, 'findSlotLocks'>;
  sportEvents: Pick<SportEventRepository, 'countContests'>;
  overrides: Pick<AdminOverrideRepository, 'standingOverride'>;
  entries: Pick<AdminOverrideEntries, 'lockFor' | 'record'>;
  /** The slot's event's lock, taken after its Season's: every writer of the event's Games holds it. */
  scopeLocks: Pick<ScopeLocks, 'lock'>;
  /** What follows the slot's dates moving (#3884): an event page shows its offer's slot's dates. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  /** What a new start moves in the slot's event (its locks, its tiebreaker games), in the write's unit of work (#3111). */
  derivations: Pick<EventDerivations, 'afterSlotStartEntered'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

const noSuchSlot = (id: string) => new SportEventError(`Season slot ${id} was not found.`, 'SEASON_SLOT_NOT_FOUND', 404);

/** The error each refusal of the one offer rule answers with. */
const REFUSALS: { readonly [Refusal in SlotStartEntryRefusal]: (seasonSlotId: string) => SportEventError } = {
  [SlotStartEntryRefusal.TEST_SLOT]: (id) => new SportEventError(`Season slot ${id} is a test slot: its dates are set with it.`, 'SEASON_SLOT_START_TEST_SLOT', 409),
  [SlotStartEntryRefusal.GAMES_PLACED]: (id) => new SportEventError(`Season slot ${id} has a Game placed: its start follows its Games, so enter the Game's kickoff.`, 'SEASON_SLOT_START_GAMES_PLACED', 409),
  [SlotStartEntryRefusal.NOT_SCHEDULED]: (id) => new SportEventError(`Season slot ${id} is under way, finished or cancelled.`, 'SEASON_SLOT_START_NOT_SCHEDULED', 409),
  [SlotStartEntryRefusal.FED]: (id) => new SportEventError(`Season slot ${id}'s start came from its feed with its time.`, 'SEASON_SLOT_START_FED', 409),
};

export class SeasonSlotStartService {
  constructor(private readonly deps: SeasonSlotStartServiceDeps) {}

  /**
   * What entering `startsAt` as the slot's start would do, refused as the entry would be. 404
   * SEASON_SLOT_NOT_FOUND; 409 as `enter`, CHAMPIONSHIP_YEAR_CLOSED (#4017) included.
   */
  async preview(seasonSlotId: string, startsAt: Date): Promise<SeasonSlotStartConsequence> {
    await requireYearOpen(this.deps.years, { seasonSlotId });
    const { target, entered } = await this.entryOf(seasonSlotId, startsAt);
    return this.consequenceOf(target, entered);
  }

  /**
   * Sets the slot's start to `startsAt`, a time of day, as the admin's fill with their note: the
   * start and its override in one unit of work, the Season's lock and then the slot's event's taken
   * first. Entering another start replaces the standing entry with a new one. 404
   * SEASON_SLOT_NOT_FOUND; 409 SEASON_SLOT_START_TEST_SLOT, SEASON_SLOT_START_GAMES_PLACED,
   * SEASON_SLOT_START_NOT_SCHEDULED, SEASON_SLOT_START_FED by the one offer rule, and
   * ADMIN_OVERRIDE_SAME_AS_FEED for the start it has. Answers the consequence `preview` offered.
   */
  async enter(seasonSlotId: string, startsAt: Date, source: AdminSource): Promise<SeasonSlotStartEntry> {
    const event = await this.deps.slotPlays.findEventOnSlot(seasonSlotId);
    const sportLeagueSeasonId = event?.sportLeagueSeasonId ?? (await this.deps.seasons.findSlotStartFacts([seasonSlotId])).at(0)?.sportLeagueSeasonId;
    if (sportLeagueSeasonId === undefined) throw noSuchSlot(seasonSlotId);
    // The Season's lock first, before the start is read (#3501): the events sync's write of the Season's slots waits for the entry, or the entry for it.
    const lock = await this.deps.entries.lockFor([AdminOverrideFact.SEASON_SLOT_START], { sportLeagueSeasonId });
    if (event !== null) await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: event.id });
    // Read again under the locks: what the entry decides on is what the writers before it left.
    const { target, entered, decision } = await this.entryOf(seasonSlotId, startsAt);
    const at = this.deps.now();
    await this.writeStart(target, entered);
    const consequence = await this.consequenceWritten(target, at);
    const override = await this.deps.entries.record(lock, { fact: AdminOverrideFact.SEASON_SLOT_START, subjectId: seasonSlotId }, decision, source, at);
    this.deps.logger?.info(
      { action: 'events.seasonSlotStart.enter', seasonSlotId, adminOverrideId: override.id, kind: override.kind, userId: source.userId, startsAt: startsAt.toISOString(), ...consequence },
      'A root admin entered a Season slot\'s start; the sync keeps it until the feed sends a timed one',
    );
    return { seasonSlotId, start: entered, adminOverrideId: override.id, consequence };
  }

  /**
   * Writes the slot's start in a root admin's name, null clearing it: what an override's actions
   * write it with (a removed fill clears it, and the events sync's next run writes what the feed
   * states). The override is the caller's. Writes nothing when the start is already that.
   */
  async writeByAdmin(where: AdminOverrideSeasonSlotLocation, value: StartWithPrecision | null, _source: AdminSource, _at: Date): Promise<void> {
    const slot = (await this.deps.seasons.findSlotStartFacts([where.seasonSlotId])).at(0);
    if (slot === undefined) throw noSuchSlot(where.seasonSlotId);
    if (value === null ? slot.start === null : slot.start !== null && SLOT_START.equal(value, slot.start)) return;
    await this.writeStart({ ...slot, sportEventId: await this.deps.slotPlays.findEventIdOnSlot(where.seasonSlotId) }, value);
  }

  /** The slot's start and end, and what they move, that slot's lock and the event's statuses: a start no earlier than the end it keeps. */
  private async writeStart(target: Pick<SeasonSlotStartTarget, 'seasonSlotId' | 'end' | 'sportEventId'>, start: StartWithPrecision | null): Promise<void> {
    const end = start === null || target.end === null || target.end.at.getTime() >= start.at.getTime() ? target.end : { at: start.at, precision: StartPrecision.DATE_TIME };
    // Each caller writes only a start that differs from the slot's: its dates moved (#3884).
    const followUps = await this.deps.domainEvents.collect({ type: DomainEventType.SEASON_SLOT_DATES_MOVED, seasonSlotIds: [target.seasonSlotId] });
    await this.deps.seasons.writeSlotStart({ seasonSlotId: target.seasonSlotId, start, end, jobs: followUps.jobs });
    followUps.queued();
    if (target.sportEventId !== null) await this.deps.derivations.afterSlotStartEntered({ sportEventId: target.sportEventId, seasonSlotId: target.seasonSlotId });
  }

  /** The slot, the entered start and the decision on it: refused by the one offer rule, then by the one decision of every admin entry. */
  private async entryOf(seasonSlotId: string, startsAt: Date): Promise<{ target: SeasonSlotStartTarget; entered: StartWithPrecision; decision: Extract<AdminEntryDecision, { refused: null }> }> {
    const target = await this.require(seasonSlotId);
    const standing = await this.deps.overrides.standingOverride({ fact: AdminOverrideFact.SEASON_SLOT_START, subjectId: seasonSlotId });
    const refusal = slotStartEntryRefusalOf({ ...target, startEntered: standing !== null });
    if (refusal !== null) throw REFUSALS[refusal](seasonSlotId);
    const entered = { at: startsAt, precision: StartPrecision.DATE_TIME };
    const decision = decideAdminEntry(SLOT_START, standing, target.start, entered, null);
    if (decision.refused === AdminEntryRefusal.FEED_STATES_IT) throw REFUSALS[SlotStartEntryRefusal.FED](seasonSlotId);
    if (decision.refused !== null) throw new SportEventError(`Season slot ${seasonSlotId} already starts then.`, 'ADMIN_OVERRIDE_SAME_AS_FEED', 409);
    return { target, entered, decision };
  }

  /** What the start does: the slot's lock with it, by the one lock rule, and the contests on its event. Two bounded reads, none without an event. */
  private async consequenceOf(target: SeasonSlotStartTarget, start: StartWithPrecision): Promise<SeasonSlotStartConsequence> {
    if (target.sportEventId === null) return { contestCount: 0, locksAt: null, locksAtOnce: false };
    const now = this.deps.now();
    const [event, contests] = await Promise.all([
      this.deps.eventLocks.findSlotLocks({ sportEventId: target.sportEventId, seasonSlotId: target.seasonSlotId }),
      this.deps.sportEvents.countContests([target.sportEventId]),
    ]);
    const lock = event === null ? null : slotLockWithStart(event, target.seasonSlotId, start, now);
    return {
      contestCount: contests.get(target.sportEventId) ?? 0,
      locksAt: lock?.locksAt ?? null,
      locksAtOnce: lock !== null && lock.locksAt.getTime() <= now.getTime(),
    };
  }

  /** What the start written did, as `consequenceOf` says it will: the lock its write left the slot with, and the contests on its event. */
  private async consequenceWritten(target: SeasonSlotStartTarget, at: Date): Promise<SeasonSlotStartConsequence> {
    if (target.sportEventId === null) return { contestCount: 0, locksAt: null, locksAtOnce: false };
    const [locks, contests] = await Promise.all([
      this.deps.seasons.findSlotLockTimes([target.seasonSlotId]),
      this.deps.sportEvents.countContests([target.sportEventId]),
    ]);
    const locksAt = locks.get(target.seasonSlotId) ?? null;
    return { contestCount: contests.get(target.sportEventId) ?? 0, locksAt, locksAtOnce: locksAt !== null && locksAt.getTime() <= at.getTime() };
  }

  private async require(seasonSlotId: string): Promise<SeasonSlotStartTarget> {
    const target = await this.deps.slotTargets.findTarget(seasonSlotId);
    if (target === null) throw noSuchSlot(seasonSlotId);
    return target;
  }
}

/** A slot's new start from its feed or its Games, with what the slot holds now. */
export interface FedSlotStart<Play> {
  seasonSlotId: string;
  /** The slot's start now: the fill's, while one stands. */
  stored: StartWithPrecision | null;
  play: Play;
}

/** What the feed's new starts do to the standing start fills they meet (#3498). */
export interface FedSlotStarts<Play> {
  /** What the write does to the fills, in its own transaction, each named by its slot. */
  effects: SlotStartFillEffect[];
  /** The replaced fills the findings list hears of after the write. */
  flags: AdminOverrideFlagRaise[];
  /** The fills the write closes: their open findings resolve after it. */
  closedOverrideIds: string[];
  /**
   * Each fill met, with what the write did to it (a sync's change rows) and the play the slot is
   * dated by: a fill a day only met keeps its start (`playKeepingFilledStart`). A slot no fill
   * stands on is not met, and writes its play as it came.
   */
  met: Array<{ overrideId: string; seasonSlotId: string; stored: StartWithPrecision | null; fed: StartWithPrecision; decision: AutoWriteDecision; play: Play }>;
}

/**
 * The one decision of a slot's new start against its standing start fill (#3498), for both its
 * writers: the events sync's fed start and `SeasonSlotDatesService`'s start from its Games, which
 * counts as the feed's timed start (the architecture verdict on #3498). By `decideAutoWrite`: a
 * timed start replaces the fill (flagged where it differs) or agrees with it, and closes it; a day
 * only leaves it standing, and the slot keeps the fill's start with an end no earlier
 * (`playKeepingFilledStart`). A slot with no fill is not met, and writes its play as it came. Pure.
 */
/**
 * The fills decided as they were written: a slot whose start moved under the writer was skipped
 * (`recordSyncedSlots`, #3909), so the fills met on it are neither replaced nor closed, and the
 * findings list hears of neither.
 */
export function fedSlotStartsWritten<Play>(decided: FedSlotStarts<Play>, written: SyncedSlotsWritten): FedSlotStarts<Play> {
  if (written.skippedSeasonSlotIds.length === 0) return decided;
  const skipped = new Set(written.skippedSeasonSlotIds);
  const skippedFills = new Set(decided.met.flatMap((met) => (skipped.has(met.seasonSlotId) ? [met.overrideId] : [])));
  return {
    effects: decided.effects.filter((effect) => !skipped.has(effect.seasonSlotId)),
    flags: decided.flags.filter(({ overrideId }) => !skippedFills.has(overrideId)),
    closedOverrideIds: decided.closedOverrideIds.filter((overrideId) => !skippedFills.has(overrideId)),
    met: decided.met.filter((met) => !skipped.has(met.seasonSlotId)),
  };
}

export function fedSlotStarts<Play extends Pick<ProviderSlotPlay, 'startsAt' | 'startsAtPrecision' | 'endsAt' | 'endsAtPrecision'>>(
  fills: readonly StandingAdminOverride[],
  starts: readonly FedSlotStart<Play>[],
): FedSlotStarts<Play> {
  const fillOf = new Map(fills.flatMap((fill) => (fill.fact === AdminOverrideFact.SEASON_SLOT_START ? [[fill.where.seasonSlotId, fill] as const] : [])));
  const decided: FedSlotStarts<Play> = { effects: [], flags: [], closedOverrideIds: [], met: [] };
  for (const { seasonSlotId, stored, play } of starts) {
    const fill = fillOf.get(seasonSlotId);
    if (fill === undefined) continue;
    const fed = { at: play.startsAt, precision: play.startsAtPrecision };
    const outcome = decideAutoWrite(SLOT_START, fill, stored, fed);
    if (outcome.effect !== null) decided.effects.push({ ...outcome.effect, seasonSlotId });
    if (outcome.effect?.effect === 'CLOSE') decided.closedOverrideIds.push(fill.id);
    if (outcome.flag !== null) decided.flags.push({ overrideId: fill.id, flag: outcome.flag });
    const kept = outcome.decision === AutoWriteDecision.KEEP_ENTRY && stored !== null ? playKeepingFilledStart(play, stored.at) : play;
    decided.met.push({ overrideId: fill.id, seasonSlotId, stored, fed, decision: outcome.decision, play: kept });
  }
  return decided;
}
