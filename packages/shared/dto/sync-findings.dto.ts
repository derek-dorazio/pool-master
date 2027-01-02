/**
 * Sync finding DTOs (#1999, league model 2): the one list of problems the sync found, and a root
 * admin's actions on each. Root admin only.
 */
import { z } from 'zod';
import {
  AdminOverrideFact,
  CupName,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  ProviderSyncFindingReason,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  ProviderSyncKind,
  ProviderSeasonType,
  SeriesFormat,
  SlotKind,
  Sport,
  StartPrecision,
} from '@poolmaster/shared/domain';
import { DateTimeSchema, EVENT_NAME_FIELDS } from './common.dto';
import { registerSchema } from './schema-registry';

export const ProviderSyncFindingSeveritySchema = z.enum(ProviderSyncFindingSeverity).describe('ERROR: synced data is wrong or missing until someone acts (it also raises the alarm when it opens). WARNING: something the sync skipped or guessed at. INFO: something it noticed and left alone on purpose.');
export const ProviderSyncFindingStatusSchema = z.enum(ProviderSyncFindingStatus).describe('OPEN until it is RESOLVED (an admin fixed it; a missing webhook secret also resolves once it is set) or WAIVED (an admin accepted it, with a note). A waived finding stays waived when the sync sees it again; a resolved one opens again.');
export const ProviderSyncFindingKindSchema = z.enum(ProviderSyncFindingKind).describe('What it is about. UNMAPPED_PARTICIPANT: the feed sent a participant id no participant of the league is mapped to (providerValue). WEBHOOK_SECRET_MISSING: the Provider\'s webhooks are on but its signing secret is not set here. PROVIDER_RATE_LIMITED: the Provider has rate limited every call for a while (WARNING after 15 minutes, ERROR after the league\'s quiet threshold); it resolves on the Provider\'s next answer. SLOT_NAME_UNMATCHED: a tournament whose normalized name (providerValue) no NAME_PATTERN mapping of the league matches, so it has no Season slot (INFO; LINK_SLOT adds the name as a pattern). SLOT_NAME_AMBIGUOUS: a tournament whose normalized name matches more than one slot, or one another tournament already has (ERROR). SLOT_SEASON_COMPETITION_MISSING: a tournament whose name matched a slot whose phase the Season does not have, so no Season slot could be made (ERROR). SYNC_FAILED: a sync run of the league (of the event, when it names one) ended FAILED, and no run of the same sync has completed since (ERROR, syncKind says which sync). SYNC_ROWS_FAILED: the last run of a sync of the league (of the event, when it names one) could not use some of the rows the provider sent, and wrote the rest (ERROR; syncKind says which sync, reasonCount how many rows, and the run\'s FAILED change rows say which and why). It resolves on the next run whose rows all read: the feed\'s corrected row. Until then a result of a failed row is the one a root admin enters.');
export const ProviderSyncFindingActionSchema = z.enum(ProviderSyncFindingAction).describe('MAP_PARTICIPANT: mapProviderSyncFindingParticipant. LINK_SLOT: listProviderSyncFindingSlotChoices, then linkProviderSyncFindingSlot. COMPLETE_SLOT: setEventSlotStatus on the slot of the finding\'s event whose game will not be played, from the event\'s Slots tab. RESOLVE, WAIVE (with a note) and REOPEN: changeProviderSyncFindingStatus.');

export const ProviderSyncFindingDtoSchema = z.object({
  id: z.uuid(),
  kind: ProviderSyncFindingKindSchema,
  severity: ProviderSyncFindingSeveritySchema,
  status: ProviderSyncFindingStatusSchema,
  sportLeague: z.object({ id: z.uuid(), name: z.string(), sport: z.enum(Sport), sportUrlSegment: z.string().describe('The URL segment of its sport: what a link to one of its events names the sport by.') }).describe('The sport league it is about: every finding has one.'),
  sportEvent: z.object({ id: z.uuid(), ...EVENT_NAME_FIELDS }).nullable().describe('The event it is about; null when its kind names none.'),
  provider: z.object({ id: z.uuid(), name: z.string() }).nullable().describe('The Provider it is about; null when its kind names none.'),
  providerValue: z.string().nullable().describe('What the feed sent that nothing maps: an UNMAPPED_PARTICIPANT\'s participant id as the feed sent it, or a SLOT_NAME_ finding\'s normalized tournament name; null when its kind has none. Never one of our own ids: those are `participant` and `seasonSlot`.'),
  providerValueName: z.string().nullable().describe('The feed\'s own name for that value, when it sent one.'),
  reason: z.enum(ProviderSyncFindingReason).nullable().describe('Why the sync raised it, where its kind alone does not say (#2677): a typed reason, kept apart from the feed\'s own name. A client shows the code and its message beside the feed value. Null where the kind says it all.'),
  reasonCount: z.number().int().min(0).nullable().describe('How many, for a reason that counts (GAME_AMBIGUOUS_ON_DAY: the games of its two teams found on its day; ROUNDS_NOT_SCORED: the event\'s rounds in the slot the feed neither scored nor called off; an EVENT_ROUNDS_MISMATCH: the round count the feed states, beside the event\'s own rounds or, for an event not made, the head-to-head slots it would play a round in each), for SERIES_GAMES_DO_NOT_FIT the series\' Games the feed gives a winner (a tie over legs: its legs played), with any past its length, and for FEED_RESULT_NOT_APPLIED (reason RESULTS_DIFFER_FROM_STORED) the results the feed last sent past the event\'s correction window that differ from the stored ones; for SYNC_ROWS_FAILED, which has no reason, the rows the sync could not use; null otherwise.'),
  providerSeasonPlace: z.object({
    seasonType: z.enum(ProviderSeasonType).describe('The part of its season the feed put the games in.'),
    place: z.number().int().nullable().describe('The feed\'s own week or round within that season type; null where it places the games by season type alone (a play-in).'),
  }).nullable().describe('The season type and place a SLOT_VALUE_UNMAPPED or SLOT_OUTSIDE_SEASON finding is about, typed; null for every other finding, and for a place the feed names by a vendor id, which is `providerValue`.'),
  syncKind: z.enum(ProviderSyncKind).nullable().describe('The sync a SYNC_FAILED or SYNC_ROWS_FAILED finding is about: the event list (EVENTS), the field (FIELD) or live scores and results (SCORES); null for every other kind.'),
  participant: z.object({ id: z.uuid(), name: z.string() }).nullable().describe('Our own participant it is about: the team of a PLAYER_RATING_HISTORY_MISSING or ROSTER_TEAM_NOT_IN_SEASON finding; null for every other kind.'),
  seasonSlot: z.object({
    id: z.uuid(),
    name: z.string().nullable().describe('The league\'s proper name for the slot, or a test slot\'s label; null: screens use the word for its kind.'),
    slotKind: z.enum(SlotKind).describe('What kind of slot it is, for the word a screen shows when it has no name.'),
    weekNumber: z.number().int().nullable().describe('For a WEEK slot, its week; null otherwise.'),
  }).nullable().describe('Our own Season slot it is about, for a kind that names one: a slot or its games changed after it completed, a result or a box score changed after settlement (the slot a Re-settle settles again), or a tiebreaker game replaced; null for every other kind.'),
  cup: z.object({
    id: z.uuid(),
    leagueName: z.string().describe('The name of the league whose cup it is.'),
    championshipYear: z.number().int().describe('The championship year of the cup\'s Season.'),
    nameKind: z.enum(CupName).describe('Which name the cup goes by, as the cup screens word it.'),
    properName: z.string().nullable().describe('A NAMED cup\'s own name; null for every other name kind.'),
  }).nullable().describe('Our own cup it is about: a crowned cup whose contest a Re-settle corrected, or a cup waiting on a contest that never went final; null for every other kind.'),
  adminOverride: z.object({
    id: z.uuid().describe('The override (AdminOverrideDto.id): what its actions are taken on.'),
    fact: z.enum(AdminOverrideFact).describe('Which fact the override is of.'),
  }).nullable().describe('The root admin override it is about, for FEED_DISAGREES_WITH_OVERRIDE and ADMIN_FILL_REPLACED; null for every other kind.'),
  competition: z.object({
    id: z.uuid(),
    code: z.string().describe('The competition\'s key in its league, such as REGULAR or CFP; nothing parses it.'),
    name: z.string().nullable().describe('The league\'s own proper name for it (College Football Playoff); null: screens show its code.'),
  }).nullable().describe('The competition it is about: the one whose seed load found a SEED_GROUP_UNMAPPED value, since a value may be a group of each of two competitions of a league; null for every other kind.'),
  sportLeagueSeason: z.object({
    id: z.uuid().describe('The Season (SportLeagueSeasonDto.id).'),
    name: z.string().describe('The Season\'s own name, as its league names it.'),
  }).nullable().describe('The Season it is about: one whose every slot an event plays has started or finished with its schedule not stated complete (SEASON_SCHEDULE_NOT_COMPLETE); null for every other kind.'),
  match: z.object({
    id: z.uuid().describe('The match (SportEventRoundMatchDto.id).'),
    roundNumber: z.number().int().describe('Its round in the event\'s bracket.'),
    matchNumber: z.number().int().describe('Its number in that round.'),
    seriesGames: z.number().int().describe('How many games the match has at most (its slot\'s best-of length, or a tie\'s legs; 1 for a single game); read with reasonCount, it says whether the feed gives a series more games than it can have.'),
    seriesFormat: z.enum(SeriesFormat).describe('How the match is won (its slot\'s format): SINGLE_GAME by its one Game, BEST_OF by Games won, AGGREGATE by goals over its legs. It says what reasonCount counts.'),
  }).nullable().describe('The match it is about: a series whose Games, as the feed states them, do not fit it (SERIES_GAMES_DO_NOT_FIT), or the match whose fed final the scores write refused (FEED_RESULT_NOT_APPLIED, #3833; null on its event-level row, a whole batch refused past the correction window); null for every other kind.'),
  waiveNote: z.string().nullable().describe('Why it was waived; set only while WAIVED.'),
  firstSeenAt: DateTimeSchema.describe('When the sync first raised it.'),
  lastSeenAt: DateTimeSchema.describe('When the sync last raised it.'),
  seenCount: z.number().int().min(1).describe('How many sync passes have raised it.'),
  statusChangedAt: DateTimeSchema.describe('When its status was last set.'),
  statusChangedBy: z.object({
    id: z.uuid(),
    displayName: z.string().describe('Their name, for display.'),
  }).nullable().describe('The root admin who last set its status; null when the sync did, or that account was deleted.'),
  needsAction: z.boolean().describe('Whether it needs a root admin\'s action now (#3308): OPEN, and an ERROR or a WARNING. An INFO finding is information only. Findings shows these first and hides the rest behind "show"; countProviderSyncFindings counts these.'),
  actions: z.array(ProviderSyncFindingActionSchema).describe('What a root admin can do with it now, in the order to offer them. An OPEN finding offers its kind\'s own fix first (MAP_PARTICIPANT, LINK_SLOT, COMPLETE_SLOT, ENTER_KICKOFF, ENTER_SLOT_START), then RESOLVE and WAIVE; a resolved or waived one offers REOPEN.'),
  resettleQueuedAt: DateTimeSchema.nullable().describe('When the automatic Re-settle its slot has waiting is due (#3060, #3088): the run time of the slot\'s queued RESETTLE_SLOT_CONTESTS job, a correction\'s or a root admin\'s. Set only on a finding that offers RESETTLE, while one waits; null otherwise. A client shows "Re-settle queued at …" from it and works out nothing.'),
  kickoffGame: z.object({
    id: z.uuid().describe('The Game: what enterGameKickoff is called with.'),
    sportEventId: z.uuid().describe('Its event: what enterGameKickoff is called with.'),
    kickoff: DateTimeSchema.nullable().describe('Its kickoff now; null when the feed sent none.'),
    kickoffPrecision: z.enum(StartPrecision).nullable().describe('How precise the kickoff is: DATE when the feed sent its day only; null with no kickoff.'),
    kickoffOverrideId: z.uuid().nullable().describe('The root admin\'s standing kickoff on it (AdminOverrideDto.id), which an entry replaces; null for none.'),
  }).nullable().describe('The Game whose kickoff ENTER_KICKOFF enters (#3497): for GAME_KICKOFF_MISSING its own Game, for START_TIME_MISSING its slot\'s earliest placed Game. Set exactly when actions holds ENTER_KICKOFF, which is offered while the Game can be filled, by the rule Upcoming starts offers its row\'s Enter kickoff by: scheduled with no kickoff or a day only, or holding a root admin\'s kickoff and not yet under way. A slot with no placed Game offers none.'),
  slotStart: z.object({
    seasonSlotId: z.uuid().describe('The Season slot: what previewSeasonSlotStart and enterSeasonSlotStart are called with.'),
    startsAt: DateTimeSchema.nullable().describe('Its start now; null when the feed sent none.'),
    startsAtPrecision: z.enum(StartPrecision).nullable().describe('How precise the start is: DATE when the feed sent its day only; null with no start.'),
    startOverrideId: z.uuid().nullable().describe('The root admin\'s standing start on it (AdminOverrideDto.id), which an entry replaces; null for none.'),
  }).nullable().describe('The Season slot whose start ENTER_SLOT_START enters (#3498): a START_TIME_MISSING finding\'s slot. Set exactly when actions holds ENTER_SLOT_START, which is offered while the slot is scheduled, synced, has no Game placed (a slot with one offers ENTER_KICKOFF on its Game instead) and has no start its feed sent with a time.'),
}).describe('One sync finding: a problem the sync found, one per kind and subject.');
export type ProviderSyncFindingDto = z.infer<typeof ProviderSyncFindingDtoSchema>;

export const ProviderSyncFindingListResponseSchema = z.object({
  findings: z.array(ProviderSyncFindingDtoSchema),
}).describe('Every finding kept: errors first, then warnings, then information only (#3308), each most recently seen first. Nothing pages it: a resolved finding is deleted 90 days after it was resolved, and open and waived ones are kept.');
export type ProviderSyncFindingListResponse = z.infer<typeof ProviderSyncFindingListResponseSchema>;

export const ProviderSyncFindingCountsResponseSchema = z.object({
  needsAction: z.number().int().min(0).describe('How many Findings rows need a root admin\'s action now, across every sport league: those listFindings marks needsAction, the sync findings that do and every job that failed for good and needs a root admin (#3309), and every kind of system email we failed to send (#4595).'),
  sportLeagues: z.array(z.object({
    sportLeagueId: z.uuid(),
    count: z.number().int().min(1).describe('Its rows that need an action: the same number as its SportLeagueOverviewDto.issueCount.'),
  })).describe('Each sport league with at least one, by id; one with none is left out. Their counts and withoutSportLeague add up to needsAction (#3303).'),
  withoutSportLeague: z.number().int().min(0).describe('The failed jobs needing action about no sport league, such as one contest\'s settle (#3309), and the kinds of system email we failed to send (#4595): in needsAction, in no league\'s count.'),
}).describe('The Findings menu\'s count (#3308), and each sport league\'s share of it (#3303), from one read.');

export type ProviderSyncFindingCountsResponse = z.infer<typeof ProviderSyncFindingCountsResponseSchema>;

export const ProviderSyncFindingResponseSchema = z.object({
  finding: ProviderSyncFindingDtoSchema,
}).describe('One sync finding.');
export type ProviderSyncFindingResponse = z.infer<typeof ProviderSyncFindingResponseSchema>;

export const ChangeProviderSyncFindingStatusRequestSchema = z.object({
  action: z.enum([ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE, ProviderSyncFindingAction.REOPEN]).describe('One of the finding\'s offered actions: RESOLVE, WAIVE or REOPEN.'),
  seenStatus: z.enum(ProviderSyncFindingStatus).describe('The finding\'s status as the admin saw it (ProviderSyncFindingDto.status). The change is made only while the finding still holds it; otherwise 409 SYNC_FINDING_STATUS_CHANGED (#3022).'),
  waiveNote: z.string().max(2000).optional().describe('Why it is waived: required, and not blank, for WAIVE; ignored otherwise.'),
}).describe('A root admin resolving, waiving or reopening a finding.');
export type ChangeProviderSyncFindingStatusRequest = z.infer<typeof ChangeProviderSyncFindingStatusRequestSchema>;

export const MapProviderSyncFindingParticipantRequestSchema = z.object({
  participantId: z.uuid().describe('A participant of the finding\'s sport league.'),
}).describe('Maps an UNMAPPED_PARTICIPANT finding\'s feed id to a participant, which resolves it.');
export type MapProviderSyncFindingParticipantRequest = z.infer<typeof MapProviderSyncFindingParticipantRequestSchema>;

const ProviderSyncFindingSlotChoiceDtoSchema = z.object({
  slotDefinitionId: z.uuid().describe('The slot definition (SportLeagueSlotDefinitionDto.id).'),
  key: z.string().describe('Its key in the sport league, such as MASTERS.'),
  slotKind: z.enum(SlotKind),
  weekNumber: z.number().int().min(1).nullable().describe('The week\'s number in its phase; set only on a WEEK slot.'),
  name: z.string().nullable().describe('The league\'s own name for it (Masters Tournament); null when screens show the word for its kind.'),
  patterns: z.array(z.string()).describe('The normalized names that already place a tournament on it, in order.'),
}).describe('A slot definition a SLOT_NAME_UNMATCHED finding\'s tournament can be linked to.');
export type ProviderSyncFindingSlotChoiceDto = z.infer<typeof ProviderSyncFindingSlotChoiceDtoSchema>;

export const ProviderSyncFindingSlotChoiceListResponseSchema = z.object({
  slots: z.array(ProviderSyncFindingSlotChoiceDtoSchema).describe('Every slot definition the finding\'s sport league matches tournaments to by name through its mapping to the finding\'s Provider, by key. Never paged.'),
}).describe('The slots "link to existing" offers.');
export type ProviderSyncFindingSlotChoiceListResponse = z.infer<typeof ProviderSyncFindingSlotChoiceListResponseSchema>;

const LinkProviderSyncFindingSlotRequestSchema = z.object({
  slotDefinitionId: z.uuid().describe('One of the slot definitions listProviderSyncFindingSlotChoices offers.'),
}).describe('Adds a SLOT_NAME_UNMATCHED finding\'s tournament name as a pattern of a slot definition, which resolves it.');
export type LinkProviderSyncFindingSlotRequest = z.infer<typeof LinkProviderSyncFindingSlotRequestSchema>;

registerSchema('ProviderSyncFindingDto', ProviderSyncFindingDtoSchema);
registerSchema('ProviderSyncFindingSlotChoiceDto', ProviderSyncFindingSlotChoiceDtoSchema);
registerSchema('ProviderSyncFindingSlotChoiceListResponse', ProviderSyncFindingSlotChoiceListResponseSchema);
registerSchema('LinkProviderSyncFindingSlotRequest', LinkProviderSyncFindingSlotRequestSchema);
registerSchema('ProviderSyncFindingListResponse', ProviderSyncFindingListResponseSchema);
registerSchema('ProviderSyncFindingResponse', ProviderSyncFindingResponseSchema);
registerSchema('ProviderSyncFindingCountsResponse', ProviderSyncFindingCountsResponseSchema);
registerSchema('ChangeProviderSyncFindingStatusRequest', ChangeProviderSyncFindingStatusRequestSchema);
registerSchema('MapProviderSyncFindingParticipantRequest', MapProviderSyncFindingParticipantRequestSchema);
