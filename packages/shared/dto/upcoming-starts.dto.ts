/**
 * Upcoming starts DTOs (#3065, epic #3063): the root admin's watch of every synced slot and Game
 * starting soon, or holding an open start finding, each with where it stands against its posted
 * start and what can be done about it. Root admin only.
 */
import { z } from 'zod';
import {
  LockSource,
  MatchStatus,
  ProviderSyncFindingKind,
  ProviderSyncFindingStatus,
  SeasonSlotStatus,
  SlotKind,
  Sport,
  SportEventStatus,
  StartPrecision,
  StartWatchHorizon,
  StartWatchAction,
  StartWatchState,
} from '@poolmaster/shared/domain';
import { DateTimeSchema, EVENT_NAME_FIELDS } from './common.dto';
import { registerSchema } from './schema-registry';

const StartWatchStateSchema = z.enum(StartWatchState).describe(
  'Where it stands against its posted start, decided by the API. START_MISSING: still scheduled with no posted start (a slot holding START_TIME_MISSING, or a Game holding GAME_KICKOFF_MISSING). '
  + 'NOT_LIVE_AFTER_START: its start passed 30 minutes ago or more and the feed still calls it scheduled. NOT_RELEASED: dated, and its event is still a draft or not made yet. '
  + 'STARTS_WITHIN_HOUR: still scheduled and starting within the hour (or passed less than 30 minutes ago). UPCOMING: starting later. LIVE, POSTPONED, CANCELLED, FINAL: the feed\'s status.',
);

const StartWatchActionSchema = z.enum(StartWatchAction).describe(
  'What a root admin can do from the row. SYNC_SCORES: submitEventSync with SCORES on the row\'s event. SYNC_SCHEDULE: syncLeagueEvents on the row\'s sport league. ENTER_KICKOFF: enterGameKickoff on the Game. '
  + 'SET_SLOT_WINDOW: setSeasonSlotWindow on the slot. CONFIRM_SLOT_GAMES: setSeasonSlotGames on the slot. WAIVE_FINDING: changeProviderSyncFindingStatus with WAIVE on the row\'s open finding. OPEN_EVENT: the event\'s admin page.',
);

const UpcomingStartFindingDtoSchema = z.object({
  id: z.uuid().describe('The finding (ProviderSyncFindingDto.id).'),
  kind: z.enum(ProviderSyncFindingKind).describe('START_TIME_MISSING, GAME_KICKOFF_MISSING or SLOT_GAMES_NOT_PLACED_AT_START.'),
  status: z.enum(ProviderSyncFindingStatus).describe('Its status as read, which a waive sends as seenStatus (#3022).'),
}).describe('An open start finding the row holds.');

const WATCH_FIELDS = {
  watchState: StartWatchStateSchema,
  minutesToStart: z.number().int().nullable().describe('Whole minutes from asOf to its posted start, negative once passed; null with no posted start.'),
  actions: z.array(StartWatchActionSchema).describe('What a root admin can do from it now, in the order to offer them.'),
  openFindings: z.array(UpcomingStartFindingDtoSchema).describe('Its open start findings.'),
};

/** A row's lock (#3080): when entries or picks on it close, apart from its posted start. */
const LOCK_FIELDS = {
  locksAt: DateTimeSchema.nullable().describe('When its entries (a slot) or picks (a Game) close: Poolmaster\'s own lock, apart from its posted start; null while it has none yet. ADJUST_LOCK sets it by hand.'),
  lockSource: z.enum(LockSource).nullable().describe('Where `locksAt` came from: its window, its fed start (a day only, or with its time), or a root admin (ADMIN); null exactly when `locksAt` is.'),
};

const UpcomingStartGameDtoSchema = z.object({
  id: z.uuid(),
  matchNumber: z.number().int().describe('Its Match\'s number in its event.'),
  gameNumber: z.number().int().min(1).describe('Its number in its Match: 1 for a single game, the game of a series otherwise.'),
  kickoff: DateTimeSchema.nullable().describe('Its posted kickoff (Game 1\'s is its Match\'s); null when the feed sent none.'),
  kickoffPrecision: z.enum(StartPrecision).nullable().describe('How precise the kickoff is: DATE when the feed sent its day only, so its time is missing; null with no kickoff.'),
  kickoffOverrideId: z.uuid().nullable().describe('The standing override of a kickoff a root admin entered (enterGameKickoff; AdminOverrideDto.id, read and removed through getAdminOverride and removeAdminOverride); null where the kickoff is the feed\'s. The sync keeps an entered kickoff until the feed sends a timed one, which replaces it.'),
  status: z.enum(MatchStatus).describe('The feed\'s status of the Game.'),
  isNeutralSite: z.boolean().describe('True when neither side is at home: a client then joins the two sides by "vs" rather than "at". Decided by the server with the order of the sides.'),
  sides: z.array(z.object({
    sideNumber: z.number().int().min(1),
    participantName: z.string().nullable().describe('The side\'s participant; null while its seat is not filled.'),
  })).describe('Its Match\'s sides, in the order a schedule names them, which is this list\'s order: a client draws them as sent.'),
  ...LOCK_FIELDS,
  ...WATCH_FIELDS,
}).describe('A Game of the slot whose kickoff is in the window, or that holds an open start finding.');

const UpcomingStartSlotDtoSchema = z.object({
  seasonSlotId: z.uuid(),
  sportLeague: z.object({ id: z.uuid(), name: z.string(), sport: z.enum(Sport), sportUrlSegment: z.string().describe('The URL segment of its sport: what a link to one of its events names the sport by.'), timeZone: z.string().describe('The league\'s IANA time zone: what the slot\'s window is shown and entered in.') }),
  name: z.string().nullable().describe('The league\'s proper name for the slot; null: screens use the word for its kind.'),
  slotKind: z.enum(SlotKind),
  weekNumber: z.number().int().nullable().describe('For a WEEK slot, its week; null otherwise.'),
  startsAt: DateTimeSchema.nullable().describe('Its posted start (its first Game\'s kickoff); null when it has none.'),
  status: z.enum(SeasonSlotStatus).describe('The slot\'s status, from its Matches.'),
  event: z.object({
    id: z.uuid(),
    ...EVENT_NAME_FIELDS,
    status: z.enum(SportEventStatus),
  }).nullable().describe('The event playing the slot; null while no event plays it yet.'),
  covered: z.boolean().describe('Whether a contest open or live covers the slot.'),
  ...LOCK_FIELDS,
  ...WATCH_FIELDS,
  games: z.array(UpcomingStartGameDtoSchema).describe('Its Games on the watch, earliest kickoff first, those with none last.'),
}).describe('A synced Season slot starting in the window, holding an open start finding, or holding a Game that is.');

const UpcomingStartsQuerySchema = z.object({
  horizon: z.enum(StartWatchHorizon).optional().describe('How far ahead to read posted starts (#3308): NEXT_2_DAYS (48 hours, the watch\'s own horizon) or NEXT_7_DAYS. Omitted: NEXT_2_DAYS.'),
}).describe('How far ahead Starting soon reads.');
export type UpcomingStartsQuery = z.infer<typeof UpcomingStartsQuerySchema>;

export const UpcomingStartsResponseSchema = z.object({
  asOf: DateTimeSchema.describe('The moment every row was judged at.'),
  horizon: z.enum(StartWatchHorizon).describe('The horizon read: the one asked for, or NEXT_2_DAYS.'),
  window: z.object({ from: DateTimeSchema, to: DateTimeSchema }).describe('The posted starts listed: from 12 hours before asOf to the end of the horizon (48 hours after it, or 7 days for NEXT_7_DAYS). A row holding an open start finding is listed whatever its start.'),
  stateCounts: z.array(z.object({
    watchState: StartWatchStateSchema,
    count: z.number().int().min(1).describe('How many slots and Games alike are in it.'),
  })).describe('How many of the listed slots and Games are in each state shown above the list, a state with none left out, in the order to show them: not live after start, start missing, within the hour, live.'),
  slots: z.array(UpcomingStartSlotDtoSchema).describe('The slots that need a look now first (the slot or one of its Games is START_MISSING or NOT_LIVE_AFTER_START), then the rest; each part earliest posted start first, those with none last. Never paged.'),
}).describe('Every synced slot and Game starting soon or holding an open start finding.');
export type UpcomingStartsResponse = z.infer<typeof UpcomingStartsResponseSchema>;

registerSchema('UpcomingStartsQuery', UpcomingStartsQuerySchema);
registerSchema('UpcomingStartsResponse', UpcomingStartsResponseSchema);
