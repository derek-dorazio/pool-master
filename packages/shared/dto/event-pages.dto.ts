/**
 * Event pages (#1007, the #998 plan): public pages for one event a fan would
 * name, each with its ways to play. Public reads: nothing here is about a league or a user.
 */
import { z } from 'zod';
import { ContestType, EventPageOfferRefusal, EventPageOfferState, Sport, URL_SEGMENT_PATTERN } from '@poolmaster/shared/domain';
import { DateTimeSchema, EVENT_NAME_FIELDS } from './common.dto';
import { ContestConfigTemplateDtoSchema } from './contest-management.dto';
import { PlatformScoringProfileWeightDtoSchema } from './profiles.dto';
import { registerSchema } from './schema-registry';

const EventPageAddressShape = {
  sport: z.enum(Sport).describe('The sport the page belongs to.'),
  sportName: z.string().describe('The sport\'s name, such as "Football", as the page titles it (#2107).'),
  sportUrlSegment: z.string().regex(URL_SEGMENT_PATTERN).describe('The sport\'s stored URL segment, such as football: the first segment of the page\'s web address.'),
  sportLeagueUrlSegment: z.string().regex(URL_SEGMENT_PATTERN).describe('The page\'s sport league\'s stored URL segment, such as nfl: the second segment of the page\'s web address (#2466).'),
  urlSegment: z.string().regex(URL_SEGMENT_PATTERN).describe(
    'The page\'s URL segment, unique site-wide, such as championship-weekend: lower case letters and digits, words joined by single dashes. Stored, never derived from a name, and evergreen (it names the page, not a year).',
  ),
  path: z.string().describe('The page\'s web address, /play/<sportUrlSegment>/<sportLeagueUrlSegment>/<urlSegment>, built by the API from the three stored segments. Link to it as given.'),
};

const EventPageNextSlotDtoSchema = z.object({
  seasonSlotId: z.uuid().describe('The Season slot the offer is shown with: one of its slot definition\'s, in the current or a coming Season.'),
  sportEventId: z.uuid().describe('The sport event that owns the slot: the one Create contest starts on.'),
  ...EVENT_NAME_FIELDS,
  championshipYear: z.number().int().describe('The year the slot\'s Season is named for (SportEventDto.championshipYear).'),
  startDate: DateTimeSchema.nullable().describe('When the slot starts (#2623): its first game, else its published window; never its event\'s start, which for a later round of a postseason is weeks earlier. Null while neither is known: show "Date to be set".'),
  endDate: DateTimeSchema.nullable().describe('When the slot ends: its last game, else its published window; null when not known.'),
  hasStarted: z.boolean().describe('Whether the slot has started, by the one rule (hasSeasonSlotStarted): show it as under way. Never work it out from startDate.'),
}).describe('The Season slot an offer is shown with (#2010): of its slot definition\'s Season slots, the one under way, or else the soonest upcoming that can still take the contest.');

const EventPageOfferDtoSchema = z.object({
  id: z.uuid(),
  template: ContestConfigTemplateDtoSchema.describe('The contest setup the offer starts as: Create contest\'s ?template=.'),
  sortOrder: z.number().int().describe('Where the offer sits on its page, first first.'),
  isPrimary: z.boolean().describe('Whether this is the offer that heads the page: its next slot\'s dates are the page\'s. At most one offer of a page is, the one the page names as primaryOfferId.'),
  state: z.enum(EventPageOfferState).describe('OPEN: Create contest would take the contest on the next slot\'s event now. NOT_YET: the event is still to open (not released, field not loaded, or a bracket\'s teams not set), or its slot\'s game time is not set yet, so nothing says when entries would close; show when it is expected from its start date. For a badge: whether and why not the offer can be set up is setUpRefusal, and it is OPEN exactly when that is null.'),
  setUpRefusal: z.enum(EventPageOfferRefusal).nullable().describe('Why the offer cannot be set up as a contest on its next slot now: GAME_TIME_NOT_SET while that slot has no lock yet, NOT_OPEN_YET while its event is still to open. Null when it can: show its set-up action. It says nothing of one league, which getContestOfferingAtSlot answers.'),
  nextSlot: EventPageNextSlotDtoSchema,
  closesAt: DateTimeSchema.nullable().describe('When the offer\'s contest stops taking entries on the next slot: the setup\'s lock on its event (#3079: for a contest over several slots, its first covered slot\'s lock, never a game\'s start), as Create contest decides it (#2507). Show it as given: "Entries close …". Null while that slot has no lock yet: the offer is NOT_YET, and a screen says it opens once the game time is set.'),
}).describe('One way to play on an event page: a contest setup on the page\'s slot definition, with its next Season slot. An offer with no Season slot left that can still take the contest is left out.');
export type EventPageOfferDto = z.infer<typeof EventPageOfferDtoSchema>;

const EventPageDtoSchema = z.object({
  id: z.uuid(),
  ...EventPageAddressShape,
  displayOrder: z.number().int().describe('Where the page sits among its sport\'s pages, lower first.'),
  isActive: z.boolean().describe('False for a retired page: it has no offers, and its URL goes to redirectTo, or says the page has moved.'),
  redirectTo: z.object(EventPageAddressShape).nullable().describe('For a retired page with a successor, the page its URL now goes to; null otherwise.'),
  sportLeagueId: z.uuid().describe('The sport league whose slot the page shows (#2050).'),
  sportLeagueName: z.string().describe('The sport league as screens away from its sport\'s own pages name it, such as "NFL".'),
  primaryOfferId: z.uuid().nullable().describe('The id of the offer in `offers` that heads the page: what its main action starts and whose slot dates it. Null when that offer is not among them: the page is retired or between seasons, its slots are all over, or the read asked for another contest type. Never pick one in its place.'),
  offers: z.array(EventPageOfferDtoSchema).describe('The page\'s ways to play in order, each with its next slot. Offers with no slot left to take the contest are left out, so an active page can have none: it is between seasons.'),
}).describe('A public event page, such as Championship Weekend: a curated grouping of contest setups on the slots a fan would call one event.');
export type EventPageDto = z.infer<typeof EventPageDtoSchema>;

export const EventPageResponseSchema = z.object({
  eventPage: EventPageDtoSchema,
  nextUp: EventPageDtoSchema.nullable().describe('The page to show as next up (#3140): the sport\'s first upcoming page, soonest first, whose primary offer\'s slot starts after this page\'s; when this page has no dated primary offer, the sport\'s soonest other upcoming page. Null for a retired page, or when nothing comes after it. Show it as given.'),
}).describe('One event page.');
export type EventPageResponse = z.infer<typeof EventPageResponseSchema>;

const EventPageListQuerySchema = z.object({
  sport: z.enum(Sport).optional().describe('Only this sport\'s pages. Omitted: every sport\'s.'),
  contestType: z.enum(ContestType).optional().describe('Only offers of this contest type, and only the pages left with one (#2507): the Clutch Card page\'s calendar asks for CLUTCH_CARD. Omitted: every offer.'),
}).describe('Filters for the event page list.');
export type EventPageListQuery = z.infer<typeof EventPageListQuerySchema>;

export const EventPageListResponseSchema = z.object({
  eventPages: z.array(EventPageDtoSchema).describe('The active pages with a slot coming, the one their primary offer shows (with `contestType`, their soonest offer of that type), soonest first (#1202). A page between seasons has no offers, so it is not listed.'),
  answeredAt: DateTimeSchema.describe('The server\'s time when it answered. A client waits `checkAgainAt` less this from when the answer arrived, so a wrong clock on its device changes nothing.'),
  checkAgainAt: DateTimeSchema.nullable().describe('When to read the list again, always after `answeredAt`: the soonest time an offer on it closes (`closesAt`) or its slot starts or ends that is still ahead. One time for the whole list. A visitor with no session may be handed a copy a shared cache kept, so theirs is at most 5 minutes after `answeredAt`: the copy itself never outlives the change. Null when no offer has a time ahead: read no more on a timer.'),
}).describe('The active event pages with a slot coming.');
export type EventPageListResponse = z.infer<typeof EventPageListResponseSchema>;

const EventPageScoringProfileDtoSchema = z.object({
  code: z.string().describe('The scoring profile\'s code. Its screen words are the display strings keyed by it (scoringProfile.<CODE>.name, .description).'),
  weights: z.array(PlatformScoringProfileWeightDtoSchema).describe('The stats it counts, in the profile\'s own order. Show them in this order; never sort or filter them.'),
  sportLeagueNames: z.array(z.string()).min(1).describe('The sport leagues whose coming offers score by it, each once, in the order their pages come up.'),
}).describe('One way of scoring players that contests on the coming event pages use, with the sport leagues that use it: each profile once, however many leagues and pages share it.');

const EventPageScoringProfilesQuerySchema = z.object({
  contestType: z.enum(ContestType).describe('The contest type whose offers\' scoring is asked for, such as CLUTCH_CARD.'),
}).describe('Names the contest type whose scoring profiles are read.');
export type EventPageScoringProfilesQuery = z.infer<typeof EventPageScoringProfilesQuerySchema>;

export const EventPageScoringProfilesResponseSchema = z.object({
  scoringProfiles: z.array(EventPageScoringProfileDtoSchema).describe('Each profile once, in the order the coming pages first use it. Empty when no offer of the contest type is coming, or its offers score no players by a profile.'),
  answeredAt: DateTimeSchema.describe('The server\'s time when it answered. A client waits `checkAgainAt` less this from when the answer arrived, so a wrong clock on its device changes nothing.'),
  checkAgainAt: DateTimeSchema.nullable().describe('When to read this again, always after `answeredAt`, by the same rule as the event page list it is drawn from: as an offer closes or its slot starts or ends. Null when none has a time ahead: read no more on a timer.'),
}).describe('The ways a contest type\'s coming offers score players.');
export type EventPageScoringProfilesResponse = z.infer<typeof EventPageScoringProfilesResponseSchema>;

registerSchema('EventPageNextSlotDto', EventPageNextSlotDtoSchema);
registerSchema('EventPageOfferDto', EventPageOfferDtoSchema);
registerSchema('EventPageDto', EventPageDtoSchema);
registerSchema('EventPageResponse', EventPageResponseSchema);
registerSchema('EventPageListQuery', EventPageListQuerySchema);
registerSchema('EventPageListResponse', EventPageListResponseSchema);
registerSchema('EventPageScoringProfileDto', EventPageScoringProfileDtoSchema);
registerSchema('EventPageScoringProfilesQuery', EventPageScoringProfilesQuerySchema);
registerSchema('EventPageScoringProfilesResponse', EventPageScoringProfilesResponseSchema);
