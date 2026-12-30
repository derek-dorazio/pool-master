/**
 * SportEventRoundService — an event's round schedule (plans/124 §4.10): when each round
 * is played, independent of any participant's result in it.
 *
 * A new event's rounds are created with it (`createSchedules`), from a derived schedule or the
 * default, `dailyRoundSchedule`: sequential daily dates from the event's start, each editable
 * afterwards. `reschedule` and `shiftSchedule` only
 * move existing rounds; neither creates one.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { SportEventRoundCreate, SportEventRoundRepository, SportEventRoundSchedule } from '@poolmaster/shared/db';
import { MatchFormat, NO_ROUND_RESULTS, SportEventStatus, roundProgressOf, type RoundProgress, type SportEventRound, soleItem } from '@poolmaster/shared/domain';
import { SportEventError } from './errors';
import { requireYearOpen, type ChampionshipYearFrozenRead } from '../championship/year-open';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Which of the event's rounds a game is in, by its Season slot and the round it states within the
 * slot (#3653): the one step from a slot to a round, for every way a sync finds a game's slot.
 * - `NO_ROUND`: the slot plays none of the event's rounds;
 * - `ROUND`: the round, the slot's nth in round order;
 * - `ROUND_NOT_STATED`: the slot plays several rounds and the game names none of them;
 * - `NOT_IN_SLOT`: the game names a round the slot does not have (a one-round slot has only 1).
 */
export type SlotRound =
  | { kind: 'NO_ROUND' }
  | { kind: 'ROUND'; roundNumber: number }
  | { kind: 'ROUND_NOT_STATED'; roundsInSlot: number }
  | { kind: 'NOT_IN_SLOT'; roundsInSlot: number };

/** The event's rounds by Season slot, each slot's in round order: what `roundInSlot` answers from. */
export interface SlotRounds {
  roundInSlot(seasonSlotId: string, roundInPlace: number | undefined): SlotRound;
}

/**
 * An event's rounds by the Season slot each is played in (#3653). A round's own number within its
 * slot is its place among the slot's rounds in round order, from 1: rounds 3 to 9 of a slot are its
 * 1 to 7. A slot that plays one round needs no number, and takes only 1.
 */
export function slotRoundsOf(rounds: ReadonlyArray<Pick<SportEventRound, 'roundNumber' | 'slot'>>): SlotRounds {
  const bySlot = new Map<string, number[]>();
  for (const round of [...rounds].sort((left, right) => left.roundNumber - right.roundNumber)) {
    bySlot.set(round.slot.seasonSlotId, [...(bySlot.get(round.slot.seasonSlotId) ?? []), round.roundNumber]);
  }
  return {
    roundInSlot(seasonSlotId, roundInPlace) {
      const inSlot = bySlot.get(seasonSlotId) ?? [];
      if (inSlot.length === 0) return { kind: 'NO_ROUND' };
      if (roundInPlace === undefined) {
        const sole = soleItem(inSlot);
        return sole === undefined ? { kind: 'ROUND_NOT_STATED', roundsInSlot: inSlot.length } : { kind: 'ROUND', roundNumber: sole };
      }
      const roundNumber = inSlot.at(roundInPlace - 1);
      return roundNumber === undefined ? { kind: 'NOT_IN_SLOT', roundsInSlot: inSlot.length } : { kind: 'ROUND', roundNumber };
    },
  };
}

/** A round with where it stands (#1889): what the rounds read answers with. */
export type SportEventRoundView = SportEventRound & { progress: RoundProgress };

export interface SportEventRoundServiceDeps {
  /** Whether the row's championship year takes no change any more (#4017): each root admin write here is refused then (`requireYearOpen`). */
  years: ChampionshipYearFrozenRead;
  rounds: Pick<SportEventRoundRepository, 'countCalledOffRounds' | 'createMany' | 'findBySportEvent' | 'findResultFacts' | 'reschedule'>;
  logger?: FastifyBaseLogger;
}

/**
 * Owns an event's round schedule: creates it with the event and moves it; nothing else dates a
 * round.
 */
export class SportEventRoundService {
  constructor(private readonly deps: SportEventRoundServiceDeps) {}

  /**
   * The event's rounds as scheduled, for the provider sync to place games in.
   * Don't use for: showing how far each round has got. Use `listRoundViews`.
   */
  listRounds(sportEventId: string): Promise<SportEventRound[]> {
    return this.deps.rounds.findBySportEvent(sportEventId);
  }

  /**
   * The event's rounds, each with its status, result count and completion time read off its
   * results.
   * Don't use for: the schedule alone. Use `listRounds`.
   */
  async listRoundViews(sportEventId: string): Promise<SportEventRoundView[]> {
    const [rounds, facts] = await Promise.all([this.deps.rounds.findBySportEvent(sportEventId), this.deps.rounds.findResultFacts(sportEventId)]);
    return rounds.map((round) => ({ ...round, progress: roundProgressOf(facts.get(round.id) ?? NO_ROUND_RESULTS) }));
  }

  /**
   * Creates new events' round schedules, every event's in one insert (#1253). The events have no
   * rounds yet: an event is created with its schedule.
   */
  async createSchedules(schedules: ReadonlyArray<{ sportEventId: string; rounds: ReadonlyArray<Omit<SportEventRoundCreate, 'sportEventId'>> }>): Promise<void> {
    await this.deps.rounds.createMany(schedules.flatMap(({ sportEventId, rounds }) => rounds.map((round) => ({ sportEventId, ...round }))));
    this.deps.logger?.info(
      { sportEventIds: schedules.map(({ sportEventId }) => sportEventId), roundCount: schedules.reduce((total, { rounds }) => total + rounds.length, 0) },
      'Created round schedules for new events',
    );
  }

  /**
   * Adds the rounds a feed now states to events that have not started (#3653, `statedRoundCountOf`),
   * every event's in one insert: numbered on from each event's last round.
   */
  async addRounds(additions: ReadonlyArray<{ sportEventId: string; rounds: ReadonlyArray<Omit<SportEventRoundCreate, 'sportEventId'>> }>): Promise<void> {
    if (additions.length === 0) return;
    await this.deps.rounds.createMany(additions.flatMap(({ sportEventId, rounds }) => rounds.map((round) => ({ sportEventId, ...round }))));
    this.deps.logger?.info(
      { sportEventIds: additions.map(({ sportEventId }) => sportEventId), roundNumbers: additions.map(({ rounds }) => rounds.map((round) => round.roundNumber)) },
      'Added the rounds a feed now states to events not yet started',
    );
  }

  /** How many of each event's rounds are called off (#3679): an event with none is absent. */
  calledOffRoundCounts(sportEventIds: readonly string[]): Promise<Map<string, number>> {
    return this.deps.rounds.countCalledOffRounds(sportEventIds);
  }

  /** Moves every round, start and end, by `shiftMs`: the event's start date moved and its schedule moves with it. */
  async shiftSchedule(sportEventId: string, shiftMs: number): Promise<SportEventRound[]> {
    const existing = await this.deps.rounds.findBySportEvent(sportEventId);
    if (existing.length === 0) {
      return existing;
    }
    return this.writeSchedule(sportEventId, existing.map((round) => ({
      roundNumber: round.roundNumber,
      scheduledDate: new Date(round.scheduledDate.getTime() + shiftMs),
      scheduledEndAt: round.scheduledEndAt ? new Date(round.scheduledEndAt.getTime() + shiftMs) : null,
    })));
  }

  /**
   * A root admin records a rain delay or an irregular schedule. 404 ROUND_NOT_FOUND for a round the
   * event lacks; 409 CHAMPIONSHIP_YEAR_CLOSED once its championship year is closing or settled (#4017).
   * Don't use for: a schedule that moves with its event (`shiftSchedule`).
   */
  async reschedule(sportEventId: string, schedule: readonly SportEventRoundSchedule[]): Promise<SportEventRound[]> {
    await requireYearOpen(this.deps.years, { sportEventId });
    return this.writeSchedule(sportEventId, schedule);
  }

  /** Writes the rounds' dates and answers the event's rounds, for both ways a schedule moves. */
  private async writeSchedule(sportEventId: string, schedule: readonly SportEventRoundSchedule[]): Promise<SportEventRound[]> {
    const existing = new Set((await this.deps.rounds.findBySportEvent(sportEventId)).map((round) => round.roundNumber));
    const unknown = schedule.find((round) => !existing.has(round.roundNumber));
    if (unknown) {
      throw new SportEventError(
        `Sport event ${sportEventId} has no round ${unknown.roundNumber}.`,
        'ROUND_NOT_FOUND',
        404,
      );
    }
    await this.deps.rounds.reschedule(sportEventId, schedule);
    this.deps.logger?.info(
      { sportEventId, updatedRoundNumbers: schedule.map((round) => round.roundNumber) },
      'Rescheduled rounds',
    );
    return this.deps.rounds.findBySportEvent(sportEventId);
  }
}

/**
 * The rounds of a head-to-head event played in one slot (#3653): each at the slot's start, a fact
 * the model holds, until its first game is placed and dates it (`dateRoundsByKickoff`); never one a
 * day, which would be a made-up date.
 */
export function slotRoundSchedule(rounds: number, slotStart: Date, from = 1): SportEventRoundSchedule[] {
  return Array.from({ length: rounds - from + 1 }, (_, index) => ({ roundNumber: from + index, scheduledDate: slotStart }));
}

/**
 * Whether a feed's stated round count fits an event's slots (#2355, #3653): an event across several
 * head-to-head slots plays a round in each, so a count stated for it is its slot count or a mismatch.
 * Any other event plays the rounds its feed states.
 */
export function statedRoundsFitSlots(slots: ReadonlyArray<{ matchFormat: MatchFormat }>, stated: number | undefined): boolean {
  return stated === undefined || slots.length < 2 || !slots.every((slot) => slot.matchFormat === MatchFormat.HEAD_TO_HEAD) || stated === slots.length;
}

/**
 * What a feed's round count does to an event that already has its rounds (#3653), one rule for
 * every event, counting only the rounds not called off (#3679, `isRoundOfMatchesCalledOff`): the
 * same count agrees; more rounds on an event in one slot that has not started and called off none
 * are added there (`ADD`, numbered on from the last, dated as its rounds were made); anything else
 * (a count the slots do not fit, fewer rounds than count, more once it has started) is a mismatch,
 * raised and never reconciled. A count does not say which round a shortened event lost, so no round
 * is called off here: the feed names it, or a root admin cancels its Games, and then they agree.
 */
export type StatedRoundCount =
  | { kind: 'AGREES' }
  | { kind: 'ADD'; rounds: Array<Omit<SportEventRoundCreate, 'sportEventId'>> }
  | { kind: 'MISMATCH'; stated: number; held: number };

export function statedRoundCountOf(
  event: { roundCount: number; calledOffRounds: number; startDate: Date; status: SportEventStatus; slots: ReadonlyArray<{ seasonSlotId: string; startsAt: Date | null; matchFormat: MatchFormat }> },
  stated: number,
  now: Date,
): StatedRoundCount {
  const held = event.roundCount - event.calledOffRounds;
  if (!statedRoundsFitSlots(event.slots, stated)) return { kind: 'MISMATCH', stated, held };
  if (stated === held) return { kind: 'AGREES' };
  const onlySlot = soleItem(event.slots);
  const started = (event.status !== SportEventStatus.DRAFT && event.status !== SportEventStatus.SCHEDULED) || now.getTime() >= event.startDate.getTime();
  if (stated < held || event.calledOffRounds > 0 || onlySlot === undefined || started) return { kind: 'MISMATCH', stated, held };
  const schedule = onlySlot.matchFormat === MatchFormat.HEAD_TO_HEAD
    ? slotRoundSchedule(stated, onlySlot.startsAt ?? event.startDate, event.roundCount + 1)
    : dailyRoundSchedule(stated, event.startDate).slice(event.roundCount);
  return { kind: 'ADD', rounds: schedule.map((round) => ({ ...round, seasonSlotId: onlySlot.seasonSlotId })) };
}

/** The default schedule: rounds 1..`rounds` a day apart from `startDate`. */
export function dailyRoundSchedule(rounds: number, startDate: Date): SportEventRoundSchedule[] {
  return Array.from({ length: rounds }, (_, index) => ({
    roundNumber: index + 1,
    scheduledDate: new Date(startDate.getTime() + index * MS_PER_DAY),
  }));
}

/**
 * An event's rounds in its slots (#2006), its slots in play order: an event played in one slot
 * plays every round of `schedule` there (a golf tournament's four, a week's one); an event with
 * several plays a round in each, numbered in that order and dated by the slot, else by the
 * schedule's start.
 */
export function roundsInSlots(
  schedule: readonly SportEventRoundSchedule[],
  slots: ReadonlyArray<{ id: string; startsAt: Date | null; endsAt: Date | null }>,
): Array<Omit<SportEventRoundCreate, 'sportEventId'>> {
  if (slots.length === 0) throw new Error('An event is created on at least one Season slot.');
  // An event of one slot plays every round in it.
  const onlySlot = soleItem(slots);
  if (onlySlot !== undefined) return schedule.map((round) => ({ ...round, seasonSlotId: onlySlot.id }));
  const start = schedule.length === 0 ? null : new Date(Math.min(...schedule.map((round) => round.scheduledDate.getTime())));
  return slots.map((slot, index) => ({
    roundNumber: index + 1,
    scheduledDate: requiredDate(slot.startsAt ?? start, slot.id),
    scheduledEndAt: slot.endsAt,
    seasonSlotId: slot.id,
  }));
}

function requiredDate(date: Date | null, seasonSlotId: string): Date {
  if (date === null) throw new Error(`Season slot ${seasonSlotId} has no start, and the event no schedule to date its round by.`);
  return date;
}
