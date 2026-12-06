/**
 * Event pages (#1007, `plans/event-landing-pages.md`): public pages for one event a fan would
 * name, each with its ways to play. Public reads: nothing here is about a league or a user.
 */
import { z } from 'zod';
import { ContestOpeningReason, ContestType, EventPageOfferState, Sport, URL_SEGMENT_PATTERN } from '@poolmaster/shared/domain';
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
  waitingFor: z.enum(ContestOpeningReason).nullable().describe('What a NOT_YET offer waits for: EVENT_NOT_RELEASED, FIELD_NOT_LOADED or BRACKET_NOT_SET. Null when OPEN.'),
  nextSlot: EventPageNextSlotDtoSchema,
  closesAt: DateTimeSchema.describe('When the offer\'s contest stops taking entries on the next slot: the setup\'s cutoff on its event (for a contest over several slots, its first covered slot\'s), as Create contest decides it (#2507). Show it as given.'),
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
  sportLeagueCompetitionSlotId: z.uuid().describe('The slot definition the page shows (#2010, #2050), such as the NFL\'s conference championships: each Season has a slot of it, and every offer is shown with the next one not yet over.'),
  offers: z.array(EventPageOfferDtoSchema).describe('The page\'s ways to play in order, each with its next slot. Offers with no slot left to take the contest are left out, so an active page can have none: it is between seasons.'),
}).describe('A public event page, such as Championship Weekend: a curated grouping of contest setups on the slots a fan would call one event.');
export type EventPageDto = z.infer<typeof EventPageDtoSchema>;

export const EventPageResponseSchema = z.object({
  eventPage: EventPageDtoSchema,
}).describe('One event page.');
export type EventPageResponse = z.infer<typeof EventPageResponseSchema>;

export const EventPageListQuerySchema = z.object({
  sport: z.enum(Sport).optional().describe('Only this sport\'s pages. Omitted: every sport\'s.'),
  upcoming: z
    .boolean()
    .optional()
    .describe('true: only the pages with a slot coming, the one their primary offer shows (with `contestType`, their soonest offer of that type), soonest first (#1202). Omitted or false: every active page, by sport then display order.'),
  contestType: z.enum(ContestType).optional().describe('Only offers of this contest type, and only the pages left with one (#2507): the Clutch Card page\'s calendar asks for CLUTCH_CARD. Omitted: every offer.'),
}).describe('Filters for the event page list.');
export type EventPageListQuery = z.infer<typeof EventPageListQuerySchema>;

export const EventPageListResponseSchema = z.object({
  eventPages: z.array(EventPageDtoSchema).describe('The active pages, by sport then display order, or soonest first when only the upcoming ones are asked for. A page between seasons has no offers.'),
}).describe('The active event pages.');
export type EventPageListResponse = z.infer<typeof EventPageListResponseSchema>;

registerSchema('EventPageNextSlotDto', EventPageNextSlotDtoSchema);
registerSchema('EventPageOfferScoringProfileDto', EventPageOfferScoringProfileDtoSchema);
registerSchema('EventPageOfferDto', EventPageOfferDtoSchema);
registerSchema('EventPageDto', EventPageDtoSchema);
registerSchema('EventPageResponse', EventPageResponseSchema);
registerSchema('EventPageListQuery', EventPageListQuerySchema);
registerSchema('EventPageListResponse', EventPageListResponseSchema);
