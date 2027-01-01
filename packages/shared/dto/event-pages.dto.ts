/**
 * Event pages (#1007, the #998 plan): public pages for one event a fan would
 * name, each with its ways to play. Public reads: nothing here is about a league or a user.
 */
import { z } from 'zod';
import { ContestType, EventPageOfferState, Sport, URL_SEGMENT_PATTERN } from '@poolmaster/shared/domain';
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

export const EventPageNextSlotDtoSchema = z.object({
  seasonSlotId: z.uuid().describe('The Season slot the offer is shown with: one of its slot definition\'s, in the current or a coming Season.'),
  sportEventId: z.uuid().describe('The sport event that owns the slot: the one Create contest starts on.'),
  ...EVENT_NAME_FIELDS,
  championshipYear: z.number().int().describe('The year the slot\'s Season is named for (SportEventDto.championshipYear).'),
  startDate: DateTimeSchema.nullable().describe('When the slot starts (#2623): its first game, else its published window; never its event\'s start, which for a later round of a postseason is weeks earlier. Null while neither is known: show "Date to be set".'),
  endDate: DateTimeSchema.nullable().describe('When the slot ends: its last game, else its published window; null when not known.'),
  hasStarted: z.boolean().describe('Whether the slot has started, by the one rule (hasSeasonSlotStarted): show it as under way. Never work it out from startDate.'),
}).describe('The Season slot an offer is shown with (#2010): of its slot definition\'s Season slots, the one under way, or else the soonest upcoming that can still take the contest.');
export type EventPageNextSlotDto = z.infer<typeof EventPageNextSlotDtoSchema>;

const EventPageOfferScoringProfileDtoSchema = z.object({
  code: z.string().describe('The scoring profile\'s code. Its screen words are the display strings keyed by it (scoringProfile.<CODE>.name, .description).'),
  weights: z.array(PlatformScoringProfileWeightDtoSchema).describe('The stats it counts, in the profile\'s own order (the order a box score lists them). Show them in this order; never sort or filter them.'),
}).describe('The composite an offer\'s contests score players by: the page\'s sport league\'s scoring profile, which a contest made now copies (#2507).');
export type EventPageOfferScoringProfileDto = z.infer<typeof EventPageOfferScoringProfileDtoSchema>;

export const EventPageOfferDtoSchema = z.object({
  id: z.uuid(),
  template: ContestConfigTemplateDtoSchema.describe('The contest setup the offer starts as: Create contest\'s ?template=.'),
  sortOrder: z.number().int().describe('Where the offer sits on its page, first first.'),
  isPrimary: z.boolean().describe('The offer whose next slot heads the page: its dates are the page\'s. A page has one.'),
  state: z.enum(EventPageOfferState).describe('OPEN: Create contest would take the contest on the next slot\'s event now. NOT_YET: the event is still to open (not released, field not loaded, or a bracket\'s teams not set); show when it is expected from its start date.'),
  nextSlot: EventPageNextSlotDtoSchema,
  closesAt: DateTimeSchema.nullable().describe('When the offer\'s contest stops taking entries on the next slot: the setup\'s lock on its event (#3079: for a contest over several slots, its first covered slot\'s lock, never a game\'s start), as Create contest decides it (#2507). Show it as given: "Entries close …". Null while that slot has no lock yet: the offer is NOT_YET, and a screen says it opens once the game time is set.'),
  scoringProfile: EventPageOfferScoringProfileDtoSchema.nullable().describe('For an offer whose setup scores players by a composite (a Clutch Card), its sport league\'s current scoring profile and weights: the one a new contest from this setup would copy, so a contest already created keeps its own. Null for every other setup.'),
}).describe('One way to play on an event page: a contest setup on the page\'s slot definition, with its next Season slot. An offer with no Season slot left that can still take the contest is left out.');
export type EventPageOfferDto = z.infer<typeof EventPageOfferDtoSchema>;

export const EventPageDtoSchema = z.object({
  id: z.uuid(),
  ...EventPageAddressShape,
  displayOrder: z.number().int().describe('Where the page sits among its sport\'s pages, lower first.'),
  isActive: z.boolean().describe('False for a retired page: it has no offers, and its URL goes to redirectTo, or says the page has moved.'),
  redirectTo: z.object(EventPageAddressShape).nullable().describe('For a retired page with a successor, the page its URL now goes to; null otherwise.'),
  sportLeagueId: z.uuid().describe('The sport league whose slot the page shows (#2050).'),
  sportLeagueName: z.string().describe('The sport league as screens away from its sport\'s own pages name it, such as "NFL".'),
  offers: z.array(EventPageOfferDtoSchema).describe('The page\'s ways to play in order, each with its next slot. Offers with no slot left to take the contest are left out, so an active page can have none: it is between seasons.'),
}).describe('A public event page, such as Championship Weekend: a curated grouping of contest setups on the slots a fan would call one event.');
export type EventPageDto = z.infer<typeof EventPageDtoSchema>;

export const EventPageResponseSchema = z.object({
  eventPage: EventPageDtoSchema,
  nextUp: EventPageDtoSchema.nullable().describe('The page to show as next up (#3140): the sport\'s first upcoming page, soonest first, whose primary offer\'s slot starts after this page\'s; when this page has no dated primary offer, the sport\'s soonest other upcoming page. Null for a retired page, or when nothing comes after it. Show it as given.'),
}).describe('One event page.');
export type EventPageResponse = z.infer<typeof EventPageResponseSchema>;

export const EventPageListQuerySchema = z.object({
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

registerSchema('EventPageNextSlotDto', EventPageNextSlotDtoSchema);
registerSchema('EventPageOfferScoringProfileDto', EventPageOfferScoringProfileDtoSchema);
registerSchema('EventPageOfferDto', EventPageOfferDtoSchema);
registerSchema('EventPageDto', EventPageDtoSchema);
registerSchema('EventPageResponse', EventPageResponseSchema);
registerSchema('EventPageListQuery', EventPageListQuerySchema);
registerSchema('EventPageListResponse', EventPageListResponseSchema);
