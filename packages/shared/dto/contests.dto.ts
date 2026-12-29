/**
 * Contest DTOs — request/response schemas for contest endpoints.
 */
import { EVENT_NAME_FIELDS } from './common.dto';
import { z } from 'zod';
import { registerSchema } from './schema-registry';
import { detailSchema, listResponse, LoadedKind, namedRef, summarySchema } from './summary-detail';
import {
  ContestEntryStatus,
  EntryReminderBlock,
  ContestStatus,
  ContestFormat,
  LineupValue,
  SlotPicksRefusal,
  MatchSideOutcome,
  ParticipantScoringDefinitionIdSchema,
  ParticipantType,
  ScoringFamily,
  BoardLayout,
  SeasonSlotStatus,
  ContestType,
  SlotKind,
  Sport,
  SportEventStatus,
  SportStat,
} from '@poolmaster/shared/domain';
import { ContestConfigurationRequestSchema } from './contest-management.dto';
import { SportEventParticipantDtoSchema } from './events.dto';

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
  name: z.string().min(1).max(100).describe('Contest name shown to commissioners and members.'),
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

export const UpdateContestEntryRequestSchema = z.object({
  name: z.string().trim().min(1).max(100).optional().describe('Unique entry name shown anywhere the team entry is listed.'),
  tiebreakerValue: z.number().int().nullable().optional().describe('Optional tiebreaker prediction saved on the contest entry. Refused with 400 CONTEST_FORMAT_MISMATCH on a prediction contest, whose tiebreaker is saved with its game picks (#721).'),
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


/** Why the viewer cannot start an entry in a contest now, as the entry create would refuse it. */
const ContestEntryRefusalSchema = z.enum(['ENTRIES_CLOSED', 'NO_TEAM', 'TEAM_ENTRIES_USED', 'CONTEST_FULL'])
  .describe('Why the viewer cannot start an entry now, the first that applies: ENTRIES_CLOSED, the contest takes no entries; NO_TEAM, the viewer has no active team in its league; TEAM_ENTRIES_USED, their team holds as many entries as the contest gives one team; CONTEST_FULL, the contest holds as many entries as it takes.');
export type ContestEntryRefusal = z.infer<typeof ContestEntryRefusalSchema>;

const ContestEntryReminderOfferDtoSchema = z.object({
  block: z.enum(EntryReminderBlock).nullable().describe('Why no reminder can be sent now, by the rule `sendContestEntryReminder` refuses by; null when one can. ENTRIES_CLOSED: the contest takes no entries. NOT_IN_PLAN: the league\'s plan leaves entry reminders out, so show the button locked. SENT_RECENTLY: one was sent for the slot being entered; the next may go at `availableAgainAt`.'),
  availableAgainAt: z.iso.datetime().nullable().describe('When the next reminder may be sent, while `block` is SENT_RECENTLY; null otherwise.'),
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
  leagueId: z.string().describe('The league that runs it.'),
  championshipYear: z.number().int().describe('The championship year the contest counts toward (#2021): its Season\'s year, copied at creation and never changed, however late it goes final. "Counts toward the 2025 championship" for an NFL 2025 contest settled in February 2026.'),
  membersPick: z.boolean().describe('Whether the contest\'s members choose their own picks (#2698): false for a random draw, whose draw deals each entry its picks, so a member only enters. A client words its way in from this ("Make your picks" or "Join the draw"), never from the contest type.'),
  drawnAt: z.iso.datetime().nullable().describe('When a random-draw contest\'s draw dealt its picks (#601). From then on its entries are closed, though it stays OPEN until its event starts. Null until then, and for every other contest type.'),
  sport: z.enum(Sport).describe('The sport of the contest\'s Season.'),
  sportUrlSegment: z.string().describe('The URL segment of that sport: what a link to its How to Play names it by.'),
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
    why: 'League Home chooses its heroes and a row offers entry by it. Decided from the contest\'s own status, its league\'s and its draw, and for an OPEN contest every covered slot\'s lock and every event\'s own row, since one event with no lock or already started closes its entries. It adds no statement to the close time\'s reads.',
    schema: z.boolean().describe('Whether the contest takes entries and entry changes now (#2881), by the one rule the entry create, update and withdraw apply: it is Open, undrawn, its league is active, and none of its events has started. A client says entries are open, shows when they close, and offers changes on this answer alone; it does not judge it from the status or the clock.'),
  },
}, {
  what: 'A contest',
  holds: 'its own name, status, type, league and championship year, its sport, when it closes and starts, and whether it takes entries now',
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
  coveredSlots: z.array(ContestCoveredSlotDtoSchema).describe('The Season slots the contest covers, in play order (#2014), fixed at creation.'),
  currentSlotId: z.uuid().nullable().describe('The covered slot the contest\'s pages open on when none is named (#2014): its first covered slot, not cancelled, whose lock has not passed (the one being picked), else its last. A slot has locked by the one rule, isLocked (#3078): its lock time has passed, whatever the feed\'s start or status says; a slot with no lock yet has not. Null only for a contest that covers no slot.'),
  picksPlayers: z.boolean().describe('Whether the contest\'s entries pick players rather than the event\'s own competitors (#4105): true for a Clutch Card, whose picks are players of the teams playing. A client words a pick from this ("player", else the sport\'s word for a competitor: "team", "golfer"), never from the contest type.'),
  entriesPerContest: z.number().int().min(1).nullable().describe('The most entries the contest takes, every squad\'s drafts included: its league plan\'s cap or its expansion (#987), whichever is higher. Null for no limit.'),
  isFull: z.boolean().describe('Whether the contest holds as many entries as it takes (#3133): every entry it holds, every team\'s drafts included, has reached `entriesPerContest`, by the one rule the entry create applies. Never true for a contest with no limit. Apart from the viewer: `canEnter` also weighs their team.'),
  canEnter: z.boolean().describe('Whether the viewer can start an entry in the contest now (#2633), by the rule the entry create applies: its entries are open, the viewer has an active team in the league, the team holds fewer entries than the contest\'s most entries per team, and the contest holds fewer than `entriesPerContest`. On its page a client offers to start or add an entry only when this is true, and shows `entryRefusal` when it is not. Not on a list row: a list offers entry by `entriesOpen`, and the enter call refuses.'),
  entryRefusal: ContestEntryRefusalSchema.nullable().describe('Why the viewer cannot start an entry now, by the same rule as `canEnter` (#3980): null exactly when `canEnter` is true. The page a member reaches from a list\'s entry button shows this before any pick screen; the entry create refuses by the same rule.'),
  canWithdraw: z.boolean().describe('Whether the viewer can withdraw their team\'s entries now (#2673), by the rule `DELETE .../entries/:entryId` applies: the team holds an entry and the contest\'s entries are open, which is until its entry cutoff, for every contest type (picks, boxes and predictions go with the entry). An entry is renamed by the same rule (#2873). A client offers "Withdraw" and ✎ (the entry\'s pick screen, where its picks and name change) on each of the team\'s own entries only when this is true. Don\'t use for: whether a slot\'s picks can still change, which `canEdit` on the entry\'s slots says; a live contest picked slot by slot takes its later slots\' picks after this turns false (`MyContestEntrySummaryDto.openPickSlot`).'),
  canManage: z.boolean().describe('Whether the viewer manages this contest (#2873): a root admin, or an active commissioner of its league, the access every contest-management route requires. A client links to the contest\'s manage page only when this is true.'),
  entryReminder: ContestEntryReminderOfferDtoSchema.nullable().describe('Whether the viewer may send the contest\'s entry reminder by hand now (#4109); null for a viewer who does not manage it.'),
  isPickingOver: z.boolean().describe('Whether the contest takes no more picks on any covered slot (#2016): it is final, its draw has dealt them, or every slot\'s picks have closed. False in Set up.'),
  myEntryIds: z.array(z.string()).describe('The requester\'s own squad\'s entries in the contest, drafts included, in entry-number order (#1197). Empty without an active squad in the league. Bounded by the entries one team may hold.'),
  endsAt: z.iso.datetime().nullable().describe('When the contest ended; null until it has.'),
  createdAt: z.iso.datetime().describe('When the contest was created.'),
  updatedAt: z.iso.datetime().describe('When the contest\'s own row last changed.'),
}, {
  adds: 'its events and covered slots with each slot\'s pick window, the slot its pages open on, its entry cap and whether it is full, whether its entries pick players, and what this viewer may do in it: enter (and why not), withdraw, manage, send its entry reminder',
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

const ContestEntrySpendDtoSchema = z.object({
  sportEventId: z.uuid().describe('One of the contest\'s events the entry has picks in.'),
  spent: z.number().describe('What the entry\'s picks in the event cost, in dollars summed in whole cents: the sum the pick room judges the lineup by.'),
  salaryCap: z.number().nullable().describe('The event\'s salary cap (#2050); null when its set has none.'),
}).describe('A budget entry\'s spend in one event (#3140).');

/**
 * The row of the contest's entry list (`listContestEntries`): who has entered, and nothing an
 * entry holds. Built Summary first (#4085); `ContestEntryDetailDto` extends it.
 */
export const ContestEntrySummaryDtoSchema = summarySchema('ContestEntrySummaryDto', {
  id: z.string().describe('The entry\'s id.'),
  name: z.string().describe('The entry\'s name, as its team gave it.'),
  squad: namedRef('The team that made the entry.'),
}, {}, {
  what: 'A contest entry',
  holds: 'its id, its name and the team that made it',
  leavesOut: 'picks, pick count, slot statuses, tiebreaker or spend',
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
  tiebreakerValue: z.number().int().nullable().describe('A roster contest entry\'s tiebreaker, kept on its one slot row (#2016); null until given, and in every other contest, whose tiebreaker is guessed with its game picks.'),
  picksCount: z.number().int().min(0).describe('Number of roster picks saved on this entry, whether or not the viewer may see them yet.'),
  createdAt: z.iso.datetime().describe('When the contest entry was created.'),
  updatedAt: z.iso.datetime().describe('When the contest entry was last updated.'),
  participants: z.array(ContestEntryParticipantDetailDtoSchema).describe('The entry\'s picked participants, each naming its event, in lineup order (#3140): by the contest\'s event order, then tier 1 first, then the dearest first, a pick with no tier or price after those with one, then by name; a client keeps this order. To anyone but the owning squad only the picks of events whose picks are revealed are listed, so another team\'s entry lists none before then. Bounded by the contest\'s roster size.'),
  lineupValue: z.enum(LineupValue).nullable().describe('The value each listed pick shows beside its name (#3140): TIER in a tiered contest, PRICE in a budget one, null in any other. Head the value column from it.'),
  spends: z.array(ContestEntrySpendDtoSchema).describe('In a budget contest, the entry\'s spend in each of the contest\'s events it lists picks in, in event order; empty in any other contest. Bounded by the contest\'s events.'),
}, {
  adds: 'its contest, its status on each covered slot and why the viewer cannot change its picks there, the slot its page opens on, the slots its page shows results for, its tiebreaker, its pick count, its picks as the viewer may see them, and a budget entry\'s spend',
  returnedBy: ['getContestEntry', 'enterContest', 'updateContestEntry'],
});
export type ContestEntryDetailDto = z.infer<typeof ContestEntryDetailDtoSchema>;


/**
 * The contest leaderboard (#248). Cross-sport: an entry's standing and its picks are the same
 * objects in every sport, and the sport-shaped value — golf's total against par, a race's
 * points — is the entry standing's scoring-family extension (`golf` or `race`), as on
 * `ContestEntryStanding` in persistence. The event's field is published as the event's own
 * canonical `SportEventParticipantDto` rows, not a second leaderboard-shaped copy of them: round
 * scores, race results, standings and their extensions come from there, and a client renders
 * them as the texts the API gives with each score.
 */
export const ScoredContestEntryPickGolfDtoSchema = z.object({
  scoreToParText: z.string().nullable().describe('The golfer\'s score in this contest against par, as golf\'s to-par scoring shows it ("E", "+3", "-2"), so a client shows it as given: their event total, with every round they did not play scored as the leaderboard\'s unplayedRoundToParText. Differs from the event standing\'s only when unplayedRoundNumbers is non-empty. Null while unscored.'),
  unplayedRoundNumbers: z.array(z.number().int().min(1)).describe('Rounds scored as the leaderboard\'s unplayedRoundToParText because the golfer did not play them: cut, withdrawn, removed from the field, or no score once the field moved past the round. Empty when none.'),
}).describe('Golf extension of a scored pick: the golfer\'s contest score and the rounds in it scored as 80 strokes.');
export type ScoredContestEntryPickGolfDto = z.infer<typeof ScoredContestEntryPickGolfDtoSchema>;

export const ScoredContestEntryPickRaceDtoSchema = z.object({
  points: z.number().int().nullable().describe('The runner\'s points in this contest: the contest\'s points table at its finishing place (0 beyond the table), or its "did not finish" points when it did not finish, was disqualified, did not start or was scratched. Null until the race result is official.'),
  pointsText: z.string().nullable().describe('points as the leaderboard\'s scoring definition shows it (#2122), the text a client shows as the pick\'s total. Null when points is null.'),
}).describe('Finish-position extension of a scored pick: the runner\'s points from the contest\'s points table.');
export type ScoredContestEntryPickRaceDto = z.infer<typeof ScoredContestEntryPickRaceDtoSchema>;

const KnockoutTeamGameDtoSchema = z.object({
  roundNumber: z.number().int().describe('The round the match was played in; the board\'s round names name it.'),
  opponentId: z.string().nullable().describe('The field row (`sportEventParticipantId`, as `participants[].id`) the team played; null where the other side was never filled, as in a walkover.'),
  outcome: z.enum([MatchSideOutcome.WON, MatchSideOutcome.LOST, MatchSideOutcome.TIED]).describe('How the match went for the team: WON, LOST, or TIED for a group matchday that ended level.'),
}).describe('One completed match of a picked team\'s, from its own side (#3140).');

const KnockoutTeamNextGameDtoSchema = z.object({
  roundNumber: z.number().int().describe('The round the match is in.'),
  opponentId: z.string().nullable().describe('The field row the team plays; null until the other side is decided.'),
  startsAt: z.iso.datetime().nullable().describe('The match\'s scheduled start; null until one is set.'),
  inProgress: z.boolean().describe('Whether the match is under way now.'),
}).describe('A picked team\'s next match while it is still in (#3140): its earliest match still to be played, or under way.');

export const ScoredContestEntryPickKnockoutDtoSchema = z.object({
  points: z.number().int().nullable().describe('The team\'s points in this contest: each round it won a match in scores that round\'s value, plus the upset bonus when the contest has one on. A bye counts as a win: a team placed straight into a later round scores each skipped round\'s value once that round is decided, with no upset bonus. Null until the bracket has a result.'),
  pointsText: z.string().nullable().describe('points as the leaderboard\'s scoring definition shows it (#2122), the text a client shows as the pick\'s total. Null when points is null.'),
  wins: z.number().int().min(0).describe('Matches the team has won, each bye whose skipped round is decided counted as a win.'),
  upsetBonusPoints: z.number().int().min(0).describe('The part of the points that is upset bonus; 0 when the bonus is off.'),
  isAlive: z.boolean().describe('False once the team has lost a match.'),
  outInRoundNumber: z.number().int().nullable().describe('The round of the knockout match the team lost (#3140); null while it is in, and for a team out without losing one (withdrawn, or left out of the knockout by a group stage). A client says which round a team went out in from this alone.'),
  games: z.array(KnockoutTeamGameDtoSchema).describe('Every completed match of the team\'s, group matchdays included, in round then match order (#3140). A client lists these as the team\'s results and never reads them off the bracket.'),
  nextGame: KnockoutTeamNextGameDtoSchema.nullable().describe('While the team is in, its next match (#3140); null once it is out or has no match left.'),
}).describe('Head-to-head extension of a scored pick: the team\'s knockout points and how they came about.');
export type ScoredContestEntryPickKnockoutDto = z.infer<typeof ScoredContestEntryPickKnockoutDtoSchema>;

const ScoredContestEntryPickCompositeDtoSchema = z.object({
  points: z.number().int().nullable().describe('The player\'s points in this contest: their composite scores under the contest\'s scoring profile, summed over the covered Games their team has played. Null until a covered Game scores them.'),
  pointsText: z.string().nullable().describe('points as the leaderboard\'s scoring definition shows it (#2122), the text a client shows as the pick\'s total. Null when points is null.'),
  gameCount: z.number().int().min(0).describe('How many of the covered Games have scored them so far.'),
  stats: z.array(z.object({
    stat: z.enum(SportStat).describe('The stat, as the league\'s box scores count it.'),
    value: z.number().int().describe('Its stored values summed over the covered Games played so far.'),
    points: z.number().describe('The points those values earn under the contest\'s scoring profile, unrounded. Each Game\'s score rounds down once, so the line can sum to a little more than `points`.'),
  })).describe('The player\'s stat line over the covered Games played so far: each stat the contest\'s scoring profile counts, from the stored box scores the points come from, in the profile\'s order. A stat the profile does not count is left out. Empty until a covered Game is played.'),
}).describe('Composite-total extension of a scored pick (a Clutch Card\'s player): the player\'s points from the Games played, and the stat line they came from.');

export const ScoredContestEntryPickDtoSchema = z.object({
  pickId: z.string().describe('ContestEntryPick row identifier.'),
  sportEventParticipantId: z.string().describe('The picked field row. Its scores are the matching entry of `participants`; a pick is a pointer, not a copy.'),
  pickedAt: z.iso.datetime().describe('When this participant was picked.'),
  slot: z.number().int().nullable().describe('Deprecated, always null: picks have no slot column (#632, #2042). Kept because a stored leaderboard is served by tasks on older code during a rolling deploy, and a board format may only add fields (rules/service-rules.md, Response Rules).'),
  isDropped: z.boolean().describe('Whether this scored pick is currently dropped because better picks fill the counting places.'),
  golf: ScoredContestEntryPickGolfDtoSchema.nullable().describe('Present for a golf contest; null otherwise.'),
  race: ScoredContestEntryPickRaceDtoSchema.nullable().describe('Present for a finish-position contest (a horse race); null otherwise.'),
  knockout: ScoredContestEntryPickKnockoutDtoSchema.nullable().describe('Present for a head-to-head contest (a basketball bracket); null otherwise.'),
  composite: ScoredContestEntryPickCompositeDtoSchema.nullable().describe('Present for a contest scored by composite total (a Clutch Card); null otherwise.'),
}).describe('One pick on a contest entry, with whether it counts.');
export type ScoredContestEntryPickDto = z.infer<typeof ScoredContestEntryPickDtoSchema>;

export const ContestEntryEventResultDtoSchema = z.object({
  sportEventId: z.string().describe('The event.'),
  totalScoreText: z.string().nullable().describe('The entry\'s score in the event as the leaderboard\'s scoring definition shows it ("+3" to par, "25" points): the sum of its counting picks\' contest scores there, or, for an event it missed, a missed lineup\'s score (golf: 80 strokes a round for each counted pick). Null until a pick is scored.'),
  position: z.number().int().nullable().describe('The entry\'s rank in the event, 1 best; null while unscored. Once the event is settled, an entry that missed it ranks too, scored as a missed lineup (#714).'),
  displayPosition: z.string().nullable().describe('Position as shown, "T" prefixed for a tie.'),
}).describe('An entry\'s result in one event of its contest (#713): one week\'s score, one major\'s.');
export type ContestEntryEventResultDto = z.infer<typeof ContestEntryEventResultDtoSchema>;

export const ContestEntryStandingDtoSchema = z.object({
  entryId: z.string().describe('Contest entry identifier.'),
  entryName: z.string().describe('Entry display name.'),
  squadId: z.string().describe('Squad identifier.'),
  squadName: z.string().describe('Squad display name.'),
  position: z.number().int().nullable().describe('The entry\'s rank in the contest by its total, direction-free: 1 is best in every sport. Null while unscored.'),
  tied: z.boolean().describe('Whether another entry shares this place; false while unscored.'),
  displayPosition: z.string().nullable().describe('Position as shown, "T" prefixed for a tie.'),
  totalScoreText: z.string().nullable().describe('The entry\'s contest total as the leaderboard\'s scoring definition shows it ("+3" to par, "25" points): the sum of its scores in the events it submitted (#713); in a one-event contest, that event\'s score. Null until a pick is scored.'),
  events: z.array(ContestEntryEventResultDtoSchema).describe('The entry\'s score and place in each event it submitted whose picks are revealed, in the contest\'s event order.'),
  picks: z.array(ScoredContestEntryPickDtoSchema).describe('The entry\'s picks in the shown event, counting picks first; empty when it did not submit that event.'),
  picksOutsideField: z.array(z.object({
    pickId: z.string().describe('The pick\'s identifier, the same in every event of the contest.'),
    participantId: z.string().describe('The team: no entry of `participants` matches it, since the shown event\'s field holds no row for it.'),
    participantName: z.string().describe('The team\'s name.'),
    pickedAt: z.iso.datetime().describe('When the team was dealt.'),
    isAlive: z.boolean().describe('False once the shown event\'s field is known to be whole, so the team is out of it (it did not reach this stage); true while that is not known yet.'),
  })).describe('In a contest covering a whole Season, the teams the entry holds that are not in the shown event\'s field: a team that went out before this stage. They score nothing in the shown event and are not among `picks`. Empty for every other contest.'),
}).describe('One entry\'s standing in a contest leaderboard: its contest total, its result in each event, and its picks in the shown event. Each pick\'s score lives in its sport\'s block.');
export type ContestEntryStandingDto = z.infer<typeof ContestEntryStandingDtoSchema>;

export const ContestCountingRuleDtoSchema = z.object({
  type: z.literal('BEST_N').describe('Sum the best N picks\' totals for each entry.'),
  count: z.number().int().min(1).describe('N: how many picks count toward each entry\'s total.'),
  pickCount: z.number().int().min(1).nullable().describe('M: how many picks a full entry holds under the contest\'s rules, so a client can state "best N of M" once (#1740). A tiered entry\'s is its tiers in play times its picks per tier. Null where it is not known, such as a tiered event not yet tiered.'),
}).describe('How an entry\'s picks combine into its total.');
export type ContestCountingRuleDto = z.infer<typeof ContestCountingRuleDtoSchema>;

export const ContestLeaderboardEventDtoSchema = z.object({
  sportEventId: z.string().describe('The event: what the board is asked for to show its picks, and what an entry\'s `events` name.'),
  ...EVENT_NAME_FIELDS,
  startDate: z.iso.datetime().describe('The event\'s scheduled start.'),
  status: z.enum(SportEventStatus).describe('The event\'s own status: COMPLETED once it has a winner, CANCELLED when it scores nothing.'),
  isRevealed: z.boolean().describe('Whether its picks are shown to the whole league, so the board can be asked for it: from its lock on a live contest, at once after a draw, and on a final contest.'),
}).describe('One event of a contest as its leaderboard lists it: what names it, how far it has got, and whether the board can show it.');

export const ContestLeaderboardResponseSchema = z.object({
  contestId: z.string().describe('Contest whose leaderboard was requested.'),
  contestStatus: z.enum(ContestStatus).describe('The contest\'s own status when the board was made (#4095). A page showing a live board reads the contest again when this differs from the status it holds, which is how it learns the contest is final.'),
  events: z.array(ContestLeaderboardEventDtoSchema).min(1).describe('Every event the contest covers, in play order (#4095). A page showing the board names, switches between and marks its events from here, not from the contest, which it does not read again while the contest is live.'),
  sportEventId: z.string().describe('The event whose field and picks are shown: the one asked for, else the contest\'s latest event whose picks are revealed.'),
  sport: z.enum(Sport).describe(
    'Sport of the event the contest runs on. A client reads the sport\'s words ("golfer", "round") by it.',
  ),
  participantType: z.enum(ParticipantType).describe('Who competes in the shown event, from its sport league. A client reads the event\'s definition from the sport and these two.'),
  scoringFamily: z.enum(ScoringFamily).describe('How the shown event is scored, from its sport league.'),
  boardLayout: z.enum(BoardLayout).describe('How a client lays out the board (#2020), set by the API from the shown event\'s scoring family: FIELD ranks the event\'s field by its scores; MATCHUPS shows each picked team\'s games. A contest scored by composite total (a Clutch Card) picks players, so its board is FIELD whatever the event\'s family.'),
  scoringDefinitionId: ParticipantScoringDefinitionIdSchema.describe(
    'The participant scoring definition this leaderboard was ranked by. Positions are already ranked and direction-free, and every score comes with its text as this definition shows it.',
  ),
  standsLevel: z.boolean().describe('Whether the board stands level (#1768, #2632): the contest is live and no entry has a score yet, so every entry holds 1st together ("T1"; "1" alone) and each entry\'s totalScoreText reads a score of 0 as the scoring definition shows it ("E" to par, "0" points). False otherwise, a final board with nothing scored included, whose entries stay unplaced.'),
  countingRule: ContestCountingRuleDtoSchema,
  upsetBonus: z.boolean().describe('Whether the contest scores an upset bonus (#1748): a knockout contest whose bonus rule is on, so a client shows each pick\'s bonus in its own column even before any team has earned one. False for every other contest.'),
  unplayedRoundToParText: z.string().nullable().describe('What each round a golfer did not play adds to their contest score, as golf\'s to-par scoring shows it ("+8"): the contest\'s setting, so a client states it in its footnote and shows an unplayed round as it. Null for a contest not scored by golf\'s to-par total.'),
  currentRound: z.object({
    roundNumber: z.number().int().min(1).describe('The round the shown event\'s field is on: the highest round any participant is still playing, else the highest any has finished.'),
    isComplete: z.boolean().describe('Whether that round has finished: no participant is still playing it.'),
  }).nullable().describe('The round the shown event\'s field is on, for the leaderboard header. Null before a single round is scored, and for an event scored by match or by finish, which has no rounds.'),
  roundNumbers: z.array(z.number().int().min(1)).describe('The rounds the board shows a column for, in round order (#3140): every round a field row has, and each round a withdrawn golfer\'s pick counts as unplayed. A client draws these columns and never works them out from the field.'),
  participants: z.array(SportEventParticipantDtoSchema).describe('The shown event\'s field, as the event publishes it: in seed order, unseeded last. Picks point into it by sportEventParticipantId.'),
  entries: z.array(ContestEntryStandingDtoSchema).describe('Contest entries that submitted at least one revealed event, best total first.'),
  asOf: z.iso.datetime().nullable().describe('Latest standing timestamp the leaderboard reflects, or null when there is none.'),
}).describe(
  'Member-facing contest leaderboard. Live, entry standings are computed from the events\' standings; a completed event answers from the standings frozen when it settled, and a COMPLETED contest\'s totals are the ones frozen at its settlement.',
);

/** My entries on a leaderboard read (#3173): every board takes it, with the same meaning. */
const LeaderboardMineSchema = z.boolean().optional().describe('True answers only the entries of the viewer\'s team (My entries, #3173), each at its place on the whole board. A viewer with no entry on the board gets the whole board, so a My entries filter left on never shows an empty one.');

/** The query of the bracket, pick'em and survivor leaderboards: My entries (#3173). Their search is the grid's own. */
const PredictionLeaderboardQuerySchema = z.object({
  mine: LeaderboardMineSchema,
}).describe('Optional query parameters for the bracket, pick\'em and survivor leaderboards. Entries keep their places on the whole board and come in board order.');
export type PredictionLeaderboardQuery = z.infer<typeof PredictionLeaderboardQuerySchema>;

/** The longest search text a leaderboard read takes (#3173). */
const LEADERBOARD_SEARCH_MAX_LENGTH = 100;

export const ContestLeaderboardQuerySchema = z.object({
  sportEventId: z.uuid().optional().describe('The contest event whose field and picks to show; its picks must be revealed. Defaults to the contest\'s latest event whose picks are revealed.'),
  mine: LeaderboardMineSchema,
  search: z.string().max(LEADERBOARD_SEARCH_MAX_LENGTH).optional().describe('At most 100 characters. Answers only the entries whose entry name or team name holds this text, ignoring case and outer spaces (#3173), each at its place on the whole board; within the viewer\'s entries when `mine` is true too. Blank answers every entry.'),
}).describe('Optional query parameters for the contest leaderboard. Entries always keep their places on the whole board and come in board order, however they are narrowed.');
export type ContestLeaderboardQuery = z.infer<typeof ContestLeaderboardQuerySchema>;
export type ContestLeaderboardResponse = z.infer<typeof ContestLeaderboardResponseSchema>;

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

export const ContestListResponseSchema = listResponse('ContestListResponse', 'contests', ContestSummaryDtoSchema, {
  purpose: 'A league\'s current contests (Set up, Open and Live) for League Home, the Contests page, Manage contests and My team, in the order every screen lists them: OPEN first, then ACTIVE, then DRAFT, each by `locksAt`, soonest first, with no lock yet last. A client keeps this order.',
  detail: 'getContest',
  dontUseFor: [
    { what: 'a finished contest', use: 'listYearFinishedContests' },
    { what: 'the viewer\'s own entries, their places and the slot waiting for their picks', use: 'listMyContestEntries' },
    { what: 'how many entries a contest holds, whether it is full, or whether the viewer may enter', use: 'getContest' },
  ],
});
export type ContestListResponse = z.infer<typeof ContestListResponseSchema>;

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

export const ContestEntryPlaceDtoSchema = z.object({
  entryId: z.string().describe('The entry placed: one of the response\'s `entries`.'),
  position: z.number().int().min(1).describe('The entry\'s place in its contest as its leaderboard stands, 1 best in every sport; entries level share it.'),
  tied: z.boolean().describe('Whether another entry shares this place.'),
  displayPosition: z.string().describe('The place as the leaderboard shows it, "T3" when shared.'),
  isOut: z.boolean().describe('Whether the entry is out of its survivor contest, as its leaderboard has it (`alive` false): an entry that is out picks no later week, so it is asked for none (#2641). False in every other format.'),
}).describe('One entry\'s place in a live contest, the same place its leaderboard shows (#1565).');
export type ContestEntryPlaceDto = z.infer<typeof ContestEntryPlaceDtoSchema>;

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
    schema: MyOpenPickSlotDtoSchema.nullable().describe('In a live contest picked slot by slot (a pick\'em or survivor), the first covered slot whose pick window is open now (#2641). That window closes at the slot\'s first lock, so a week whose games lock one by one is no longer named once its first game locks, though its later games still take changes until they lock: the entry\'s own read says that (`ContestEntrySlotDto.canEdit`); naming the week by that rule is #4148. Null in any other contest, while no slot takes picks, and for an entry its leaderboard has out, which picks no later week.'),
  },
  canAddEntry: {
    kind: LoadedKind.CHILD_JOIN,
    from: 'ContestConfiguration',
    why: 'A row of a contest the team is in offers "Add entry" only while the team has entries left. One read of the entry limits of the open contests the team has entered.',
    schema: z.boolean().describe('Whether the team holds fewer entries in the contest than it gives one team, by the rule the entry create applies; the same on each of the team\'s rows in one contest, and false once the contest is not OPEN. It does not weigh whether the contest is full or its entries have closed: the contest\'s row says whether entries are open, and `getContest` gives the refusal.'),
  },
  place: {
    kind: LoadedKind.AGGREGATE,
    from: 'ContestEntryStanding',
    why: 'A live contest\'s row says where the viewer stands ("3rd"). One read of the kept boards of the viewer\'s entered live contests.',
    decision: '2026-12-29 00:05Z, decisions log #3260: the place stays on pages that do not list entries, without "of N"',
    schema: ContestEntryPlaceDtoSchema.nullable().describe('Its place as its ACTIVE contest\'s leaderboard stands, read from the same stored board the leaderboard answers from (#1565). Null for an entry the board does not rank: one in an OPEN contest, one not yet scored, any in a contest whose picks are not revealed yet, and any in a squares contest.'),
  },
  isContestBest: {
    kind: LoadedKind.AGGREGATE,
    from: 'ContestEntryStanding',
    why: 'A contest\'s row shows one place for a team with several entries. It rides on the place\'s read and adds none.',
    decision: '2026-12-29 00:05Z, decisions log #3260: the place stays on pages that do not list entries',
    schema: z.boolean().describe('Whether this is the entry whose place its contest\'s row shows (#3317): the best placed of the team\'s entries in the contest, the first in entry order where two share it. False on every entry of a contest where none is ranked.'),
  },
}, {
  what: 'One of the viewer\'s own entries in a current contest',
  holds: 'its id and name, its contest, whether its picks are in, the slot waiting for its picks, and its place while its contest is live',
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
registerSchema('ContestEntryEventResultDto', ContestEntryEventResultDtoSchema);
registerSchema('ContestLeaderboardQuery', ContestLeaderboardQuerySchema);
registerSchema('PredictionLeaderboardQuery', PredictionLeaderboardQuerySchema);
registerSchema('ContestEntryParticipantDetailDto', ContestEntryParticipantDetailDtoSchema);
registerSchema('ContestEntrySpendDto', ContestEntrySpendDtoSchema);
registerSchema('ParticipantScoringDefinitionId', ParticipantScoringDefinitionIdSchema);
registerSchema('ScoredContestEntryPickGolfDto', ScoredContestEntryPickGolfDtoSchema);
registerSchema('ScoredContestEntryPickDto', ScoredContestEntryPickDtoSchema);
registerSchema('ContestEntryStandingDto', ContestEntryStandingDtoSchema);
registerSchema('ContestCountingRuleDto', ContestCountingRuleDtoSchema);
registerSchema('ContestLeaderboardEventDto', ContestLeaderboardEventDtoSchema);
registerSchema('ContestLeaderboardResponse', ContestLeaderboardResponseSchema);
registerSchema('ContestResponse', ContestResponseSchema);
registerSchema('ContestStatusDto', ContestStatusDtoSchema);
registerSchema('ContestStatusResponse', ContestStatusResponseSchema);
registerSchema('ContestEntryResponse', ContestEntryResponseSchema);
registerSchema('ContestEntryDetailResponse', ContestEntryDetailResponseSchema);
registerSchema('ContestEntryPlaceDto', ContestEntryPlaceDtoSchema);
registerSchema('ContestEntryRefusal', ContestEntryRefusalSchema);
registerSchema('MyOpenPickSlotDto', MyOpenPickSlotDtoSchema);
registerSchema('ContestEntryDeletionResponse', ContestEntryDeletionResponseSchema);
