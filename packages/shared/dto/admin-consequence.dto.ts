/**
 * What a root admin action will do, sent before the admin confirms it and answered again by the
 * action (`rules/service-rules.md` §4 *A root admin action answers its consequence before it is
 * taken*). The shared parts come first; each action family then has one union, discriminated by
 * the code its action already sends, and the read and write shapes that carry it. Codes and
 * counts only: the web words the sentence.
 */
import { z } from 'zod';
import { AdminEntryReach, LockSource, SeasonSlotStatus, SportEventParticipantStatus, SportEventStatus } from '@poolmaster/contract';
import { registerSchema } from './schema-registry';
import { LOCK_ADJUST_REFUSALS, LOCK_CLEAR_REFUSALS } from '../domain/lock-time';
import { ADMIN_FACT_ENTRY_REFUSALS } from '../domain/admin-fact-entry-offer';

/** Shared part: the contests an action reaches and the leagues they are in. */
const ConsequenceContestReachDtoSchema = z.object({
  contests: z.number().int().min(0).describe('How many contests.'),
  leagues: z.number().int().min(0).describe('How many leagues those contests are in.'),
}).describe('The contests a root admin action reaches and the leagues they are in: counts only.');
export type ConsequenceContestReachDto = z.infer<typeof ConsequenceContestReachDtoSchema>;

/** Shared part of every consequence: whether the admin can take the action back. */
const undoable = z.boolean().describe('Whether a root admin can take the action back afterwards.');

/** Shared part of an action on an event's slot: the event follows its slots. */
const eventBecomes = z.enum(SportEventStatus).nullable().describe('The status the event takes with the move, since an event follows its slots; null when it stays where it is (a draft always does).');

/** Shared parts of an action that finishes a slot. */
const settles = ConsequenceContestReachDtoSchema.describe('The contests the slot is settled for: those covering it that are open or live, but a contest played on one Game (squares), which settles with that Game.');
const finishes = ConsequenceContestReachDtoSchema.describe('Those of `settles` the slot is the last unfinished slot of: they go Final with it, and their leagues are emailed the results. The others stay live for their later slots and nobody is emailed.');
const eventMayStillBeMade = z.boolean().describe('Whether the feed may still list an event for the slot: false once an event plays it; for a slot no event plays, true until its Season\'s schedule is stated complete. When true, the admin is finishing a slot an event may yet arrive for: a finished slot takes no event, so such an event is not played and an EVENT_LISTED_FOR_FINISHED_SLOT finding is raised instead. Never present the move as final for the slot\'s play while this is true.');

const SlotStartConsequenceDtoSchema = z.object({
  toStatus: z.literal(SeasonSlotStatus.IN_PROGRESS),
  startsNow: z.boolean().describe('Whether the slot\'s posted start and its locks move to now: true only for a test slot still to start, which has no feed. False for a real slot, whose contests lock and go live at the feed\'s starts whatever its status, and which goes back to SCHEDULED at its Matches\' next refresh if none has started.'),
  goesLive: ConsequenceContestReachDtoSchema.describe('The open contests the start locks and takes live, whose leagues are emailed that the contest is live; zero unless `startsNow`.'),
  eventBecomes,
  undoable,
}).describe('Starting the slot by hand.');

const SlotCompleteConsequenceDtoSchema = z.object({
  toStatus: z.literal(SeasonSlotStatus.COMPLETED),
  resultsFinal: z.boolean().describe('Whether the slot\'s play is complete by its scoring family\'s own rule (every Match decided, or the feed calling a stroke-play event final). False means its contests settle on the results as they stand.'),
  matches: z.number().int().min(0).describe('The Matches played in the slot.'),
  matchesNotDecided: z.number().int().min(0).describe('Those of `matches` not decided yet.'),
  settles,
  finishes,
  eventMayStillBeMade,
  eventBecomes,
  undoable,
}).describe('Completing the slot by hand: its contests settle on its results as they stand.');

const SlotCancelConsequenceDtoSchema = z.object({
  toStatus: z.literal(SeasonSlotStatus.CANCELLED),
  settles,
  finishes,
  eventMayStillBeMade,
  eventBecomes,
  undoable,
}).describe('Cancelling the slot by hand: it counts for nothing in the contests covering it.');

const SlotStatusMoveConsequenceDtoSchema = z.discriminatedUnion('toStatus', [
  SlotStartConsequenceDtoSchema,
  SlotCompleteConsequenceDtoSchema,
  SlotCancelConsequenceDtoSchema,
]).describe('What setting a slot to `toStatus` by hand does (setEventSlotStatus, or setSeasonSlotStatus for a slot no event plays), one shape per status a root admin may set.');
export type SlotStatusMoveConsequenceDto = z.infer<typeof SlotStatusMoveConsequenceDtoSchema>;

const SlotStatusMovesResponseSchema = z.object({
  seasonSlotId: z.uuid().describe('The Season slot (SportLeagueSeasonSlotDto.id).'),
  moves: z.array(SlotStatusMoveConsequenceDtoSchema).describe('One per status a root admin may set the slot to now, none once its championship year is closing or settled; for an event\'s slot in the order of its allowedStatusMoves and naming the same statuses, for a slot no event plays COMPLETED and CANCELLED only. Empty once the slot is COMPLETED or CANCELLED.'),
}).describe('The moves a root admin may make of a Season slot, each with what it will do.');
export type SlotStatusMovesResponse = z.infer<typeof SlotStatusMovesResponseSchema>;

const SetSlotStatusResponseSchema = z.object({
  seasonSlotId: z.uuid().describe('The Season slot the move was made on (SportLeagueSeasonSlotDto.id).'),
  consequence: SlotStatusMoveConsequenceDtoSchema.nullable().describe('What the move did, worked out as listEventSlotStatusMoves offered it; null when the slot already had the status, so nothing changed.'),
}).describe('What a root admin\'s set of a slot\'s status did. The event and its slots as they stand after are read through getEvent.');
export type SetSlotStatusResponse = z.infer<typeof SetSlotStatusResponseSchema>;


const SlotResettleConsequenceDtoSchema = z.object({
  resettles: ConsequenceContestReachDtoSchema.describe('The contests settled again from the results stored now: every one covering the slot past draft (only its completed squares contests while the slot is still in play). Each one whose results change has its standings, totals and finishes rewritten, and its league\'s commissioners are told "Results corrected".'),
  undoable,
}).describe('What a Re-settle of a Season slot does (resettleEventSlot), counted by the filter its job lists the contests by.');
export type SlotResettleConsequenceDto = z.infer<typeof SlotResettleConsequenceDtoSchema>;

const SlotResettlePreviewResponseSchema = z.object({
  seasonSlotId: z.uuid().describe('The Season slot (SportLeagueSeasonSlotDto.id).'),
  canResettle: z.boolean().describe('Whether the slot can be re-settled, decided by the function a Re-settle refuses by: false for a slot not COMPLETED that no COMPLETED squares contest covers (409 SEASON_SLOT_NOT_COMPLETED), and for one whose championship year is closing or settled (409 CHAMPIONSHIP_YEAR_CLOSED). A COMPLETED slot no contest covers can be re-settled, which resolves its findings.'),
  consequence: SlotResettleConsequenceDtoSchema,
}).describe('What a Re-settle of one of an event\'s slots will do, for the root admin\'s confirm.');
export type SlotResettlePreviewResponse = z.infer<typeof SlotResettlePreviewResponseSchema>;

const SlotResettleResponseSchema = z.object({
  seasonSlotId: z.uuid().describe('The Season slot re-settled (SportLeagueSeasonSlotDto.id).'),
  consequence: SlotResettleConsequenceDtoSchema.describe('What the Re-settle does, worked out as previewEventSlotResettle offered it. Never null: a Re-settle always queues its job, or joins a correction\'s waiting under the same key.'),
}).describe('What a root admin\'s Re-settle of a slot does. Its contests are settled again in background jobs.');
export type SlotResettleResponse = z.infer<typeof SlotResettleResponseSchema>;

/** Shared part of an action that changes a result its slot has settled contests on (#3346). */
export const AutomaticResettleDtoSchema = z.object({
  seasonSlotId: z.uuid().describe('The settled Season slot the change is in (SportLeagueSeasonSlotDto.id).'),
  resettles: SlotResettleConsequenceDtoSchema.shape.resettles,
}).describe('The automatic Re-settle a change to a settled result is followed by: the slot settles again by itself once the correction\'s quiet window after the change has passed (the action\'s answer names when: resettleQueued.dueAt), reaching the contests a Re-settle of the slot counts (previewEventSlotResettle). Like every automatic Re-settle, it emails the root admins how it ended, and each contest\'s commissioners "Results corrected" where its results change.');
export type AutomaticResettleDto = z.infer<typeof AutomaticResettleDtoSchema>;

/** What a root admin's entry of a result did beyond its values (#3284, in #3346's shape). */
/** What stating a Season's schedule complete does (#2644), in numbers a screen words. */
export const SeasonScheduleCompleteConsequenceDtoSchema = z.object({
  openCupCount: z.number().int().min(0).describe('How many open all-slots cups of the Season, in every league, then wait only on its slots and contests: each crowns once those have finished.'),
  unfinishedSlotCount: z.number().int().min(0).describe('How many of the Season\'s real slots have not finished (neither completed nor cancelled) yet.'),
}).describe('What stating a Season\'s schedule complete does (#2644), in numbers a screen words.');
export type SeasonScheduleCompleteConsequenceDto = z.infer<typeof SeasonScheduleCompleteConsequenceDtoSchema>;

/** A result's entry (a side's line, a golfer's round, #3284): the automatic Re-settle of the settled slot it changes. */
export const SettledResultEntryConsequenceDtoSchema = z.object({
  reach: z.literal(AdminEntryReach.SETTLED_RESULT).describe('A result of play: what its change does to a slot whose contests settled.'),
  automaticResettle: AutomaticResettleDtoSchema.nullable().describe('The automatic Re-settle the change is followed by, where it changed a result its slot has settled contests on; null where it reached none.'),
  resettleQueued: z.object({
    seasonSlotId: z.uuid().describe('The settled Season slot (SportLeagueSeasonSlotDto.id).'),
    dueAt: z.iso.datetime().describe('When the Re-settle is due: the end of the correction\'s quiet window after the change, or the time of the Re-settle already waiting that it joined.'),
  }).nullable().describe('The automatic Re-settle the change left waiting; null where it reached no settled contest.'),
}).describe('What a root admin\'s entry of a result on a synced event did to a settled slot. An entry on an event whose championship year is closing or settled is refused with 409 CHAMPIONSHIP_YEAR_CLOSED, as removing an override is.');
export type SettledResultEntryConsequenceDto = z.infer<typeof SettledResultEntryConsequenceDtoSchema>;

/** A Season's stated schedule (#2644): the cups it lets go. */
export const SeasonScheduleEntryConsequenceDtoSchema = SeasonScheduleCompleteConsequenceDtoSchema.extend({
  reach: z.literal(AdminEntryReach.SEASON_SCHEDULE).describe('A Season\'s stated schedule: the all-slots cups it lets go.'),
}).describe('What a root admin\'s statement that a Season\'s schedule is complete did (#2644): the same counts the Season\'s read offered.');
export type SeasonScheduleEntryConsequenceDto = z.infer<typeof SeasonScheduleEntryConsequenceDtoSchema>;

/** A cancelled game (#3284): what calling it off reaches, counted before the write. */
export const GameCancelledEntryConsequenceDtoSchema = z.object({
  reach: z.literal(AdminEntryReach.GAME_CANCELLED).describe('A cancelled game: the picks and squares contests it reaches.'),
  pickContestCount: z.number().int().min(0).describe('How many contests have a standing pick on the game.'),
  pickCount: z.number().int().min(0).describe('How many standing picks the game has, in every contest: each counts for nothing while the game stays cancelled, and stands again if it is put back.'),
  squaresContestCount: z.number().int().min(0).describe('How many squares contests are played on the game and not yet ended: each ends Final with no scores, and stays ended if the game is put back.'),
}).describe('What a root admin\'s cancellation of a game reached, counted before it was written.');
export type GameCancelledEntryConsequenceDto = z.infer<typeof GameCancelledEntryConsequenceDtoSchema>;

/** A round called off (#3700): what the call-off reaches, counted before the write. */
export const RoundCalledOffEntryConsequenceDtoSchema = z.object({
  reach: z.literal(AdminEntryReach.ROUND_CALLED_OFF).describe('A called-off round: its Games cancelled, and the contests on the event that then score without it.'),
  gameCount: z.number().int().min(0).describe('How many Games of the round the call-off cancels, any it creates included: each is cancelled as when the feed calls the round off.'),
  contests: ConsequenceContestReachDtoSchema.describe('The contests on the event not yet ended, and their leagues: each scores without the round, as the event\'s standing does. Remove puts the round back as the feed holds it.'),
}).describe('What a root admin\'s call-off of a round reached, counted before it was written.');
export type RoundCalledOffEntryConsequenceDto = z.infer<typeof RoundCalledOffEntryConsequenceDtoSchema>;

/**
 * What a root admin's entry did (#3284 F4): the one answer of every entry route, a union on what
 * the entry reaches, so a route answers only what its fact can do; each route's response names its
 * own member. Widest member first, so no earlier branch strips a later one's fields
 * (`rules/service-rules.md` §4).
 */
const AdminEntryConsequenceDtoSchema = z.discriminatedUnion('reach', [
  GameCancelledEntryConsequenceDtoSchema,
  RoundCalledOffEntryConsequenceDtoSchema,
  SettledResultEntryConsequenceDtoSchema,
  SeasonScheduleEntryConsequenceDtoSchema,
]).describe('What a root admin\'s entry did, by what it reaches: a result\'s automatic Re-settle, the cups a Season\'s stated schedule lets go, the picks and squares contests a cancelled game reaches, or the Games and contests a called-off round reaches.');

/** What a root admin's release of a draft event does (releaseEvent). Carried on the event's root admin read. */
export const EventReleaseConsequenceDtoSchema = z.object({
  eventBecomes: z.enum(SportEventStatus).describe('The status the event lands at: SCHEDULED, or, with its automatic lifecycle on, the status its slots give it once the release\'s status refresh runs (a late release, #2049).'),
  slotsToStart: z.number().int().min(0).describe('Its slots still to start, which commissioners can make contests on.'),
  slotsStarted: z.number().int().min(0).describe('Its slots already started: a late release serves none of them.'),
  locksTiers: z.boolean().describe('Whether its tiers and prices lock for good with the release: an event with a tier-set slot.'),
  locksSeeds: z.boolean().describe('Whether its seeds lock with the release: an event that plays matches, whose upset bonus reads the seeds as they stood at release.'),
  undoable,
}).describe('What releasing the draft event for contests does. It reaches no contest: none can be made on a draft.');
export type EventReleaseConsequenceDto = z.infer<typeof EventReleaseConsequenceDtoSchema>;

const ReleaseEventResponseSchema = z.object({
  eventId: z.uuid().describe('The event released (SportEventDto.id).'),
  consequence: EventReleaseConsequenceDtoSchema.describe('What the release did, worked out as the event\'s root admin read offered it (releaseConsequence). Never null: a release that cannot be made is refused.'),
}).describe('What a root admin\'s release of a draft event did. The event as it stands after is read through getEvent.');
export type ReleaseEventResponse = z.infer<typeof ReleaseEventResponseSchema>;

const FieldRowStatusConsequenceDtoSchema = z.object({
  toStatus: z.enum(SportEventParticipantStatus).describe('The status the field row moves to: ACTIVE returns it to the field; WITHDRAWN, ELIMINATED or DISQUALIFIED takes it out.'),
  boardsShowingIt: ConsequenceContestReachDtoSchema.describe('The contests on the event whose next board shows the row\'s new status: every live or final one covering a slot of the event (boards are computed on read, #3114). A pick of a row taken out stays on its entry and scores as the row\'s status says.'),
  undoable,
}).describe('What moving one field row to a status by hand does.');
export type FieldRowStatusConsequenceDto = z.infer<typeof FieldRowStatusConsequenceDtoSchema>;

const AdminFactEntryOfferDtoSchema = z.object({
  refusal: z.enum(ADMIN_FACT_ENTRY_REFUSALS).nullable().describe('Why no entry of the fact can be made now, whatever value is typed: the code the entry\'s write refuses with. CHAMPIONSHIP_YEAR_CLOSED once the event\'s championship year is closing or settled; FIELD_ROW_VALUE_FROM_FEED where the field row\'s feed states the value and no root admin\'s entry stands on it; SPORT_EVENT_SEEDS_FROM_SEATS for a seed on a seated event, whose seeds come only from its Season seats; SPORT_EVENT_SEEDS_LOCKED for a seed on a bracket event released for contests; EVENT_NAME_SET_BY_COMPETITION or EVENT_NAME_SET_BY_SLOT_DEFINITION for a name the model sets. Null when the entry can be made: only then is it offered. '
    + 'The refusals one value decides (the value the fact already holds, 409 ADMIN_OVERRIDE_SAME_AS_FEED; the one removing its override restores, 409 ADMIN_OVERRIDE_REMOVE_TO_RESTORE) are the write\'s alone and are never named here.'),
  noteRequired: z.boolean().describe('Whether the entry must carry a note saying why, by the rule the write refuses one without a note by (422 ADMIN_OVERRIDE_NOTE_REQUIRED).'),
  clearable: z.boolean().describe('Whether an entry may clear the value. Where false, an entry that clears it is refused with 409 ADMIN_OVERRIDE_REMOVE_TO_CLEAR: a value the feed sends or an admin entered is cleared by removing its override.'),
}).describe('What a root admin\'s entry of one fact may do before any value is typed (#3894), worked out by the same rule its write applies. It is not an action on a standing override (each override\'s actions are its own offers, AdminOverrideConsequenceDto): it says whether an entry can be made at all and what it needs.');

const FieldRowEntryOfferDtoSchema = AdminFactEntryOfferDtoSchema.omit({ noteRequired: true }).describe('What a root admin\'s entry of one of a field row\'s ranking, seed and odds may do before any value is typed (#3894), worked out by the same rule updateEventParticipants applies. It carries no note answer: the save takes one note for every value it writes, so FieldRowAdminActionsResponse.noteRequired is the one answer.');

const FieldRowEntryOffersDtoSchema = z.object({
  ranking: FieldRowEntryOfferDtoSchema.describe('An entry of the row\'s ranking (SportEventParticipantDto.ranking).'),
  seedNumber: FieldRowEntryOfferDtoSchema.describe('An entry of the row\'s seed (SportEventParticipantDto.seedNumber).'),
  oddsToWin: FieldRowEntryOfferDtoSchema.describe('An entry of the row\'s odds (SportEventParticipantDto.oddsToWin).'),
}).describe('What a root admin\'s entry of each of a field row\'s ranking, seed and odds may do, by updateEventParticipants\'s own rule.');

export const EventFactEntryOffersDtoSchema = z.object({
  name: AdminFactEntryOfferDtoSchema.describe('An entry of the event\'s own name (SportEventDto.name).'),
  venue: AdminFactEntryOfferDtoSchema.describe('An entry of the event\'s venue (SportEventDto.venue).'),
  location: AdminFactEntryOfferDtoSchema.describe('An entry of the event\'s location (SportEventDto.location).'),
}).describe('What a root admin\'s entry of each of an event\'s own name, venue and location may do, by updateEvent\'s own rule.');

const FieldRowAdminActionsResponseSchema = z.object({
  sportEventParticipantId: z.uuid().describe('The field row (SportEventParticipantDto.id).'),
  noteRequired: z.boolean().describe('The one answer to whether a root admin\'s write of the row must carry a note saying why, for a status move (setEventParticipantStatus) and a save of its values by hand (updateEventParticipants, one note for every value it writes) alike: true on every event, test events included, where each is a root admin\'s override (#3870). Either refuses one without a note with 422 ADMIN_OVERRIDE_NOTE_REQUIRED. The moves and entries carry no note answer of their own.'),
  moves: z.array(FieldRowStatusConsequenceDtoSchema).describe('One per status the row\'s status may move to, each with what the move does; none once the event\'s championship year is closing or settled.'),
  entries: FieldRowEntryOffersDtoSchema.describe('What an entry of each of the row\'s ranking, seed and odds may do (#3894): the row\'s dialog offers each value exactly as this says.'),
}).describe('What a root admin may do with a field row: the status moves for its confirm, and its values\' entries by hand.');
export type FieldRowAdminActionsResponse = z.infer<typeof FieldRowAdminActionsResponseSchema>;

const SetFieldRowStatusResponseSchema = z.object({
  sportEventParticipantId: z.uuid().describe('The field row (SportEventParticipantDto.id).'),
  consequence: FieldRowStatusConsequenceDtoSchema.nullable().describe('What the move did, worked out as listEventParticipantAdminActions offered it; null when the row already had that status, which writes nothing.'),
}).describe('What a root admin\'s move of a field row\'s status did. The field as it stands after is read through listEventParticipants.');
export type SetFieldRowStatusResponse = z.infer<typeof SetFieldRowStatusResponseSchema>;

registerSchema('ConsequenceContestReachDto', ConsequenceContestReachDtoSchema);
registerSchema('SeasonScheduleCompleteConsequenceDto', SeasonScheduleCompleteConsequenceDtoSchema);
registerSchema('SettledResultEntryConsequenceDto', SettledResultEntryConsequenceDtoSchema);
registerSchema('SeasonScheduleEntryConsequenceDto', SeasonScheduleEntryConsequenceDtoSchema);
registerSchema('AdminEntryConsequenceDto', AdminEntryConsequenceDtoSchema);
registerSchema('AdminFactEntryOfferDto', AdminFactEntryOfferDtoSchema);
registerSchema('FieldRowEntryOffersDto', FieldRowEntryOffersDtoSchema);
registerSchema('EventFactEntryOffersDto', EventFactEntryOffersDtoSchema);

/** A root admin's lock move (#3080): set by hand, or a hand-set lock cleared. */

const AdminLockConsequenceDtoSchema = z.object({
  toldOfMove: ConsequenceContestReachDtoSchema.describe('The open and live contests whose entries or picks close at another time with the move, each emailed that entries now close at the new time (the lock-moved notice), and their leagues; zero when no contest\'s close moves. Counted by the notice\'s own rule.'),
}).describe('What a root admin\'s lock move does (#3080): every lock the rule moves with it (a Game\'s lock moves its slot\'s) closes contests at another time. A lock moved by hand can be moved again, or cleared, until it passes.');
export type AdminLockConsequenceDto = z.infer<typeof AdminLockConsequenceDtoSchema>;

export const LockProfileChangeConsequenceDtoSchema = z.object({
  events: z.number().int().describe('The sport league\'s events, not yet completed or cancelled, with a slot or Game lock the new profile moves: each is worked out again by job, and members are told of each close that moves (the lock-moved notice).'),
  adminLocksMovedEarlier: z.number().int().describe('Of those locks, the ones a root admin set by hand that the new profile\'s earlier lock from a fed start takes over (the one lock rule: a hand-set lock stands unless a fed start gives an earlier one). A hand-set lock it leaves earlier stays.'),
}).describe('What naming another lock profile for a sport league does (#3080). A lock already passed never moves.');
export type LockProfileChangeConsequenceDto = z.infer<typeof LockProfileChangeConsequenceDtoSchema>;

const LockDtoSchema = z.object({
  locksAt: z.iso.datetime().nullable().describe('When entries and picks on it close (Poolmaster\'s own time, apart from the feed\'s start); null while it has none yet.'),
  lockSource: z.enum(LockSource).nullable().describe('Where `locksAt` came from: its window, its fed start (a day only, or with its time), or a root admin (ADMIN). Null exactly when `locksAt` is.'),
}).describe('A Season slot\'s or Game\'s lock.');

const SetLockRequestSchema = z.object({
  locksAt: z.iso.datetime().describe('When entries or picks on it close, set by hand: still ahead (422 LOCK_NOT_AHEAD), and no later than the lock its fed start gives (422 LOCK_AFTER_START).'),
}).describe('A root admin\'s lock on a Season slot or Game (#3080, epic #3074), for a week its league\'s lock profile does not fit.');
export type SetLockRequest = z.infer<typeof SetLockRequestSchema>;

const AdminLockOptionsResponseSchema = z.object({
  lock: LockDtoSchema,
  adjustRefusal: z.enum(LOCK_ADJUST_REFUSALS).nullable().describe('Why its lock cannot be set by hand now (LOCK_NOT_TAKEN: a cancelled slot, or a Game cancelled or moved; LOCK_PASSED; CHAMPIONSHIP_YEAR_CLOSED once the event\'s championship year is closing or settled), or null when it can.'),
  latestLocksAt: z.iso.datetime().nullable().describe('The latest time it may be set to by hand: the lock its fed start gives (a later one is 422 LOCK_AFTER_START, since that earlier lock would win). Null when no start is fed (its window, or nothing yet, dates it), or when `adjustRefusal` is set. The set answers its consequence (`LockMoveResponse`).'),
  clear: z.object({
    refusal: z.enum(LOCK_CLEAR_REFUSALS).nullable().describe('Why its hand-set lock cannot be cleared, the code the clear would refuse with (LOCK_NOT_SET_BY_ADMIN when it was not set by hand; LOCK_NOT_COMPUTED when nothing gives a lock to return to; CHAMPIONSHIP_YEAR_CLOSED once the event\'s championship year is closing or settled); null when it can.'),
    consequence: AdminLockConsequenceDtoSchema.nullable().describe('What clearing it does; null exactly when `refusal` is set.'),
  }).describe('Clearing the hand-set lock, back to the one its start, its Games or its window give.'),
}).describe('What a root admin may do with a Season slot\'s or Game\'s lock now (#3080), and what each would do, by the same rules the set and the clear take. The set\'s time is any still ahead up to `latestLocksAt`.');
export type AdminLockOptionsResponse = z.infer<typeof AdminLockOptionsResponseSchema>;

const LockMoveResponseSchema = z.object({
  sportEventId: z.uuid().describe('The event, to read its locks again through Upcoming starts or the event.'),
  consequence: AdminLockConsequenceDtoSchema,
}).describe('What a root admin\'s lock move did (#3080).');
export type LockMoveResponse = z.infer<typeof LockMoveResponseSchema>;

registerSchema('SlotStatusMoveConsequenceDto', SlotStatusMoveConsequenceDtoSchema);
registerSchema('SlotStatusMovesResponse', SlotStatusMovesResponseSchema);
registerSchema('SetSlotStatusResponse', SetSlotStatusResponseSchema);
registerSchema('SlotResettleConsequenceDto', SlotResettleConsequenceDtoSchema);
registerSchema('AutomaticResettleDto', AutomaticResettleDtoSchema);
registerSchema('SlotResettlePreviewResponse', SlotResettlePreviewResponseSchema);
registerSchema('SlotResettleResponse', SlotResettleResponseSchema);
registerSchema('EventReleaseConsequenceDto', EventReleaseConsequenceDtoSchema);
registerSchema('ReleaseEventResponse', ReleaseEventResponseSchema);
registerSchema('FieldRowStatusConsequenceDto', FieldRowStatusConsequenceDtoSchema);
registerSchema('FieldRowAdminActionsResponse', FieldRowAdminActionsResponseSchema);
registerSchema('SetFieldRowStatusResponse', SetFieldRowStatusResponseSchema);
registerSchema('AdminLockConsequenceDto', AdminLockConsequenceDtoSchema);
registerSchema('LockProfileChangeConsequenceDto', LockProfileChangeConsequenceDtoSchema);
registerSchema('LockDto', LockDtoSchema);
registerSchema('SetLockRequest', SetLockRequestSchema);
registerSchema('AdminLockOptionsResponse', AdminLockOptionsResponseSchema);
registerSchema('LockMoveResponse', LockMoveResponseSchema);
