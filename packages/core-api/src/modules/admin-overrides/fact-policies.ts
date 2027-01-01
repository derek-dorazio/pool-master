/**
 * Each fact a root admin may enter that an automatic writer also writes (#3281; rules/
 * domain-model-conventions-rules.md §17 *A fed value and an admin's override*): its policy, the
 * one form its value is stored in on an override (its codec), and its one equality. A fact with
 * no row here has no `AdminOverrideFact` value, so it can hold no override. This is a rule about
 * our own columns, not about a sport or a league. It is backend logic: the web is sent each
 * value's source and its allowed actions, never this table.
 */

import { z } from 'zod';
import { SyncSwitchOverrideOutcome } from '@poolmaster/contract';
import { AdminOverrideFact, AdminOverrideKind, AdminOverrideLockScope, GameSideStatus, gameScoreOf, MatchStatus, ParticipantStatus, PeriodKind, PeriodKindOrder, ProviderSyncKind, SeasonScheduleState, shootoutScoreOf, SportEventParticipantStatus, StartPrecision, type AdminOverrideStoredValue, type SportEventRoundMatchGame, type StartWithPrecision } from '@poolmaster/shared/domain';

/** What an admin may do to a fact a feed writes, and what the feed's later value does to the entry. */
export const AdminOverridePolicy = {
  /** An admin never writes it; the feed's value is always written. */
  FEED_ONLY: 'FEED_ONLY',
  /** An admin writes it only while the feed states none, or less than a full value; the feed's full value replaces the entry. */
  FILL: 'FILL',
  /** An admin writes it at any time, with a note; the feed's differing value is held out until it agrees or the admin removes the entry. */
  CORRECT: 'CORRECT',
} as const;
export type AdminOverridePolicy = (typeof AdminOverridePolicy)[keyof typeof AdminOverridePolicy];

/** One period's points for one side, named by its kind and number, never by its place in a list. */
export interface SidePeriodScore {
  kind: PeriodKind;
  periodNumber: number;
  score: number;
}

/**
 * One side's final score in a Game, and the kicks it scored in the shoot-out that settled a level
 * Game (null where none did): what the scoreboard shows for the side when the Game is over, and
 * what its feed sends with it.
 */
export interface SideFinalScore {
  score: number;
  shootoutScore: number | null;
}

/**
 * One competitor's round of stroke play in a FIELD Game (#3284): the strokes and to-par the feed or
 * the admin states, the holes played so far, and how the round ended (null while it is being
 * played). The four are one value: a corrected round is corrected whole.
 */
export interface StrokePlayRound {
  strokes: number;
  scoreToPar: number;
  thru: number | null;
  status: GameSideStatus | null;
}

/**
 * One runner's result in a race's FIELD Game (#3284): how its race ended, and its finishing place
 * (null for a runner that did not finish, or a finisher the feed has not placed yet). The two are
 * one value, everything the race feed states for a runner: a corrected result is corrected whole.
 */
export interface RaceResult {
  status: GameSideStatus;
  position: number | null;
}

/**
 * A field row's place in its event as its feed states it (#3284): the position (1 is best) and how
 * it is shown ("T3" when shared), one value. Worded once, by `scoreRankOf`.
 */
export interface FieldRowPlace {
  position: number;
  displayPosition: string;
}

/** The value of each fact, as its writer and the decision function hold it. */
export interface AdminOverrideFactValues {
  [AdminOverrideFact.GAME_KICKOFF]: StartWithPrecision;
  /** One side's whole set of period scores in one Game. */
  [AdminOverrideFact.GAME_PERIOD_SCORES]: readonly SidePeriodScore[];
  /** One side's final score in one Game. */
  [AdminOverrideFact.GAME_SIDE_SCORE]: SideFinalScore;
  /** One competitor's round of stroke play. */
  [AdminOverrideFact.STROKE_PLAY_ROUND]: StrokePlayRound;
  /** One runner's result in a race. */
  [AdminOverrideFact.RACE_RESULT]: RaceResult;
  /** One stat of a player's box score in one Game: its value. */
  [AdminOverrideFact.GAME_PLAYER_STAT]: number;
  /** A field row's ranking in its event (1 is best). */
  [AdminOverrideFact.FIELD_ROW_RANKING]: number;
  /** A field row's seed in its event. */
  [AdminOverrideFact.FIELD_ROW_SEED]: number;
  /** A field row's odds to win its event. */
  [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: number;
  /** A field row's status in its event. */
  [AdminOverrideFact.FIELD_ROW_STATUS]: SportEventParticipantStatus;
  /** A field row's place in its event, as its feed states it. */
  [AdminOverrideFact.FIELD_ROW_PLACE]: FieldRowPlace;
  /** Whether a Season's schedule is complete (#2644). */
  [AdminOverrideFact.SEASON_SCHEDULE_STATE]: SeasonScheduleState;
  /** A Season slot's start where no Game carries it (#3498), with how precise it is. */
  [AdminOverrideFact.SEASON_SLOT_START]: StartWithPrecision;
  /** A participant's name with its first and last names (#3285), as one value: the feed writes the three together. */
  [AdminOverrideFact.PARTICIPANT_NAME]: ParticipantName;
  /** A participant's nationality (#3285). */
  [AdminOverrideFact.PARTICIPANT_NATIONALITY]: string;
  /** A participant's status in its sport league (#3285). */
  [AdminOverrideFact.PARTICIPANT_STATUS]: ParticipantStatus;
  /** A field row's tier in one slot's tier set, by the tier's key (#3287): where in the tier the calculation orders it is not part of the value. */
  [AdminOverrideFact.SLOT_VALUATION_TIER]: string;
  /** A field row's price in one slot's tier set (#3287). */
  [AdminOverrideFact.SLOT_VALUATION_PRICE]: number;
  /** A sport event's own name, where the feed sets it (#3285). */
  [AdminOverrideFact.EVENT_NAME]: string;
  /** A sport event's venue (#3285). */
  [AdminOverrideFact.EVENT_VENUE]: string;
  /** A sport event's location (#3710). */
  [AdminOverrideFact.EVENT_LOCATION]: string;
  /** A Game's status, as far as an admin may enter one (#3284). */
  [AdminOverrideFact.GAME_STATUS]: MatchStatus;
  /** A week's poll (#3898): each ranked team with its rank, 1 the best. */
  [AdminOverrideFact.WEEK_POLL]: readonly WeekPollRank[];
}

/** One team's rank in a week's poll (#3898): the participant, and its rank, 1 the best; teams the poll ties share a rank. */
export interface WeekPollRank {
  participantId: string;
  rank: number;
}

/** The parts of a participant's name, each compared on its own (#3285). */
const PARTICIPANT_NAME_PARTS = ['name', 'firstName', 'lastName'] as const;

/**
 * A participant's name as one value (#3285): the name it is shown by, and its first and last
 * names where it has them (a player; a team has none). One fact, so a correction never leaves the
 * feed's first and last names disagreeing with the corrected name.
 */
export interface ParticipantName {
  name: string;
  firstName: string | null;
  lastName: string | null;
}

/** One fact's policy, codec and equality. */
export interface AdminOverrideFactPolicy<Value> {
  policy: AdminOverridePolicy;
  /**
   * The syncs that write the fact (#3288): a change of the provider any of them reads reaches the
   * fact's standing overrides. Most facts have one; a participant's facts (#3285) are written by
   * every sync that sends its league's participants (an event's field, a Season's teams, the roster).
   */
  syncKinds: readonly [ProviderSyncKind, ...ProviderSyncKind[]];
  /**
   * The scope the fact's feed writer works in (#3501): its lock is the one a root admin's action
   * on the fact and that writer's write step both take, and the scope the writer reads the fact's
   * standing overrides in, under that lock.
   */
  lockScope: AdminOverrideLockScope;
  /**
   * A fact written once because members pick on what it fixes (#3898; §17 *A fed value and an
   * admin's override*): a fill of it is held once written, as a correction is, so the feed's
   * differing value warns and is never written over it. Absent for every other fact.
   */
  heldOnceFilled?: true;
  /** Whether the value is a full one: a feed's value that is less (a day with no time) leaves a fill standing. */
  isFull(value: Value): boolean;
  /** The one equality: the feed's value against the stored one, and against the one an admin kept theirs over. */
  equal(a: Value, b: Value): boolean;
  /** The value in the form an override stores it. */
  toStored(value: Value): AdminOverrideStoredValue;
  /**
   * The value read back from the override with this id. A stored form this fact never writes is an
   * error naming that override, never a fallback or a skipped row: this codec is the one reader and
   * writer of an override's value columns.
   */
  fromStored(stored: AdminOverrideStoredValue, overrideId: string): Value;
}

/** A kickoff as an override stores it. */
const storedKickoff = z.object({ at: z.coerce.date(), precision: z.enum(StartPrecision) });

/**
 * A side's period scores as an override stores them. A number read back as text (`"27"`) is the
 * number: the one equality is over the value, never over how a document spelled it.
 */
const storedPeriodScores = z.array(z.object({ kind: z.enum(PeriodKind), periodNumber: z.coerce.number().int(), score: z.coerce.number().int() }));

/** A side's final score as an override stores it; a number read back as text is the number, as for period scores. */
const storedSideScore = z.object({ score: z.coerce.number().int(), shootoutScore: z.coerce.number().int().nullable() });

/** A stored value read by its fact's schema, or the error that names the override holding it. */
function readStored<Value>(schema: z.ZodType<Value>, fact: AdminOverrideFact, stored: AdminOverrideStoredValue, overrideId: string): Value {
  const read = schema.safeParse(stored);
  if (!read.success) throw new Error(`Admin override ${overrideId} holds a ${fact} value its codec cannot read: ${read.error.message}`);
  return read.data;
}

const kickoff: AdminOverrideFactPolicy<StartWithPrecision> = {
  policy: AdminOverridePolicy.FILL,
  // The event sync writes a Game's kickoff with its schedule.
  syncKinds: [ProviderSyncKind.EVENTS],
  lockScope: AdminOverrideLockScope.SPORT_EVENT,
  isFull: (value) => value.precision === StartPrecision.DATE_TIME,
  // The same instant at another precision is another value: a day is not that day's midnight kickoff.
  equal: (a, b) => a.at.getTime() === b.at.getTime() && a.precision === b.precision,
  toStored: (value) => ({ at: value.at.toISOString(), precision: value.precision }),
  fromStored: (stored, overrideId) => readStored(storedKickoff, AdminOverrideFact.GAME_KICKOFF, stored, overrideId),
};

const periodScores: AdminOverrideFactPolicy<readonly SidePeriodScore[]> = {
  policy: AdminOverridePolicy.CORRECT,
  // The score sync writes a side's period scores.
  syncKinds: [ProviderSyncKind.SCORES],
  lockScope: AdminOverrideLockScope.SPORT_EVENT,
  isFull: (value) => value.length > 0,
  // The whole set agrees or it does not: the same periods, each with the same points.
  equal: (a, b) => JSON.stringify(canonicalPeriods(a)) === JSON.stringify(canonicalPeriods(b)),
  toStored: (value) => canonicalPeriods(value).map(({ kind, periodNumber, score }) => ({ kind, periodNumber, score })),
  fromStored: (stored, overrideId) => canonicalPeriods(readStored(storedPeriodScores, AdminOverrideFact.GAME_PERIOD_SCORES, stored, overrideId)),
};

const sideScore: AdminOverrideFactPolicy<SideFinalScore> = {
  policy: AdminOverridePolicy.CORRECT,
  // The score sync writes a side's score in each Game, and a single game's final through its result.
  syncKinds: [ProviderSyncKind.SCORES],
  lockScope: AdminOverrideLockScope.SPORT_EVENT,
  // Any score the feed states is the whole value.
  isFull: () => true,
  // The same score with the same shoot-out: a final with kicks is another value than one without.
  equal: (a, b) => a.score === b.score && a.shootoutScore === b.shootoutScore,
  toStored: (value) => ({ score: value.score, shootoutScore: value.shootoutScore }),
  fromStored: (stored, overrideId) => readStored(storedSideScore, AdminOverrideFact.GAME_SIDE_SCORE, stored, overrideId),
};

/** A round of stroke play as an override stores it; a number read back as text is the number, as for period scores. */
const storedStrokePlayRound = z.object({
  strokes: z.coerce.number().int(),
  scoreToPar: z.coerce.number().int(),
  thru: z.coerce.number().int().nullable(),
  status: z.enum(GameSideStatus).nullable(),
});

const strokePlayRound: AdminOverrideFactPolicy<StrokePlayRound> = {
  policy: AdminOverridePolicy.CORRECT,
  // The score sync writes each competitor's rounds of a FIELD event.
  syncKinds: [ProviderSyncKind.SCORES],
  lockScope: AdminOverrideLockScope.SPORT_EVENT,
  // A round still being played is less than the whole round: a fill stands until the feed's round has ended.
  isFull: (value) => value.status !== null,
  equal: (a, b) => a.strokes === b.strokes && a.scoreToPar === b.scoreToPar && a.thru === b.thru && a.status === b.status,
  toStored: (value) => ({ strokes: value.strokes, scoreToPar: value.scoreToPar, thru: value.thru, status: value.status }),
  fromStored: (stored, overrideId) => readStored(storedStrokePlayRound, AdminOverrideFact.STROKE_PLAY_ROUND, stored, overrideId),
};

/** A runner's race result as an override stores it; a place read back as text is the number. */
const storedRaceResult = z.object({
  status: z.enum(GameSideStatus),
  position: z.coerce.number().int().nullable(),
});

const raceResult: AdminOverrideFactPolicy<RaceResult> = {
  policy: AdminOverridePolicy.CORRECT,
  // The score sync writes each runner's result in a race's sessions.
  syncKinds: [ProviderSyncKind.SCORES],
  lockScope: AdminOverrideLockScope.SPORT_EVENT,
  // A finisher not yet placed is less than the whole result: a fill stands until the feed places them.
  isFull: (value) => value.status !== GameSideStatus.FINISHED || value.position !== null,
  equal: (a, b) => a.status === b.status && a.position === b.position,
  toStored: (value) => ({ status: value.status, position: value.position }),
  fromStored: (stored, overrideId) => readStored(storedRaceResult, AdminOverrideFact.RACE_RESULT, stored, overrideId),
};

/** A whole number as an override stores it; one read back as text (`"3"`) is the number. */
const storedWholeNumber = z.coerce.number().int();

/**
 * One stat of a player's box score in one Game (#3284): the box score sync writes it, one row per
 * Game, player and stat, as the feed states it. A root admin corrects a value the feed has wrong,
 * or fills one it never sent; any stated value is the whole value.
 */
const gamePlayerStat: AdminOverrideFactPolicy<number> = {
  policy: AdminOverridePolicy.CORRECT,
  syncKinds: [ProviderSyncKind.BOX_SCORES],
  lockScope: AdminOverrideLockScope.SPORT_EVENT,
  isFull: () => true,
  equal: (a, b) => a === b,
  toStored: (value) => value,
  fromStored: (stored, overrideId) => readStored(storedWholeNumber, AdminOverrideFact.GAME_PLAYER_STAT, stored, overrideId),
};

/** A field row's number fact (#3286): fed by the field sync, a fill when a root admin enters it; any stated value is a full one. */
function fieldRowNumber(fact: AdminOverrideFact, schema: z.ZodType<number>): AdminOverrideFactPolicy<number> {
  return {
    policy: AdminOverridePolicy.FILL,
    syncKinds: [ProviderSyncKind.FIELD],
    lockScope: AdminOverrideLockScope.SPORT_EVENT,
    isFull: () => true,
    equal: (a, b) => a === b,
    toStored: (value) => value,
    fromStored: (stored, overrideId) => readStored(schema, fact, stored, overrideId),
  };
}

/** A field row's status (#3286): fed by the field sync, a correction when a root admin sets it. */
const fieldRowStatus: AdminOverrideFactPolicy<SportEventParticipantStatus> = {
  policy: AdminOverridePolicy.CORRECT,
  syncKinds: [ProviderSyncKind.FIELD],
  lockScope: AdminOverrideLockScope.SPORT_EVENT,
  isFull: () => true,
  equal: (a, b) => a === b,
  toStored: (value) => value,
  fromStored: (stored, overrideId) => readStored(z.enum(SportEventParticipantStatus), AdminOverrideFact.FIELD_ROW_STATUS, stored, overrideId),
};

/** A field row's place as an override stores it; a number read back as text is the number, as for period scores. */
const storedFieldRowPlace = z.object({ position: z.coerce.number().int(), displayPosition: z.string() });

/**
 * A field row's place in its event (#3284): written by the score sync where the feed states it (a
 * stroke play feed's leaderboard, #2352), a correction when a root admin enters it. Only where the
 * event's place is fed (`ScoringFamilyDefinition.feedStatesPlace`): a place worked out from results is never entered. Any
 * stated place is a full one; the same position shown another way ("3" against "T3") is another value.
 */
const fieldRowPlace: AdminOverrideFactPolicy<FieldRowPlace> = {
  policy: AdminOverridePolicy.CORRECT,
  syncKinds: [ProviderSyncKind.SCORES],
  lockScope: AdminOverrideLockScope.SPORT_EVENT,
  isFull: () => true,
  equal: (a, b) => a.position === b.position && a.displayPosition === b.displayPosition,
  toStored: (value) => ({ position: value.position, displayPosition: value.displayPosition }),
  fromStored: (stored, overrideId) => readStored(storedFieldRowPlace, AdminOverrideFact.FIELD_ROW_PLACE, stored, overrideId),
};

/**
 * Whether a Season's schedule is complete (#2644): written by the events sync from a provider that
 * states it, a fill when a root admin enters it. The sync writes it at Season level, apart from its
 * events' writes, so its lock is the Season's row. Any stated value is a full one.
 */
const seasonScheduleState: AdminOverrideFactPolicy<SeasonScheduleState> = {
  policy: AdminOverridePolicy.FILL,
  syncKinds: [ProviderSyncKind.EVENTS],
  lockScope: AdminOverrideLockScope.SEASON,
  isFull: () => true,
  equal: (a, b) => a === b,
  toStored: (value) => value,
  fromStored: (stored, overrideId) => readStored(z.enum(SeasonScheduleState), AdminOverrideFact.SEASON_SCHEDULE_STATE, stored, overrideId),
};

/**
 * A Season slot's start where no Game can carry it (#3498): written by the events sync from the
 * provider's start for the slot, a fill when a root admin enters it, which the feed's first timed
 * start (or a placed Game's timed kickoff, the slot's one source once it has one) replaces. A day
 * only is less than a full value, as for a kickoff. The sync writes a Season's slots together, at
 * Season level, so its lock is the Season's row (the 12-22 lock-scope ruling, #3501).
 */
const seasonSlotStart: AdminOverrideFactPolicy<StartWithPrecision> = {
  policy: AdminOverridePolicy.FILL,
  syncKinds: [ProviderSyncKind.EVENTS],
  lockScope: AdminOverrideLockScope.SEASON,
  isFull: (value) => kickoff.isFull(value),
  equal: (a, b) => kickoff.equal(a, b),
  toStored: (value) => kickoff.toStored(value),
  fromStored: (stored, overrideId) => readStored(storedKickoff, AdminOverrideFact.SEASON_SLOT_START, stored, overrideId),
};

/**
 * A field row's tier or price in a slot's tier set (#3287): written by the tiering or pricing
 * calculation, which re-runs with each field sync, and a correction when a root admin places the
 * row by hand, so the calculation's differing value is held out until it agrees or the admin
 * removes the entry. Written by the event's valuation run, so its lock is the event's.
 */
function slotValuation<Value extends string | number>(fact: AdminOverrideFact, schema: z.ZodType<Value>): AdminOverrideFactPolicy<Value> {
  return {
    policy: AdminOverridePolicy.CORRECT,
    // The field sync's write is followed by the valuation run that writes it (#1822).
    syncKinds: [ProviderSyncKind.FIELD],
    lockScope: AdminOverrideLockScope.SPORT_EVENT,
    isFull: () => true,
    equal: (a, b) => a === b,
    toStored: (value) => value,
    fromStored: (stored, overrideId) => readStored(schema, fact, stored, overrideId),
  };
}

/**
 * The syncs that send a sport league's participants (#3285): an event's field, a Season's teams
 * with its events, and the roster's players. Each writes a participant's name, nationality and
 * status as its feed states them, under the participants' own row locks, as nothing else is
 * common to the three.
 */
const PARTICIPANT_SYNC_KINDS = [ProviderSyncKind.FIELD, ProviderSyncKind.EVENTS, ProviderSyncKind.ROSTER] as const;

/** A participant's own fact (#3285): fed by its league's participant syncs, a correction when a root admin enters it. */
function participantFact<Value>(codec: Pick<AdminOverrideFactPolicy<Value>, 'equal' | 'toStored' | 'fromStored'>): AdminOverrideFactPolicy<Value> {
  return {
    policy: AdminOverridePolicy.CORRECT,
    syncKinds: PARTICIPANT_SYNC_KINDS,
    lockScope: AdminOverrideLockScope.PARTICIPANT,
    isFull: () => true,
    ...codec,
  };
}

/**
 * A sport event's own fact (#3285): written by its league's events sync in the event's own unit of
 * work, under the event's row lock. A correction where the feed states one, a fill where it states
 * none, by the one entry rule.
 */
function eventText(fact: typeof AdminOverrideFact.EVENT_NAME | typeof AdminOverrideFact.EVENT_VENUE | typeof AdminOverrideFact.EVENT_LOCATION): AdminOverrideFactPolicy<string> {
  return {
    policy: AdminOverridePolicy.CORRECT,
    syncKinds: [ProviderSyncKind.EVENTS],
    lockScope: AdminOverrideLockScope.SPORT_EVENT,
    isFull: () => true,
    equal: (a, b) => a === b,
    toStored: (value) => value,
    fromStored: (stored, overrideId) => readStored(z.string().min(1), fact, stored, overrideId),
  };
}

const participantNameSchema = z.object({ name: z.string().min(1), firstName: z.string().nullable(), lastName: z.string().nullable() });

/**
 * A Game's status (#3284): the score sync writes it from the feed's game state, and a root admin
 * corrects it, entering only a status of `ADMIN_ENTERED_GAME_STATUSES` (the one meaning the game
 * will not be played); in progress and completed follow from scores. Any stated status is a full one.
 */
const gameStatus: AdminOverrideFactPolicy<MatchStatus> = {
  policy: AdminOverridePolicy.CORRECT,
  syncKinds: [ProviderSyncKind.SCORES],
  lockScope: AdminOverrideLockScope.SPORT_EVENT,
  // A cancelled game its settled slot counted for nothing stays cancelled: putting it back on the schedule would reopen nothing.
  isFull: () => true,
  equal: (a, b) => a === b,
  toStored: (value) => value,
  fromStored: (stored, overrideId) => readStored(z.enum(MatchStatus), AdminOverrideFact.GAME_STATUS, stored, overrideId),
};

/** A week's poll as an override stores it: each ranked team by its participant id, with its rank. */
const storedWeekPoll = z.array(z.object({ participantId: z.string().min(1), rank: z.coerce.number().int().min(1) }));

/** A poll's ranks in one order, by rank and then participant id, so two polls compare rank by rank. */
export function weekPollInOrder(ranks: readonly WeekPollRank[]): WeekPollRank[] {
  return [...ranks].sort((a, b) => a.rank - b.rank || a.participantId.localeCompare(b.participantId));
}

/**
 * A week's poll (#3898): written by the events sync from the feed's poll, and a fill a root admin
 * enters where the feed sent none. Members pick on the ranked slate it sets, so it is written once
 * (#2165): a fill is held once written, and the feed's differing poll warns and is never written
 * over it. Written with the Season's slots, so its lock is the Season's. A poll is a full value:
 * its size is checked against the provider league's by the entry, as the sync's write cuts it.
 * Full means every rank from 1 to the poll size is held, skipping only the ranks a tie takes up as a
 * published poll does (1, 2, 2, 4): one row per team per week, a rank may repeat, so a tie at the
 * last rank ranks more teams than the poll size. The committed week 6 set's poll has no tie; the
 * rule is the AP poll's own ranking.
 */
const weekPoll: AdminOverrideFactPolicy<readonly WeekPollRank[]> = {
  policy: AdminOverridePolicy.FILL,
  heldOnceFilled: true,
  syncKinds: [ProviderSyncKind.EVENTS],
  lockScope: AdminOverrideLockScope.SEASON,
  isFull: () => true,
  equal: (a, b) => {
    if (a.length !== b.length) return false;
    const right = weekPollInOrder(b);
    return weekPollInOrder(a).every((rank, index) => {
      const other = right[index];
      return other !== undefined && rank.participantId === other.participantId && rank.rank === other.rank;
    });
  },
  toStored: (value) => weekPollInOrder(value).map(({ participantId, rank }) => ({ participantId, rank })),
  fromStored: (stored, overrideId) => readStored(storedWeekPoll, AdminOverrideFact.WEEK_POLL, stored, overrideId),
};

/** The one table: every enterable fact, exhaustively. */
export const ADMIN_OVERRIDE_FACT_POLICIES: { readonly [Fact in AdminOverrideFact]: AdminOverrideFactPolicy<AdminOverrideFactValues[Fact]> } = {
  [AdminOverrideFact.GAME_KICKOFF]: kickoff,
  [AdminOverrideFact.GAME_PERIOD_SCORES]: periodScores,
  [AdminOverrideFact.GAME_SIDE_SCORE]: sideScore,
  [AdminOverrideFact.STROKE_PLAY_ROUND]: strokePlayRound,
  [AdminOverrideFact.RACE_RESULT]: raceResult,
  [AdminOverrideFact.GAME_PLAYER_STAT]: gamePlayerStat,
  [AdminOverrideFact.FIELD_ROW_RANKING]: fieldRowNumber(AdminOverrideFact.FIELD_ROW_RANKING, storedWholeNumber),
  [AdminOverrideFact.FIELD_ROW_SEED]: fieldRowNumber(AdminOverrideFact.FIELD_ROW_SEED, storedWholeNumber),
  // Odds are a decimal (two places): the number, never its spelling.
  [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: fieldRowNumber(AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, z.coerce.number()),
  [AdminOverrideFact.FIELD_ROW_STATUS]: fieldRowStatus,
  [AdminOverrideFact.FIELD_ROW_PLACE]: fieldRowPlace,
  [AdminOverrideFact.SEASON_SCHEDULE_STATE]: seasonScheduleState,
  [AdminOverrideFact.SEASON_SLOT_START]: seasonSlotStart,
  // The three names compare as one triple, part by part: a name the feed agrees with but whose first or last name differs is still held out.
  [AdminOverrideFact.PARTICIPANT_NAME]: participantFact<ParticipantName>({
    equal: (a, b) => PARTICIPANT_NAME_PARTS.every((part) => a[part] === b[part]),
    toStored: ({ name, firstName, lastName }) => ({ name, firstName, lastName }),
    fromStored: (stored, overrideId) => readStored(participantNameSchema, AdminOverrideFact.PARTICIPANT_NAME, stored, overrideId),
  }),
  [AdminOverrideFact.PARTICIPANT_NATIONALITY]: participantFact<string>({
    equal: (a, b) => a === b,
    toStored: (value) => value,
    fromStored: (stored, overrideId) => readStored(z.string().min(1), AdminOverrideFact.PARTICIPANT_NATIONALITY, stored, overrideId),
  }),
  [AdminOverrideFact.PARTICIPANT_STATUS]: participantFact<ParticipantStatus>({
    equal: (a, b) => a === b,
    toStored: (value) => value,
    fromStored: (stored, overrideId) => readStored(z.enum(ParticipantStatus), AdminOverrideFact.PARTICIPANT_STATUS, stored, overrideId),
  }),
  [AdminOverrideFact.SLOT_VALUATION_TIER]: slotValuation(AdminOverrideFact.SLOT_VALUATION_TIER, z.string().min(1)),
  // A price is a decimal (two places): the number, never its spelling.
  [AdminOverrideFact.SLOT_VALUATION_PRICE]: slotValuation(AdminOverrideFact.SLOT_VALUATION_PRICE, z.coerce.number()),
  [AdminOverrideFact.EVENT_NAME]: eventText(AdminOverrideFact.EVENT_NAME),
  [AdminOverrideFact.EVENT_VENUE]: eventText(AdminOverrideFact.EVENT_VENUE),
  [AdminOverrideFact.EVENT_LOCATION]: eventText(AdminOverrideFact.EVENT_LOCATION),
  [AdminOverrideFact.GAME_STATUS]: gameStatus,
  [AdminOverrideFact.WEEK_POLL]: weekPoll,
};

/** The facts the syncs of these kinds write: a change of their provider reaches these facts' standing overrides (#3288). */
export function adminOverrideFactsWrittenBy(syncKinds: readonly ProviderSyncKind[]): AdminOverrideFact[] {
  return Object.values(AdminOverrideFact).filter((fact) => ADMIN_OVERRIDE_FACT_POLICIES[fact].syncKinds.some((kind) => syncKinds.includes(kind)));
}

/**
 * What the first sync from a new provider does to a standing override of this kind (#3288): what
 * any sync does (`decideAutoWrite`), since the override names no provider. A fill gives way to the
 * first full value, unless its fact is held once filled (a week's poll, #3898), when a differing
 * value is raised and never written; a correction is kept, a differing value held out on it.
 */
export function syncSwitchOutcomeOf(kind: AdminOverrideKind, fact: AdminOverrideFact): SyncSwitchOverrideOutcome {
  if (kind === AdminOverrideKind.CORRECTION) return SyncSwitchOverrideOutcome.CORRECTION_HOLDS_OUT_DIFFERING_FEED_VALUE;
  return ADMIN_OVERRIDE_FACT_POLICIES[fact].heldOnceFilled === true
    ? SyncSwitchOverrideOutcome.FILL_HELD_OVER_DIFFERING_FEED_VALUE
    : SyncSwitchOverrideOutcome.FILL_GIVES_WAY_TO_FULL_FEED_VALUE;
}

/** A side's periods in the one canonical order: by kind as played, then by number. */
function canonicalPeriods(periods: readonly SidePeriodScore[]): SidePeriodScore[] {
  return periods.map(({ kind, periodNumber, score }) => ({ kind, periodNumber, score })).sort((a, b) => PeriodKindOrder.orderIndex[a.kind] - PeriodKindOrder.orderIndex[b.kind] || a.periodNumber - b.periodNumber);
}

/** The periods whose points differ between two sets of a side's period scores, or that only one set has, in the canonical order. */
export function periodsThatDiffer(a: readonly SidePeriodScore[], b: readonly SidePeriodScore[]): Pick<SidePeriodScore, 'kind' | 'periodNumber'>[] {
  const scoreIn = (set: readonly SidePeriodScore[], period: Pick<SidePeriodScore, 'kind' | 'periodNumber'>) => set.find((each) => each.kind === period.kind && each.periodNumber === period.periodNumber)?.score ?? null;
  const every = canonicalPeriods([...a, ...b.filter((period) => scoreIn(a, period) === null)]);
  return every.filter((period) => scoreIn(a, period) !== scoreIn(b, period)).map(({ kind, periodNumber }) => ({ kind, periodNumber }));
}

/** A side's periods of play as the Game holds them, its shoot-out not being one; none played is no value. */
export function sidePeriodScoresOf(game: Pick<SportEventRoundMatchGame, 'sideResults'>, sideNumber: number): SidePeriodScore[] | null {
  const played = (game.sideResults.find((result) => result.sideNumber === sideNumber)?.periodScores ?? []).filter((period) => period.kind !== PeriodKind.SHOOTOUT);
  return played.length === 0 ? null : played;
}

/** A side's final score as the Game holds it, with its shoot-out kicks; none while it has no score. */
export function sideFinalScoreOf(game: Pick<SportEventRoundMatchGame, 'sideResults'>, sideNumber: number): SideFinalScore | null {
  const score = gameScoreOf(game, sideNumber);
  return score === null ? null : { score, shootoutScore: shootoutScoreOf(game, sideNumber) };
}
