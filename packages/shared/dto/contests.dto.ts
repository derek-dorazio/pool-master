/**
 * Contest DTOs — request/response schemas for contest endpoints.
 */
import { EVENT_NAME_FIELDS } from './common.dto';
import { z } from 'zod';
import { registerSchema } from './schema-registry';
import { detailSchema, listResponse, LoadedKind, namedRef, summarySchema } from './summary-detail';
import {
  ContestBoard,
  ContestEntryMethod,
  ContestEntryStatus,
  EntryReminderBlock,
  LeaguePlan,
  ContestStatus,
  ContestFormat,
  ContestEntryRefusal,
  LineupValue,
  SlotPicksRefusal,
  ParticipantScoringDefinitionIdSchema,
  ParticipantType,
  ScoringFamily,
  SeasonSlotStatus,
  ContestType,
  SlotKind,
  Sport,
  SportEventStatus,
} from '@poolmaster/shared/domain';
import { ContestConfigurationRequestSchema } from './contest-management.dto';
import { LEADING_CONTESTS_MAX } from '../domain/league-home';
import { NAME_MAX_LENGTH } from '../domain/text-lengths';

// --- Requests ---

/** 400 error code when a create request names neither a template nor a configuration. */
export const CONTEST_CONFIGURATION_REQUIRED = 'CONTEST_CONFIGURATION_REQUIRED';

/**
 * One creation path with an optional first step (plans/145 slice 3, Q6b/Q9). A template seeds the
 * configuration and `configuration`, when also supplied, replaces it; a request with neither is
 * refused, because there is no platform default. OpenAPI cannot say "at least one of these two"
 * structurally, so the published shape has both optional and the rule lives in the refine below,
 * reported as CONTEST_CONFIGURATION_REQUIRED.
 */
export const CreateContestRequestSchema = z.object({
  name: z.string().min(1).max(NAME_MAX_LENGTH).describe('Contest name shown to commissioners and members.'),
  sportEventIds: z.array(z.uuid()).min(1).describe('The events the contest covers (#713): one for a golf or race contest, several for a majors pool or a season. All from one sport league, each released, with its field loaded and not yet started. The contest keeps them in start-date order, whatever order they are sent in.'),
  contestType: z.enum(ContestType).describe(
    'How an entry picks: the contest types with typed rules. It must match the template\'s contest type when a template is named, and the configuration\'s. It decides the contest\'s format (#2051): PICK_EM, BRACKET and SURVIVOR are PREDICTION, SQUARES is SQUARES, every other type ROSTER, and the format must be one the event\'s tournament format allows: 422 CONTEST_FORMAT_NOT_ALLOWED otherwise.',
  ),
  templateId: z.uuid().optional().describe('Template whose configuration seeds the contest. Optional: the first step of creation, not a second way to create.'),
  configuration: ContestConfigurationRequestSchema.optional().describe('The contest configuration. With a template, replaces the template\'s configuration; without one, is the configuration.'),
  startingSlotId: z.uuid().optional().describe('The Season slot the contest starts at (#2014): for a template covering one slot, the slot it covers; for one covering from a slot on, its first. Left out, the event\'s first slot the template lists. It must be one of the events\' slots the template lists: 422 CONTEST_COVERAGE_SLOT_NOT_COVERABLE otherwise, and 422 CONTEST_COVERAGE_SLOT_NOT_CHOSEN for a one-slot template on an event holding several of its slots with none chosen. An event holding none of them is refused with 422 CONTEST_COVERAGE_NO_LISTED_SLOT.'),
  sportEventRoundMatchGameId: z.uuid().optional().describe('A squares contest\'s Game (#711, #2050): one of the event\'s squares Game choices (GET /sport-events/{eventId}/squares-games), a Game of a slot that takes squares not yet kicked off. Required for SQUARES (422 CONTEST_SQUARES_GAME_REQUIRED) and refused for every other contest type; 422 CONTEST_SQUARES_GAME_INVALID for any other Game.'),
  confirmedSameFormatContestIds: z.array(z.uuid()).optional().describe('The league\'s contests of the same contest type from other presets on the same slots that the commissioner has been warned of and confirms running beside (#3468): the offering\'s sameFormatRunning contest ids. Refused with 409 CONTEST_SAME_FORMAT_RUNNING while one running there is not in it, so a contest set up meanwhile is never confirmed unseen. Left out, none.'),
}).refine(
  (request) => request.templateId !== undefined || request.configuration !== undefined,
  { error: 'Name a template, supply a configuration, or both.', params: { code: CONTEST_CONFIGURATION_REQUIRED } },
).describe('Request payload for creating a contest.');
export type CreateContestRequest = z.infer<typeof CreateContestRequestSchema>;

/** An entry's name as every request that changes it takes it. */
export const ContestEntryNameSchema = z.string().trim().min(1).max(NAME_MAX_LENGTH);

export const UpdateContestEntryRequestSchema = z.object({
  name: ContestEntryNameSchema.optional().describe('Unique entry name shown anywhere the team entry is listed.'),
  tiebreakerValue: z.number().int().nullable().optional().describe('The entry\'s tiebreaker guess, saved on a roster contest\'s entry. It can be changed, never cleared, because an entry is submitted with one: null is refused with 409 CONTEST_TIEBREAKER_MISSING where the contest has a tiebreaker (#4323). Refused with 422 CONTEST_FORMAT_MISMATCH on a prediction contest, whose tiebreaker is saved with its game picks (#721).'),
}).refine((value) => value.name !== undefined || value.tiebreakerValue !== undefined, {
  error: 'At least one contest entry field must be provided.',
}).describe('Request payload for updating a contest entry while the contest is still joinable.');
export type UpdateContestEntryRequest = z.infer<typeof UpdateContestEntryRequestSchema>;

// --- Response Sub-schemas ---

export const ContestSportEventDtoSchema = z.object({
  sportEventId: z.string().describe('The event.'),
  ...EVENT_NAME_FIELDS,
  startDate: z.iso.datetime().describe('The event\'s scheduled start: when its picks close.'),
  endDate: z.iso.datetime().nullable().describe('The event\'s scheduled end when known; null otherwise. The last event\'s end is when the contest is expected to finish.'),
  status: z.enum(SportEventStatus).describe('The event\'s own status. Each event of a contest is picked, submitted, played and settled on its own (#713).'),
  participantType: z.enum(ParticipantType).describe('Who competes: teams or individuals, from the event\'s sport league. The same on every event of a contest, which covers one sport league.'),
  scoringFamily: z.enum(ScoringFamily).describe('How the event is scored, from its sport league. The same on every event of a contest, which covers one sport league.'),
  tierSetSeasonSlotId: z.uuid().nullable().describe('The Season slot whose tier set a tiered or budget contest picks from on this event (#2044): the first slot the contest covers that holds a set. Its tiers and prices are read with listEventSlotTiers and listEventSlotParticipants. Null for a contest of another contest type, or an event covering no slot.'),
}).describe('One event a contest covers, enough to name, order and pick it without reading the event (#713).');
export type ContestSportEventDto = z.infer<typeof ContestSportEventDtoSchema>;

const SetContestCoverageRequestSchema = z.object({
  sportEventIds: z.array(z.uuid()).min(1).describe('The events the contest covers instead, as at create: from the contest\'s sport league and Season, each released, with its field loaded and not yet started.'),
  startingSlotId: z.uuid().optional().describe('The Season slot the contest starts at, as at create. Left out, the events\' first slot the template lists.'),
  confirmedSameFormatContestIds: z.array(z.uuid()).optional().describe('The league\'s contests of the same contest type from other presets on the same slots that the commissioner has been warned of and confirms running beside (#3468): the offering\'s sameFormatRunning contest ids. Refused with 409 CONTEST_SAME_FORMAT_RUNNING while one running there is not in it, so a contest set up meanwhile is never confirmed unseen. Left out, none.'),
}).describe('Request payload for changing the event and starting slot of a contest still in Set up.');
export type SetContestCoverageRequest = z.infer<typeof SetContestCoverageRequestSchema>;

export const ContestCoveredSlotDtoSchema = z.object({
  contestSeasonSlotId: z.uuid().describe('The contest\'s own row for the slot (#2016): what an entry\'s slot rows (`ContestEntryDetailDto.slots`) and the entry routes key by.'),
  seasonSlotId: z.uuid().describe('The Season slot (SportLeagueSeasonSlotDto.id).'),
  slotDefinitionId: z.uuid().describe('Its slot definition (SportLeagueCompetitionSlot).'),
  key: z.string().describe('The definition\'s code in its league, such as WEEK_14, FINAL or MASTERS. An identifier; nothing parses it.'),
  name: z.string().nullable().describe('The league\'s proper name for the slot, such as "Super Bowl", or a test slot\'s label; null: screens use the word for its kind.'),
  slotKind: z.enum(SlotKind).describe('What kind of slot it is: a WEEK of games, a postseason ROUND, a TOURNAMENT of its own, a PLAY_IN.'),
  weekNumber: z.number().int().nullable().describe('For a WEEK slot, its week; null otherwise.'),
  status: z.enum(SeasonSlotStatus).describe('The Season slot\'s own status.'),
  startsAt: z.iso.datetime().nullable().describe('The earliest start of the slot\'s games; null until the sync has placed one.'),
  endsAt: z.iso.datetime().nullable().describe('The latest end of the slot\'s games; null until the sync has placed one.'),
  sportEventId: z.uuid().nullable().describe('The event that plays the slot, one of the contest\'s `sportEvents`; null until an event does.'),
  entrySlotId: z.uuid().describe('The covered slot (`contestSeasonSlotId`) an entry picks and submits this slot on (#2016, 18.A0): the entry slot its status, picks and tiebreaker are kept on, and the one the game-pick, roster and submit routes name. In a contest picked slot by slot (pick\'em, survivor) each slot is its own; in any other, every slot names the contest\'s one entry slot, its first.'),
  competitionCode: z.string().describe('The competition the slot is in, such as REGULAR or CFP; nothing parses it.'),
  closesAt: z.iso.datetime().nullable().describe('When the slot\'s picks close and are revealed (#2016, #3079): the slot\'s lock, or a squares grid\'s own Game\'s lock, never the game\'s start. A contest picked slot by slot (pick\'em, survivor) gives each slot its own window; any other (a bracket, a field contest) has one window, its first slot\'s under the whole contest\'s cutoff, which every slot shows. Null while it has no lock yet, and while no event plays the slot.'),
  isOpen: z.boolean().describe('Whether the slot takes picks now (#2016): the contest takes picks and has dealt no draw, the slot\'s matchups are known (every side of its games decided; a slot played as a field at once), and its picks have not closed.'),
  isRevealed: z.boolean().describe('Whether the slot\'s picks are shown to the whole league (#2016): from its close once the contest is live, at once after a draw, and on a final contest.'),
}).describe('One Season slot a contest covers (#2014): what a screen names it by, its status, the event that plays it and its pick window (#2016).');
export type ContestCoveredSlotDto = z.infer<typeof ContestCoveredSlotDtoSchema>;


const ContestEntryReminderOfferDtoSchema = z.object({
  block: z.enum(EntryReminderBlock).nullable().describe('Why no reminder can be sent now, by the rule `sendContestEntryReminder` refuses by; null when one can. ENTRIES_CLOSED is the send\'s refusal alone, since a contest that takes no entries has no offer. NOT_IN_PLAN: the league\'s plan leaves the reminder sent by hand out, which its plan note says where to change. SENT_RECENTLY: one was sent for the slot being entered; the next may go at `availableAgainAt`.'),
  availableAgainAt: z.iso.datetime().nullable().describe('When the next reminder may be sent, while `block` is SENT_RECENTLY; null otherwise.'),
  unlockedBy: z.enum(LeaguePlan).nullable().describe('The lowest plan whose commissioners can send the reminder by hand (#4510), while `block` is NOT_IN_PLAN; null otherwise.'),
}).describe('Whether a commissioner may send the contest\'s entry reminder by hand now (#4109). It does not say whether anyone is left to remind: the send answers that (409 CONTEST_ENTRY_REMINDER_NOBODY_LEFT).');
export type ContestEntryReminderOfferDto = z.infer<typeof ContestEntryReminderOfferDtoSchema>;

/**
 * The row of a list of contests (`listCurrentContests`): the contest's own columns, its sport by
 * its Season, and the two facts a list offers entry by. Built Summary first (#4085, #3980);
 * `ContestDetailDto` extends it.
 */
export const ContestSummaryDtoSchema = summarySchema('ContestSummaryDto', {
  id: z.string().describe('The contest\'s id.'),
  name: z.string().describe('The contest\'s name.'),
  status: z.enum([
    ContestStatus.DRAFT,
    ContestStatus.OPEN,
    ContestStatus.ACTIVE,
    ContestStatus.COMPLETED,
  ]).describe('The contest\'s own status.'),
  contestFormat: z.enum(Object.values(ContestFormat) as [string, ...string[]]).describe('ROSTER, PREDICTION or SQUARES: follows from the contest type (#2051), never stored.'),
  contestType: z.enum(ContestType).describe('The contest type.'),
  board: z.enum(ContestBoard).describe('What the contest\'s board is (#4377), which follows from its contest type: which read ranks its entries. ROSTER, the leaderboard of a contest that picks a lineup (`getContestLeaderboard`); BRACKET (`getBracketLeaderboard`); PICK_EM (`getPickEmLeaderboard`); SURVIVOR (`getSurvivorLeaderboard`); SQUARES, the squares grid (`getSquaresBoard`), which ranks no entries. The first four are the `kind` each of those leaderboards\' rows says. A client chooses the board it reads and draws from this, never from the contest type. Don\'t use for: whether the board can be read yet, which the board\'s own read refuses.'),
  leagueId: z.string().describe('The league that runs it.'),
  championshipYear: z.number().int().describe('The championship year the contest counts toward (#2021): its Season\'s year, copied at creation and never changed, however late it goes final. "Counts toward the 2025 championship" for an NFL 2025 contest settled in February 2026.'),
  membersPick: z.boolean().describe('Whether the contest\'s members choose their own picks (#2698): false for a random draw, whose draw deals each entry its picks, so a member only enters. A client words its way in from this ("Make your picks" or "Join the draw"), never from the contest type.'),
  drawnAt: z.iso.datetime().nullable().describe('When a random-draw contest\'s draw dealt its picks (#601). From then on its entries are closed, though it stays OPEN until its event starts. Null until then, and for every other contest type.'),
  sport: z.enum(Sport).describe('The sport of the contest\'s Season.'),
  sportUrlSegment: z.string().describe('The URL segment of that sport: what a link to its How to Play names it by.'),
  canOpen: z.boolean().describe('Whether the contest is at the stage it is opened to the league from (#4386): in Set up, by the rule `openContest` refuses by with CONTEST_NOT_DRAFT. A client offers "Open to league" only when this is true. The same for every viewer: a contest in Set up is sent only to those who manage it. It stays true in an inactive league, which refuses every change for the league\'s own reason. Don\'t use for: what holds an opening back now, such as a field not loaded, which is `ContestManagementDetailDto.openBlockedBy`.'),
  canDelete: z.boolean().describe('Whether the contest can be deleted (#4386): in Set up only, by the rule `deleteContest` refuses by with CONTEST_DELETE_STATUS_INVALID. A client offers "Delete" only when this is true. It stays true in an inactive league, which refuses every change for the league\'s own reason.'),
}, {
  locksAt: {
    kind: LoadedKind.CHILD_JOIN,
    from: 'ContestSeasonSlot',
    why: 'A row says when the contest closes, and current contests are listed in order of it. Loaded with the contest: every covered slot of each listed contest (its status, lock and start), because the lock is the earliest of the slots on its first event with a cancelled one left out; then one read of each contest\'s first event, and a squares contest\'s rules and Game. Decided 2026-12-28 (#3260); a reader that loads only the slots the row uses is a follow-up to #3980.',
    schema: z.iso.datetime().nullable().describe('When the contest\'s entries close and it goes live (#3079): its lock, the earliest lock of the slots it covers on its first event, or a squares grid\'s own Game\'s lock. Poolmaster\'s own time, seeded from the first game\'s start and frozen once it passes (epic #3074), so it is the deadline every screen and reminder shows ("Entries close …", "Entries closed …"). Null while no covered slot has a lock yet: then no entries or picks are taken, and a screen says it opens once the game time is set. The same value on a list row and on the one-contest read.'),
  },
  startsAt: {
    kind: LoadedKind.CHILD_JOIN,
    from: 'ContestSeasonSlot',
    why: 'A row in Set up says when the contest starts. It rides on the close time\'s read and adds none.',
    schema: z.iso.datetime().nullable().describe('When the contest\'s first covered game really starts, as the feed has it (#3079): the earliest start of the slots it covers on its first event, or a squares grid\'s own Game\'s kickoff. Shown as "First game …" beside `locksAt`; it decides nothing (the lock does). Null until that game is placed.'),
  },
  eventName: {
    kind: LoadedKind.CHILD_JOIN,
    from: 'ContestSeasonSlot',
    why: 'A row names what the contest is played on, and Manage contests searches by it. The first event\'s own row is the close time\'s read, and the Season\'s and sport league\'s names are columns on the contest\'s own Season, and its coverage mode on its template (1:1 through its configuration); no added read.',
    schema: z.object(EVENT_NAME_FIELDS).nullable().describe('What the contest is played on, as one name (#3980), shown with `eventNameLabel`: its event\'s name when it covers one event ("Masters Tournament", or a week event\'s league and week), and its Season\'s name ("2025-26") when it covers several, which its template\'s coverage mode decides (a whole-Season contest is named by its Season from the day it is made, whatever events exist so far), so a row never counts or lists a contest\'s events. Null for a contest in Set up with no event yet. One contest\'s events are `ContestDetailDto.sportEvents`.'),
  },
  entriesOpen: {
    kind: LoadedKind.CHILD_JOIN,
    from: 'ContestSeasonSlot',
    why: 'A row offers entry by it, and which contests lead League Home is decided by it. Decided from the contest\'s own status, its league\'s and its draw, and for an OPEN contest every covered slot\'s lock and every event\'s own row, since one event with no lock or already started closes its entries. It adds no statement to the close time\'s reads.',
    schema: z.boolean().describe('Whether the contest takes entries and entry changes now (#2881), by the one rule the entry create, update and withdraw apply: it is Open, undrawn, its league is active, and none of its events has started. A client says entries are open, shows when they close, and offers changes on this answer alone; it does not judge it from the status or the clock.'),
  },
}, {
  what: 'A contest',
  holds: 'its own name, status, type, league and championship year, its sport, when it closes and starts, whether it takes entries now, and whether it can be opened to the league or deleted',
  leavesOut: 'events, covered slots, entry counts, entry cap, whether it is full, progress, the open pick slot, or anything about the viewer',
  detail: 'ContestDetailDto',
});
export type ContestSummaryDto = z.infer<typeof ContestSummaryDtoSchema>;

/**
 * One contest, whole: the answer of `getContest` and of `createContest`. Every field is always
 * present, whichever of the two answers.
 */
export const ContestDetailDtoSchema = detailSchema('ContestDetailDto', ContestSummaryDtoSchema, {
  sportEvents: z.array(ContestSportEventDtoSchema).describe('The events that play the contest\'s covered slots, each once, in the order their slots are played (#713). One for a golf or race contest.'),
  coveredSlots: z.array(ContestCoveredSlotDtoSchema).describe('The Season slots the contest covers, in play order (#2014), fixed at creation. One that ended early, as a survivor with one entry left does, lists none after the slot it ended on (#4625).'),
  currentSlotId: z.uuid().nullable().describe('The covered slot the contest\'s pages open on when none is named (#2014): its first covered slot, not cancelled, whose lock has not passed (the one being picked), else its last. A slot has locked by the one rule, isLocked (#3078): its lock time has passed, whatever the feed\'s start or status says; a slot with no lock yet has not. Null only for a contest that covers no slot.'),
  entryMethod: z.enum(ContestEntryMethod).describe('How an entry in the contest is made (#4377), which follows from its contest type: which screen an entry\'s picks are made on. LINEUP, participants picked in the selection room, or dealt by the draw where `membersPick` is false; GAME_PICKS, the winners of a covered slot\'s games, picked and submitted slot by slot; BRACKET, a whole bracket\'s winners, submitted once; BOXES, boxes claimed on the contest\'s own squares grid, so an entry has no page of its own. A client chooses the entry\'s screen from this, never from the contest type. Don\'t use for: whether an entry can be started (`entryRefusal`) or its picks changed (`editRefusal` on the entry\'s slots).'),
  picksPlayers: z.boolean().describe('Whether the contest\'s entries pick players rather than the event\'s own competitors (#4105): true for a Clutch Card, whose picks are players of the teams playing. A client words a pick from this ("player", else the sport\'s word for a competitor: "team", "golfer"), never from the contest type.'),
  entriesPerContest: z.number().int().min(1).nullable().describe('The most entries the contest takes, every squad\'s drafts included: its league plan\'s cap or its expansion (#987), whichever is higher. Null for no limit.'),
  isFull: z.boolean().describe('Whether the contest holds as many entries as it takes (#3133): every entry it holds, every team\'s drafts included, has reached `entriesPerContest`, by the one rule the entry create applies. Never true for a contest with no limit. Apart from the viewer: `entryRefusal` also weighs their team.'),
  entryRefusal: z.enum(ContestEntryRefusal).nullable().describe('Why the viewer cannot start an entry in the contest now, by the rule the entry create refuses by (#2633, #4148); null when they can. The first that applies: ENTRIES_CLOSED, the contest takes no entries; NO_TEAM, the viewer has no active team in its league; TEAM_ENTRIES_USED, their team holds as many entries as the contest gives one team; CONTEST_FULL, the contest holds `entriesPerContest`. On its page a client offers to start or add an entry only when this is null. Not on a list row: a list offers entry by `entriesOpen`, and the enter call refuses. Don\'t use for: whether the contest is full whatever the viewer\'s team (`isFull`).'),
  canWithdraw: z.boolean().describe('Whether the viewer can withdraw their team\'s entries now (#2673), by the rule `DELETE .../entries/:entryId` applies: the team holds an entry and the contest\'s entries are open, which is until its entry cutoff, for every contest type (picks, boxes and predictions go with the entry). An entry is renamed by the same rule (#2873). A client offers "Withdraw" and ✎ (the entry\'s pick screen, where its picks and name change) on each of the team\'s own entries only when this is true. Don\'t use for: whether a slot\'s picks can still change, which `editRefusal` on the entry\'s slots says; a live contest picked slot by slot takes its later slots\' picks after this turns false (`MyContestEntrySummaryDto.openPickSlot`).'),
  canManage: z.boolean().describe('Whether the viewer manages this contest (#2873): a root admin, or an active commissioner of its league, the access every contest-management route requires. A client links to the contest\'s manage page only when this is true.'),
  entryReminder: ContestEntryReminderOfferDtoSchema.nullable().describe('Whether the viewer may send the contest\'s entry reminder by hand now (#4109); null for a viewer who does not manage it, and while the contest takes no entries (`entriesOpen`), when there is nothing to remind anyone of.'),
  isBeingSetUp: z.boolean().describe('Whether the contest is still in Set up: nobody can enter it, it lists no entries, and only those who manage it can read it. A client shows such a contest as being set up from this, never from `status`. Don\'t use for: whether the viewer may manage it (`canManage`), whether it can be opened to the league (`canOpen`) or takes entries now (`entriesOpen`).'),
  isPickingOver: z.boolean().describe('Whether the contest takes no more picks on any covered slot (#2016): it is final, its draw has dealt them, or every slot\'s picks have closed. False in Set up.'),
  resultsShown: z.boolean().describe('Whether the contest shows its results (#4386): true once it is live, and when it is final. A client shows the contest\'s board when this is true and who has entered when it is false. A random draw\'s contest shows who entered until it goes live, though its picks are dealt before then.'),
  historyYear: z.number().int().nullable().describe('The championship year whose finished contests list this one (#4386): the year it counts toward, once the contest is final. Null until then, while it is among the league\'s current contests. A client chooses the page a contest leads back to from this, never from `status` or `endsAt`. Don\'t use for: the year a contest counts toward at any stage (`championshipYear`).'),
  myEntryIds: z.array(z.string()).describe('The requester\'s own squad\'s entries in the contest, drafts included, in entry-number order (#1197). Empty without an active squad in the league. Bounded by the entries one team may hold.'),
  myFinishes: z.array(z.number().int().min(1)).describe('The places the viewer\'s team\'s entries finished in, best first, as the contest\'s settlement saved them: "You finished 3rd and 12th". An entry that was not placed is left out. Empty until the contest is final, and without an active squad in the league. Bounded by the entries one team may hold. Don\'t use for: a place while the contest is being played (the board\'s rows, and `BracketLeaderboardResponse.myBestEntryId`).'),
  endsAt: z.iso.datetime().nullable().describe('When the contest ended; null until it has.'),
  createdAt: z.iso.datetime().describe('When the contest was created.'),
  updatedAt: z.iso.datetime().describe('When the contest\'s own row last changed.'),
}, {
  adds: 'its events and covered slots with each slot\'s pick window, the slot its pages open on, its entry cap and whether it is full, how an entry is made, whether its entries pick players, whether it is being set up or shows its results, the year whose finished contests list it, and what this viewer may do in it: enter (and why not), withdraw, manage, send its entry reminder, and where their entries finished',
  returnedBy: ['getContest', 'createContest'],
});
export type ContestDetailDto = z.infer<typeof ContestDetailDtoSchema>;

export const ContestEntryParticipantDetailDtoSchema = z.object({
  pickId: z.string(),
  sportEventParticipantId: z.string(),
  sportEventId: z.string().describe('The event of the contest the pick is in (#713).'),
  participantId: z.string(),
  participantName: z.string(),
  pickedAt: z.iso.datetime().describe('When the participant was added to the contest entry.'),
  tierNumber: z.number().int().nullable().describe('In a tiered contest, the pick\'s tier (1 is the top) in the set its event\'s picks come from (#3140); null in any other contest, or for a pick in no tier. Show it as given.'),
  price: z.number().nullable().describe('In a budget contest, the pick\'s price in the set its event\'s picks come from (#3140); null in any other contest, or for a pick with no price. Show it as given.'),
}).describe('Contest entry participant detail. Picks remain pointers to event participants; scores are returned by the contest leaderboard endpoint.');
export type ContestEntryParticipantDetailDto = z.infer<typeof ContestEntryParticipantDetailDtoSchema>;

export const ContestEntrySlotDtoSchema = z.object({
  contestSeasonSlotId: z.uuid().describe('One covered slot of the entry\'s contest (`ContestCoveredSlotDto.contestSeasonSlotId`).'),
  status: z.enum(ContestEntryStatus).describe('DRAFT until the owner submits complete picks for this slot; only a SUBMITTED slot counts on the leaderboard, in standings and at settlement (#481, per event since #713, per slot since #2016).'),
}).describe('An entry\'s status on one covered slot of its contest (#2016): "submit week 6". Pick\'em and survivor entries have one per covered slot; every other entry one, for its contest\'s first covered slot.');
export type ContestEntrySlotDto = z.infer<typeof ContestEntrySlotDtoSchema>;

/** An entry's slot on the entry's own Detail: its status, and why the viewer may not change its picks (#4110). */
const ContestEntryDetailSlotDtoSchema = ContestEntrySlotDtoSchema.extend({
  editRefusal: z.enum(SlotPicksRefusal).nullable().describe('Why this viewer cannot change this slot\'s picks now, by the same rule the pick saves refuse by (#4110, #4153); null while they can. An entry that is out says so before a slot with no lock yet, and that before one that has locked. A lineup over several events can change while one of them is still to lock. Once the slot\'s first game locks, a week whose games lock one by one takes changes only when it was submitted before then. A ranked pick\'em\'s week takes changes until its slate\'s last game locks, or its tiebreaker\'s game where it has one (#4137); while its poll is awaited it is open, with nothing to pick yet. Another team\'s entry is always NOT_OWN_ENTRY, and a squares entry, which holds boxes and no picks, CONTEST_NOT_PICKING (`SquaresBoardDto.claimsOpen`). Don\'t use for: whether the entry can be renamed or withdrawn (`ContestDetailDto.canWithdraw`), or whether its results can be read (`ContestEntryDetailDto.resultSlotIds`).'),
}).describe('An entry\'s status on one covered slot of its contest, and why the viewer cannot change its picks there, if they cannot.');

const ContestEntryLineupDtoSchema = z.object({
  sportEventId: z.uuid().describe('The contest\'s event the lineup is for.'),
  picks: z.array(ContestEntryParticipantDetailDtoSchema).min(1).describe('The participants picked for the event, in lineup order (#3140): tier 1 first, then the dearest first, a pick with no tier or price after those with one, then by name; a client keeps this order. Bounded by the contest\'s roster size.'),
  spend: z.object({
    spent: z.number().describe('What the picks cost, in dollars summed in whole cents: the sum the pick room judges the lineup by.'),
    salaryCap: z.number().nullable().describe('The event\'s salary cap (#2050); null when its set has none.'),
  }).nullable().describe('What a budget entry spent in the event (#3140); null in any other contest.'),
}).describe('An entry\'s picks in one of its contest\'s events.');

/**
 * The row of the contest's entry list (`listContestEntries`): who has entered, and nothing an
 * entry holds. Built Summary first (#4085); `ContestEntryDetailDto` extends it.
 */
export const ContestEntrySummaryDtoSchema = summarySchema('ContestEntrySummaryDto', {
  id: z.string().describe('The entry\'s id.'),
  name: z.string().describe('The entry\'s name, as its team gave it.'),
  squad: namedRef('The team that made the entry.'),
}, {
  currentPick: {
    kind: LoadedKind.CHILD_JOIN,
    from: 'ContestEntryRoundMatchPrediction',
    why: 'The viewer\'s own row names its team of the week, so the page asks for no entry\'s picks one by one. One read of the viewer\'s own entries\' picks on one slot, and only in a contest whose entries have one pick a slot.',
    schema: z.object({
      contestSeasonSlotId: z.uuid().describe('The covered slot the pick is for: the one the contest\'s pages open on, which `ContestDetailDto.currentSlotId` names by its Season slot (`seasonSlotId`).'),
      team: z.string().describe('The picked team\'s name.'),
      teamShortName: z.string().nullable().describe('Its short name; null when it has none.'),
    }).nullable().describe('In a contest whose entries have one pick a slot (survivor), the viewer\'s own entry\'s pick on the slot the contest\'s pages open on (#4380), submitted or still a draft. Null for another team\'s entry, always, revealed or not; with no pick there, or one voided when its game was postponed or moved; and in every other contest. Don\'t use for: how the pick stands, or another team\'s pick (`getContestEntryStanding`).'),
  },
  currentSlotStatus: {
    kind: LoadedKind.CHILD_JOIN,
    from: 'ContestEntrySlot',
    why: 'The viewer\'s own row says whether its picks are in, so the page reads no entry whole to say it. One read of the viewer\'s team\'s entries in the contest with their slots, however many entries.',
    schema: z.enum(ContestEntryStatus).nullable().describe('The viewer\'s own entry\'s status on the slot the contest\'s pages open on (`ContestDetailDto.currentSlotId`): SUBMITTED once its picks there are in, DRAFT until then. In a contest picked once it is the entry\'s one status. Null for another team\'s entry, always. Don\'t use for: its status on any other slot (`ContestEntryDetailDto.slots`), or whether its picks can change (`slots[].editRefusal`).'),
  },
}, {
  what: 'A contest entry',
  holds: 'its id, its name, the team that made it and, on the viewer\'s own where an entry has one pick a slot, that pick, and its status on the slot the contest\'s pages open on',
  leavesOut: 'other picks, pick count, statuses on other slots, tiebreaker or spend',
  detail: 'ContestEntryDetailDto',
});
export type ContestEntrySummaryDto = z.infer<typeof ContestEntrySummaryDtoSchema>;

/**
 * One entry, whole: the answer of `getContestEntry` and of the entry writes. Every field is always
 * present; what the viewer may not see yet is an empty list, never a missing field.
 */
export const ContestEntryDetailDtoSchema = detailSchema('ContestEntryDetailDto', ContestEntrySummaryDtoSchema, {
  contestId: z.string().describe('The contest the entry is in.'),
  slots: z.array(ContestEntryDetailSlotDtoSchema).describe('The entry\'s status on each covered slot it has a row for, and why the viewer cannot change its picks there, if they cannot, in the contest\'s slot order (#2016). Bounded by the contest\'s covered slots.'),
  shownSlotId: z.uuid().nullable().describe('The covered slot (`contestSeasonSlotId`) the entry\'s page opens on when none is named: the slot the contest\'s pages open on while this viewer can still change its picks, else the latest slot that has locked, whose results there are to show; before any has locked, the slot the contest\'s pages open on. Null only for a contest covering no slot. Don\'t use for: the slot a contest\'s own page opens on (`ContestDetailDto.currentSlotId`).'),
  resultSlotIds: z.array(z.uuid()).describe('The covered slots (`contestSeasonSlotId`) the entry\'s page offers this viewer results for, read with `getContestEntryStanding`, in the contest\'s slot order (#4153): each whose picks are revealed, and for the viewer\'s own entry in a live contest picked slot by slot, each that has its lock. An event\'s slots are listed together in a contest picked once. A slot no event plays is never listed. Empty for a squares entry, whose board is its contest\'s. Bounded by the contest\'s covered slots. Don\'t use for: whether the entry\'s picks can change (`slots[].editRefusal`).'),
  tiebreakerValue: z.number().int().nullable().describe('A roster contest entry\'s tiebreaker, kept on its one slot row (#2016); null until given, for another team\'s entry until its event\'s picks are revealed, and in every other contest, whose tiebreaker is guessed with its game picks.'),
  picksCount: z.number().int().min(0).describe('Number of roster picks saved on this entry, whether or not the viewer may see them yet.'),
  createdAt: z.iso.datetime().describe('When the contest entry was created.'),
  updatedAt: z.iso.datetime().describe('When the contest entry was last updated.'),
  lineups: z.array(ContestEntryLineupDtoSchema).describe('The entry\'s picked participants, one lineup for each of the contest\'s events it has picks in, in the contest\'s event order. To anyone but the owning squad only the events whose picks are revealed are listed, so another team\'s entry lists none before then; an event with no picks to show is never listed. Empty in a contest that picks no participants. Bounded by the contest\'s events. Don\'t use for: how the picks scored (`getContestEntryStanding`).'),
  lineupValue: z.enum(LineupValue).nullable().describe('The value each listed pick shows beside its name (#3140): TIER in a tiered contest, PRICE in a budget one, null in any other. Head the value column from it.'),
}, {
  adds: 'its contest, its status on each covered slot and why the viewer cannot change its picks there, the slot its page opens on, the slots its page shows results for, its tiebreaker, its pick count, and its picks in each event as the viewer may see them with what a budget entry spent',
  returnedBy: ['getContestEntry', 'enterContest', 'updateContestEntry'],
});
export type ContestEntryDetailDto = z.infer<typeof ContestEntryDetailDtoSchema>;


export const ContestCountingRuleDtoSchema = z.object({
  type: z.literal('BEST_N').describe('Sum the best N picks\' totals for each entry.'),
  count: z.number().int().min(1).describe('N: how many picks count toward each entry\'s total.'),
  pickCount: z.number().int().min(1).nullable().describe('M: how many picks a full entry holds under the contest\'s rules, so a client can state "best N of M" once (#1740). A tiered entry\'s is its tiers in play times its picks per tier. Null where it is not known, such as a tiered event not yet tiered.'),
}).describe('How an entry\'s picks combine into its total.');
export type ContestCountingRuleDto = z.infer<typeof ContestCountingRuleDtoSchema>;

export const ContestLeaderboardEventDtoSchema = z.object({
  sportEventId: z.string().describe('The event: what the board is asked for to say which round it is on.'),
  ...EVENT_NAME_FIELDS,
  startDate: z.iso.datetime().describe('The event\'s scheduled start.'),
  status: z.enum(SportEventStatus).describe('The event\'s own status: COMPLETED once it has a winner, CANCELLED when it scores nothing.'),
  isRevealed: z.boolean().describe('Whether its picks are shown to the whole league, so an entry can be opened on it: from its lock on a live contest, at once after a draw, and on a final contest.'),
}).describe('One event of a contest as its leaderboard lists it: what names it, how far it has got, and whether its picks are shown.');
export type ContestLeaderboardEventDto = z.infer<typeof ContestLeaderboardEventDtoSchema>;

/** My entries on a leaderboard read (#3173): every board takes it, with the same meaning. */
const LeaderboardMineSchema = z.boolean().optional().describe('True answers only the entries of the viewer\'s team (My entries, #3173), each at its place on the whole board. A viewer with no entry on the board gets the whole board, so a My entries filter left on never shows an empty one.');

/** The query of the bracket leaderboard: My entries (#3173). Its search is the grid's own. */
const PredictionLeaderboardQuerySchema = z.object({
  mine: LeaderboardMineSchema,
}).describe('Optional query parameters for the bracket leaderboard. Entries keep their places on the whole board and come in board order.');
export type PredictionLeaderboardQuery = z.infer<typeof PredictionLeaderboardQuerySchema>;

const LeaderboardSearchSchema = z.string().max(NAME_MAX_LENGTH).optional().describe('At most 100 characters. Answers only the entries whose entry name or team name holds this text, ignoring case and outer spaces (#3173), each at its place on the whole board; within the viewer\'s entries when `mine` is true too. Blank answers every entry.');

const WeeklyLeaderboardQuerySchema = z.object({
  mine: LeaderboardMineSchema,
  search: LeaderboardSearchSchema,
}).describe('Optional query parameters for the leaderboard of a contest picked week by week. Entries always keep their places on the whole board and come in board order, however they are narrowed.');
export type WeeklyLeaderboardQuery = z.infer<typeof WeeklyLeaderboardQuerySchema>;

export const ContestLeaderboardQuerySchema = z.object({
  sportEventId: z.uuid().optional().describe('The contest event whose round the answer says; its picks must be revealed. Defaults to the contest\'s latest event whose picks are revealed.'),
  mine: LeaderboardMineSchema,
  search: LeaderboardSearchSchema,
}).describe('Optional query parameters for the contest leaderboard. Entries always keep their places on the whole board and come in board order, however they are narrowed.');
export type ContestLeaderboardQuery = z.infer<typeof ContestLeaderboardQuerySchema>;

// --- Responses ---

export const ContestResponseSchema = z.object({
  contest: ContestDetailDtoSchema,
}).describe('The answer of `getContest` and `createContest`: one contest, whole. A contest\'s rules are on the contest-management read (commissioners) and the selection-state read (entries).');
export type ContestResponse = z.infer<typeof ContestResponseSchema>;

const ContestStatusDtoSchema = z.object({
  contestId: z.uuid(),
  status: z.enum(ContestStatus),
  locksAt: z.iso.datetime().nullable().describe('When the contest\'s entries close and it goes live, as `ContestSummaryDto.locksAt`. Null while it has no lock yet.'),
  startsAt: z.iso.datetime().nullable().describe('When its first covered game really starts, as `ContestSummaryDto.startsAt`. Null until that game is placed.'),
  drawnAt: z.iso.datetime().nullable().describe('When its draw was run, as `ContestSummaryDto.drawnAt`. Null until then, and for a contest with no draw.'),
  updatedAt: z.iso.datetime().describe('When the contest itself last changed, as `ContestDetailDto.updatedAt`.'),
  answeredAt: z.iso.datetime().describe('The server\'s time when it answered. A client waits `checkAgainAt` less this from when the answer arrived, so a wrong clock on its device changes nothing.'),
  checkAgainAt: z.iso.datetime().nullable().describe('When to ask again, always after `answeredAt`: 30 minutes before the lock while that is ahead, then 30 seconds on until the contest is live. Null when there is nothing left to watch for (it is live or final, has no lock yet, or is still in Set up past its lock): ask no more on a timer.'),
}).describe('What an open contest page checks to learn that its contest changed (`getContestStatus`), the same for every viewer. When any of `status`, `locksAt`, `startsAt`, `drawnAt` or `updatedAt` differs from the contest the page holds, it reads `getContest` again.');

export const ContestStatusResponseSchema = z.object({
  contestStatus: ContestStatusDtoSchema,
}).describe('A contest\'s status check.');
export type ContestStatusResponse = z.infer<typeof ContestStatusResponseSchema>;

/** Beside the rows of a list that is read again on a timer (#4401): when it was answered. */
const ANSWERED_AT = {
  answeredAt: {
    why: 'what `checkAgainAt` is counted from',
    schema: z.iso.datetime().describe('The server\'s time when it answered. A client waits `checkAgainAt` less this from when the answer arrived, so a wrong clock on its device changes nothing.'),
  },
} as const;

export const ContestListResponseSchema = listResponse('ContestListResponse', 'contests', ContestSummaryDtoSchema, {
  purpose: 'A league\'s current contests (Set up, Open and Live) for Manage contests and My team, in the order every screen lists them: OPEN first, then ACTIVE, then DRAFT, each by `locksAt`, soonest first, with no lock yet last. A client keeps this order.',
  detail: 'getContest',
  dontUseFor: [
    { what: 'League Home, which leads with a few of them', use: 'getLeagueHomeContests' },
    { what: 'a finished contest', use: 'listYearFinishedContests' },
    { what: 'the viewer\'s own entries, their places and the slot waiting for their picks', use: 'listMyContestEntries' },
    { what: 'how many entries a contest holds, whether it is full, or whether the viewer may enter', use: 'getContest' },
  ],
}, {
  fromRows: {
    ...ANSWERED_AT,
    checkAgainAt: {
      why: 'the soonest `locksAt` or `startsAt` of the rows that is still ahead, so the page never works out from its own clock that a contest has closed or started',
      schema: z.iso.datetime().nullable().describe('When to read the list again, always after `answeredAt`: the soonest `locksAt` or `startsAt` on its rows still ahead, and no later than 30 seconds on while an open contest is past its lock and has still to go live. One time for the whole list. Null when no row has a time ahead: read no more on a timer.'),
    },
  },
  loadedFromElsewhere: {},
  noneInAnyView: { from: 'Contest', of: 'the league\'s contests, current or finished', countsUnseen: 'a contest still being set up' },
});
export type ContestListResponse = z.infer<typeof ContestListResponseSchema>;

const LeagueHomeContestsResponseSchema = z.object({
  leading: z.array(ContestSummaryDtoSchema).describe(`The contests League Home leads with, in the order it shows them: live ones first, then those taking entries, soonest closing first, at most ${String(LEADING_CONTESTS_MAX)}. Empty when none is live or taking entries.`),
  others: z.array(ContestSummaryDtoSchema).describe('Every other current contest, in the order `listCurrentContests` lists them. A contest is in one of the two lists, never both.'),
  answeredAt: ANSWERED_AT.answeredAt.schema,
  checkAgainAt: z.iso.datetime().nullable().describe('When to read this again, by the rule of `ContestListResponse.checkAgainAt`, over both lists. Null when no contest has a time ahead: read no more on a timer.'),
}).describe('A league\'s current contests as League Home shows them.');
export type LeagueHomeContestsResponse = z.infer<typeof LeagueHomeContestsResponseSchema>;

export const ContestEntryResponseSchema = z.object({
  contestId: z.string().describe('Contest that owns the entry.'),
  entry: ContestEntryDetailDtoSchema,
}).describe('The answer of an entry write: the entry as written, whole.');
export type ContestEntryResponse = z.infer<typeof ContestEntryResponseSchema>;

export const ContestEntryDetailResponseSchema = z.object({
  contestId: z.string().describe('Contest that owns the entry.'),
  entry: ContestEntryDetailDtoSchema,
}).describe('The answer of `getContestEntry`: one entry, whole.');
export type ContestEntryDetailResponse = z.infer<typeof ContestEntryDetailResponseSchema>;

export const ContestEntryListResponseSchema = listResponse('ContestEntryListResponse', 'entries', ContestEntrySummaryDtoSchema, {
  purpose: 'Who has entered the contest, for the contest page before its leaderboard shows: members and commissioners of the contest\'s league.',
  detail: 'getContestEntry',
  dontUseFor: [
    { what: 'standings or scores', use: 'getContestLeaderboard' },
    { what: 'the ids of the viewer\'s own entries', use: 'getContest' },
  ],
}, {
  fromRows: {
    enteredTeamCount: {
      why: 'a team with several entries counts once, and a draft its team has not submitted does not count',
      schema: z.number().int().min(0).describe('How many teams have entered: the "8" of "8 of 30 members have entered". A team with two entries counts once. A draft does not count, except in a contest whose members make no picks (a random draw), where joining is entering, and in a squares contest, where holding a box is. Worked out from this answer\'s rows, which are every entry of a team that has entered; it holds only while the list is neither paged nor filtered.'),
    },
  },
  loadedFromElsewhere: {
    leagueTeamCount: {
      kind: 'AGGREGATE',
      from: 'Squad',
      why: 'the page prints how many of the league\'s teams have entered',
      decision: '2026-12-28 23:56Z, decisions log #3260 comment 8168437637',
      schema: z.number().int().min(0).describe('How many active teams the contest\'s league has: the "30" of "8 of 30 members have entered".'),
    },
  },
});
export type ContestEntryListResponse = z.infer<typeof ContestEntryListResponseSchema>;

const MyOpenPickSlotDtoSchema = z.object({
  contestSeasonSlotId: z.uuid().describe('The covered slot taking picks now: what the entry\'s pick screen is opened on.'),
  weekNumber: z.number().int().nullable().describe('For a WEEK slot, its week, which the prompt names ("Make week 5 picks"); null otherwise.'),
  status: z.enum(ContestEntryStatus).describe('The entry\'s status on that slot: SUBMITTED once its picks there are in, DRAFT until then.'),
}).describe('The covered slot of a live contest picked slot by slot that waits for an entry\'s picks now (#2641), with whether they are in.');

/**
 * The row of the viewer's own entries across a league's current contests (`listMyContestEntries`):
 * the entry, the contest it is in, and what League Home, the Contests page and My team say of it.
 */
export const MyContestEntrySummaryDtoSchema = summarySchema('MyContestEntrySummaryDto', {
  id: z.string().describe('The entry\'s id.'),
  name: z.string().describe('The entry\'s name.'),
  contestId: z.string().describe('The contest it is in: one of `listCurrentContests`\'s rows.'),
}, {
  status: {
    kind: LoadedKind.CHILD_JOIN,
    from: 'ContestEntrySlot',
    why: 'A row says whether the entry\'s picks are in ("Edit picks" or "Finish your picks"). The entry\'s own slot rows, read with it.',
    schema: z.enum(ContestEntryStatus).describe('The entry\'s status on the covered slot its contest\'s pages open on (#2016): SUBMITTED once that slot\'s picks are in, DRAFT until then.'),
  },
  openPickSlot: {
    kind: LoadedKind.CHILD_JOIN,
    from: 'ContestSeasonSlot',
    why: 'The one thing a member comes to Home to learn in a running contest: which week waits for their picks. Read for the viewer\'s entered live contests only, never for every listed contest.',
    schema: MyOpenPickSlotDtoSchema.nullable().describe('In a live contest picked slot by slot (a pick\'em or survivor), the first covered slot whose picks this entry can change now (#2641, #4148), by the same rule the pick saves refuse by, of those whose matchups are known. A week whose games lock one by one is named after its first lock too, while a later game still takes a change, for an entry submitted for it by then; the team\'s two entries in one contest can so name different weeks, or one none. Null in any other contest, while no slot takes picks, and for an entry that is out, which picks no later week: out as the save has it, from the entry\'s own picks and their games, as soon as a deciding game ends (#4166). Don\'t use for: why a slot takes no picks (`ContestEntryDetailSlotDto.editRefusal` on the entry\'s own read).'),
  },
  addEntryRefusal: {
    kind: LoadedKind.CHILD_JOIN,
    from: 'ContestConfiguration',
    why: 'A row of a contest the team is in offers "Add entry" only while entries are open and the team has entries left, and a page may not work that out from two answers. For the contests taking entries, in a fixed number of statements: their events\' locks and their entry limits.',
    schema: z.enum(ContestEntryRefusal).nullable().describe('Why the team may not add another entry to the contest now, by the rule the entry create refuses by (#4445), but for whether the contest is full; null when neither reason holds. The first that applies: ENTRIES_CLOSED, the contest takes no entries (it is not Open, is drawn, has started, or its league is read-only); TEAM_ENTRIES_USED, the team holds as many entries as the contest gives one team. Never CONTEST_FULL, which this list does not weigh: `entryRefusal` on `getContest` gives it, and the create refuses it. Never NO_TEAM: the row is a team\'s own. The same on each of the team\'s rows in one contest. Don\'t use for: a contest the team has not entered, which has no row here (`entriesOpen` on the contest\'s row, then `entryRefusal` on `getContest`).'),
  },
}, {
  what: 'One of the viewer\'s own entries in a current contest',
  holds: 'its id and name, its contest, whether its picks are in, the slot waiting for its picks, and why the team cannot add another entry to the contest',
  leavesOut: 'picks, pick count, per-slot statuses, tiebreaker or spend',
  detail: 'ContestEntryDetailDto',
});
export type MyContestEntrySummaryDto = z.infer<typeof MyContestEntrySummaryDtoSchema>;

export const MyContestEntryListResponseSchema = listResponse('MyContestEntryListResponse', 'entries', MyContestEntrySummaryDtoSchema, {
  purpose: 'The requester\'s own squad\'s entries, drafts included, in each of a league\'s OPEN and ACTIVE contests (#1197), in the league\'s contest order and then entry-number order, for League Home, the Contests page and My team. Empty without an active squad in the league.',
  detail: 'getContestEntry',
  dontUseFor: [
    { what: 'everyone\'s entries in one contest', use: 'listContestEntries' },
    { what: 'an entry\'s picks', use: 'getContestEntry' },
  ],
}, {
  fromRows: {
    ...ANSWERED_AT,
    checkAgainAt: {
      why: 'the soonest lock or start still ahead of a slot the rows\' contests cover, when which slot waits for picks and whether an entry can be added change',
      schema: z.iso.datetime().nullable().describe('When to read the list again, always after `answeredAt`: the soonest lock or start still ahead of any slot the entered contests cover, and no later than 30 seconds on while an open contest is past its lock and has still to go live, or while an `openPickSlot` is past its first lock and closes with a later game. One time for the whole list. Null when nothing is ahead: read no more on a timer.'),
    },
  },
  loadedFromElsewhere: {},
});
export type MyContestEntryListResponse = z.infer<typeof MyContestEntryListResponseSchema>;

export const ContestEntryDeletionResponseSchema = z.object({
  contestId: z.string().describe('Contest from which the entry was removed.'),
  deleted: z.literal(true).describe('Confirms that the delete operation succeeded.'),
}).describe('Contest-entry deletion response.');
export type ContestEntryDeletionResponse = z.infer<typeof ContestEntryDeletionResponseSchema>;

// --- Published contract (#192) -------------------------------------------------
// Each name becomes `components.schemas.<name>` and an importable generated type.
// The frontend imports these; it must not re-derive a shape from a response map.
registerSchema('CreateContestRequest', CreateContestRequestSchema);
registerSchema('UpdateContestEntryRequest', UpdateContestEntryRequestSchema);
registerSchema('ContestSportEventDto', ContestSportEventDtoSchema);
registerSchema('SetContestCoverageRequest', SetContestCoverageRequestSchema);
registerSchema('ContestCoveredSlotDto', ContestCoveredSlotDtoSchema);
registerSchema('ContestEntrySlotDto', ContestEntrySlotDtoSchema);
registerSchema('ContestEntryDetailSlotDto', ContestEntryDetailSlotDtoSchema);
registerSchema('ContestLeaderboardQuery', ContestLeaderboardQuerySchema);
registerSchema('PredictionLeaderboardQuery', PredictionLeaderboardQuerySchema);
registerSchema('WeeklyLeaderboardQuery', WeeklyLeaderboardQuerySchema);
registerSchema('ContestEntryParticipantDetailDto', ContestEntryParticipantDetailDtoSchema);
registerSchema('ContestEntryLineupDto', ContestEntryLineupDtoSchema);
registerSchema('ParticipantScoringDefinitionId', ParticipantScoringDefinitionIdSchema);
registerSchema('ContestCountingRuleDto', ContestCountingRuleDtoSchema);
registerSchema('ContestLeaderboardEventDto', ContestLeaderboardEventDtoSchema);
registerSchema('ContestResponse', ContestResponseSchema);
registerSchema('LeagueHomeContestsResponse', LeagueHomeContestsResponseSchema);
registerSchema('ContestStatusDto', ContestStatusDtoSchema);
registerSchema('ContestStatusResponse', ContestStatusResponseSchema);
registerSchema('ContestEntryResponse', ContestEntryResponseSchema);
registerSchema('ContestEntryDetailResponse', ContestEntryDetailResponseSchema);
registerSchema('MyOpenPickSlotDto', MyOpenPickSlotDtoSchema);
registerSchema('ContestEntryDeletionResponse', ContestEntryDeletionResponseSchema);
