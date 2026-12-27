import { z } from 'zod';
import { registerSchema } from './schema-registry';
import {
  ProviderCode,
  AutoReleaseCheckOutcome,
  EventNameSetBy,
  CompetitionFormat,
  ContestOpening,
  ContestOpeningReason,
  ContestStatus,
  SlotPricingSchema,
  SlotTierLayoutSchema,
  SportEventParticipantStatus,
  ParticipantType,
  ParticipantStandingStatus,
  GameSideStatus,
  ReleaseCheckHold,
  ReleaseCheckKey,
  RoundStatus,
  ScoringFamily,
  ContestType,
  Sport,
  SportEventStatus,
  StartPrecision,
  TierSetKind,
  ValuationSource,
} from '@poolmaster/shared/domain';
import { SettledResultEntryConsequenceDtoSchema, EventFactEntryOffersDtoSchema, EventReleaseConsequenceDtoSchema } from './admin-consequence.dto';
import { SportEventRoundSlotDtoSchema } from './bracket.dto';
import { DateTimeSchema, EventSyncKindSchema, EVENT_NAME_FIELDS } from './common.dto';
import { SportLeagueParticipantDtoSchema } from './participants.dto';
import { SportLeagueSeasonSlotDtoSchema } from './sport-catalog.dto';

/** Derived from the domain SportEventStatus constant (plans/124 §4.1) — `OFFICIAL` dropped. */
export const EventStatusDtoSchema = z.enum(SportEventStatus);
export type EventStatusDto = z.infer<typeof EventStatusDtoSchema>;

export const EventReadinessStatusDtoSchema = z.enum([
  'NOT_RELEASED',
  'PENDING_FIELD',
  'CONTEST_ELIGIBLE',
  'EVENT_STARTED',
]);
export type EventReadinessStatusDto = z.infer<typeof EventReadinessStatusDtoSchema>;

export const EventReadinessReasonDtoSchema = z.enum([
  'EVENT_NOT_RELEASED',
  'FIELD_NOT_LOADED',
  'EVENT_STARTED',
]);
export type EventReadinessReasonDto = z.infer<typeof EventReadinessReasonDtoSchema>;

/**
 * Admin-only fields are annotated, not enforced (plans/145 rule 4, DOMAIN-OPERATIONS §13):
 * every caller gets the full object. The one exception is `adminCounts`, which costs queries on
 * every read and is filled for a root admin only (#1198).
 */
const ADMIN_ONLY = '(Admin-only: operational detail no member surface reads.)';

/** A root admin's counts on an event: its release readiness and whether it can be deleted (#1198). */
export const SportEventAdminCountsDtoSchema = z.object({
  untieredParticipantCount: z.number().int().describe('Active event participants with no tier. A DRAFT event can\'t be released while any remain.'),
  unpricedParticipantCount: z.number().int().describe('Active event participants with no price. A DRAFT event can\'t be released while any remain.'),
  emptyTierNumbers: z.array(z.number().int().min(1)).describe('Numbers of the event\'s tiers no active participant is in, in tier order. A DRAFT event can\'t be released while any remain: no entry could pick from them.'),
  contestCount: z.number().int().describe('Contests run on the event, across every league; an event with any cannot be deleted.'),
}).describe('What only a root admin reads of an event: what still stops its release, and how many contests run on it.');
export type SportEventAdminCountsDto = z.infer<typeof SportEventAdminCountsDtoSchema>;

/** One ready check of a DRAFT event's release (#1823): whether it passed, which releases it holds when it fails (#2049), and the value it was judged on. */
const releaseCheck = <K extends ReleaseCheckKey, V extends z.ZodType>(key: K, value: V, meaning: string) => z.object({
  key: z.literal(key),
  passed: z.boolean().describe('Whether the check passed.'),
  holds: z.enum(ReleaseCheckHold).describe('Which releases the check holds when it fails. EVERY_RELEASE: a root admin\'s release too (422 SPORT_EVENT_NOT_READY). AUTOMATIC_RELEASE: only the hourly release sweep. NOTHING: a warning, which holds no release.'),
  value: value.describe(meaning),
});

export const ReleaseCheckDtoSchema = z.discriminatedUnion('key', [
  releaseCheck(ReleaseCheckKey.ROUNDS_SCHEDULED, z.number().int(), 'ROUNDS_SCHEDULED: how many rounds the event has scheduled; at least one passes.'),
  releaseCheck(ReleaseCheckKey.FIELD_LOADED, z.number().int(), 'FIELD_LOADED: how many participants are in the field; at least one passes.'),
  releaseCheck(ReleaseCheckKey.TIERS_ASSIGNED, z.number().int(), 'TIERS_ASSIGNED: how many active field participants have no tier; 0 passes.'),
  releaseCheck(ReleaseCheckKey.TIERS_FILLED, z.array(z.number().int().min(1)), 'TIERS_FILLED: the numbers of the tiers no active participant is in, in tier order; none passes, since no entry could pick from an empty tier.'),
  releaseCheck(ReleaseCheckKey.PRICES_ASSIGNED, z.number().int().nullable(), 'PRICES_ASSIGNED: how many active field participants have no price, or null while prices have not been assigned; 0 passes.'),
  releaseCheck(ReleaseCheckKey.BRACKET_COMPLETE, z.array(z.string()), 'BRACKET_COMPLETE, only on an event played as matches: what its bracket still lacks, in words; none passes.'),
  releaseCheck(ReleaseCheckKey.SEATS_FILLED, z.object({
    emptySeats: z.number().int().min(0).describe('How many seats hold no team.'),
    unnamedSeedGroups: z.array(z.string()).describe('The seed groups that take a name each Season (a March Madness region) and have none this Season, by the group\'s own name ("Region 1").'),
  }), 'SEATS_FILLED, only on an event whose Season\'s postseason has bracket seats, once its field is loaded: how many seats hold no team, and which seed groups still need this Season\'s name; no empty seat and no unnamed group passes. The feed fills a seat where it sends seeds and a root admin fills the rest. It holds every release inside its sport league\'s automatic release window before the next slot to start, and is a warning before then.'),
  releaseCheck(ReleaseCheckKey.CONTEST_SETUPS_ON, z.number().int(), 'CONTEST_SETUPS_ON: how many active contest setups the event\'s sport league offers; at least one passes.'),
  releaseCheck(ReleaseCheckKey.FORMAT_SCORED, z.enum(CompetitionFormat), 'FORMAT_SCORED, only on an event whose feed names how it is decided: that format; it passes when the sport league\'s provider scores it. It holds every release: an event we cannot score is never released.'),
]).describe('One ready check of a draft event\'s release, keyed by which check it is.');
export type ReleaseCheckDto = z.infer<typeof ReleaseCheckDtoSchema>;

/** A sport event's latest automatic release check (#1847), as stored: not judged again on read. */
export const SportEventAutoReleaseCheckDtoSchema = z.object({
  checkedAt: DateTimeSchema.describe('When the hourly release sweep last judged the event.'),
  outcome: z.enum(AutoReleaseCheckOutcome).describe('RELEASED: every ready check passed and the event was released. HELD: a check failed and it stays a draft.'),
  failedChecks: z.array(z.enum(ReleaseCheckKey)).describe('The ready checks that held it, in check order; empty when RELEASED.'),
}).describe('The last automatic release try of an event: when, its result, and the checks that held it.');
export type SportEventAutoReleaseCheckDto = z.infer<typeof SportEventAutoReleaseCheckDtoSchema>;

export const SportEventContestOpeningDtoSchema = z.object({
  contestType: z.enum(ContestType).describe('A way to pick that the event\'s sport league offers.'),
  opening: z.enum(ContestOpening).describe('OPEN: Create contest would take a contest of this contest type on the event now. NOT_YET: the event is not released or its field is not loaded. CLOSED: the event is under way or over and this contest type can no longer start on it. A knockout under way stays OPEN to squares, whose cutoff is its own game\'s kickoff; Create contest checks the chosen game itself.'),
  tierSetKind: z.enum(TierSetKind).nullable().describe('Which of a slot\'s sets a contest of this type picks from (#2054): FIELD (a tiered or budget contest), PLAYER (a Clutch Card, from tierSets\' player set of the slot it starts at), or null for a type that picks from no set.'),
  reason: z.enum(ContestOpeningReason).nullable().describe('Why the row is NOT_YET or CLOSED, null when OPEN. NOT_YET: EVENT_NOT_RELEASED (a draft) or FIELD_NOT_LOADED (no field yet). CLOSED: EVENT_STARTED (the event is under way or over). The event list never reads further, so it never answers BRACKET_NOT_SET, GAMES_NOT_SET, SPREADS_NOT_SET or NO_GAME_LEFT, which an event page\'s offer reads.'),
}).describe('Whether one contest type can start a contest on the event now, and why not.');
export type SportEventContestOpeningDto = z.infer<typeof SportEventContestOpeningDtoSchema>;

/**
 * The canonical SportEvent — the row plus the three things every reader of an event
 * needs and the row does not store: how many participants are loaded, and whether the
 * event is ready for contest setup (derived from its status, its start time and the
 * loaded field). One shape for every caller; it replaced EventSummaryDto and
 * AdminEventSummaryDto, which each derived the same readiness in their own mapper.
 */
export const SportEventProviderMappingDtoSchema = z.object({
  providerCode: z.enum(ProviderCode).describe('The provider that has this id for the event.'),
  providerName: z.string().describe('That provider\'s name.'),
  externalId: z.string().describe('The provider\'s own id for the event, as it sends it.'),
}).describe(`The provider's id for an event, written by the events sync when it created the event from the provider's schedule. ${ADMIN_ONLY}`);
export type SportEventProviderMappingDto = z.infer<typeof SportEventProviderMappingDtoSchema>;


export const TieredRosterChoiceDtoSchema = registerSchema('TieredRosterChoiceDto', z.object({
  picksPerTier: z.number().int().min(1).describe('Picks an entry takes from each tier.'),
  rosterSize: z.number().int().min(1).describe('The entry\'s roster at this picks per tier: the tier count times it.'),
  countedScoresDefault: z.number().int().min(1).describe('The scores that count a tiered contest starts with at this picks per tier.'),
}).describe('One picks-per-tier value a tiered contest may take on an event\'s tiers, with the roster it makes (#2107).'));
export type TieredRosterChoiceDto = z.infer<typeof TieredRosterChoiceDtoSchema>;

/** One slot's tier set as the event read lists it (#2044). */
const SportEventTierSetDtoSchema = z.object({
  seasonSlotId: z.uuid().describe('The Season slot the event plays in this slot: the slot tier routes take it.'),
  setKind: z.enum(TierSetKind).describe('Which set of the slot this is (#2054): FIELD, the teams or individuals a tiered or budget contest picks from, or PLAYER, the players a Clutch Card picks one a tier from. A slot may hold one of each. The slot tier read lists the FIELD set.'),
  isTierSetSlot: z.boolean().describe('Whether this is the event\'s tier-set slot, the first holding a set: the one a contest starting at the first slot the event lists picks from, locked when the event is released. Always false on a PLAYER set.'),
  tiersLocked: z.boolean().describe('Whether its tiers and prices are locked: the tier-set slot\'s at release, another slot\'s once it starts, and every set\'s, on a root admin\'s read of the one event, once its championship year is closing or settled. A write on a locked set is refused with 409 SPORT_EVENT_TIERS_LOCKED. Always true on a PLAYER set, which is built from the players\' ratings and never edited by hand.'),
  tierCount: z.number().int().describe('Tiers in the set.'),
  pricing: SlotPricingSchema.nullable().describe('The values the set was last priced with, or null until it is priced.'),
  tierLayout: SlotTierLayoutSchema.nullable().describe('The tier layout the set was last auto-tiered with, or null until it first is.'),
  tieredRosterChoices: z.array(TieredRosterChoiceDtoSchema).nullable().describe('On a PLAYER set, the picks per tier a Clutch Card starting at this slot may take (#2054): 1 up to its smallest tier\'s size, each with its roster and default scores that count; empty while the set is not built. Null on a FIELD set, whose choices are the event\'s tieredRosterChoices.'),
}).describe('A slot\'s tier set (#2044), its team set or its player set (#2054).');

export const SportEventDtoSchema = z.object({
  id: z.uuid().describe('Sport-event identifier.'),
  providerMappings: z.array(SportEventProviderMappingDtoSchema).describe(`The provider ids the events sync gave the event, one per provider, by provider name. Empty for a test event, made by hand on a test slot. ${ADMIN_ONLY}`),
  providerName: z.string().nullable().describe(`The name of the provider syncing the event: its sport league's sync provider, when that provider has an id for it (#1999); null for a test event. ${ADMIN_ONLY}`),
  sport: z.enum(Sport).describe('Sport the event belongs to.'),
  sportUrlSegment: z.string().describe('The URL segment of the event\'s sport, read through its sport league: what a web address names the sport by.'),
  ...EVENT_NAME_FIELDS,
  venue: z.string().nullable().describe('Venue name when known; null otherwise.'),
  location: z.string().nullable().describe('Human-readable location when known; null otherwise.'),
  status: EventStatusDtoSchema.describe('Event lifecycle status.'),
  startDate: DateTimeSchema.describe('Scheduled or actual start time.'),
  endDate: DateTimeSchema.nullable().describe('Scheduled or actual end time when known; null otherwise.'),
  roundCount: z.number().int().describe('How many rounds the event has (#2008): the count of its rounds (SportEventRoundDto), read on each request and never stored. A bracket has a round in each slot, so its count is its FINAL slot\'s round. 0 until the sync, or a test event, gives it any.'),
  participantCount: z.number().int().describe('The event\'s field size: the teams or players on its field, counted on each read. 0 until the field loads.'),
  pricing: SlotPricingSchema.nullable().describe('The values the event\'s first slot\'s set was last priced with for budget contests (#2044), or null until it is priced. Locked at release; its salaryCap is the cap of every budget contest on the event.'),
  tierLayout: SlotTierLayoutSchema.nullable().describe('The tier layout the event\'s first slot\'s set was last auto-tiered with (#2044): its tier profile\'s, with any tier size an admin sent instead. Null until the set is first auto-tiered. Hand placements do not change it.'),
  readinessStatus: EventReadinessStatusDtoSchema.describe('Contest-setup readiness right now.'),
  contestEligible: z.boolean().describe('Whether a contest can be created on the event right now: it is released, its field is loaded, and it has not started.'),
  contestOpenings: z.array(SportEventContestOpeningDtoSchema).describe('One row per contest type the event\'s sport league offers, in the order it offers them: whether that contest type can start a contest on the event now. Contest setup lists an event under a contest type only when its row is OPEN.'),
  tiersLocked: z.boolean().describe('Whether the tiers and prices of the event\'s first slot are locked: true once the event is released (#431, #2044), and on a root admin\'s read of the one event once its championship year is closing or settled. A tier or price write on a locked set is refused with 409 SPORT_EVENT_TIERS_LOCKED.'),
  tierSets: z.array(SportEventTierSetDtoSchema).describe('Every slot of the event holding a tier set (#2044), in play order, its tier-set slot first: each slot a contest of a tiered or budget template of its league may start at (every slot a one-slot or from-slot template lists, the first a whole-event template lists), or its first slot alone when no such template lists any. A slot\'s tiers and prices are read and written through the slot tier routes (listEventSlotTiers). Empty for an event covering no slot.'),
  slotDefinitionIds: z.array(z.uuid()).describe('The slot definitions of the Season slots the event covers, in play order (#2010): the templates covering one of them are offered on it. Empty until the sync gives it its slots.'),
  sportLeagueSeasonId: z.uuid().describe('The Season the event is played in (SportLeagueSeasonDto).'),
  championshipYear: z.number().int().describe('The year the event\'s Season is named for: 2025 for the NFL 2025 Season\'s Super Bowl, played in February 2026; 2026 for an NBA 2025-26 game. Read through the Season.'),
  sportLeagueId: z.uuid().describe('The sport league the event belongs to; its Season is the same league\'s.'),
  participantType: z.enum(ParticipantType).describe('Who competes: teams or individuals. Read through the sport league.'),
  scoringFamily: z.enum(ScoringFamily).describe('How the event is scored. Read through the sport league.'),
  playsMatches: z.boolean().describe('Whether the event is played as games between two sides (#2008): one of its slots is HEAD_TO_HEAD. A golf tournament or a race, whose slots are FIELD, plays none. Its matches, bracket and seed locks apply only where true.'),
  isTestData: z.boolean().describe(`Whether it is a test event, made by hand on a test slot (QA only). A league is synced or off, so every other event is one its sync keeps: the provider wins over an edit to its name and venue, so they are shown read-only. ${ADMIN_ONLY}`),
  slots: z.array(SportLeagueSeasonSlotDtoSchema).describe('The Season slots the event covers, in play order: one for most events, one per round for a bracket. An event with slots takes its dates from them. Empty while the sync has not matched its slots yet.'),
  autoLifecycleEnabled: z.boolean().describe(`Whether the lifecycle scheduler may move this event's status. ${ADMIN_ONLY}`),
  tierCount: z.number().int().describe('Pick tiers defined for the event. A tiered contest\'s entry picks this many tiers times the contest\'s picksPerTier.'),
  tieredRosterChoices: z.array(TieredRosterChoiceDtoSchema).describe('The picks per tier a tiered contest on the event\'s tier-set slot may take (#2107): 1 up to its smallest tier\'s size, in order, each with its roster and default scores that count. Empty while the event has no tiers or a tier is empty; the API then checks no picks-per-tier bound.'),
  releaseChecks: z.array(ReleaseCheckDtoSchema).nullable().describe('A DRAFT event\'s ready checks, every one judged now, in a fixed order; a check that does not apply to the event is left out. The automatic release passes only when every check passes; a root admin\'s release is refused only by the checks other than ROUNDS_SCHEDULED and CONTEST_SETUPS_ON. Filled on a root admin\'s read of the one event; null on lists, on an admin action\'s answer, for anyone but a root admin, and once the event is released.'),
  releaseConsequence: EventReleaseConsequenceDtoSchema.nullable().describe('What a root admin\'s release of the event does (#3300), for the Release confirm: non-null exactly when the release is allowed now, a DRAFT whose checks that hold every release all pass. Filled on a root admin\'s read of the one event, beside releaseChecks; null on lists, on an admin action\'s answer, for anyone but a root admin, and once the event is released.'),
  nameSetBy: z.enum(EventNameSetBy).nullable().describe(`Who sets the event's own name (#3285): FEED where its league's events sync takes it from the feed, and only there a root admin may correct it (updateEvent with a note); ADMIN for a test event, named by hand; COMPETITION or SLOT_DEFINITION where the model names it, changed there. Filled on a root admin's read of the one event; null on lists, on an admin action's answer and for anyone but a root admin. ${ADMIN_ONLY}`),
  factEntries: EventFactEntryOffersDtoSchema.nullable().describe(`What a root admin's entry of each of the event's own name, venue and location may do (#3894), by updateEvent's own rule: on an event no feed states (nameSetBy ADMIN) each is offered with no note and a venue or location may be cleared; elsewhere each is a correction, with a note and no clear, and the name is refused where its competition or slot definition names it; every one is refused once the event's championship year is closing or settled. A name is never cleared. Filled on a root admin's read of the one event, beside nameSetBy; null where nameSetBy is. ${ADMIN_ONLY}`),
  lastAutoReleaseCheck: SportEventAutoReleaseCheckDtoSchema.nullable().describe(`The latest automatic release try, as the sweep stored it, so a page shows the last try without judging the checks again. Null until the first try, and once a root admin releases the event by hand. The checks as they stand now are releaseChecks. ${ADMIN_ONLY}`),
  adminCounts: SportEventAdminCountsDtoSchema.nullable().describe('The root admin\'s counts: release readiness and the contest count across every league. Null for anyone but a root admin, whose reads alone count them.'),
  syncKinds: z.array(EventSyncKindSchema).describe(`The sync kinds a root admin can run on the event now (#2234): its FIELD while it is a draft, scheduled or in play, and once completed only within its league's correction window (#2357); and its SCORES while it takes them: scheduled, in play, completed within that window, and a draft that plays only rounds of games (#3278). Empty for an event its league's provider has no id for, such as a test event, and, on a root admin's read of the one event, once its championship year is closing or settled. ${ADMIN_ONLY}`),
  createdAt: DateTimeSchema.describe('When the event row was created.'),
  updatedAt: DateTimeSchema.describe('When the event row was last updated.'),
}).describe('A real-world event a contest can be run on — a golf tournament, a race, a match.');
export type SportEventDto = z.infer<typeof SportEventDtoSchema>;

/**
 * The one list `listEvents` answers (#3974): a sport's events a contest can be made on now. The
 * sport is required, so the list never reads every event (#1180). Don't use it for one sport
 * league's whole list of events: that is the sport league page's own (`listSportLeagueEventOverviews`).
 */
const SportEventListQuerySchema = z.object({
  sport: z.enum(Sport).describe('The sport whose events a contest can be made on now, soonest first: what contest setup chooses from. The API decides which events qualify: only events scheduled or in play, never a draft; for anyone but a root admin, only those of sport leagues switched on, and a root admin\'s list also holds switched-off sport leagues\' (#3142).'),
}).describe('Which sport\'s events open for contests to list.');
export type SportEventListQuery = z.infer<typeof SportEventListQuerySchema>;

const UpcomingSportEventDtoSchema = z.object({
  id: z.uuid().describe('The event (SportEventDto), not yet open for contest set-up.'),
  ...EVENT_NAME_FIELDS,
  sportLeagueId: z.uuid().describe('Its sport league (SportLeagueDto).'),
  startsAt: DateTimeSchema.describe('When its next slot to start starts, as its Season slot states it: a contest goes by its slots, never the event\'s own dates.'),
  startsAtPrecision: z.enum(StartPrecision).describe('DATE_TIME for a time of day; DATE for a day only, read in the sport league\'s time zone, whose time a screen does not show.'),
  setupOpensAt: DateTimeSchema.nullable().describe('When contest set-up opens: its league\'s automatic release, its next slot\'s start less the league\'s release window. Null where a root admin releases it by hand, so the day is not known.'),
}).describe('An event coming up that is not yet open for contest set-up (#3458): a draft of a switched-on sport league of the sport with a dated slot still to start.');
export type UpcomingSportEventDto = z.infer<typeof UpcomingSportEventDtoSchema>;

/**
 * One event of `listEvents` (#3974): every field of an event read but a root admin's readiness
 * counts, which only the one-event read (`getEvent`) carries. Don't use it for an event's
 * readiness: read `getEvent` (SportEventDto.adminCounts).
 */
const SportEventListItemDtoSchema = SportEventDtoSchema.omit({ adminCounts: true })
  .describe('An event a contest can be made on now, as the event list gives it: an event read without the root admin\'s readiness counts, which only getEvent carries.');
export type SportEventListItemDto = z.infer<typeof SportEventListItemDtoSchema>;

export const SportEventListResponseSchema = z.object({
  events: z.array(SportEventListItemDtoSchema).describe('The sport\'s events a contest can be made on now, earliest start first.'),
  upcoming: z.array(UpcomingSportEventDtoSchema).describe('The sport\'s events coming up but not yet open for contest set-up, soonest start first, which Create contest lists when none is open. Empty for a sport with none.'),
}).describe('A sport\'s events open for contests, and those coming up.');
export type SportEventListResponse = z.infer<typeof SportEventListResponseSchema>;

/** Which of a sport league's events a provider names by one id (#3974): what a loader of its documents asks. */
const SportEventsAtProviderIdQuerySchema = z.object({
  sportLeagueId: z.uuid().describe('The sport league whose events are looked through.'),
  providerCode: z.enum(ProviderCode).describe('The provider whose id it is.'),
  externalId: z.string().min(1).describe('The provider\'s own id for the event, as its documents name it.'),
}).describe('A provider\'s id for an event of one sport league.');
export type SportEventsAtProviderIdQuery = z.infer<typeof SportEventsAtProviderIdQuerySchema>;

export const SportEventsAtProviderIdResponseSchema = z.object({
  events: z.array(z.object({
    id: z.uuid().describe('The event (SportEventDto).'),
    status: EventStatusDtoSchema.describe('Its status now.'),
  }).describe('One event the provider names by the id.')).describe('The sport league\'s events the provider names by the id, by start, earliest first: one per competition its games reach, so usually one. Empty where none.'),
}).describe('The sport league\'s events a provider names by one id, each its id and status only.');
export type SportEventsAtProviderIdResponse = z.infer<typeof SportEventsAtProviderIdResponseSchema>;

export const SportEventResponseSchema = z.object({
  event: SportEventDtoSchema,
}).describe('One sport event.');
export type SportEventResponse = z.infer<typeof SportEventResponseSchema>;

export const UpdateSportEventRequestSchema = z.object({
  name: z.string().min(1).optional().describe('On an event its league\'s sync keeps, a correction of the feed\'s name (#3285), offered only where nameSetBy is FEED: 409 EVENT_NAME_SET_BY_COMPETITION or EVENT_NAME_SET_BY_SLOT_DEFINITION where the competition or the slot names the event.'),
  venue: z.string().nullable().optional().describe('On an event its league\'s sync keeps, a correction of the feed\'s venue, or a fill where it sends none (#3285); null clears it on an event made by hand that no provider feeds, whose venue is the admin\'s (#3870), and is refused on any other (409 ADMIN_OVERRIDE_REMOVE_TO_CLEAR: remove the override instead).'),
  location: z.string().nullable().optional().describe('null clears it.'),
  autoLifecycleEnabled: z.boolean().optional(),
  note: z.string().min(1).optional().describe('Why a root admin changes the name or venue of an event its league\'s sync keeps: recorded on the override that holds the value over the feed. Required only when one of them changes there (422 ADMIN_OVERRIDE_NOTE_REQUIRED); an event made by hand that no provider feeds needs none, its name and venue being the admin\'s (#3870).'),
}).describe('Changes to an event; omitted fields are left alone. Its dates are its Season slots\', so none is here.');
export type UpdateSportEventRequest = z.infer<typeof UpdateSportEventRequestSchema>;

// --- SportEventRound -------------------------------------------------------------

export const SportEventRoundDtoSchema = z.object({
  id: z.uuid(),
  sportEventId: z.uuid(),
  roundNumber: z.number().int().describe('1-based; how a score names its round.'),
  slot: SportEventRoundSlotDtoSchema.describe('The slot the round is played in: its label and whether it is the final.'),
  scheduledDate: DateTimeSchema,
  // A fresh schema rather than DateTimeSchema.nullable(): reusing the instance makes the
  // JSON-schema output an allOf $ref without a type, which the route builder rejects.
  scheduledEndAt: z.iso.datetime().nullable(),
  status: z.enum(RoundStatus).describe('Where the round stands, read off its results: by its matches where it has any (COMPLETED once every one is finished or cancelled), otherwise by its participants\' rounds (COMPLETED once some are recorded and none is still under way). Not stored.'),
  resultCount: z.number().int().describe('Matches with a result, or participant rounds finished.'),
  completedAt: z.iso.datetime().nullable().describe('When the round\'s last result was recorded, once it is COMPLETED; null before, and for a round whose matches were all cancelled.'),
}).describe('A scheduled round of an event: its own date, and where its results stand.');
export type SportEventRoundDto = z.infer<typeof SportEventRoundDtoSchema>;

export const SportEventRoundListResponseSchema = z.object({
  rounds: z.array(SportEventRoundDtoSchema).describe('By round number.'),
}).describe('An event\'s rounds.');
export type SportEventRoundListResponse = z.infer<typeof SportEventRoundListResponseSchema>;

export const UpdateSportEventRoundsRequestSchema = z.object({
  rounds: z.array(z.object({
    roundNumber: z.number().int(),
    scheduledDate: DateTimeSchema,
    scheduledEndAt: z.iso.datetime().nullable().optional().describe('Omitted keeps it; null clears it.'),
  })).min(1).describe('Existing rounds to reschedule, all or none. Never creates a round.'),
}).describe('How a rain delay or an irregular schedule is recorded.');
export type UpdateSportEventRoundsRequest = z.infer<typeof UpdateSportEventRoundsRequestSchema>;

// --- The contests on an event (#1889) -------------------------------------------

export const SportEventContestDtoSchema = z.object({
  id: z.uuid().describe('Contest identifier.'),
  name: z.string().describe('The contest\'s name, as its league named it.'),
  status: z.enum(ContestStatus).describe('The contest\'s lifecycle status: DRAFT is shown as Set up, OPEN as Open, ACTIVE as Live, COMPLETED as Final.'),
  leagueId: z.uuid().describe('The customer league that runs the contest.'),
  leagueCode: z.string().describe('That league\'s code, which its pages\' links carry.'),
  leagueName: z.string().describe('That league\'s name.'),
  contestTemplateId: z.uuid().nullable().describe('The contest template the contest was set up from; null for one set up without a template.'),
  contestTemplateName: z.string().nullable().describe('That template\'s name; null with contestTemplateId.'),
  entryCount: z.number().int().describe('Entries in the contest, across every team.'),
  createdAt: DateTimeSchema.describe('When the contest was created.'),
}).describe('A customer contest run on the event, as the root admin\'s Event page lists it.');
export type SportEventContestDto = z.infer<typeof SportEventContestDtoSchema>;

export const SportEventContestListResponseSchema = z.object({
  contests: z.array(SportEventContestDtoSchema).describe('Every contest on the event, across every league, newest first. Never paged.'),
}).describe('The customer contests on one event.');
export type SportEventContestListResponse = z.infer<typeof SportEventContestListResponseSchema>;

// --- SportEventTier: a SportEventSlotTier on the wire (#2044) ----------------------

export const SportEventTierDtoSchema = z.object({
  id: z.uuid(),
  seasonSlotId: z.uuid().describe('The Season slot of the event whose tier set the tier is in (#2044).'),
  tierKey: z.string().describe('Stable key; assignments name a tier by it.'),
  tierNumber: z.number().int().describe('Order among the event\'s tiers; 1 first. A tier stores no name: screens call it "Tier N" by this number.'),
}).describe('A pick tier of an event slot\'s team tier set (#2044). Who is in it is on each field row\'s valuation.');
export type SportEventTierDto = z.infer<typeof SportEventTierDtoSchema>;

export const SportEventTierListResponseSchema = z.object({
  tiers: z.array(SportEventTierDtoSchema).describe('By tier number.'),
}).describe('An event\'s tiers.');
export type SportEventTierListResponse = z.infer<typeof SportEventTierListResponseSchema>;

export const ReplaceSportEventTiersRequestSchema = z.object({
  tiers: z.array(z.object({
    tierKey: z.string().min(1),
    tierNumber: z.number().int().min(1),
  })).min(1),
}).describe('The event\'s full tier list, replacing the current one.');
export type ReplaceSportEventTiersRequest = z.infer<typeof ReplaceSportEventTiersRequestSchema>;

const SportEventTiersReplacePreviewQuerySchema = z.object({
  tierKeys: z.array(z.string().min(1)).min(1).describe('The tier keys the replace would keep (ReplaceSportEventTiersRequest tiers). Repeat the parameter for several.'),
}).describe('The tiers a replace would leave the slot\'s set with.');
export type SportEventTiersReplacePreviewQuery = z.infer<typeof SportEventTiersReplacePreviewQuerySchema>;

const SportEventTiersReplacePreviewResponseSchema = z.object({
  droppedHandPlacements: z.array(z.object({
    sportEventParticipantId: z.uuid().describe('The field row (SportEventParticipantDto id) a root admin placed by hand.'),
    tierKey: z.string().describe('The tier it was placed in, which the replace drops.'),
  })).describe('Each row a root admin placed by hand in a tier the replace drops: its override closes, and the tiering calculation places it with the rest. Empty when every hand placement holds.'),
}).describe('What replacing the slot\'s tiers does to its hand placements (#3287).');
export type SportEventTiersReplacePreviewResponse = z.infer<typeof SportEventTiersReplacePreviewResponseSchema>;

export const AutoAssignSportEventTiersRequestSchema = z.object({
  tierSize: z.number().int().min(1).optional().describe('Participants per tier but the last, instead of the sport league\'s tier profile\'s; the last tier takes the rest, or up to the profile\'s cap. Omitted: an event with its profile\'s tier count gets the profile\'s tier size (10 for golf\'s six tiers of ten) while the field reaches the last tier; any other tier count, or a smaller field, gets the active field spread evenly over its tiers, larger tiers first (22 on four tiers is 6/6/5/5). 422 TIER_SIZE_NOT_FOR_RANGES when the league\'s tier profile is RANGES: its ranges place the field, so a tier size has nothing to set.'),
}).describe('Fills the event\'s tiers from the active field, in the order auto-assigned prices use too (#1807): odds, then seed, then rank, decided for the whole field by the first value every participant has, then name.');
export type AutoAssignSportEventTiersRequest = z.infer<typeof AutoAssignSportEventTiersRequestSchema>;

export const ReplaceSportEventTierAssignmentsRequestSchema = z.object({
  assignments: z.array(z.object({
    sportEventParticipantId: z.uuid(),
    tierKey: z.string(),
    tierOrderIndex: z.number().int(),
  })).min(1).describe('The full desired placement, applied all or none.'),
  note: z.string().trim().min(1).max(500).nullable().describe('Why the admin is placing participants by hand (#3287). Required when the save moves a participant to another tier, on every event, test events included (#3870): each move is then a hand placement the tiering calculation holds to until the override is removed (422 ADMIN_OVERRIDE_NOTE_REQUIRED without one). Null for a save that only reorders within tiers.'),
}).describe('The drag-and-drop tier save.');
export type ReplaceSportEventTierAssignmentsRequest = z.infer<typeof ReplaceSportEventTierAssignmentsRequestSchema>;

const AutoAssignSportEventPricesRequestSchema = SlotPricingSchema.describe(
  'Prices the active field on the budget curve with these values, best seed first and golfers with no seed last, and records them on the slot as its pricing (#2044). The values usually come from a Budget pricing profile, possibly changed; platformPricingProfileId names that profile (404 PLATFORM_PRICING_PROFILE_NOT_FOUND for none).',
);
export type AutoAssignSportEventPricesRequest = z.infer<typeof AutoAssignSportEventPricesRequestSchema>;

const SportEventPricePreviewQuerySchema = SlotPricingSchema.omit({ platformPricingProfileId: true }).describe(
  'Pricing values to preview on a slot\'s active field before assigning them (#2107): the same five values autoAssignEventSlotPrices takes, without the profile they started from.',
);
export type SportEventPricePreviewQuery = z.infer<typeof SportEventPricePreviewQuerySchema>;

const SportEventPricePreviewResponseSchema = z.object({
  activeParticipantCount: z.number().int().describe('The participants the slot\'s prices would go to: its active field, less anyone knocked out in an earlier slot.'),
  bestPrice: z.number().int().nullable().describe('Whole dollars: the first participant\'s price on the curve; null with no active participant.'),
  worstPrice: z.number().int().nullable().describe('Whole dollars: the last participant\'s price on the curve; null with no active participant.'),
}).describe('What pricing a slot\'s active field with the values sent would charge its best and worst participant (#2107). Nothing is written.');
export type SportEventPricePreviewResponse = z.infer<typeof SportEventPricePreviewResponseSchema>;

// --- SportEventParticipant — the Participant↔SportEvent edge ----------------------

export const SportEventParticipantValuationDtoSchema = z.object({
  id: z.uuid(),
  sportEventTierId: z.uuid().nullable().describe('The tier the participant is placed in; null when untiered.'),
  tierOrderIndex: z.number().int().nullable().describe('Order within the tier.'),
  tierAssignedSource: z.enum(ValuationSource).nullable().describe('What the tiering calculation ordered the field by when it placed the row; null when it never placed it. A tier placed by hand keeps this basis: tierOverrideId says it is held by hand.'),
  tierOverrideId: z.uuid().nullable().describe('The standing root admin override (AdminOverrideDto id) holding the tier placed by hand (#3287); null while the tiering calculation\'s tier stands.'),
  price: z.number().nullable().describe('Price in a budget contest; null when unpriced.'),
  priceAssignedSource: z.enum(ValuationSource).nullable().describe('What the pricing calculation ordered the field by when it priced the row; null when it never priced it. A price set by hand keeps this basis: priceOverrideId says it is held by hand.'),
  priceOverrideId: z.uuid().nullable().describe('The standing root admin override (AdminOverrideDto id) holding the price set by hand (#3287); null while the pricing calculation\'s price stands.'),
}).describe('A field row\'s tier placement and price, each set independently.');
export type SportEventParticipantValuationDto = z.infer<typeof SportEventParticipantValuationDtoSchema>;

export const SportEventParticipantGolfStandingDtoSchema = z.object({
  eventScoreToPar: z.number().int(),
  eventStrokes: z.number().int(),
}).describe('Golf extension of a standing: the totals it was ranked from. How far into the current round the golfer is lives on that round (`rounds[].periodsCompleted`).');

export const SportEventParticipantStandingDtoSchema = z.object({
  id: z.uuid(),
  position: z.number().int().nullable().describe('The participant\'s place within this event as it stands — its leaderboard position, direction-free: 1 is best in every sport. Not their rank coming in: that is the field row\'s `ranking`.'),
  displayPosition: z.string().nullable().describe('Position as shown, e.g. "T3".'),
  status: z.enum(ParticipantStandingStatus).describe('ELIMINATED covers a missed cut; golf surfaces show it as "Cut".'),
  asOf: DateTimeSchema.nullable(),
  currentRound: z.number().int().nullable().describe('The highest round the participant has a score in, read off its rounds; null before it has one, and for a participant scored by match or by finish.'),
  golf: SportEventParticipantGolfStandingDtoSchema.nullable().describe('Present for a golf event with scores; null otherwise.'),
}).describe('A field row\'s running standing. The score lives in the sport\'s extension.');
export type SportEventParticipantStandingDto = z.infer<typeof SportEventParticipantStandingDtoSchema>;

export const SportEventParticipantGolfRoundDtoSchema = z.object({
  strokes: z.number().int(),
  scoreToPar: z.number().int(),
  scoreText: z.string().describe('The round as golf\'s to-par scoring shows it: its strokes once the participant has finished it, else its to-par ("E", "+2"), while still being played or when it ended short (a withdrawal or a missed cut).'),
}).describe('Golf extension of a round: what was scored.');

export const SportEventParticipantRoundDtoSchema = z.object({
  id: z.uuid(),
  sportEventRoundId: z.uuid(),
  roundNumber: z.number().int(),
  status: z.enum(GameSideStatus).nullable().describe('How the participant\'s part in the round ended, as the round\'s Game records it; null while they are still playing it. A missed cut is not a round status: it is the standing\'s ELIMINATED.'),
  periodsCompleted: z.number().int().nullable().describe('How many of the round\'s periods the participant has completed (holes, in golf), as the feed reports it; null when it reports none.'),
  completedAt: DateTimeSchema.nullable(),
  golf: SportEventParticipantGolfRoundDtoSchema.nullable().describe('Present once a golf round is scored.'),
}).describe('A field row\'s part in one round.');
export type SportEventParticipantRoundDto = z.infer<typeof SportEventParticipantRoundDtoSchema>;

export const SportEventParticipantRaceResultDtoSchema = z.object({
  finishPosition: z.number().int().min(1).nullable().describe('Finishing place, 1 for the winner; runners in a dead heat share a place. Set only when resultStatus is FINISHED; null until entered.'),
  startPosition: z.number().int().min(1).nullable().describe('Post position (or grid slot, or starting spot); null when not entered.'),
  resultStatus: z.enum(GameSideStatus).describe('How the race ended for this runner. Every status but FINISHED scores the contest\'s "did not finish" points.'),
  isOfficial: z.boolean().describe('Whether the race\'s result is official. Contest scoring counts a result only once it is.'),
}).describe('Finish-position extension of a field row: how one runner\'s race ended, as an admin entered it.');
export type SportEventParticipantRaceResultDto = z.infer<typeof SportEventParticipantRaceResultDtoSchema>;

const SportEventParticipantStatusDtoSchema = z.enum(SportEventParticipantStatus).describe('The field row\'s place in its event (#2184): ACTIVE while it competes; WITHDRAWN, ELIMINATED (a missed cut or a knock-out) or DISQUALIFIED once it is out.');

export const SportEventParticipantDtoSchema = z.object({
  id: z.uuid().describe('Field row identifier.'),
  sportEventId: z.uuid(),
  participantId: z.uuid(),
  status: SportEventParticipantStatusDtoSchema,
  ranking: z.number().int().nullable().describe('The participant\'s rank coming into this event — seeded from the provider\'s ranking (a world ranking, say), then editable. Not their place in the event: that is `standing.position`.'),
  oddsToWin: z.number().nullable(),
  seedNumber: z.number().int().nullable(),
  participant: SportLeagueParticipantDtoSchema.describe('The canonical participant.'),
  valuation: SportEventParticipantValuationDtoSchema.nullable().describe('Null until a tier or price is set.'),
  standing: SportEventParticipantStandingDtoSchema.nullable().describe('Null until the participant has a scored round, or a race result.'),
  rounds: z.array(SportEventParticipantRoundDtoSchema).describe('By round number.'),
  race: SportEventParticipantRaceResultDtoSchema.nullable().describe('Present once a race result is entered for a finish-position event (a horse race); null otherwise.'),
  affiliatedWithSportLeague: z.boolean().describe(`Whether the participant is affiliated with the event's sport league; false flags an invite from elsewhere. ${ADMIN_ONLY}`),
  inField: z.boolean().describe('Whether the row is in its event\'s field (#3708): true while ACTIVE, the same answer the pick room\'s isAvailable gives. A row out of the field keeps the tier and price it held when it left, which picks on it were bought at, but it is no golfer of its tier: tier sizes and the release check leave it out, and a hand tier move or price set on it is refused (409 FIELD_ROW_NOT_IN_FIELD).'),
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
}).describe('A participant on an event\'s field, with everything the event records about them.');
export type SportEventParticipantDto = z.infer<typeof SportEventParticipantDtoSchema>;

export const SportEventParticipantListResponseSchema = z.object({
  participants: z.array(SportEventParticipantDtoSchema).describe('In seed order, unseeded last.'),
}).describe('An event\'s field.');
export type SportEventParticipantListResponse = z.infer<typeof SportEventParticipantListResponseSchema>;

const EventFieldTeamDtoSchema = z.object({
  id: z.uuid().describe('Field row identifier: what a pick or a game side names the team by.'),
  participant: z.object({
    id: z.uuid(),
    name: z.string(),
    shortName: z.string().nullable().describe('Null for a participant with none.'),
  }).describe('Who the row is.'),
}).describe('One team or competitor on an event\'s field, by name. Not for a seed, price, tier or result: those are SportEventParticipantDto\'s.');

const EventFieldTeamListResponseSchema = z.object({
  teams: z.array(EventFieldTeamDtoSchema).describe('By name.'),
}).describe('Who is on an event\'s field.');
export type EventFieldTeamListResponse = z.infer<typeof EventFieldTeamListResponseSchema>;

const EventBracketTeamDtoSchema = z.object({
  id: z.uuid().describe('Field row identifier: what a match side names the team by.'),
  name: z.string(),
  seedNumber: z.number().int().nullable().describe('A seated event\'s seed is its Season seat\'s. Null for a team with none.'),
}).describe('One team of an event\'s matches as the root admin\'s screens label it. Not for a price, tier or result: those are SportEventParticipantDto\'s.');

const EventBracketTeamListResponseSchema = z.object({
  teams: z.array(EventBracketTeamDtoSchema).describe('In seed order, unseeded last.'),
}).describe('The teams an event\'s matches are played between.');
export type EventBracketTeamListResponse = z.infer<typeof EventBracketTeamListResponseSchema>;

/** The largest value a 32-bit integer column (a ranking, a seed, a round number) can hold (#437). */
export const MAX_INT32 = 2147483647;

/** The field-row values a root admin's grid save patches. */
const SportEventParticipantPatchShape = {
  status: z.never().optional().describe('Not set here: a field row\'s status moves one row at a time through setEventParticipantStatus, which answers what the move does (#3300). A save that sends it is refused with 400.'),
  ranking: z.number().int().min(1).max(MAX_INT32).nullable().optional(),
  seedNumber: z.number().int().min(1).max(MAX_INT32).nullable().optional(),
  oddsToWin: z.number().nullable().optional().describe('The odds to win, as the feed sends them. Kept on the grid save only for the test-data loader, which writes test odds in the feed\'s place (#2077).'),
};

export const UpdateSportEventParticipantsRequestSchema = z.object({
  participants: z.array(z.object({
    sportEventParticipantId: z.uuid(),
    ...SportEventParticipantPatchShape,
    price: z.number().nullable().optional().describe('A price set by hand (#3287): held against the pricing calculation by a root admin override until it is removed. Null is refused: an entered price is cleared by removing its override (409 ADMIN_OVERRIDE_REMOVE_TO_CLEAR).'),
    tierKey: z.string().min(1).optional().describe('Moves the participant last into this tier by hand, in the same save (#3287): held against the tiering calculation by a root admin override until it is removed. Only before release; 422 UNKNOWN_TIER_KEY for a key the event has no tier for.'),
  })).min(1).describe('Field rows to patch, all or none. Omitted fields are left alone; an entered value is cleared by removing its override, on every event (#3870).'),
  note: z.string().trim().min(1).max(500).nullable().describe('Why the admin is entering the values. Required on every event, test events included (#3870), when the save changes a ranking, seed or odds (each then a fill the feed\'s first value replaces, #3286), or a price or tier (each then held by hand against the calculation, #3287).'),
}).describe('One save of the field grid.');
export type UpdateSportEventParticipantsRequest = z.infer<typeof UpdateSportEventParticipantsRequestSchema>;

const SetFieldRowStatusRequestSchema = z.object({
  toStatus: SportEventParticipantStatusDtoSchema.describe('The status to move the row to: one of the moves listEventParticipantAdminActions offers.'),
  note: z.string().trim().min(1).max(500).nullable().describe('Why the admin is moving it. Required on every event, test events included (#3870), where the move is a correction that holds the feed\'s differing status out until it agrees or the override is removed (#3286).'),
}).describe('A root admin moves one field row\'s status by hand (#3300).');
export type SetFieldRowStatusRequest = z.infer<typeof SetFieldRowStatusRequestSchema>;

const FieldRowPlaceDtoSchema = z.object({
  position: z.number().int().min(1).describe('The row\'s place in its event: 1 is best, and a tie shares a place.'),
  displayPosition: z.string().describe('The place as shown: "3", or "T3" when shared.'),
}).describe('A field row\'s place in its event (#3284).');

const FieldRowPlaceResponseSchema = z.object({
  sportEventParticipantId: z.uuid(),
  place: FieldRowPlaceDtoSchema.nullable().describe('The row\'s place now; null while it has none.'),
  enterable: z.boolean().describe('Whether a root admin may enter the row\'s place (enterEventParticipantPlace): only where the event\'s place is fed, a stroke play event a feed syncs, the row has a standing, and the event\'s championship year is not closing or settled. A place worked out from results (a race, a bracket, a test event) is never entered: the result it is worked out from is corrected instead.'),
  adminOverrideId: z.uuid().nullable().describe('The standing override that holds the place (getAdminOverride); null where the place, if any, is the feed\'s. Removing the override (removeAdminOverride) brings the feed\'s place back.'),
}).describe('What a field row\'s place entry offers now (#3284).');
export type FieldRowPlaceResponse = z.infer<typeof FieldRowPlaceResponseSchema>;

const EnterFieldRowPlaceRequestSchema = z.object({
  position: z.number().int().min(1).describe('The row\'s place in its event: 1 is best.'),
  tied: z.boolean().describe('Whether another row shares the place: it is then shown "T3".'),
  note: z.string().trim().min(1).max(500).describe('Why the admin is entering the place. The place stands over the feed\'s until the feed states the same place or the override is removed.'),
}).describe('A root admin\'s place for one field row, where the event\'s place is fed (#3284).');
export type EnterFieldRowPlaceRequest = z.infer<typeof EnterFieldRowPlaceRequestSchema>;

const EnterFieldRowPlaceResponseSchema = z.object({
  sportEventParticipantId: z.uuid(),
  place: FieldRowPlaceDtoSchema.describe('The place as saved, shown "T3" when tied.'),
  adminOverrideId: z.uuid().describe('The override the entry opened (getAdminOverride).'),
}).describe('A field row\'s place entered by a root admin.');
export type EnterFieldRowPlaceResponse = z.infer<typeof EnterFieldRowPlaceResponseSchema>;

export const SportEventParticipantResponseSchema = z.object({
  participant: SportEventParticipantDtoSchema,
}).describe('One field row.');
export type SportEventParticipantResponse = z.infer<typeof SportEventParticipantResponseSchema>;

// --- Published contract (#192) -------------------------------------------------
// EventStatusDto is also the status of ingestion.dto.ts's ProviderEventDto; naming them gives the frontend
// importable unions instead of re-spelled literals.
registerSchema('EventStatusDto', EventStatusDtoSchema);
registerSchema('EventReadinessStatusDto', EventReadinessStatusDtoSchema);
registerSchema('EventReadinessReasonDto', EventReadinessReasonDtoSchema);
registerSchema('SportEventAdminCountsDto', SportEventAdminCountsDtoSchema);
registerSchema('ReleaseCheckDto', ReleaseCheckDtoSchema);
registerSchema('SportEventContestOpeningDto', SportEventContestOpeningDtoSchema);
registerSchema('SportEventAutoReleaseCheckDto', SportEventAutoReleaseCheckDtoSchema);
registerSchema('SportEventProviderMappingDto', SportEventProviderMappingDtoSchema);
registerSchema('SportEventProviderMappingDto', SportEventProviderMappingDtoSchema);
registerSchema('SportEventTierSetDto', SportEventTierSetDtoSchema);
registerSchema('SportEventDto', SportEventDtoSchema);
registerSchema('SportEventListQuery', SportEventListQuerySchema);
registerSchema('SportEventListItemDto', SportEventListItemDtoSchema);
registerSchema('UpcomingSportEventDto', UpcomingSportEventDtoSchema);
registerSchema('SportEventListResponse', SportEventListResponseSchema);
registerSchema('SportEventResponse', SportEventResponseSchema);
registerSchema('SportEventsAtProviderIdQuery', SportEventsAtProviderIdQuerySchema);
registerSchema('SportEventsAtProviderIdResponse', SportEventsAtProviderIdResponseSchema);
registerSchema('UpdateSportEventRequest', UpdateSportEventRequestSchema);
registerSchema('SportEventRoundDto', SportEventRoundDtoSchema);
registerSchema('SportEventRoundListResponse', SportEventRoundListResponseSchema);
registerSchema('UpdateSportEventRoundsRequest', UpdateSportEventRoundsRequestSchema);
registerSchema('SportEventContestDto', SportEventContestDtoSchema);
registerSchema('SportEventContestListResponse', SportEventContestListResponseSchema);
registerSchema('SportEventTierDto', SportEventTierDtoSchema);
registerSchema('SportEventTierListResponse', SportEventTierListResponseSchema);
registerSchema('ReplaceSportEventTiersRequest', ReplaceSportEventTiersRequestSchema);
registerSchema('AutoAssignSportEventTiersRequest', AutoAssignSportEventTiersRequestSchema);
registerSchema('ReplaceSportEventTierAssignmentsRequest', ReplaceSportEventTierAssignmentsRequestSchema);
registerSchema('SlotPricing', SlotPricingSchema);
registerSchema('SlotTierLayout', SlotTierLayoutSchema);
registerSchema('AutoAssignSportEventPricesRequest', AutoAssignSportEventPricesRequestSchema);
registerSchema('SportEventPricePreviewQuery', SportEventPricePreviewQuerySchema);
registerSchema('SportEventTiersReplacePreviewQuery', SportEventTiersReplacePreviewQuerySchema);
registerSchema('SportEventTiersReplacePreviewResponse', SportEventTiersReplacePreviewResponseSchema);
registerSchema('SportEventPricePreviewResponse', SportEventPricePreviewResponseSchema);
registerSchema('SportEventParticipantValuationDto', SportEventParticipantValuationDtoSchema);
registerSchema('SportEventParticipantStandingDto', SportEventParticipantStandingDtoSchema);
registerSchema('SportEventParticipantRoundDto', SportEventParticipantRoundDtoSchema);
registerSchema('SportEventParticipantDto', SportEventParticipantDtoSchema);
registerSchema('SportEventParticipantListResponse', SportEventParticipantListResponseSchema);
registerSchema('EventFieldTeamDto', EventFieldTeamDtoSchema);
registerSchema('EventFieldTeamListResponse', EventFieldTeamListResponseSchema);
registerSchema('EventBracketTeamDto', EventBracketTeamDtoSchema);
registerSchema('EventBracketTeamListResponse', EventBracketTeamListResponseSchema);
registerSchema('UpdateSportEventParticipantsRequest', UpdateSportEventParticipantsRequestSchema);
registerSchema('SetFieldRowStatusRequest', SetFieldRowStatusRequestSchema);
registerSchema('SportEventParticipantResponse', SportEventParticipantResponseSchema);

const GolfRoundEntryResponseSchema = SportEventParticipantResponseSchema.extend({
  entry: SettledResultEntryConsequenceDtoSchema.describe('What the entry did to a settled slot of the event, on every event, test events included (#3870).'),
}).describe('The golfer\'s field row after a root admin\'s round was saved, with what the entry did.');
export type GolfRoundEntryResponse = z.infer<typeof GolfRoundEntryResponseSchema>;
registerSchema('GolfRoundEntryResponse', GolfRoundEntryResponseSchema);
registerSchema('FieldRowPlaceResponse', FieldRowPlaceResponseSchema);
registerSchema('EnterFieldRowPlaceRequest', EnterFieldRowPlaceRequestSchema);
registerSchema('EnterFieldRowPlaceResponse', EnterFieldRowPlaceResponseSchema);

const RaceResultEntryResponseSchema = SportEventParticipantResponseSchema.extend({
  entry: SettledResultEntryConsequenceDtoSchema.describe('What the entry did to a settled slot of the event, on every event, test events included (#3870).'),
}).describe('The runner\'s field row after a root admin\'s race result was saved, with what the entry did.');
export type RaceResultEntryResponse = z.infer<typeof RaceResultEntryResponseSchema>;
registerSchema('RaceResultEntryResponse', RaceResultEntryResponseSchema);
