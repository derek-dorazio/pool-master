/**
 * The cross-sport catalog's contract (#236): Sport, SportLeague and a sport league's roster of
 * participants and their ranks (#1853). One DTO per object; the counts
 * and derived facts a screen reads are fields of that DTO, never a second shape
 * (plans/145 rules 3 and 5). These replace the golf-named admin DTOs, which were
 * projections of the same rows.
 *
 * `SportLeague` is never abbreviated to "league" here (#203 stage 2, decision 6): the
 * product's League is a pool of players; a SportLeague is the PGA Tour or the NFL.
 */
import { z } from 'zod';
import { NOTE_MAX_LENGTH } from '../domain/text-lengths';
import { registerSchema } from './schema-registry';
import { oneShapeSchema } from './summary-detail';
import {
  CompetitionFieldSource,
  EventGrouping,
  StartPrecision,
  AutoReleaseCheckOutcome,
  LeaguePhase,
  SeasonCompetitionStatus,
  MatchFormat,
  PeriodUnit,
  SeasonSlotStatus,
  SeasonScheduleState,
  SeriesFormat,
  SlotKind,
  SlotPairing,
  SlotWindowStatus,
  SlotProviderMatchType,
  ProviderSeasonType,
  ParticipantAddedBy,
  ParticipantType,
  ProviderCode,
  ProviderDocumentDownload,
  ProviderSyncKind,
  ProviderSyncRunOutcomeCode,
  ProviderSyncRunStatus,
  ContestType,
  Sport,
  SportEventParticipantStatus,
  SportEventReleaseAtKind,
  SportEventReleaseMode,
  SportEventStatus,
  ProviderSyncFindingSeverity,
  SportLeagueIssueTargetType,
  SportLeagueIssueType,
  SportLeagueNoun,
  SportLeagueSyncAction,
  SportLeagueSetupAction,
  SportLeagueSetupCheckKey,
  SportLeagueSetupCheckState,
  SportLeagueSyncHealth,
  SportLeagueSyncMode,
  SportLeagueSyncOffReason,
  SyncProviderChangeBlocker,
  SyncProviderChangeState,
  SyncSwitchOverrideOutcome,
  SyncSwitchNewProviderValue,
  AdminOverrideFact,
  FieldOrderBasis,
  ReleaseCheckKey, ScoringFamily,
  PricingProfile, SlotWindowRefusal,
} from '@poolmaster/contract';
import { ADMIN_SLOT_STATUS_TARGETS } from '../domain/slot-status';
import { AUTO_RELEASE_DAYS_RANGE } from '../domain/release-checks';
import { STRANDED_CLUTCH_CARDS_NAMED } from '../domain/clutch-card';
import { DateTimeSchema, EVENT_NAME_FIELDS } from './common.dto';
import { ProviderLoadExpectationDtoSchema } from './ingestion.dto';
import { AdminOverrideNamedWhereDtoSchema } from './admin-overrides.dto';
import { LockProfileChangeConsequenceDtoSchema, SeasonScheduleCompleteConsequenceDtoSchema, SeasonScheduleEntryConsequenceDtoSchema } from './admin-consequence.dto';
import { URL_SEGMENT_PATTERN } from '../domain/url-segment';

// --- Sport ---------------------------------------------------------------------

export const SportDtoSchema = oneShapeSchema('SportDto', {
  id: z.uuid().describe('Sport identifier — what Participant.sportId and SportLeague.sportId point at.'),
  sport: z.enum(Sport).describe('The sport.'),
  urlSegment: z.string().regex(URL_SEGMENT_PATTERN).describe('The sport\'s name in web addresses, such as football (/play/football/..., /manage/sports/football, ?sport=football). Stored, never built from the code: link with it as given.'),
  displayOrder: z.number().int().describe('Where the sport sits wherever sports are listed together, lower first: the most popular first. Display only, never an identity.'),
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
}, {}, {
  what: 'A sport the platform runs contests on',
  holds: 'its id, its code, its name in web addresses and where it sorts among the sports',
});
export type SportDto = z.infer<typeof SportDtoSchema>;

export const SportListResponseSchema = z.object({
  sports: z.array(SportDtoSchema).describe('Every sport, in display order.'),
}).describe('The sports.');
export type SportListResponse = z.infer<typeof SportListResponseSchema>;

// --- SportLeague ---------------------------------------------------------------

const SportLeagueProviderMappingDtoSchema = z.object({
  id: z.uuid().describe('The mapping.'),
  providerLeagueId: z.uuid().describe('The provider league the sport league is mapped to (ProviderLeagueDto).'),
  providerLeagueCode: z.string().describe('The provider\'s own code for its league, e.g. "nfl".'),
  providerLeagueName: z.string().describe('The provider\'s own name for its league, e.g. "NFL".'),
  providerCode: z.enum(ProviderCode).describe('The provider.'),
  providerName: z.string().describe('The provider\'s name, e.g. "BALLDONTLIE".'),
}).describe('A sport league\'s link to one provider\'s league (#1997).');
export type SportLeagueProviderMappingDto = z.infer<typeof SportLeagueProviderMappingDtoSchema>;

/** The automatic release window, in days before an event's start (#1823); the database checks the same range. */
const AutoReleaseDaysSchema = z.number().int().min(AUTO_RELEASE_DAYS_RANGE.min).max(AUTO_RELEASE_DAYS_RANGE.max);

export const SportLeagueDtoSchema = z.object({
  id: z.uuid().describe('Sport league identifier.'),
  sportId: z.uuid().describe('The sport this sport league belongs to.'),
  sport: z.enum(Sport).describe('The sport this sport league belongs to, as the sport enum.'),
  sportUrlSegment: z.string().regex(URL_SEGMENT_PATTERN).describe('Its sport\'s URL segment (SportDto.urlSegment), such as basketball: the ?sport= of a link to the league.'),
  sportDisplayOrder: z.number().int().describe('Its sport\'s display order (SportDto.displayOrder): lists that group leagues by sport put the sports in this order, lower first.'),
  sportName: z.string().describe('Its sport\'s name, such as "Football", as screens title the sport (#2107).'),
  contestTypes: z.array(z.enum(ContestType)).describe('The ways of picking a contest in the sport league may use, in the order screens list them (#2107): the contest types of its active templates, in its own template order (#2020). Empty for a league with no active template.'),
  name: z.string().describe('Sport league name, e.g. "PGA Tour".'),
  urlSegment: z.string().regex(URL_SEGMENT_PATTERN).describe('The sport league\'s name in web addresses within its sport, such as wnba (How to Play\'s ?sport=basketball&league=wnba). Stored, never built from the name, and kept forever.'),
  currentSeasonId: z.uuid().nullable().describe('The sport league\'s current Season (SportLeagueSeasonDto): the Season under way; between Seasons the next once the sync has made an event in it, otherwise the one that ended last. Recomputed once a day, never set by a request. Null only for a sport league no migration has given a Season.'),
  timeZone: z.string().describe('The IANA time zone the sport league\'s calendar weeks break in, Monday to Sunday there, such as America/New_York. Set with the league\'s reference data.'),
  isActive: z.boolean().describe('Whether the sport league is in use; a read filter, not a write lock.'),
  syncProviders: z.array(z.object({
    syncKind: z.enum(ProviderSyncKind).describe('The sync.'),
    mapping: SportLeagueProviderMappingDtoSchema.describe('The provider league it reads.'),
  })).describe('Which provider league each of the sport league\'s syncs reads (#3288), in sync kind order: a sync with no row is not synced. The EVENTS row\'s provider league creates and keeps the league\'s events: a scheduled pass imports its events for the current Season and every later one, each born DRAFT and linked for scores. Empty when the league is not synced. Changed only by `selectSyncProviders`.'),
  autoReleaseDaysBeforeStart: AutoReleaseDaysSchema.nullable().describe('How many days before its next slot starts a synced DRAFT event of the sport league is released for contests on its own, once every ready check passes (releaseChecks on the event). An hourly sweep tries each such event in the window, and logs each try with every check and its value. Null: events are released only by a root admin. 7 for a new sport league.'),
  autoReleaseDaysRange: z.object({
    min: z.number().int().describe('The shortest window, in days.'),
    max: z.number().int().describe('The longest window, in days.'),
  }).describe('The automatic release windows autoReleaseDaysBeforeStart may take, inclusive (#2049): the settings form checks a value against it before it saves.'),
  platformTierProfileId: z.uuid().describe('The tier profile the sport league names (PlatformTierProfileDto): a new event of the league starts with its tiers, and its field is auto-tiered by it.'),
  pricingProfile: z.enum(PricingProfile).describe('The pricing profile the sport league names, by its code (listPricingProfiles says what each one is): a synced field of the league is priced by it until its event is released.'),
  platformScoringProfileId: z.uuid().nullable().describe('The scoring profile the sport league names (PlatformScoringProfileDto): each player\'s Game in its events is scored by it, and a contest of the league counts it. Null for a league whose events have no player stats.'),
  playerPlatformTierProfileId: z.uuid().nullable().describe('The tier profile the sport league\'s player sets are laid out by (PlatformTierProfileDto, #2030): the stars a Clutch Card picks from, ordered by rating first. Null for a league that offers no player-pick contest.'),
  platformRatingProfileId: z.uuid().nullable().describe('The rating profile the sport league names (PlatformRatingProfileDto): each roster player is rated by it from their team\'s latest completed Games, and player tiers and prices order by the rating. Null for a league whose players are never rated.'),
  platformLockProfileId: z.uuid().describe('The lock profile the sport league names (PlatformLockProfileDto, #3077): when its slots\' and Games\' entries and picks close, from their fed starts.'),
  noun: z.enum(SportLeagueNoun).nullable().describe('What screens call the sport league, when not what its sport calls one: LEAGUE for the NCAA Division I tennis championships, where the ATP and the WTA are tours. Null takes the sport\'s noun. Set with the league\'s reference data, never by a request.'),
  participantType: z.enum(ParticipantType).describe('Who competes in the sport league\'s events: teams or individuals. Set when the league is created, never changed.'),
  scoringFamily: z.enum(ScoringFamily).describe('How the sport league\'s events are scored. Set when the league is created, never changed.'),
  displayOrder: z.number().int().nullable().describe('Where the sport league sits among its sport\'s leagues wherever they are listed together, as on How to Play: the major professional leagues first, then the NCAA\'s. Lower comes first; null comes after every ordered league, by name. Set with the league\'s reference data, never by a request.'),
  participantCount: z.number().int().describe('The sport league\'s participants.'),
  sportEventCount: z.number().int().describe('Events on record for the sport league, across every series and year.'),
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
}).describe('A real-world league, tour or conference within a sport — the PGA Tour, the NBA. Never the product\'s League.');
export type SportLeagueDto = z.infer<typeof SportLeagueDtoSchema>;

/** The one list that takes a sport: a sport league is where the sport is chosen (#203 stage 2, decision 5). */
export const SportLeagueListQuerySchema = z.object({
  sport: z.enum(Sport).optional().describe('Only sport leagues of this sport.'),
}).describe('Filters for the sport-league list.');
export type SportLeagueListQuery = z.infer<typeof SportLeagueListQuerySchema>;

export const SportLeagueListResponseSchema = z.object({
  sportLeagues: z.array(SportLeagueDtoSchema).describe('Matching sport leagues in the platform\'s sport league order: by their sport\'s display order, then each league\'s place among its sport\'s leagues (unplaced ones after), then by name. A client keeps this order.'),
}).describe('Sport leagues matching the filters.');
export type SportLeagueListResponse = z.infer<typeof SportLeagueListResponseSchema>;

/** A sport league as its settings dialog shows and edits it (#4022): its own row's fields, no counts. */
const SportLeagueSettingsDtoSchema = SportLeagueDtoSchema.pick({
  id: true,
  name: true,
  isActive: true,
  autoReleaseDaysBeforeStart: true,
  autoReleaseDaysRange: true,
  platformTierProfileId: true,
  pricingProfile: true,
  platformScoringProfileId: true,
  platformRatingProfileId: true,
}).describe('A sport league\'s settings, as a root admin reads and edits them: whether it is on, its automatic release window and its tier, pricing, scoring and rating profiles; its lock and player tier profiles are on listSportLeagues.');
export type SportLeagueSettingsDto = z.infer<typeof SportLeagueSettingsDtoSchema>;

export const SportLeagueSettingsResponseSchema = z.object({
  sportLeague: SportLeagueSettingsDtoSchema,
}).describe('One sport league\'s settings.');
export type SportLeagueSettingsResponse = z.infer<typeof SportLeagueSettingsResponseSchema>;

const UpdateSportLeagueResponseSchema = z.object({
  sportLeague: SportLeagueSettingsDtoSchema,
  lockProfileChange: LockProfileChangeConsequenceDtoSchema.nullable().describe('What the save\'s new lock profile moves (#3080); null unless it named another lock profile.'),
}).describe('The sport league\'s settings as the save left them, and what it set off.');
export type UpdateSportLeagueResponse = z.infer<typeof UpdateSportLeagueResponseSchema>;

export const UpdateSportLeagueRequestSchema = z.object({
  name: z.string().min(1).optional(),
  isActive: z.boolean().optional(),
  autoReleaseDaysBeforeStart: AutoReleaseDaysSchema.nullable().optional().describe('Days before an event\'s next slot starts that its automatic release begins, within autoReleaseDaysRange; null turns automatic release off for the sport league.'),
  platformTierProfileId: z.uuid().optional().describe('Names another tier profile. 404 PLATFORM_TIER_PROFILE_NOT_FOUND for one that does not exist; 409 PLATFORM_TIER_PROFILE_TIER_TOO_SMALL for one that would leave a team playoff\'s tier with too few teams. An event already made keeps its tiers; its next auto-tiering uses the new profile.'),
  platformScoringProfileId: z.uuid().nullable().optional().describe('Names another scoring profile, or none with null. 404 PLATFORM_SCORING_PROFILE_NOT_FOUND for one that does not exist. 409 SPORT_LEAGUE_CLUTCH_CARD_RUNNING for none while a Clutch Card of the league is not yet finished and the league would no longer offer it. Games scored already keep their scores; the next box score write scores by the new profile.'),
  playerPlatformTierProfileId: z.uuid().nullable().optional().describe('Names another player tier profile, or none with null. 404 PLATFORM_TIER_PROFILE_NOT_FOUND for one that does not exist; 422 PLAYER_TIER_PROFILE_NOT_BY_RATING for one whose first source is not RATING. 409 SPORT_LEAGUE_CLUTCH_CARD_RUNNING for none while a Clutch Card of the league is not yet finished and the league would no longer offer it. A player set built already is kept; the next one is laid out by the new profile.'),
  platformRatingProfileId: z.uuid().nullable().optional().describe('Names another rating profile, or none with null. 404 PLATFORM_RATING_PROFILE_NOT_FOUND for one that does not exist. 409 SPORT_LEAGUE_CLUTCH_CARD_RUNNING for none while a Clutch Card of the league is not yet finished and the league would no longer offer it. Ratings stored already stay until the next rating run, which the next completed slot or a player field build starts.'),
  pricingProfile: z.enum(PricingProfile).optional().describe('Names another pricing profile, by its code. An event not yet released is priced again by the new profile on its next field sync; a released event keeps its prices and its salary cap. 422 PROFILE_FIRST_SOURCES_DIFFER when the league\'s tier profile starts with another source.'),
  platformLockProfileId: z.uuid().optional().describe('Names another lock profile (#3080). 404 PLATFORM_LOCK_PROFILE_NOT_FOUND for one that does not exist. A lock already passed stays; the locks of each event of the league with a lock still ahead, or none yet, are worked out again by the new profile by job, by the one lock rule: a lock a root admin set stays unless the new profile makes its start\'s lock earlier, and then the earlier one wins and members are told. The answer\'s lockProfileChange says how many events and hand-set locks that reaches.'),
}).describe('Changes to a sport league; omitted fields are left alone.');
export type UpdateSportLeagueRequest = z.infer<typeof UpdateSportLeagueRequestSchema>;

// --- Which provider each of a sport league's syncs reads (#3288) -------------------------------

const SYNC_KINDS_DESCRIPTION = 'The syncs the change is for. Omitted: every sync the provider league offers the sport league (its events, fields and scores; its roster where its mapping names a position code; its box scores where the league offers a contest picking players). With a null provider league, a change that names EVENTS turns every sync off.';

const SyncProvidersRequestSchema = z.object({
  syncKinds: z.array(z.enum(ProviderSyncKind)).min(1).optional().describe(SYNC_KINDS_DESCRIPTION),
  providerLeagueId: z.uuid().nullable().describe('The provider league (a ProviderLeagueDto id) the syncs read from now on, mapped to the sport league when it is not yet; null turns them off and keeps the mapping.'),
}).describe('A root admin chooses the provider some of a sport league\'s syncs read. 404 PROVIDER_LEAGUE_NOT_FOUND for one that does not exist; 422 PROVIDER_SPORT_MISMATCH for one of another sport; 409 PROVIDER_NOT_RUNNING when it or its provider is switched off or not running; 422 SYNC_KIND_NOT_OFFERED for a sync it does not offer the league; 409 SYNC_PROVIDER_EVENTS_REQUIRED for another sync of a league with no events provider; 409 SPORT_LEAGUE_NOT_SYNCED when an active league would lose its events provider; 409 PROVIDER_SWITCH_NOT_READY unless its preview is READY.');
export type SyncProvidersRequest = z.infer<typeof SyncProvidersRequestSchema>;

const SyncProviderChangeQuerySchema = z.object({
  providerLeagueId: z.uuid().optional().describe('The provider league the syncs would read; omitted: turning them off.'),
  syncKinds: z.array(z.enum(ProviderSyncKind)).min(1).optional().describe('The syncs the change is for, as the change itself names them (`SyncProvidersRequest.syncKinds`); repeat the parameter for several. Omitted: every sync the provider league offers the sport league, or, turning syncs off, every sync.'),
}).describe('A change of the provider some of a sport league\'s syncs read, as the preview is asked for it.');
export type SyncProviderChangeQuery = z.infer<typeof SyncProviderChangeQuerySchema>;

const SyncProviderChangeOverrideDtoSchema = z.object({
  adminOverrideId: z.uuid().describe('The standing override (AdminOverrideDto id).'),
  fact: z.enum(AdminOverrideFact).describe('The fact it holds; a sync the change moves writes it.'),
  where: AdminOverrideNamedWhereDtoSchema,
  outcome: z.enum(SyncSwitchOverrideOutcome).describe('What the first sync from the new provider does to it, by the override\'s kind: a fill gives way to its first full value, a correction is kept and a differing value held out.'),
  newProviderValue: z.enum(SyncSwitchNewProviderValue).describe('Whether the new provider\'s value agrees with it, as the league\'s newest finished re-map onto the new provider league compared them: a kickoff on a Game the re-map matched there is AGREES or DIFFERS; a side\'s period scores, which no re-map reads, and anything before a re-map finished are NOT_READ.'),
}).describe('A standing admin override a provider change reaches: the first sync from the new provider meets it as any sync does.');
export type SyncProviderChangeOverrideDto = z.infer<typeof SyncProviderChangeOverrideDtoSchema>;

const SyncProviderChangeRankedContestDtoSchema = z.object({
  contestId: z.uuid().describe('The contest (ContestSummaryDto id).'),
  name: z.string().describe('Its name.'),
  rankedTopN: z.number().int().min(1).describe('How many ranked teams its games count.'),
}).describe('A ranked pick\'em contest not yet final that a provider change would leave waiting for a poll that never comes.');

/** A Clutch Card not yet final that a change would leave with no player stats, ratings or tiers (#3536). */
const StrandedClutchCardDtoSchema = registerSchema('StrandedClutchCardDto', z.object({
  contestId: z.uuid().describe('The contest (ContestSummaryDto id).'),
  name: z.string().describe('Its name.'),
  sportLeagueId: z.uuid().describe('The sport league it is played in.'),
  sportLeagueName: z.string().describe('That sport league\'s name.'),
}).describe('A Clutch Card not yet final that a change would leave unable to score, rate or tier its players.'));

/**
 * The Clutch Cards a change would strand (#3557), bounded: the preview of a sync change answers it,
 * and so does each refusal of a change that would strand one, worked out by the same function.
 */
export const StrandedClutchCardsShape = {
  strandedClutchCards: z.array(StrandedClutchCardDtoSchema).max(STRANDED_CLUTCH_CARDS_NAMED).describe(`The Clutch Cards not yet final that would lose the player stats, ratings or tiers they need, the first ${String(STRANDED_CLUTCH_CARDS_NAMED)} by name.`),
  strandedClutchCardTotal: z.number().int().nonnegative().describe('How many such Clutch Cards there are in all, those listed included.'),
};

const SyncProviderChangeDtoSchema = z.object({
  state: z.enum(SyncProviderChangeState).describe('READY: the change can be taken; CHECKING: the re-map onto the new provider league is queued or running; BLOCKED: `blockers` hold it back.'),
  syncKinds: z.array(z.enum(ProviderSyncKind)).describe('The syncs the change writes, in sync kind order.'),
  switching: z.array(z.enum(ProviderSyncKind)).describe('Of those, the syncs that move from one provider league to another: what a re-map is needed for. Empty when the change turns syncs on or off.'),
  covered: z.array(z.enum(ProviderSyncKind)).describe('The league\'s syncs that read a provider after the change.'),
  uncovered: z.array(z.enum(ProviderSyncKind)).describe('The league\'s syncs that read none after the change.'),
  blockers: z.array(z.enum(SyncProviderChangeBlocker)).describe('What holds the change back, each with its fix as its display string; empty unless BLOCKED.'),
  openErrorFindings: z.number().int().nonnegative().describe('The league\'s open ERROR findings, which hold a switch back (OPEN_ERROR_FINDINGS).'),
  strandedRankedContests: z.array(SyncProviderChangeRankedContestDtoSchema).describe('The ranked pick\'em contests not yet final that the new provider league\'s poll cannot cover (blocker RANKED_POLL_TOO_SHORT), by name.'),
  ...StrandedClutchCardsShape,
  remapOffered: z.boolean().describe('Whether Run re-mapping onto the provider league is what the change waits for and can be queued now (`queueProviderRemap` with `switching` as its syncKinds): its re-map has not finished and the switching syncs read one provider league now.'),
  overrides: z.array(SyncProviderChangeOverrideDtoSchema).describe('The standing admin overrides of facts a switching sync writes; empty when nothing switches.'),
}).describe('What a change of the provider some of a sport league\'s syncs read will do, worked out by the same function the change itself is refused by.');
export type SyncProviderChangeDto = z.infer<typeof SyncProviderChangeDtoSchema>;

export const SyncProvidersResponseSchema = z.object({
  covered: z.array(z.enum(ProviderSyncKind)).describe('The league\'s syncs that read a provider now.'),
  uncovered: z.array(z.enum(ProviderSyncKind)).describe('The league\'s syncs that read none now.'),
}).describe('Which of the sport league\'s syncs read a provider after the change.');
export type SyncProvidersResponse = z.infer<typeof SyncProvidersResponseSchema>;

// --- A sport league's roster: its participants and their ranks (#1853) ----------

/** The most participants one re-rank request carries: a bound on the request. */
const RERANKED_PARTICIPANTS_MAX = 500;

export const SportLeagueParticipantRankingsRequestSchema = z.object({
  rankings: z.array(z.object({
    participantId: z.uuid(),
    ranking: z.number().int().nullable().describe('null unranks.'),
  })).min(1).max(RERANKED_PARTICIPANTS_MAX).describe('Participants of the sport league to re-rank, all or none.'),
}).describe('Re-ranks participants of the sport league.');
export type SportLeagueParticipantRankingsRequest = z.infer<typeof SportLeagueParticipantRankingsRequestSchema>;

// --- Sport league overview: the root admin's Sports page (#1847) -----------------

const SportLeagueIssueTargetDtoSchema = z.object({
  type: z.enum(SportLeagueIssueTargetType).describe('What the item opens: SYNC_RUN a provider sync run on the run log, SPORT_EVENT an event\'s page.'),
  id: z.uuid().describe('The sync run\'s or event\'s id.'),
}).describe('What an issue item links to.');

const issueItemFields = {
  occurredAt: DateTimeSchema.describe('When the run was written, or the event was last checked.'),
  target: SportLeagueIssueTargetDtoSchema,
};

export const SportLeagueFindingsIssueDtoSchema = z.object({
  type: z.literal(SportLeagueIssueType.FINDINGS),
  count: z.number().int().min(1).describe('How many OPEN sync findings the league has.'),
  items: z.array(z.object({
    severity: z.enum(ProviderSyncFindingSeverity).describe('ERROR, WARNING or INFO.'),
    count: z.number().int().min(1).describe('How many OPEN findings of that severity.'),
  }).describe('The league\'s OPEN findings of one severity; the Findings list (listFindings) has each.')).describe('Most serious first; only severities it has.'),
}).describe('The league\'s OPEN sync findings, counted by severity (#1999).');

const SportLeagueSyncIssueDtoSchema = z.object({
  type: z.literal(SportLeagueIssueType.SYNC),
  count: z.number().int().min(1).describe('How many of its syncs\' latest runs failed.'),
  items: z.array(z.object({
    ...issueItemFields,
    label: z.string().describe('The run\'s error as the provider or the sync raised it, as data, never a sentence; its sync kind when it has none.'),
    syncKind: z.enum(ProviderSyncKind).describe('Which sync failed: the event list (EVENTS), the field (FIELD) or live scores and results (SCORES).'),
  }).describe('A sync whose latest run failed; its target is that run.')).describe('Event list, then field, then scores.'),
}).describe('Syncs whose latest run failed.');

export const SportLeagueReleaseIssueDtoSchema = z.object({
  type: z.literal(SportLeagueIssueType.RELEASE),
  count: z.number().int().min(1).describe('How many draft events the latest automatic release check held.'),
  items: z.array(z.object({
    ...issueItemFields,
    ...EVENT_NAME_FIELDS,
    failedChecks: z.array(z.enum(ReleaseCheckKey)).min(1).describe('The ready checks that held it, in check order.'),
  }).describe('A draft event its latest automatic release check held; its target is the event.')).describe('By event name, a week event by its league and week number (compareEventNames).'),
}).describe('Draft events held by a failed ready check.');

export const SportLeagueIssueDtoSchema = z.discriminatedUnion('type', [
  SportLeagueFindingsIssueDtoSchema,
  SportLeagueSyncIssueDtoSchema,
  SportLeagueReleaseIssueDtoSchema,
]).describe('One kind of thing on a sport league that needs a root admin, with a count and every item, each linking to its fix.');
export type SportLeagueIssueDto = z.infer<typeof SportLeagueIssueDtoSchema>;

const SportLeagueKindProviderDtoSchema = z.object({
  kind: z.enum(ProviderSyncKind),
  providerCode: z.enum(ProviderCode),
  providerName: z.string().describe('The provider\'s name, so no reader looks it up by code.'),
}).describe('One of a sport league\'s syncs and the provider it reads (#3478).');

export const SportLeagueOverviewDtoSchema = z.object({
  id: z.uuid(),
  sport: z.enum(Sport),
  sportUrlSegment: z.string().describe('Its sport\'s URL segment (SportDto.urlSegment): what a link to the league\'s Manage page names the sport by.'),
  sportDisplayOrder: z.number().int().describe('Its sport\'s place wherever sports are listed together, lower first (the sport row\'s displayOrder): sort the sport column by it.'),
  name: z.string(),
  providerCode: z.enum(ProviderCode).nullable().describe('The provider that syncs its events. Null when none does.'),
  providerName: z.string().nullable().describe('That provider\'s name, so no reader looks it up by id (#1999). Null when none syncs it.'),
  syncProviders: z.array(SportLeagueKindProviderDtoSchema).describe('Each sync the league has a provider for, in the order its Syncs card lists them, with that provider (#3478): the same provider its Syncs rows name. Empty when no provider syncs it ("Off: no provider").'),
  hasOneSyncProvider: z.boolean().describe('True when every sync in `syncProviders` reads the same provider, so the Sports grid shows its one name; false when they differ or there are none. Decided here so no client compares them.'),
  isActive: z.boolean().describe('On: offered to customers and synced. Off: hidden and not synced.'),
  syncHealth: z.enum(SportLeagueSyncHealth).describe('From the latest run of each of its syncs (event list, field, live scores and results): OFF while it is off or no provider syncs it; ERROR when any of those runs failed (the SYNC issue names which); NOT_RUN_YET when no sync has run; OK otherwise. A run still under way counts as not failed.'),
  issues: z.array(SportLeagueIssueDtoSchema).describe('Only the types with something to do, always in the order FINDINGS, SYNC, RELEASE. A Game whose result is overdue is a GAME_OVERDUE finding, counted under FINDINGS. Empty when nothing needs attention.'),
  issueCount: z.number().int().min(0).describe('Its open sync findings that need an action (ERROR and WARNING; an INFO finding needs none), a failed sync and a failing setup check among them: the Sports page\'s Issues number. The same read answers countProviderSyncFindings (its sportLeagues entry for this league, its total the Findings menu\'s count), so they always agree. 0 when none.'),
  season: z.object({
    start: DateTimeSchema.describe('The start of its first event.'),
    end: DateTimeSchema.describe('The end of its last event, or its start when it has no end.'),
  }).nullable().describe('The first to last event of its event year under way now; between seasons, of the next one to start; with no next one known, of the latest one. Cancelled events are left out. Null while it has no events.'),
  nextEventStartsAt: DateTimeSchema.nullable().describe('The start of its next Season slot still to come: scheduled, not cancelled, its posted start still ahead. Null when none.'),
  nextEventStartsAtPrecision: z.enum(StartPrecision).nullable().describe('How precisely nextEventStartsAt is stated: DATE when the feed gave its day only (sent as that day\'s 00:00 UTC, so show the date with no time), DATE_TIME when it gave a time of day. Null exactly when nextEventStartsAt is.'),
  eventCount: z.number().int().min(0).describe('Its events, past and upcoming, cancelled ones included.'),
}).describe('One sport league on the root admin\'s Sports page: what it is, how its syncs are doing, what needs attention, and when it plays. No contest counts.');
export type SportLeagueOverviewDto = z.infer<typeof SportLeagueOverviewDtoSchema>;

export const SportLeagueOverviewListResponseSchema = z.object({
  sportLeagues: z.array(SportLeagueOverviewDtoSchema).describe('Every sport league, on or off, never paged: by sport, most popular first, then by name.'),
  sportCount: z.number().int().min(0).describe('How many different sports these sport leagues play.'),
  activeSportLeagueCount: z.number().int().min(0).describe('How many of these sport leagues are on (isActive).'),
}).describe('The root admin\'s Sports page.');
export type SportLeagueOverviewListResponse = z.infer<typeof SportLeagueOverviewListResponseSchema>;

// --- League page: one sport league's syncs, events and participants (#1865) ------

const SportLeagueSyncDtoSchema = z.object({
  kind: z.enum(ProviderSyncKind).describe('The event list (EVENTS, which creates its events), the fields (FIELD) or live scores and results (SCORES).'),
  health: z.enum(SportLeagueSyncHealth).describe('By the Sports page\'s rule, from this sync\'s latest run alone: OFF while the league is off or no provider syncs it, ERROR when that run failed, NOT_RUN_YET before any run, OK otherwise.'),
  mode: z.enum(SportLeagueSyncMode).describe('ON_LOAD: only a load of a document runs it (its provider\'s syncs start on load). SCHEDULE: the ingestion schedule runs it. WEBHOOK: the provider\'s webhook drives it, with a poll only while an event is in play (live scores of a provider whose webhook is set).'),
  offReason: z.enum(SportLeagueSyncOffReason).nullable().describe('Why it is off, whenever health is OFF: LEAGUE_OFF while the sport league is off, NO_PROVIDER while it is on but no provider league syncs it. Null whenever health is not OFF. The web words it.'),
  providerName: z.string().nullable().describe('The name of the provider it reads; null when no provider syncs the league (or the event).'),
  action: z.enum(SportLeagueSyncAction).nullable().describe('The one thing a root admin may do from this row, decided here: LOAD_DOCUMENT where its provider\'s syncs start on a load (`loadProviderDocument`), SYNC_NOW where its provider is called and the row can be started by hand (the league\'s event list, and each of an event\'s rows). Null while it is off, and for a league row nothing starts by hand. The web shows the button it is sent and decides nothing.'),
  expectedGapMinutes: z.number().int().min(1).nullable().describe('How long its provider league may go between loads of this kind while one of the league\'s events is in play, in minutes (`loadExpectations` on the provider league); null where none is set. Past it, a PROVIDER_LOAD_OVERDUE finding opens.'),
  documentDownload: z.enum(ProviderDocumentDownload).nullable().describe('The one document this row offers to download, decided here (#3283). Where its action is LOAD_DOCUMENT and the row names all the document\'s scope needs (a league\'s row for a kind whose documents cover a Season, and an event\'s rows): LAST_LOADED (`getNewestProviderDocument`) once a document is loaded for that scope, SAMPLE (`getSampleProviderDocument`) until then. Null on a league\'s row for a kind whose documents cover one event (no event is named there), for a Season or event with no id at the provider yet, and wherever the row offers no load. The web shows the download it is sent.'),
  lastRun: z.object({
    id: z.uuid().describe('The run, on the run log.'),
    status: z.enum(ProviderSyncRunStatus),
    createdAt: DateTimeSchema.describe('When it was queued.'),
    startedAt: DateTimeSchema.nullable().describe('When it started; null while it waits.'),
    outcomeCode: z.enum(ProviderSyncRunOutcomeCode).nullable().describe('Why it ended as it did, where its status alone does not say (NOTHING_MAPPED, NO_PLAYER_STATS, INTERRUPTED); null otherwise. The web words it (#2095).'),
    errorMessage: z.string().nullable().describe('Its error, when it failed; null otherwise.'),
    changedCount: z.number().int().min(0).nullable().describe('Rows it created or updated; null unless it completed and counted them.'),
  }).nullable().describe('Its latest run; null before any.'),
}).describe('One of a sport league\'s syncs, as the League page\'s Syncs card shows it.');
export type SportLeagueSyncDto = z.infer<typeof SportLeagueSyncDtoSchema>;

const SyncableProviderLeagueDtoSchema = z.object({
  providerLeagueId: z.uuid().describe('The provider league, as choosing a sync provider (`providerLeagueId`) takes it.'),
  providerLeagueName: z.string().describe('The provider\'s own name for the league.'),
  providerName: z.string().describe('Its provider\'s name.'),
  remapTarget: z.boolean().describe('Whether Run re-mapping (`queueProviderRemap`) may target it: the sport league syncs from another provider league and is already mapped to this one. False for the one it syncs from, for every one when it syncs from none, and for one it has no mapping to (a new provider\'s mapping comes with the migration that adds it); the re-map refuses those.'),
}).describe('A provider league the sport league may sync from.');
export type SyncableProviderLeagueDto = z.infer<typeof SyncableProviderLeagueDtoSchema>;

export const SyncableProviderLeagueListResponseSchema = z.object({
  providerLeagues: z.array(SyncableProviderLeagueDtoSchema).describe('By provider name, then league name; empty when none fits.'),
}).describe('The provider leagues a sport league may sync from: each plays its sport, and it and its provider are switched on and running.');
export type SyncableProviderLeagueListResponse = z.infer<typeof SyncableProviderLeagueListResponseSchema>;

const SportLeagueSyncProviderDtoSchema = z.object({
  providerId: z.uuid().describe('The Provider row, as the provider settings routes take it.'),
  providerLeagueId: z.uuid().describe('The provider league, as `updateProviderLeague` takes it (its `loadExpectations` are the rows\' expected gaps).'),
  name: z.string().describe('The provider\'s name.'),
  loadExpectations: z.array(ProviderLoadExpectationDtoSchema).describe('Every expected gap the provider league has, the whole set `updateProviderLeague` replaces: a save of one kind\'s gap sends these with that kind changed.'),
  offersIdentityMappings: z.boolean().describe('Whether `writeSportLeagueProviderIdentityMappings` may be run for the league: a provider some sync of it reads (this one or another, #3288) names slots, positions, conferences, divisions, seed groups and events by our own keys. Run again at any time, it adds only what is missing.'),
}).describe('The provider league that syncs a sport league.');

export const SportLeagueSyncListResponseSchema = z.object({
  provider: SportLeagueSyncProviderDtoSchema.nullable().describe('The provider league that syncs it; null when none does.'),
  syncs: z.array(SportLeagueSyncDtoSchema).describe('One per sync kind, always all three: EVENTS, FIELD, SCORES.'),
}).describe('A sport league\'s syncs.');
export type SportLeagueSyncListResponse = z.infer<typeof SportLeagueSyncListResponseSchema>;

const SportLeagueSetupCheckDtoSchema = z.object({
  key: z.enum(SportLeagueSetupCheckKey).describe('The check. The web words it.'),
  state: z.enum(SportLeagueSetupCheckState).describe('Where it stands. Before the league is switched on, each check is judged by its one function (NOT_CHECKED for one only a sync can judge, and for the Season check while no events provider names a Season); once it is on, FAILING while a finding of the check\'s home that needs action (OPEN, ERROR or WARNING, as listFindings marks needsAction) is open, PASSED otherwise, so the checks agree with the Issues count.'),
  action: z.enum(SportLeagueSetupAction).nullable().describe('The one thing a root admin does about it, decided here: SWITCH_ON (`updateSportLeague`), CHOOSE_SYNC_PROVIDER (`selectSyncProviders`), ADD_SEASON (`createSportLeagueSeason`), SET_SLOT_DATES (the slot named by actionTargetId), OPEN_FINDING (the finding named by actionTargetId, with its own actions). SWITCHED_ON offers SWITCH_ON only when the switch-on would go, and CHOOSE_SYNC_PROVIDER until then. Once switched on, the action is the one the kind of the check\'s finding (findingId) names: ADD_SEASON for a missing Season or next Season, SET_SLOT_DATES for a slot needing dates, OPEN_FINDING for every other kind. Null while it passes or is not checked. The web shows the action it is sent and decides nothing.'),
  actionTargetId: z.uuid().nullable().describe('What the action is about: the sport league for SWITCH_ON, CHOOSE_SYNC_PROVIDER and ADD_SEASON, a Season slot for SET_SLOT_DATES, a finding for OPEN_FINDING. Null with no action.'),
  findingId: z.uuid().nullable().describe('The finding the check is, the earliest seen of its open findings needing action across its kinds (`getProviderSyncFinding`); null before switch-on and while none is open.'),
  failingCount: z.number().int().min(0).describe('How many things it fails on: once switched on, its open findings needing action, each also counted in the league\'s Issues number; before switch-on, the slots needing dates for SLOTS_DATED and 1 for any other failing check. 0 while it passes or is not checked.'),
}).describe('One of a sport league\'s setup checks.');

const SportLeagueSetupCheckListResponseSchema = z.object({
  checks: z.array(SportLeagueSetupCheckDtoSchema).describe('Every setup check, always all six, in check order.'),
}).describe('A sport league\'s setup checks (#3303).');
export type SportLeagueSetupCheckListResponse = z.infer<typeof SportLeagueSetupCheckListResponseSchema>;

export const SportLeagueEventOverviewDtoSchema = z.object({
  id: z.uuid(),
  ...EVENT_NAME_FIELDS,
  sportLeagueSeasonId: z.uuid().describe('The Season it is played in (SportLeagueSeasonDto).'),
  startDate: DateTimeSchema,
  endDate: DateTimeSchema.nullable(),
  status: z.enum(SportEventStatus),
  releaseMode: z.enum(SportEventReleaseMode).describe('AUTO when its league releases synced drafts on its own and the event is synced; MANUAL otherwise.'),
  releaseAt: DateTimeSchema.nullable().describe('With releaseAtKind: when it was released (ACTUAL), or for an AUTO draft when its league\'s window opens, its start less the window (PLANNED). Null for a MANUAL draft and for an event released before release times were kept.'),
  releaseAtKind: z.enum(SportEventReleaseAtKind).nullable().describe('What releaseAt is; null with it.'),
  lastReleaseCheck: z.object({
    checkedAt: DateTimeSchema.describe('When the automatic release last judged it.'),
    outcome: z.enum(AutoReleaseCheckOutcome),
    failedChecks: z.array(z.enum(ReleaseCheckKey)).describe('The ready checks that held it, in check order; empty when released.'),
  }).nullable().describe('Its latest automatic release check; null before the first, and after a release by hand.'),
  fieldSize: z.number().int().min(1).nullable().describe('How many participants its field holds; null until a field loads.'),
  issues: z.array(SportLeagueIssueDtoSchema).describe('The event\'s own issues, as the Sports page counts them, in the order SYNC (its latest field or scores run failed), RELEASE (its latest automatic check held it). Empty when none.'),
  lastSyncedAt: DateTimeSchema.nullable().describe('When a sync last ran on it; null before any.'),
}).describe('One event on the League page\'s Events grid.');
export type SportLeagueEventOverviewDto = z.infer<typeof SportLeagueEventOverviewDtoSchema>;

export const SportLeagueEventOverviewListResponseSchema = z.object({
  events: z.array(SportLeagueEventOverviewDtoSchema).describe('Every event of the sport league, every year, never paged: by start, earliest first.'),
}).describe('A sport league\'s events.');
export type SportLeagueEventOverviewListResponse = z.infer<typeof SportLeagueEventOverviewListResponseSchema>;

const SportLeagueRosterRowDtoSchema = z.object({
  teamId: z.uuid().describe('The player\'s team as its participant id (SportLeagueParticipantDto.id), not the Season team row\'s id: a TEAM participant of the league, as their Season\'s team list names it.'),
  teamName: z.string().describe('The team\'s name.'),
  positionCode: z.string().describe('The player\'s position\'s code in the league (QB). Screens read its words by this code.'),
  lastSeenAt: DateTimeSchema.describe('When the roster sync last saw the player on the roster.'),
  rating: z.number().nullable().describe('The player\'s rating (#2028), in their league\'s composite points per Game: what player tiers and prices order by. Null until the rating job has rated them.'),
  ratingAsOf: z.object({
    seasonSlotId: z.uuid(),
    name: z.string().nullable().describe('The league\'s proper name for the slot, or a test slot\'s label; null: screens use the word for its kind.'),
    slotKind: z.enum(SlotKind).describe('What kind of slot it is, for the word a screen shows when it has no name.'),
    weekNumber: z.number().int().nullable().describe('For a WEEK slot, its week; null otherwise.'),
  }).nullable().describe('The latest completed Season slot the rating counts; null before any slot completed, or until rated.'),
}).describe('A player\'s roster row in a Season: their team, position and rating.');
export type SportLeagueRosterRowDto = z.infer<typeof SportLeagueRosterRowDtoSchema>;

export const SportLeagueParticipantOverviewDtoSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  participantType: z.enum(ParticipantType),
  shortName: z.string().nullable(),
  nationality: z.string().nullable(),
  abbreviation: z.string().nullable().describe('A team\'s abbreviation as its feed sends it (KC); null for a player and for a team its feed gives none.'),
  ranking: z.number().int().nullable().describe('Its rank in the sport league, 1 best; null when unranked.'),
  feedId: z.string().nullable().describe('Its provider\'s id for it in the sport league; null when it has no provider mapping.'),
  lastInFeedAt: DateTimeSchema.nullable().describe('When a sync last saw it in its provider\'s feed; null when none has.'),
  addedBy: z.enum(ParticipantAddedBy).describe('FEED when it has a provider mapping, so a sync found it; ADMIN otherwise.'),
  correctionTakesNote: z.boolean().describe('Whether a root admin\'s correction of its name, nationality or status keeps a note. False for one no feed writes, where a note is refused (ADMIN_OVERRIDE_NOTE_UNUSED).'),
  createdAt: DateTimeSchema,
  roster: SportLeagueRosterRowDtoSchema.nullable().describe('A player\'s team and position in the league\'s current Season, from their roster row; null for a team and for a player on no roster.'),
}).describe('One participant on the League page\'s Participants grid.');
export type SportLeagueParticipantOverviewDto = z.infer<typeof SportLeagueParticipantOverviewDtoSchema>;

export const SportLeagueParticipantOverviewListResponseSchema = z.object({
  participants: z.array(SportLeagueParticipantOverviewDtoSchema).describe('Every participant of the sport league, never paged: by name.'),
}).describe('A sport league\'s participants.');
export type SportLeagueParticipantOverviewListResponse = z.infer<typeof SportLeagueParticipantOverviewListResponseSchema>;

const SportLeaguePositionProviderCodeDtoSchema = z.object({
  providerCode: z.string().describe('The provider\'s own code for the position, exactly as its feed sends it.'),
  provider: z.enum(ProviderCode).describe('The provider whose code it is.'),
  providerLeagueCode: z.string().describe('The provider\'s own code for the league the code is from.'),
  providerLeagueName: z.string().describe('The provider\'s own name for that league.'),
}).describe('One provider\'s code for a sport league position.');
export type SportLeaguePositionProviderCodeDto = z.infer<typeof SportLeaguePositionProviderCodeDtoSchema>;

export const SportLeaguePositionDtoSchema = z.object({
  id: z.uuid(),
  code: z.string().describe('The position\'s key within its league (QB). Screens read its words by this code.'),
  displayOrder: z.number().int().describe('Where it sits when the league\'s positions are listed. Display only.'),
  isFieldEligible: z.boolean().describe('Whether its players can be picked into an event\'s field. The roster sync keeps only these players.'),
  providerCodes: z.array(SportLeaguePositionProviderCodeDtoSchema).describe('Each provider\'s codes for the position, by provider league then code. A feed code with no row is not one of the league\'s positions.'),
}).describe('One of a sport league\'s playing positions. Set by migration; never edited through the API.');
export type SportLeaguePositionDto = z.infer<typeof SportLeaguePositionDtoSchema>;

export const SportLeaguePositionListResponseSchema = z.object({
  positions: z.array(SportLeaguePositionDtoSchema).describe('Every position of the sport league, by display order, never paged. Empty for a league with none.'),
}).describe('A sport league\'s positions.');
export type SportLeaguePositionListResponse = z.infer<typeof SportLeaguePositionListResponseSchema>;

const SportLeagueConferenceProviderCodeDtoSchema = z.object({
  providerCode: z.string().describe('The provider\'s own code for the conference or division, exactly as its feed sends it (a vendor\'s number as text where it numbers them).'),
  provider: z.enum(ProviderCode).describe('The provider whose code it is.'),
  providerLeagueCode: z.string().describe('The provider\'s own code for the league the code is from.'),
  providerLeagueName: z.string().describe('The provider\'s own name for that league.'),
}).describe('One provider\'s code for a sport league\'s conference or division.');
export type SportLeagueConferenceProviderCodeDto = z.infer<typeof SportLeagueConferenceProviderCodeDtoSchema>;

const SportLeagueConferenceDivisionDtoSchema = z.object({
  id: z.uuid(),
  code: z.string().describe('The division\'s key within its conference (EAST).'),
  name: z.string().describe('The division\'s proper name (AFC East). Data, never translated.'),
  description: z.string().describe('Plain English for agents and root admins: what the division is. Not shown to members.'),
  displayOrder: z.number().int().describe('Where it sits among its conference\'s divisions. Display only.'),
  providerCodes: z.array(SportLeagueConferenceProviderCodeDtoSchema).describe('Each provider\'s codes for the division, by provider league then code. A division code is read within its team\'s conference.'),
}).describe('One division of a conference. Set by migration; never edited through the API.');

const SportLeagueConferenceDtoSchema = z.object({
  id: z.uuid(),
  code: z.string().describe('The conference\'s key within its league (AFC).'),
  name: z.string().describe('The conference\'s proper name (American Football Conference). Data, never translated.'),
  description: z.string().describe('Plain English for agents and root admins: what the conference is. Not shown to members.'),
  displayOrder: z.number().int().describe('Where it sits among the league\'s conferences. Display only.'),
  providerCodes: z.array(SportLeagueConferenceProviderCodeDtoSchema).describe('Each provider\'s codes for the conference, by provider league then code. A feed code with no row is not one of the league\'s conferences, and raises CONFERENCE_UNMAPPED.'),
  divisions: z.array(SportLeagueConferenceDivisionDtoSchema).describe('By display order, never paged. Empty where the conference has none.'),
}).describe('One of a sport league\'s conferences, with its divisions. Set by migration; never edited through the API.');
export type SportLeagueConferenceDto = z.infer<typeof SportLeagueConferenceDtoSchema>;

export const SportLeagueConferenceListResponseSchema = z.object({
  conferences: z.array(SportLeagueConferenceDtoSchema).describe('Every conference of the sport league, by display order, never paged. Empty for a league with none (soccer, golf).'),
}).describe('A sport league\'s conferences and divisions.');
export type SportLeagueConferenceListResponse = z.infer<typeof SportLeagueConferenceListResponseSchema>;
const SlotProviderMappingDtoSchema = z.object({
  id: z.uuid(),
  providerId: z.uuid(),
  providerName: z.string(),
  providerLeagueCode: z.string().describe('The provider\'s own code for the league the mapping reads, such as nfl.'),
  providerLeagueName: z.string(),
  matchType: z.enum(SlotProviderMatchType).describe('How a provider\'s game is matched to the slot; the sync tries PROVIDER_CODE, then SEASON_PLACE, then NAME_PATTERN, then DATE_WINDOW, and REST_OF_PHASE last, for the games of its window no other slot places.'),
  providerValue: z.string().nullable().describe('The vendor id (PROVIDER_CODE) or the normalized tournament name (NAME_PATTERN) a game is matched on; null for SEASON_PLACE, which matches by `providerSeasonPlace`, for CALENDAR_WEEK, which matches by the global week rule, and for DATE_WINDOW and REST_OF_PHASE, which match by the Season slot\'s window.'),
  providerSeasonPlace: z.object({
    seasonType: z.enum(ProviderSeasonType).describe('The part of its season the provider puts the slot\'s games in.'),
    place: z.number().int().nullable().describe('The provider\'s own week or round within that season type; null where it places the games by season type alone (a play-in).'),
  }).nullable().describe('A SEASON_PLACE mapping\'s season type and place; null for every other match type.'),
}).describe('How one provider\'s games match a slot definition. Inclusion only: a provider value no mapping names is not synced.');
export type SlotProviderMappingDto = z.infer<typeof SlotProviderMappingDtoSchema>;

export const SportLeagueSlotDefinitionDtoSchema = z.object({
  id: z.uuid(),
  key: z.string().describe('A code unique in the sport league that nothing parses, such as WEEK_14, FINAL or MASTERS.'),
  slotKind: z.enum(SlotKind),
  weekNumber: z.number().int().min(1).nullable().describe('The week\'s number in its phase; set only on a WEEK slot.'),
  name: z.string().nullable().describe('The league\'s own proper name for the slot (Super Bowl, Sweet 16); null when screens show the word for its kind.'),
  awardsTrophy: z.boolean(),
  squaresEligible: z.boolean().describe('Whether a squares pool can be played on its games.'),
  isNeutralSite: z.boolean().describe('Whether its games are played at a neutral site, neither side at home (a Super Bowl, a bowl game). Each game of the slot takes it, and screens then say "vs" rather than "at".'),
  seriesFormat: z.enum(SeriesFormat),
  seriesGames: z.number().int().min(1).describe('Games in one meeting: 1 for SINGLE_GAME, the series length for BEST_OF, the legs for AGGREGATE.'),
  pairing: z.enum(SlotPairing),
  matchFormat: z.enum(MatchFormat).describe('How the slot\'s games are contested: HEAD_TO_HEAD, two sides meet; FIELD, a whole field is ranked.'),
  canEndTied: z.boolean().describe('Whether a game of the slot can finish level. A slot whose games cannot is decided by overtime or a shoot-out.'),
  periodUnit: z.enum(PeriodUnit).nullable().describe('What a game is played in; null, with periodCount, for a game kept by no period (a race, a tennis match).'),
  periodCount: z.number().int().min(1).nullable().describe('How many periods a game has, overtime aside; null exactly when periodUnit is.'),
  providerMappings: z.array(SlotProviderMappingDtoSchema).describe('By provider, then in the order the sync tries them.'),
}).describe('One slot definition: a week, a knockout round or a recurring tournament. Seasons, events and contest templates link on it.');
export type SportLeagueSlotDefinitionDto = z.infer<typeof SportLeagueSlotDefinitionDtoSchema>;

const SportLeagueCompetitionDefinitionDtoSchema = z.object({
  id: z.uuid(),
  code: z.string().describe('A readable key unique in the league, such as REGULAR or CFP. Screens show it until a display key exists; nothing parses it.'),
  orderIndex: z.number().int().min(1).describe('Its place among its phase\'s competitions, from 1.'),
  conferenceId: z.uuid().nullable().describe('The conference whose teams alone it places, one of the league\'s conferences (`GET /sport-leagues/{sportLeagueId}/conferences`); null for none. Only a POSTSEASON_CONFERENCE competition names one.'),
  eventGrouping: z.enum(EventGrouping).describe('Whether its Season slots make one sport event (ONE_EVENT: a playoff, a soccer tournament) or one each (EVENT_PER_SLOT: a regular season\'s weeks, a tour\'s tournaments). Decides how many events the season import makes from the feed\'s games, and so what one contest can cover.'),
  fieldSource: z.enum(CompetitionFieldSource).describe('Where its events\' field comes from. FEED: the feed\'s teams are the field. SEATS: the teams a root admin seats are, so the postseason waits for its seats before it is released (a conference tournament, the College Football Playoff).'),
  slots: z.array(SportLeagueSlotDefinitionDtoSchema).describe('In play order: weeks by number, then the knockout rounds to the final; tournaments by key until a Season dates them.'),
}).describe('One competition of a phase (#2153): what the phase\'s slots are played as. No contest crosses competitions but a whole-Season one (SEASON coverage).');

export const SportLeaguePhaseDefinitionDtoSchema = z.object({
  id: z.uuid(),
  phase: z.enum(LeaguePhase),
  isSynced: z.boolean().describe('Whether the league\'s sync reads the phase. An unsynced phase has no slots.'),
  competitions: z.array(SportLeagueCompetitionDefinitionDtoSchema).describe('By their order in the phase.'),
}).describe('One phase definition of a sport league.');
export type SportLeaguePhaseDefinitionDto = z.infer<typeof SportLeaguePhaseDefinitionDtoSchema>;

export const SportLeagueStructureResponseSchema = z.object({
  phases: z.array(SportLeaguePhaseDefinitionDtoSchema).describe('In the order a Season plays them: PRESEASON, REGULAR, POSTSEASON_CONFERENCE, POSTSEASON.'),
}).describe('A sport league\'s phase, competition and slot definitions, set by migration.');
export type SportLeagueStructureResponse = z.infer<typeof SportLeagueStructureResponseSchema>;

// --- A sport league's Seasons (#2003) --------------------------------------------

const SportLeagueSeasonProviderMappingDtoSchema = z.object({
  id: z.uuid(),
  providerId: z.uuid(),
  providerName: z.string(),
  providerLeagueId: z.uuid().describe('The provider league the id is for (ProviderLeagueDto), as addSportLeagueSeasonProviderId takes it.'),
  providerLeagueCode: z.string().describe('The provider\'s own code for the league, such as nfl.'),
  providerSeasonId: z.string().describe('The provider\'s own id for the Season, as the sync asks the feed for it.'),
}).describe('A provider\'s id for one Season.');
export type SportLeagueSeasonProviderMappingDto = z.infer<typeof SportLeagueSeasonProviderMappingDtoSchema>;

const SlotWindowDtoSchema = z.object({
  startsAt: DateTimeSchema,
  endsAt: DateTimeSchema.describe('Exclusive.'),
  status: z.enum(SlotWindowStatus).describe('TENTATIVE: a best guess, until the sync places a game in it and it becomes CONFIRMED.'),
}).describe('The dates a provider that names no place for its games has them placed by (DATE_WINDOW), kept apart from the dates its Games give.');

const SetSeasonSlotWindowRequestSchema = z.object({
  startsAt: DateTimeSchema.describe('The window\'s first moment, inclusive: from the league\'s published schedule for this Season.'),
  endsAt: DateTimeSchema.describe('The window\'s end, exclusive; after `startsAt` (422 SEASON_SLOT_WINDOW_INVALID otherwise).'),
  status: z.enum(SlotWindowStatus).describe('CONFIRMED for the published dates; TENTATIVE for a best guess, which the sync confirms once it places a game between two of the slot\'s seeds in it.'),
}).describe('A Season slot\'s date window (#2149): all three parts, written together.');
export type SetSeasonSlotWindowRequest = z.infer<typeof SetSeasonSlotWindowRequestSchema>;

export const SeasonSlotWindowResponseSchema = z.object({
  seasonSlotId: z.uuid().describe('The Season slot (SportLeagueSeasonSlotDto.id).'),
  window: SlotWindowDtoSchema.describe('Its window as now set.'),
}).describe('A Season slot\'s date window after a root admin set it.');
export type SeasonSlotWindowResponse = z.infer<typeof SeasonSlotWindowResponseSchema>;

const SeasonSlotStartConsequenceDtoSchema = z.object({
  contestCount: z.number().int().min(0).describe('The contests run on the slot\'s event, which lock at `locksAt`; 0 while no event plays the slot.'),
  locksAt: DateTimeSchema.nullable().describe('When the slot locks with this start, by the one lock rule; null while no event plays the slot.'),
  locksAtOnce: z.boolean().describe('Whether `locksAt` is now or already past: the slot\'s contests lock at once.'),
}).describe('What entering a Season slot\'s start does (#3498): the confirm states it before the entry is made.');
export type SeasonSlotStartConsequenceDto = z.infer<typeof SeasonSlotStartConsequenceDtoSchema>;

const EnterSeasonSlotStartRequestSchema = z.object({
  startsAt: DateTimeSchema.describe('The slot\'s start, a time of day: the league\'s published start, such as a tournament\'s first tee time.'),
  note: z.string().trim().min(1).max(NOTE_MAX_LENGTH).describe('Why the admin is entering the start, such as where the league published it.'),
}).describe('A root admin\'s start for a Season slot whose feed has sent none, or its day only, and which has no Game to carry a kickoff (#3498).');
export type EnterSeasonSlotStartRequest = z.infer<typeof EnterSeasonSlotStartRequestSchema>;

const SeasonSlotStartResponseSchema = z.object({
  seasonSlotId: z.uuid(),
  startsAt: DateTimeSchema.describe('The slot\'s start as now written.'),
  adminOverrideId: z.uuid().describe('The override that records who entered the start, when and why.'),
  consequence: SeasonSlotStartConsequenceDtoSchema,
}).describe('A Season slot\'s start after a root admin entered it (#3498).');
export type SeasonSlotStartResponse = z.infer<typeof SeasonSlotStartResponseSchema>;

const WeekPollFillConsequenceDtoSchema = z.object({
  pollRankCount: z.number().int().min(1).describe('How many teams the league\'s weekly poll ranks: the poll is entered with ranks 1 to this, and teams it ties share a rank.'),
  contestCount: z.number().int().min(0).describe('The contests run on the week\'s event, whose ranked games and tiebreaker the poll chooses; 0 while no event plays the week.'),
}).describe('What entering a week\'s poll does (#3898): the form and its confirm read it before the entry is made.');
export type WeekPollFillConsequenceDto = z.infer<typeof WeekPollFillConsequenceDtoSchema>;

const WeekPollRankDtoSchema = z.object({
  participantId: z.uuid().describe('The ranked team, by our participant id; one of the league\'s (422 WEEK_POLL_TEAM_NOT_IN_LEAGUE otherwise).'),
  rank: z.number().int().min(1).describe('Its rank, 1 best, no more than the poll ranks (422 WEEK_POLL_RANK_OUT_OF_RANGE); teams the poll ties share a rank.'),
}).describe('One ranked team of a week\'s poll.');

const EnterWeekPollRequestSchema = z.object({
  ranks: z.array(WeekPollRankDtoSchema).min(1).describe('The week\'s poll as the league published it: at least as many teams as it ranks (422 WEEK_POLL_INCOMPLETE), each once (422 WEEK_POLL_TEAM_TWICE).'),
  note: z.string().trim().min(1).max(NOTE_MAX_LENGTH).describe('Why the admin is entering the poll, such as where it was published.'),
}).describe('A root admin\'s poll for a week whose feed sent none (#3898).');
export type EnterWeekPollRequest = z.infer<typeof EnterWeekPollRequestSchema>;

const WeekPollResponseSchema = z.object({
  seasonSlotId: z.uuid(),
  ranks: z.array(WeekPollRankDtoSchema).describe('The poll as now stored, best rank first.'),
  adminOverrideId: z.uuid().describe('The override that records who entered the poll, when and why.'),
  consequence: WeekPollFillConsequenceDtoSchema,
}).describe('A week\'s poll after a root admin entered it (#3898).');
export type WeekPollResponse = z.infer<typeof WeekPollResponseSchema>;

export const SportLeagueSeasonSlotDtoSchema = z.object({
  id: z.uuid(),
  slotDefinitionId: z.uuid().describe('The slot definition it plays (SportLeagueSlotDefinitionDto).'),
  key: z.string().describe('Its definition\'s key.'),
  slotKind: z.enum(SlotKind),
  weekNumber: z.number().int().min(1).nullable(),
  name: z.string().nullable().describe('Its definition\'s proper name; null when screens show the word for its kind.'),
  startsAt: DateTimeSchema.nullable().describe('The earliest start of its Games; null until the sync has matched one.'),
  endsAt: DateTimeSchema.nullable().describe('The latest end of its Games; null until the sync has matched one.'),
  status: z.enum(SeasonSlotStatus),
  statusSetAt: DateTimeSchema.nullable().describe('When a root admin last set the status by hand (#2013); null while its Matches set it.'),
  allowedStatusMoves: z.array(z.enum(ADMIN_SLOT_STATUS_TARGETS)).describe('The statuses a root admin may set the slot to now (setEventSlotStatus); empty once COMPLETED or CANCELLED, on a slot no event plays (listSeasonSlotStatusMoves answers its own), and once its championship year is closing or settled. Root admin only.'),
  seriesFormat: z.enum(SeriesFormat).describe('Copied from the definition when the Season was added, so a later format change never rewrites a past Season.'),
  seriesGames: z.number().int().min(1),
  pairing: z.enum(SlotPairing),
  isTestData: z.boolean().describe('A test slot: QA only, never read or written by the sync.'),
  label: z.string().nullable().describe('A test slot\'s label, unique per Season and definition; null on a synced slot.'),
  window: SlotWindowDtoSchema.nullable().describe('Its date window, set as data (#2012); null when it has none.'),
}).describe('One slot of one Season.');
export type SportLeagueSeasonSlotDto = z.infer<typeof SportLeagueSeasonSlotDtoSchema>;

const TestSlotMomentSchema = z.object({
  at: DateTimeSchema,
  precision: z.enum(StartPrecision).describe('DATE for a day only (sent as that day\'s 00:00 UTC), DATE_TIME for a time of day; stored as sent (#3707).'),
}).describe('A moment of a test slot and how precisely it is stated.');

const CreateTestSlotRequestSchema = z.object({
  slotDefinitionId: z.uuid().describe('The slot definition it plays (SportLeagueSlotDefinitionDto), one of the league\'s: 404 SLOT_DEFINITION_NOT_FOUND otherwise.'),
  label: z.string().trim().min(1).max(64).describe('Tells it apart from the Season\'s other test slots of that definition: 409 TEST_SLOT_LABEL_TAKEN when one already has it.'),
  start: TestSlotMomentSchema.describe('When its test event starts. A root admin\'s form sends DATE_TIME; the test data sender sends what its document states.'),
  end: TestSlotMomentSchema.optional().describe('When its test event ends: 422 TEST_SLOT_ENDS_BEFORE_START when before the start. Omitted, the end is not known.'),
}).describe('A labelled test slot for the league\'s current Season (QA only): the sync never reads or writes it, and a test event is made on it. 409 SPORT_LEAGUE_HAS_NO_SEASON for a league with no current Season.');
export type CreateTestSlotRequest = z.infer<typeof CreateTestSlotRequestSchema>;

const CreateSportLeagueSeasonRequestSchema = z.object({
  name: z.string().trim().min(1).max(32).describe('What screens call it ("2028-29", "2028"), as the league names it: typed by the admin, never built from another Season\'s.'),
  championshipYear: z.number().int().min(1900).max(2999).describe('The year it is named for (its title year, the later year of a season over New Year): 422 SEASON_NOT_AFTER_LATEST unless after the latest Season\'s.'),
  startsAt: DateTimeSchema.describe('When it starts: 422 SEASON_NOT_AFTER_LATEST unless after the latest Season\'s start, 422 SEASON_OVERLAPS unless after the latest Season\'s end.'),
  endsAt: DateTimeSchema.describe('When it ends: 422 SEASON_DATES_INVALID unless after startsAt.'),
  providerSeasonId: z.string().trim().min(1).max(64).describe('The selected provider\'s id for the Season, as its feed names it: 409 PROVIDER_SEASON_ID_TAKEN when another Season has it.'),
}).describe('A root admin adds the league\'s next Season (#1995). Its phases, competitions, slots, bracket seats and play-in links are copied from the league\'s definitions.');
export type CreateSportLeagueSeasonRequest = z.infer<typeof CreateSportLeagueSeasonRequestSchema>;

const NextSportLeagueSeasonProposalResponseSchema = z.object({
  previousName: z.string().nullable().describe('The latest Season\'s name, for reference; null when it has none. The admin types the new name.'),
  previousProviderSeasonId: z.string().nullable().describe('The latest Season\'s id at the selected provider, for reference; null when it has none.'),
  championshipYear: z.number().int().nullable().describe('The latest Season\'s championship year moved on by the gap between the last two Seasons; null with fewer than two Seasons.'),
  startsAt: DateTimeSchema.nullable().describe('The latest Season\'s start moved on by the same number of years; null with fewer than two Seasons.'),
  endsAt: DateTimeSchema.nullable().describe('The latest Season\'s end moved on by the same number of years; null with fewer than two Seasons.'),
}).describe('What the next Season\'s form starts from (#1995): a prefill the admin checks against the league\'s published schedule and confirms, never a value written unconfirmed.');
export type NextSportLeagueSeasonProposalResponse = z.infer<typeof NextSportLeagueSeasonProposalResponseSchema>;

const ProviderIdentityMappingsResponseSchema = z.object({
  added: z.object({
    slots: z.number().int().describe('Slot definition mapping rows added.'),
    positions: z.number().int().describe('Position mapping rows added.'),
    conferences: z.number().int().describe('Conference mapping rows added.'),
    divisions: z.number().int().describe('Division mapping rows added.'),
    seedGroups: z.number().int().describe('Seed group mapping rows added.'),
    events: z.number().int().describe('Event ids added: each of the league\'s events, read by its own id at the provider (#3288).'),
    participants: z.number().int().describe('Participant ids added: each of the league\'s participants with no id at the provider yet, read there by its own id (#3288).'),
    games: z.number().int().describe('Game ids added: each of the league\'s Games, read by its own id at the provider (#3288).'),
    seasons: z.number().int().describe('Season ids added: each of the league\'s Seasons with no id at the provider yet, read there by its own id (#3288). A Season given an id there by a root admin keeps it.'),
  }).describe('How many provider mapping rows of each kind the call added, over every provider naming our keys that a sync of the league reads. A definition that already had its row adds none, so a second call answers zeros.'),
}).describe('What writing a league\'s identity mapping rows added.');
export type ProviderIdentityMappingsResponse = z.infer<typeof ProviderIdentityMappingsResponseSchema>;

const CreatedSportLeagueSeasonResponseSchema = z.object({
  sportLeagueSeasonId: z.uuid().describe('The new Season; listSportLeagueSeasons lists it with its phases, competitions and slots.'),
}).describe('The Season a root admin added (#1995).');
export type CreatedSportLeagueSeasonResponse = z.infer<typeof CreatedSportLeagueSeasonResponseSchema>;

const SetSeasonSlotStatusRequestSchema = z.object({
  toStatus: z.enum(SeasonSlotStatus).describe('One of the slot\'s allowedStatusMoves: IN_PROGRESS to start it, COMPLETED to complete it, CANCELLED to cancel it.'),
}).describe('A root admin sets a slot\'s status by hand (#2013).');
export type SetSeasonSlotStatusRequest = z.infer<typeof SetSeasonSlotStatusRequestSchema>;

const SportLeagueSeasonSlotResponseSchema = z.object({
  slot: SportLeagueSeasonSlotDtoSchema,
}).describe('One Season slot.');
export type SportLeagueSeasonSlotResponse = z.infer<typeof SportLeagueSeasonSlotResponseSchema>;

const SeasonSlotEventDtoSchema = registerSchema('SeasonSlotEvent', z.object({
  id: z.uuid(),
  ...EVENT_NAME_FIELDS,
  status: z.enum(SportEventStatus),
  autoReleaseOutcome: z.enum(AutoReleaseCheckOutcome).nullable().describe('Its latest automatic release check\'s outcome: HELD while the release job holds a draft (its event page says why), RELEASED once that job released it; null before the first check and after a root admin\'s release by hand.'),
  contestCount: z.number().int().min(0).describe('Contests run on it, across every league. (Admin-only: operational detail no member surface reads.)'),
  openFindingCount: z.number().int().min(0).describe('Its findings that need a root admin\'s action now, by the rule of the Findings count (countProviderSyncFindings). (Admin-only: operational detail no member surface reads.)'),
}).describe('The event covering a Season slot (#3409). An event across several slots is sent on each of them, alike, so a screen draws it once down those rows by its id.'));
export type SeasonSlotEventDto = z.infer<typeof SeasonSlotEventDtoSchema>;

const SportLeagueSeasonCompetitionSlotDtoSchema = SportLeagueSeasonSlotDtoSchema.extend({
  sportEventId: z.uuid().nullable().describe('The event covering it; null while it is free, as a test slot is before its test event is made on it.'),
  placedByWindow: z.boolean().describe('Whether the league\'s selected provider places its games by date window (DATE_WINDOW).'),
  placedByConfirmedGames: z.boolean().describe('Whether the league\'s selected provider places its games by confirmation (REST_OF_PHASE, #2349): a root admin confirms them through getSeasonSlotGames and setSeasonSlotGames (#2375).'),
  windowRefusal: z.enum(SlotWindowRefusal).nullable().describe('Why its date window cannot be set now, the code setSeasonSlotWindow refuses with (#4053): CHAMPIONSHIP_YEAR_CLOSED once its championship year is closing or settled; SEASON_SLOT_TAKES_NO_WINDOW when it is not placed by date window (placedByWindow); SEASON_SLOT_WINDOW_LOCKED once it has completed. Null when it can be set to a window that is right in itself: one that ends before it starts, or overlaps another of its competition, is refused whatever the slot. (Admin-only: operational detail no member surface reads.)'),
  needsDates: z.boolean().describe('Whether it still needs its dates (#1924): placed by date window, with no window or only a tentative one, in a Season the sync reads (the current one or a later one).'),
  bracketSeatCount: z.number().int().min(0).describe('How many bracket seats it has this Season (#2053); 0 for a slot whose bracket has none. A slot with seats has them set through setSeasonSlotBracketSeats.'),
  event: SeasonSlotEventDtoSchema.nullable().describe('The event covering it (#3409), the same event as sportEventId; null while it is free.'),
  openFindingCount: z.number().int().min(0).describe('Its findings that need a root admin\'s action now, by the rule of the Findings count (countProviderSyncFindings) (#3409); 0 when none. (Admin-only: operational detail no member surface reads.)'),
}).describe('One slot of one Season, as its Season lists it.');
export type SportLeagueSeasonCompetitionSlotDto = z.infer<typeof SportLeagueSeasonCompetitionSlotDtoSchema>;

const SportLeagueSeasonCompetitionDtoSchema = z.object({
  id: z.uuid(),
  sportLeagueCompetitionId: z.uuid().describe('The competition definition it plays (SportLeagueCompetitionDefinitionDto).'),
  code: z.string().describe('Its definition\'s code, such as REGULAR or CFP.'),
  orderIndex: z.number().int().min(1).describe('Its definition\'s place in its phase.'),
  status: z.enum(SeasonCompetitionStatus).describe('How far it has got this Season.'),
  championParticipantId: z.uuid().nullable().describe('Who won it; null until it is COMPLETED, and always for a competition with no FINAL slot.'),
  championName: z.string().nullable().describe('The champion\'s name, as its field row shows it; null with no champion.'),
  slots: z.array(SportLeagueSeasonCompetitionSlotDtoSchema).describe('In play order: weeks by number, then the knockout rounds to the final; tournaments by start, undated ones last. A test slot follows its definition\'s synced slot.'),
  slotsNeedingDates: z.number().int().min(0).describe('How many of its slots need dates (needsDates).'),
}).describe('One competition of one Season (#2153).');

export const SportLeagueSeasonPhaseDtoSchema = z.object({
  id: z.uuid(),
  phase: z.enum(LeaguePhase),
  isSynced: z.boolean().describe('Whether the league\'s sync reads the phase. An unsynced phase has no slots.'),
  status: z.enum(SeasonCompetitionStatus).describe('How far the phase has got this Season.'),
  isOver: z.boolean().describe('Whether nothing of the phase is left to play: each of its slots is completed or cancelled.'),
  competitions: z.array(SportLeagueSeasonCompetitionDtoSchema).describe('By their order in the phase.'),
}).describe('One phase of one Season.');
export type SportLeagueSeasonPhaseDto = z.infer<typeof SportLeagueSeasonPhaseDtoSchema>;

export const SportLeagueSeasonDtoSchema = z.object({
  id: z.uuid(),
  name: z.string().describe('What screens call the Season, such as 2025-26 or 2026.'),
  championshipYear: z.number().int().describe('The year the Season is named for: NFL 2025 includes the Super Bowl played in February 2026; a Season split over New Year (NBA 2025-26) is its end year; a calendar-year league\'s is its year. Set by migration.'),
  startsAt: DateTimeSchema.describe('Its span\'s first moment, in the league\'s time zone.'),
  endsAt: DateTimeSchema.describe('Its span\'s last moment.'),
  isCurrent: z.boolean().describe('Whether it is the sport league\'s current Season (SportLeagueDto.currentSeasonId).'),
  providerMappings: z.array(SportLeagueSeasonProviderMappingDtoSchema).describe('Each provider\'s id for it, by provider name.'),
  phases: z.array(SportLeagueSeasonPhaseDtoSchema).describe('In the order a Season plays them: PRESEASON, REGULAR, POSTSEASON_CONFERENCE, POSTSEASON.'),
  slotsNeedingDates: z.number().int().min(0).describe('How many of its slots need dates (needsDates), across its competitions.'),
  scheduleState: z.enum(SeasonScheduleState).nullable().describe('Whether its schedule is complete (#2644): COMPLETE when every slot it will play has its Season slot, INCOMPLETE while more is to be announced, null while neither its feed nor a root admin has said. An all-slots cup (a Season Cup, a Clutch Cup) crowns only once it is COMPLETE. getSportLeagueSeasonScheduleState reads it with who stated it.'),
}).describe('One Season of a sport league, added by migration.');
export type SportLeagueSeasonDto = z.infer<typeof SportLeagueSeasonDtoSchema>;

export const SportLeagueSeasonListResponseSchema = z.object({
  seasons: z.array(SportLeagueSeasonDtoSchema).describe('Every Season of the sport league, latest first, never paged.'),
  seasonsNeedingDates: z.array(z.object({
    sportLeagueSeasonId: z.uuid().describe('One of `seasons`.'),
    name: z.string().describe('Its name, as in `seasons`.'),
    slotsNeedingDates: z.number().int().min(1).describe('How many of its slots need dates, as in `seasons`.'),
  })).describe('The Seasons with at least one slot that needs dates, latest first: what the League page warns about. Empty when none has.'),
}).describe('A sport league\'s Seasons.');
export type SportLeagueSeasonListResponse = z.infer<typeof SportLeagueSeasonListResponseSchema>;

// --- Event page: one event's syncs, health, issues and release (#1889) ------------

export const SportEventFieldFeedRowDtoSchema = z.object({
  sportEventParticipantId: z.uuid().describe('The field row.'),
  feedId: z.string().nullable().describe('Its participant\'s provider id in the event\'s sport league; null when it has no provider mapping.'),
  lastInFeedAt: DateTimeSchema.nullable().describe('When a sync last saw its participant in the provider\'s feed; null when none has.'),
}).describe('One field row\'s place in its provider\'s feed: the Field grid\'s Last in feed column.');
export type SportEventFieldFeedRowDto = z.infer<typeof SportEventFieldFeedRowDtoSchema>;

export const SportEventOverviewDtoSchema = z.object({
  syncHealth: z.enum(SportLeagueSyncHealth).describe('By the Sports page\'s rule, from the event\'s own latest field and scores runs: OFF while its league is off or no provider syncs the event, ERROR when either run failed, NOT_RUN_YET before any, OK otherwise.'),
  syncs: z.array(SportLeagueSyncDtoSchema).describe('Its FIELD then SCORES sync, each from the event\'s own latest run of that kind; the event list sync is the league\'s. Every row OFF for an event no provider syncs.'),
  issues: z.array(SportLeagueIssueDtoSchema).describe('The event\'s own issues as its League page row has them, in the order SYNC, RELEASE. Empty when none.'),
  releaseMode: z.enum(SportEventReleaseMode).describe('AUTO when its league releases synced drafts on its own and the event is synced; MANUAL otherwise.'),
  releaseAt: DateTimeSchema.nullable().describe('With releaseAtKind: when it was released (ACTUAL), or for an AUTO draft when automatic release starts trying, its start less the league\'s window (PLANNED). Null otherwise.'),
  releaseAtKind: z.enum(SportEventReleaseAtKind).nullable().describe('What releaseAt is; null with it.'),
  tierOrderBasis: z.enum(FieldOrderBasis).nullable().describe('The value that orders its active field for automatic tiers and prices: the first of tierOrderSources every participant has, else the first anyone has. Null while it has no active field, or no participant has any of them, so nothing is tiered or priced automatically.'),
  tierOrderCoversField: z.boolean().describe('False when no value covers the whole active field, so tierOrderBasis is the first value anyone has and those without it go last.'),
  tierOrderSources: z.array(z.enum(FieldOrderBasis)).describe('The sources its sport league\'s tier profile orders a field by, in order (#2160); its pricing profile starts with the same one. Names what a field with no order lacks.'),
  fieldFeed: z.array(SportEventFieldFeedRowDtoSchema).describe('One per field row, active or withdrawn, never paged.'),
  eventPagePath: z.string().nullable().describe('The web address of the active event page offering the event\'s series, /play/<sport URL segment>/<sport league URL segment>/<page URL segment>, built by the API from the stored segments; the first by display order when several do. Null when none does.'),
}).describe('The root admin\'s Event page header and sync rows.');
export type SportEventOverviewDto = z.infer<typeof SportEventOverviewDtoSchema>;

const SportEventPlayerFieldRowDtoSchema = z.object({
  sportEventParticipantId: z.uuid().describe('The player row.'),
  participantId: z.uuid().describe('The player.'),
  name: z.string().describe('The player\'s name.'),
  status: z.enum(SportEventParticipantStatus).describe('ACTIVE while the player is on a field team\'s roster; WITHDRAWN once the roster no longer lists them on one.'),
  teamSportEventParticipantId: z.uuid().describe('The field row of the team the player is on.'),
  teamName: z.string().describe('That team\'s name.'),
  positionCode: z.string().nullable().describe('The player\'s position\'s code in the league (QB) in the event\'s Season, from their roster row; null when the roster no longer lists them. Screens read its words by this code.'),
  tierNumber: z.number().int().nullable().describe('The player\'s tier in the player set of the slot the read named (seasonSlotId, #2054), which a Clutch Card picks one player a tier from; null when no slot was named, the slot holds no player set, or the set placed the player in no tier.'),
}).describe('A player row of an event\'s field (#2025): the player, their team row and their position.');
export type SportEventPlayerFieldRowDto = z.infer<typeof SportEventPlayerFieldRowDtoSchema>;

const SportEventPlayerFieldQuerySchema = z.object({
  seasonSlotId: z.uuid().optional().describe('A Season slot the event plays (#2054): each player row then carries its tier in that slot\'s player set. Without it, no row carries a tier.'),
}).describe('Which slot\'s player tiers a player field read carries (#2054).');
export type SportEventPlayerFieldQuery = z.infer<typeof SportEventPlayerFieldQuerySchema>;

export const SportEventPlayerFieldListResponseSchema = z.object({
  players: z.array(SportEventPlayerFieldRowDtoSchema).describe('Every player row, active or withdrawn, by team name then player name, never paged. Empty for an event with no player rows.'),
}).describe('An event\'s player rows.');
export type SportEventPlayerFieldListResponse = z.infer<typeof SportEventPlayerFieldListResponseSchema>;

export const SportEventOverviewResponseSchema = z.object({
  overview: SportEventOverviewDtoSchema,
}).describe('One event\'s overview.');
export type SportEventOverviewResponse = z.infer<typeof SportEventOverviewResponseSchema>;

// --- Published contract (#192) -------------------------------------------------
registerSchema('SportLeagueSetupCheckListResponse', SportLeagueSetupCheckListResponseSchema);
registerSchema('SportListResponse', SportListResponseSchema);
registerSchema('SportLeagueProviderMappingDto', SportLeagueProviderMappingDtoSchema);
registerSchema('SportLeagueDto', SportLeagueDtoSchema);
registerSchema('SyncProvidersRequest', SyncProvidersRequestSchema);
registerSchema('SyncProviderChangeQuery', SyncProviderChangeQuerySchema);
registerSchema('SyncProviderChangeOverrideDto', SyncProviderChangeOverrideDtoSchema);
registerSchema('SyncProviderChangeRankedContestDto', SyncProviderChangeRankedContestDtoSchema);
registerSchema('SyncProviderChangeDto', SyncProviderChangeDtoSchema);
registerSchema('SyncProvidersResponse', SyncProvidersResponseSchema);
registerSchema('SportLeagueListQuery', SportLeagueListQuerySchema);
registerSchema('SportLeagueListResponse', SportLeagueListResponseSchema);
registerSchema('SportLeagueSettingsDto', SportLeagueSettingsDtoSchema);
registerSchema('SportLeagueSettingsResponse', SportLeagueSettingsResponseSchema);
registerSchema('UpdateSportLeagueResponse', UpdateSportLeagueResponseSchema);
registerSchema('UpdateSportLeagueRequest', UpdateSportLeagueRequestSchema);
registerSchema('SportLeagueOverviewDto', SportLeagueOverviewDtoSchema);
registerSchema('SportLeagueOverviewListResponse', SportLeagueOverviewListResponseSchema);
registerSchema('SportLeagueSyncDto', SportLeagueSyncDtoSchema);
registerSchema('SportLeagueSyncListResponse', SportLeagueSyncListResponseSchema);
registerSchema('SyncableProviderLeagueDto', SyncableProviderLeagueDtoSchema);
registerSchema('SyncableProviderLeagueListResponse', SyncableProviderLeagueListResponseSchema);
registerSchema('SportLeagueEventOverviewDto', SportLeagueEventOverviewDtoSchema);
registerSchema('SportLeagueEventOverviewListResponse', SportLeagueEventOverviewListResponseSchema);
registerSchema('SportEventFieldFeedRowDto', SportEventFieldFeedRowDtoSchema);
registerSchema('SportEventOverviewDto', SportEventOverviewDtoSchema);
registerSchema('SportEventOverviewResponse', SportEventOverviewResponseSchema);
registerSchema('SportEventPlayerFieldRowDto', SportEventPlayerFieldRowDtoSchema);
registerSchema('SportEventPlayerFieldListResponse', SportEventPlayerFieldListResponseSchema);
registerSchema('SportEventPlayerFieldQuery', SportEventPlayerFieldQuerySchema);
registerSchema('SportLeagueParticipantOverviewDto', SportLeagueParticipantOverviewDtoSchema);
registerSchema('SportLeagueParticipantOverviewListResponse', SportLeagueParticipantOverviewListResponseSchema);
registerSchema('SportLeaguePositionProviderCodeDto', SportLeaguePositionProviderCodeDtoSchema);
registerSchema('SportLeaguePositionDto', SportLeaguePositionDtoSchema);
registerSchema('SportLeaguePositionListResponse', SportLeaguePositionListResponseSchema);
registerSchema('SportLeagueConferenceProviderCodeDto', SportLeagueConferenceProviderCodeDtoSchema);
registerSchema('SportLeagueConferenceDivisionDto', SportLeagueConferenceDivisionDtoSchema);
registerSchema('SportLeagueConferenceDto', SportLeagueConferenceDtoSchema);
registerSchema('SportLeagueConferenceListResponse', SportLeagueConferenceListResponseSchema);
registerSchema('SlotProviderMappingDto', SlotProviderMappingDtoSchema);
registerSchema('SportLeagueSlotDefinitionDto', SportLeagueSlotDefinitionDtoSchema);
registerSchema('SportLeagueCompetitionDefinitionDto', SportLeagueCompetitionDefinitionDtoSchema);
registerSchema('SportLeaguePhaseDefinitionDto', SportLeaguePhaseDefinitionDtoSchema);
registerSchema('SportLeagueStructureResponse', SportLeagueStructureResponseSchema);
registerSchema('SportLeagueSeasonProviderMappingDto', SportLeagueSeasonProviderMappingDtoSchema);
registerSchema('SlotWindowDto', SlotWindowDtoSchema);
registerSchema('SetSeasonSlotWindowRequest', SetSeasonSlotWindowRequestSchema);
registerSchema('SeasonSlotWindowResponse', SeasonSlotWindowResponseSchema);
registerSchema('SeasonSlotStartConsequenceDto', SeasonSlotStartConsequenceDtoSchema);
registerSchema('EnterSeasonSlotStartRequest', EnterSeasonSlotStartRequestSchema);
registerSchema('SeasonSlotStartResponse', SeasonSlotStartResponseSchema);
registerSchema('WeekPollFillConsequenceDto', WeekPollFillConsequenceDtoSchema);
registerSchema('EnterWeekPollRequest', EnterWeekPollRequestSchema);
registerSchema('WeekPollResponse', WeekPollResponseSchema);
registerSchema('SportLeagueSeasonSlotDto', SportLeagueSeasonSlotDtoSchema);
registerSchema('SportLeagueSeasonCompetitionSlotDto', SportLeagueSeasonCompetitionSlotDtoSchema);
registerSchema('CreateTestSlotRequest', CreateTestSlotRequestSchema);
const AddSportLeagueSeasonProviderIdRequestSchema = z.object({
  providerLeagueId: z.uuid().describe('A provider league the sport league is mapped to (ProviderLeagueDto): 404 PROVIDER_LEAGUE_NOT_FOUND for one it is not mapped to.'),
  providerSeasonId: z.string().trim().min(1).max(64).describe('That provider\'s id for the Season, as its feed names it: 409 PROVIDER_SEASON_ID_TAKEN when another Season of the league has it there.'),
}).describe('A root admin enters a Season\'s id at one of the league\'s provider leagues that has none for it (#2596), so a later switch to that provider league can sync it.');
export type AddSportLeagueSeasonProviderIdRequest = z.infer<typeof AddSportLeagueSeasonProviderIdRequestSchema>;

const AddedSportLeagueSeasonProviderIdResponseSchema = z.object({
  sportLeagueSeasonProviderMappingId: z.uuid().describe('The new id\'s row; listSportLeagueSeasons lists it under the Season\'s providerMappings.'),
}).describe('The Season\'s id a root admin entered for a provider league (#2596).');
export type AddedSportLeagueSeasonProviderIdResponse = z.infer<typeof AddedSportLeagueSeasonProviderIdResponseSchema>;

const SeasonScheduleStateResponseSchema = z.object({
  scheduleState: z.enum(SeasonScheduleState).nullable().describe('COMPLETE when the Season\'s schedule is final; INCOMPLETE while its feed says more is to be announced; null while no source has said.'),
  adminOverrideId: z.uuid().nullable().describe('The standing override that holds it (getAdminOverride): a root admin\'s entry. Null where the value, if any, is the feed\'s. Removing the override clears it.'),
  completeConsequence: SeasonScheduleCompleteConsequenceDtoSchema.nullable().describe('What stating it complete (setSportLeagueSeasonScheduleState) would do; null where that is not offered: it is COMPLETE already, the feed states INCOMPLETE, or the Season\'s championship year is closing or settled.'),
}).describe('Whether a Season\'s schedule is complete, who stated it, and what stating it complete would do.');
export type SeasonScheduleStateResponse = z.infer<typeof SeasonScheduleStateResponseSchema>;

const SetSeasonScheduleStateRequestSchema = z.object({
  scheduleState: z.literal(SeasonScheduleState.COMPLETE).describe('COMPLETE: the only value a root admin enters. Undo is removeAdminOverride.'),
  note: z.string().trim().min(1).max(NOTE_MAX_LENGTH).describe('Why: where the league published its whole schedule. Kept with the override.'),
}).describe('A root admin states a Season\'s schedule complete (#2644).');
export type SetSeasonScheduleStateRequest = z.infer<typeof SetSeasonScheduleStateRequestSchema>;

const SetSeasonScheduleStateResponseSchema = z.object({
  scheduleState: z.literal(SeasonScheduleState.COMPLETE).describe('COMPLETE: the only value a root admin enters.'),
  adminOverrideId: z.uuid().describe('The override the entry opened (getAdminOverride).'),
  entry: SeasonScheduleEntryConsequenceDtoSchema.describe('What stating it complete did, as the Season member of every entry\'s one answer: the same counts getSportLeagueSeasonScheduleState offered before it.'),
}).describe('A Season stated complete by a root admin.');
export type SetSeasonScheduleStateResponse = z.infer<typeof SetSeasonScheduleStateResponseSchema>;

registerSchema('SeasonScheduleStateResponse', SeasonScheduleStateResponseSchema);
registerSchema('SetSeasonScheduleStateRequest', SetSeasonScheduleStateRequestSchema);
registerSchema('SetSeasonScheduleStateResponse', SetSeasonScheduleStateResponseSchema);
registerSchema('CreateSportLeagueSeasonRequest', CreateSportLeagueSeasonRequestSchema);
registerSchema('AddSportLeagueSeasonProviderIdRequest', AddSportLeagueSeasonProviderIdRequestSchema);
registerSchema('AddedSportLeagueSeasonProviderIdResponse', AddedSportLeagueSeasonProviderIdResponseSchema);
registerSchema('NextSportLeagueSeasonProposalResponse', NextSportLeagueSeasonProposalResponseSchema);
registerSchema('CreatedSportLeagueSeasonResponse', CreatedSportLeagueSeasonResponseSchema);
registerSchema('ProviderIdentityMappingsResponse', ProviderIdentityMappingsResponseSchema);
registerSchema('SportLeagueSeasonSlotResponse', SportLeagueSeasonSlotResponseSchema);
registerSchema('SetSeasonSlotStatusRequest', SetSeasonSlotStatusRequestSchema);
registerSchema('SportLeagueSeasonCompetitionDto', SportLeagueSeasonCompetitionDtoSchema);
registerSchema('SportLeagueSeasonPhaseDto', SportLeagueSeasonPhaseDtoSchema);
registerSchema('SportLeagueSeasonDto', SportLeagueSeasonDtoSchema);
registerSchema('SportLeagueSeasonListResponse', SportLeagueSeasonListResponseSchema);
registerSchema('SportLeagueParticipantRankingsRequest', SportLeagueParticipantRankingsRequestSchema);
