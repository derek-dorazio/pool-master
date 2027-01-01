/**
 * A root admin's override of a fact an automatic writer also writes (#3281, epic #3280;
 * rules/domain-model-conventions-rules.md §17 *A fed value and an admin's override*): what its
 * subject is, what a standing one looks like to the fact's writer, and what a sync's write does
 * to it. Each fact's policy, codec and equality are backend logic, in core-api
 * (`modules/admin-overrides/fact-policies.ts`); the web is sent each value's source and actions.
 */

import type { BackgroundJobStarter } from './background-jobs';
import type { OverrideFindingKind } from './provider-sync-finding-kind-definition';
import { AdminOverrideFact, AdminOverrideSubject, ProviderSyncFindingKind, type AdminOverrideCloseReason, type AdminOverrideKind, type AdminOverrideStatus, type EventName, type FactCalculation, type SportStat, type ProviderCode, type SlotKind } from '@poolmaster/contract';

/** A value as an override stores it: the fact's own stored form, written and read only by its codec. */
export type AdminOverrideStoredValue = string | number | boolean | null | readonly AdminOverrideStoredValue[] | { readonly [key: string]: AdminOverrideStoredValue | undefined };

/** The column of an override that holds its subject's id, one per kind of row an override hangs on. */
type AdminOverrideSubjectKey = 'sportEventRoundMatchGameId' | 'sportEventRoundMatchGameSideResultId' | 'sportEventRoundMatchGamePlayerStatId' | 'sportEventParticipantId' | 'sportLeagueSeasonId' | 'seasonSlotId' | 'participantId' | 'sportEventSlotParticipantValuationId' | 'sportEventId';

/**
 * Which of our rows each fact's override is keyed by: a kickoff by its Game, a side's period
 * scores, its final score, a competitor's round of stroke play and a runner's race result by that side's result in the Game, one stat of a
 * player's box score by the player's stat row in the Game (#3284), a field row's ranking, seed, odds, status and stated place by the
 * field row, whether a Season's schedule is complete by the Season (#2644), a Season slot's start
 * where no Game can carry it, and a week's poll (#3898), by the Season slot (#3498), a participant's name,
 * nationality and status by the participant (#3285), a field row's tier and price in a slot's tier set by its valuation in that set (#3287), an event's name and venue by the event (#3285). The subject follows from the fact and is never chosen by a caller. The database holds
 * the same pairing by check constraints, and a data integration test holds this table against them.
 */
export const ADMIN_OVERRIDE_FACT_SUBJECTS = {
  [AdminOverrideFact.GAME_KICKOFF]: AdminOverrideSubject.GAME,
  [AdminOverrideFact.GAME_PERIOD_SCORES]: AdminOverrideSubject.GAME_SIDE,
  [AdminOverrideFact.GAME_SIDE_SCORE]: AdminOverrideSubject.GAME_SIDE,
  [AdminOverrideFact.STROKE_PLAY_ROUND]: AdminOverrideSubject.GAME_SIDE,
  [AdminOverrideFact.RACE_RESULT]: AdminOverrideSubject.GAME_SIDE,
  [AdminOverrideFact.GAME_PLAYER_STAT]: AdminOverrideSubject.GAME_PLAYER_STAT,
  [AdminOverrideFact.FIELD_ROW_RANKING]: AdminOverrideSubject.FIELD_ROW,
  [AdminOverrideFact.FIELD_ROW_SEED]: AdminOverrideSubject.FIELD_ROW,
  [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: AdminOverrideSubject.FIELD_ROW,
  [AdminOverrideFact.FIELD_ROW_STATUS]: AdminOverrideSubject.FIELD_ROW,
  [AdminOverrideFact.FIELD_ROW_PLACE]: AdminOverrideSubject.FIELD_ROW,
  [AdminOverrideFact.SEASON_SCHEDULE_STATE]: AdminOverrideSubject.SEASON,
  [AdminOverrideFact.SEASON_SLOT_START]: AdminOverrideSubject.SEASON_SLOT,
  [AdminOverrideFact.PARTICIPANT_NAME]: AdminOverrideSubject.PARTICIPANT,
  [AdminOverrideFact.PARTICIPANT_NATIONALITY]: AdminOverrideSubject.PARTICIPANT,
  [AdminOverrideFact.PARTICIPANT_STATUS]: AdminOverrideSubject.PARTICIPANT,
  [AdminOverrideFact.SLOT_VALUATION_TIER]: AdminOverrideSubject.SLOT_VALUATION,
  [AdminOverrideFact.SLOT_VALUATION_PRICE]: AdminOverrideSubject.SLOT_VALUATION,
  [AdminOverrideFact.EVENT_NAME]: AdminOverrideSubject.EVENT,
  [AdminOverrideFact.EVENT_VENUE]: AdminOverrideSubject.EVENT,
  [AdminOverrideFact.EVENT_LOCATION]: AdminOverrideSubject.EVENT,
  [AdminOverrideFact.GAME_STATUS]: AdminOverrideSubject.GAME,
  [AdminOverrideFact.WEEK_POLL]: AdminOverrideSubject.SEASON_SLOT,
} as const satisfies { readonly [Fact in AdminOverrideFact]: AdminOverrideSubject };

/** The column of an override that holds each kind of subject's id: one nullable foreign key per subject. */
const ADMIN_OVERRIDE_SUBJECT_KEYS = {
  [AdminOverrideSubject.GAME]: 'sportEventRoundMatchGameId',
  [AdminOverrideSubject.GAME_SIDE]: 'sportEventRoundMatchGameSideResultId',
  [AdminOverrideSubject.GAME_PLAYER_STAT]: 'sportEventRoundMatchGamePlayerStatId',
  [AdminOverrideSubject.FIELD_ROW]: 'sportEventParticipantId',
  [AdminOverrideSubject.SEASON]: 'sportLeagueSeasonId',
  [AdminOverrideSubject.SEASON_SLOT]: 'seasonSlotId',
  [AdminOverrideSubject.PARTICIPANT]: 'participantId',
  [AdminOverrideSubject.SLOT_VALUATION]: 'sportEventSlotParticipantValuationId',
  [AdminOverrideSubject.EVENT]: 'sportEventId',
} as const satisfies { readonly [Subject in AdminOverrideSubject]: AdminOverrideSubjectKey };

/** The column that holds the id of an override's subject of this kind. */
export function adminOverrideSubjectColumnOf(subject: AdminOverrideSubject): AdminOverrideSubjectKey {
  return ADMIN_OVERRIDE_SUBJECT_KEYS[subject];
}

/** The column that holds the subject of an override of this fact. */
export function adminOverrideSubjectKeyOf(fact: AdminOverrideFact): AdminOverrideSubjectKey {
  return adminOverrideSubjectColumnOf(ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
}

/**
 * One of our rows that overrides hang on (#3284 slices 7+8): a Game side, a Game, a field row or a
 * Season, by its id. Every override of a fact of that row is one row a root admin reads and acts
 * on together (the grouped row of Findings and Overrides); findings stay one per fact.
 */
export interface AdminOverrideSubjectRef {
  subject: AdminOverrideSubject;
  subjectId: string;
}

/** The row an override hangs on: its fact's subject and the subject's id. */
export function adminOverrideSubjectRefOf(override: { fact: AdminOverrideFact; subjectId: string }): AdminOverrideSubjectRef {
  return { subject: ADMIN_OVERRIDE_FACT_SUBJECTS[override.fact], subjectId: override.subjectId };
}

/** The facts whose overrides hang on a row of this kind, in the facts' declared order; none for a kind no fact has. */
export function adminOverrideFactsOfSubject(subject: AdminOverrideSubject): AdminOverrideFact[] {
  return (Object.keys(ADMIN_OVERRIDE_FACT_SUBJECTS) as AdminOverrideFact[]).filter((fact) => ADMIN_OVERRIDE_FACT_SUBJECTS[fact] === subject);
}

/**
 * Groups items by the row their override hangs on, in the order each row is first met: the one
 * grouping the subject row reads, the Overrides list and the Findings list share, so a list and
 * its count never group differently.
 */
export function groupByAdminOverrideSubject<Item>(items: readonly Item[], subjectOf: (item: Item) => AdminOverrideSubjectRef): Array<{ subject: AdminOverrideSubjectRef; items: [Item, ...Item[]] }> {
  return groupInFirstMetOrder(items, subjectOf);
}

/**
 * The Findings rows a list of findings makes (#3284 slices 7+8): every finding about an override
 * joins the one row of the row its override hangs on, however many of that row's facts it has
 * findings about, and any other finding is a row of its own, in the order each row is first met.
 * The one function the Findings list and its count of what needs action share, so a row is
 * counted once.
 */
export function groupFindingsIntoRows<Finding extends { adminOverride: { fact: AdminOverrideFact; subjectId: string } | null }>(findings: readonly Finding[]): Array<{ overrideRow: AdminOverrideSubjectRef | null; findings: [Finding, ...Finding[]] }> {
  return groupInFirstMetOrder(findings, ({ adminOverride }): AdminOverrideSubjectRef | null => (adminOverride === null ? null : adminOverrideSubjectRefOf(adminOverride)))
    .map(({ subject, items }) => ({ overrideRow: subject, findings: items }));
}

/** Groups items by row in the order each row is first met; an item with no row is a group of its own. */
function groupInFirstMetOrder<Item, Ref extends AdminOverrideSubjectRef | null>(items: readonly Item[], subjectOf: (item: Item) => Ref): Array<{ subject: Ref; items: [Item, ...Item[]] }> {
  const groups: Array<{ subject: Ref; items: [Item, ...Item[]] }> = [];
  const bySubject = new Map<AdminOverrideSubject, Map<string, [Item, ...Item[]]>>();
  for (const item of items) {
    const subject = subjectOf(item);
    if (subject === null) {
      groups.push({ subject, items: [item] });
      continue;
    }
    const ofKind = bySubject.get(subject.subject) ?? new Map<string, [Item, ...Item[]]>();
    bySubject.set(subject.subject, ofKind);
    const group = ofKind.get(subject.subjectId);
    if (group !== undefined) group.push(item);
    else {
      const started: [Item, ...Item[]] = [item];
      ofKind.set(subject.subjectId, started);
      groups.push({ subject, items: started });
    }
  }
  return groups;
}

/** One fact of one of our rows: what an override is about. */
export type AdminOverrideKey = {
  [Fact in AdminOverrideFact]: { fact: Fact; subjectId: string };
}[AdminOverrideFact];

/** The key of an override, as the reads and the open take it. */
export function adminOverrideKeyOf(override: { fact: AdminOverrideFact; subjectId: string }): AdminOverrideKey {
  switch (override.fact) {
    case AdminOverrideFact.GAME_KICKOFF: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.GAME_PERIOD_SCORES: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.GAME_SIDE_SCORE: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.STROKE_PLAY_ROUND: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.RACE_RESULT: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.GAME_PLAYER_STAT: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.FIELD_ROW_RANKING: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.FIELD_ROW_SEED: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.FIELD_ROW_STATUS: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.FIELD_ROW_PLACE: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.SEASON_SCHEDULE_STATE: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.SEASON_SLOT_START: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.PARTICIPANT_NAME: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.PARTICIPANT_NATIONALITY: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.PARTICIPANT_STATUS: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.SLOT_VALUATION_TIER: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.SLOT_VALUATION_PRICE: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.EVENT_NAME: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.EVENT_VENUE: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.EVENT_LOCATION: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.GAME_STATUS: return { fact: override.fact, subjectId: override.subjectId };
    case AdminOverrideFact.WEEK_POLL: return { fact: override.fact, subjectId: override.subjectId };
  }
}

/**
 * Where an override's value is when its subject is a row of an event (#3286): the members of
 * `AdminOverrideLocation` that have an event. What a function that needs the event (a Sync now of
 * it, its bracket, its re-settle) takes, so an override with no event does not compile there.
 */
export type AdminOverrideEventLocation =
  /** A Game's own fact (its kickoff). */
  | { subject: typeof AdminOverrideSubject.GAME; sportEventId: string; gameId: string }
  /** A fact of one side's result in a Game (its period scores): keyed by the side result, linked by its Game and side. */
  | { subject: typeof AdminOverrideSubject.GAME_SIDE; sportEventId: string; gameId: string; sideNumber: number }
  /** One stat of a player's box score in a Game (#3284): keyed by the stat row, linked by its Game, its player and the stat. */
  | { subject: typeof AdminOverrideSubject.GAME_PLAYER_STAT; sportEventId: string; gameId: string; participantId: string; stat: SportStat }
  /** A fact of one row of an event's field. */
  | { subject: typeof AdminOverrideSubject.FIELD_ROW; sportEventId: string; sportEventParticipantId: string }
  /**
   * A fact of a field row's valuation in one slot's tier set (its tier, its price, #3287): keyed by
   * the valuation, linked by its field row and the Season slot whose set it is in.
   */
  | { subject: typeof AdminOverrideSubject.SLOT_VALUATION; sportEventId: string; sportEventParticipantId: string; seasonSlotId: string; valuationId: string }
  /** The event's own fact (its name, its venue, #3285), with its league, whose events sync writes it. */
  | { subject: typeof AdminOverrideSubject.EVENT; sportEventId: string; sportLeagueId: string };

/** Where an override's value is when its subject is a Season (#2644): in no event. */
export type AdminOverrideSeasonLocation = { subject: typeof AdminOverrideSubject.SEASON; sportLeagueId: string; sportLeagueSeasonId: string };

/** Where an override's value is when its subject is a sport league's participant (#3285): in no event and no Season. */
export type AdminOverrideParticipantLocation = { subject: typeof AdminOverrideSubject.PARTICIPANT; sportLeagueId: string; participantId: string };

/**
 * Where an override's value is when its subject is a Season slot (#3498): in no event, as the
 * events sync writes a slot's start at Season level, before any event plays it.
 */
export type AdminOverrideSeasonSlotLocation = { subject: typeof AdminOverrideSubject.SEASON_SLOT; sportLeagueId: string; sportLeagueSeasonId: string; seasonSlotId: string };

/**
 * Where an override's value is, by the kind of row its subject is (#3286): the ids a reader links
 * out by and a fact's access reads the value by. Built by the override's owner from whichever
 * subject key is set; a caller never stores or chooses it. A Season's fact (#2644) and a
 * participant's (#3285) are in no event.
 */
export type AdminOverrideLocation = AdminOverrideEventLocation | AdminOverrideSeasonLocation | AdminOverrideSeasonSlotLocation | AdminOverrideParticipantLocation;

/**
 * Where an override's value is, with what a list names its place by (#2644): an event's shown name
 * for a subject in an event, a Season's name for a Season's, a participant's name for a
 * participant's (#3285). Built by the override's owner, which reads the names with the overrides.
 */
export type AdminOverrideNamedLocation =
  | (AdminOverrideEventLocation & { sportEventName: EventName })
  | (AdminOverrideSeasonLocation & { sportLeagueSeasonName: string })
  /** A Season slot by its Season's name and its own, as a finding names its slot. */
  | (AdminOverrideSeasonSlotLocation & { sportLeagueSeasonName: string; seasonSlot: AdminOverrideNamedSeasonSlot })
  | (AdminOverrideParticipantLocation & { participantName: string });

/** A Season slot as a list of overrides names it: the league's proper name for it, or the word for its kind. */
export interface AdminOverrideNamedSeasonSlot {
  /** The league's proper name for the slot, or a test slot's label; null: screens use the word for its kind. */
  name: string | null;
  slotKind: SlotKind;
  weekNumber: number | null;
}

/**
 * The scope a fact's feed writer works in, whose lock a root admin's action on the fact and that
 * writer's write step both take (#3501; rules/domain-model-conventions-rules.md §17 item 4), so
 * the two never interleave. Each fact names its scope once, in the fact policy table.
 */
export const AdminOverrideLockScope = {
  /** The fact's writer writes one sport event at a time (its field, its Games' kickoffs and scores): the event's row. */
  SPORT_EVENT: 'SPORT_EVENT',
  /**
   * The fact's writer writes a Season's own facts, apart from its events' writes: the Season's row.
   * Whether its schedule is complete (#2644), and its slots' starts where no Game carries them
   * (#3498), which the events sync writes for the whole Season at once.
   */
  SEASON: 'SEASON',
  /**
   * The fact's writers each write some of a league's participants, at three scopes (an event's
   * field, a Season's teams, the league's roster), so nothing is common to them but the row (#3285):
   * the participants' rows, taken in id order.
   */
  PARTICIPANT: 'PARTICIPANT',
} as const;
export type AdminOverrideLockScope = (typeof AdminOverrideLockScope)[keyof typeof AdminOverrideLockScope];

/** One scope to lock: its kind and the row it locks. */
export type AdminOverrideScope =
  | { kind: typeof AdminOverrideLockScope.SPORT_EVENT; sportEventId: string }
  | { kind: typeof AdminOverrideLockScope.SEASON; sportLeagueSeasonId: string }
  /** A root admin's entry or action takes one participant's row; a feed's write step every existing participant it writes. */
  | { kind: typeof AdminOverrideLockScope.PARTICIPANT; participantIds: readonly string[] };

/** An override's location of one kind of subject. */
export type AdminOverrideLocationOf<Subject extends AdminOverrideSubject> = AdminOverrideLocationBySubject[Subject];

/** The facts whose override is keyed by one of the named kinds of subject, read from the fact table. */
export type AdminOverrideFactsOf<Subject extends AdminOverrideSubject> = {
  [Fact in AdminOverrideFact]: (typeof ADMIN_OVERRIDE_FACT_SUBJECTS)[Fact] extends Subject ? Fact : never;
}[AdminOverrideFact];

/** Each kind of subject's location, looked up by subject so a narrower set of facts reads a location of the same type. */
type AdminOverrideLocationBySubject = { [Subject in AdminOverrideSubject]: Extract<AdminOverrideLocation, { subject: Subject }> };

/**
 * A fact with where its value is, the location always of the fact's own subject (#3492): a
 * kickoff at a Game, a side's scores at a Game side, a field row's facts at the field row. Every
 * override is built on it, so a record pairing a fact with another kind of location does not
 * compile. `Fact` narrows it to some facts, as one fact's access is handed them.
 */
export type AdminOverrideFactAt<Fact extends AdminOverrideFact = AdminOverrideFact> = {
  [F in Fact]: { fact: F; where: AdminOverrideLocationOf<(typeof ADMIN_OVERRIDE_FACT_SUBJECTS)[F]> };
}[Fact];

/** What every override carries beside its fact and location. */
interface StandingAdminOverrideFields {
  id: string;
  kind: AdminOverrideKind;
  status: Exclude<AdminOverrideStatus, typeof AdminOverrideStatus.CLOSED>;
  /** The row it is keyed by: the Game for a kickoff, the Game side result for a side's period scores or final score, the field row for a field row's facts, the Season for a Season's, the participant for a participant's, the valuation for a tier or price. */
  subjectId: string;
  enteredByUserId: string | null;
  enteredAt: Date;
  note: string;
  /** The feed's value a root admin decided against; null unless it was ever kept over the feed. */
  keptAgainstFeedValue: AdminOverrideStoredValue | null;
  /** What the feed last said while the correction held it out; null until a sync holds one out. */
  heldFeedValue: AdminOverrideStoredValue | null;
  heldFeedValueAt: Date | null;
}

/**
 * An override that stands (OPEN or KEPT_OVER_FEED), as its fact's writer and the admin entry read
 * it; `where` holds the ids of its subject a sync batch groups by and a reader links out by.
 */
export type StandingAdminOverride<Fact extends AdminOverrideFact = AdminOverrideFact> = StandingAdminOverrideFields & AdminOverrideFactAt<Fact>;

/** What a record carries beside its fact and location. */
interface AdminOverrideRecordFields extends Omit<StandingAdminOverrideFields, 'status'> {
  status: AdminOverrideStatus;
  /** Who entered it, named as screens name a person; null when that account is gone. */
  enteredBy: BackgroundJobStarter | null;
  closeReason: AdminOverrideCloseReason | null;
  /** What it held when it closed and the fact's column stopped holding it; null while it stands, and when the feed came to agree. */
  closedValue: AdminOverrideStoredValue | null;
}

/**
 * One override, standing or closed, as a root admin's action on it reads it (#3281): where its
 * value lives, what the feed last said against it, and what it held when it closed.
 */
export type AdminOverrideRecord<Fact extends AdminOverrideFact = AdminOverrideFact> = AdminOverrideRecordFields & AdminOverrideFactAt<Fact>;

/**
 * What one automatic write does to the standing override of the value it reached, written by the
 * override's owner in the write's own transaction. A write that leaves the override as it is
 * (the feed sent nothing, or less than a full value) has no effect to record.
 */
export type AdminOverrideSyncEffect =
  /** The feed's differing value is held out: recorded on the override, which goes back to OPEN when it was kept against another value. */
  | { overrideId: string; effect: 'HOLD'; heldFeedValue: AdminOverrideStoredValue; reopens: boolean }
  /** The feed's value now stands: the override closes, carrying what it held when the feed's value replaced it. */
  | { overrideId: string; effect: 'CLOSE'; reason: typeof AdminOverrideCloseReason.FEED_STATED | typeof AdminOverrideCloseReason.FEED_AGREED; closedValue: AdminOverrideStoredValue | null };

/**
 * Who writes a fact a root admin may also enter: the one required argument of such a fact's
 * writer, so a write that does not say who it is does not compile. A feed's write and a
 * calculation's (SYSTEM, #3287: the tiering and pricing of a field) are decided against the
 * standing override (`decideAutoWrite`); an admin's write opens or replaces one.
 */
export type FactSource =
  | { kind: 'FEED'; providerCode: ProviderCode }
  | { kind: 'SYSTEM'; calculation: FactCalculation }
  | { kind: 'ADMIN'; userId: string; note: string }
  | UnfedFactSource;

/**
 * A root admin writing a fact of a subject no feed writes (#3285): a participant added by hand,
 * with no provider mapping. Nothing is corrected, so the write needs no note and opens no
 * override, which could never close. Made only by the owner of whether a feed writes the subject
 * (`participantAddedByOf` for a participant).
 */
export interface UnfedFactSource {
  kind: 'UNFED';
  userId: string;
}

/** The sources an automatic writer writes as, whose writes are decided against the standing overrides: a feed and a calculation. */
export type AutomaticFactSource = Extract<FactSource, { kind: 'FEED' | 'SYSTEM' }>;

/**
 * The enterable facts one write command carries: who writes them, when, and what the write does
 * to the standing overrides of the values it reached. Only an automatic write (a feed's, a
 * calculation's) has effects: an admin's entry opens and closes overrides through the override
 * repository in the same unit of work.
 */
export type EnterableFactsWrite =
  | { source: AutomaticFactSource; at: Date; overrideEffects: readonly AdminOverrideSyncEffect[] }
  | { source: Exclude<FactSource, AutomaticFactSource>; at: Date; overrideEffects: readonly [] };

/** A feed's source: the provider whose value is written. */
export type FeedFactSource = Extract<FactSource, { kind: 'FEED' }>;

/** A root admin's source: who entered the value, and their note (#3870: every hand entry, on every event). */
export type AdminFactSource = Extract<FactSource, { kind: 'ADMIN' }>;

/** A calculation's source: which calculation wrote the value (#3287). */
export type SystemFactSource = Extract<FactSource, { kind: 'SYSTEM' }>;

/** A source that writes by hand (a root admin, a test event's writer): its write meets no override it did not open itself. */
export type HandFactSource = Exclude<FactSource, AutomaticFactSource>;

/** An automatic write's command: a feed's or a calculation's, with what it does to the overrides it reached. */
export type AutomaticFactsWrite = Extract<EnterableFactsWrite, { source: AutomaticFactSource }>;

/** A feed's write command: the provider's values, with what they do to the overrides they reached. */
export type FedFactsWrite = { source: FeedFactSource; at: Date; overrideEffects: readonly AdminOverrideSyncEffect[] };

/** A calculation's write command (#3287): the values it worked out, with what they do to the overrides they reached. */
export type CalculatedFactsWrite = { source: SystemFactSource; at: Date; overrideEffects: readonly AdminOverrideSyncEffect[] };

/**
 * A write of enterable facts that meets no standing override, so has no effect on one: a root
 * admin's entry (whose override the entry writes itself), a test event's, or the feed's value a
 * removed correction held out (#3502), written once the override has closed.
 */
export function unheldFactsWriteOf(source: FactSource, at: Date): EnterableFactsWrite {
  return source.kind === 'FEED' || source.kind === 'SYSTEM' ? { source, at, overrideEffects: [] } : { source, at, overrideEffects: [] };
}

/** An event's own facts a root admin may correct (#3285, #3710): its name, venue and location. */
export const EVENT_OWN_FACTS = [AdminOverrideFact.EVENT_NAME, AdminOverrideFact.EVENT_VENUE, AdminOverrideFact.EVENT_LOCATION] as const;
export type EventOwnFact = (typeof EVENT_OWN_FACTS)[number];

/** The facts of a slot's tier set a root admin may override: what the calculation reads standing before it writes. */
export const VALUATION_FACTS = [AdminOverrideFact.SLOT_VALUATION_TIER, AdminOverrideFact.SLOT_VALUATION_PRICE] as const;

/** A participant's own facts an override may hold (#3285): the facts every participant writer reads the standing overrides of. */
export const PARTICIPANT_FACTS = [AdminOverrideFact.PARTICIPANT_NAME, AdminOverrideFact.PARTICIPANT_NATIONALITY, AdminOverrideFact.PARTICIPANT_STATUS] as const;

/** Every fact of a field row: what one read of a field write's standing overrides asks for. */
export const FIELD_ROW_FACTS: readonly AdminOverrideFact[] = [AdminOverrideFact.FIELD_ROW_RANKING, AdminOverrideFact.FIELD_ROW_SEED, AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, AdminOverrideFact.FIELD_ROW_STATUS];

/** Why an admin's entry is refused. */
export const AdminEntryRefusal = {
  /** The value entered is the one the fact already holds: the feed's, or the standing override's (A3). */
  SAME_VALUE: 'SAME_VALUE',
  /** The feed states the full value of a fact an admin may only fill in (A4), or of one no admin writes. */
  FEED_STATES_IT: 'FEED_STATES_IT',
  /**
   * The value entered is the one removing the standing override would write (#3510,
   * `valueRemovalWrites`): the feed's value it holds out, else the fact's unstated value. The way
   * back is Remove, so no second override stacks on the first.
   */
  REMOVE_TO_RESTORE: 'REMOVE_TO_RESTORE',
} as const;
export type AdminEntryRefusal = (typeof AdminEntryRefusal)[keyof typeof AdminEntryRefusal];

/** What the automatic writer does with the incoming value. */
export const AutoWriteDecision = {
  /** No override stands in the way: write as the writer always does. */
  WRITE: 'WRITE',
  /** The admin's value stands: the incoming value is not written. */
  KEEP_ENTRY: 'KEEP_ENTRY',
  /** The incoming value replaces the admin's, and the override closes. */
  CLOSE_ENTRY_AND_WRITE: 'CLOSE_ENTRY_AND_WRITE',
  /** The incoming value is the stored one: nothing to write, and the override closes. */
  CLOSE_ENTRY_AGREED: 'CLOSE_ENTRY_AGREED',
} as const;
export type AutoWriteDecision = (typeof AutoWriteDecision)[keyof typeof AutoWriteDecision];

/** What the kept or replaced entry asks of the findings list: the finding it raises. */
export const AutoWriteFlag = {
  /** The feed differs from a correction nobody has ruled on (S6, S7, S10): raise or bump its warning. */
  FEED_DISAGREES: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE,
  /** The feed's different value replaced a fill (S3): raise its warning. */
  FILL_REPLACED: ProviderSyncFindingKind.ADMIN_FILL_REPLACED,
} as const satisfies Record<string, OverrideFindingKind>;
export type AutoWriteFlag = (typeof AutoWriteFlag)[keyof typeof AutoWriteFlag];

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
