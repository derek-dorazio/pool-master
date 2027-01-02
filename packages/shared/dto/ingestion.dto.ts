/**
 * Ingestion DTOs (#205) — providers, sync submissions and their history, competitors a
 * provider could not match, and the provider catalog browse.
 * Every operation is root-admin; `admin` is the permission, `ingestion` is what they administer.
 */
import { z } from 'zod';
import {
  CODE_MAX_LENGTH,
  IngestionJobStatus,
  JobTrigger,
  NAME_MAX_LENGTH,
  PROVIDER_LEAGUE_MINUTES_RANGE,
  PROVIDER_LOAD_GAP_MINUTES_RANGE,
  PROVIDER_STAT_CORRECTION_HOURS_RANGE,
  PROVIDER_POLL_MINUTES_RANGE,
  PROVIDER_REQUESTS_PER_MINUTE_RANGE,
  ProviderCode,
  ProviderHealthStatus,
  ProviderSyncFindingKind,
  ProviderSyncKind,
  ProviderSyncRunOutcomeCode,
  ProviderSyncRunStatus,
  ProviderSyncStart,
  ProviderWebhookEventSet,
  Sport,
  SyncRowFailureReason,
  SyncWriteDisposition,
  SyncWriteSubject,
  POLL_RANK_COUNT_MAX,
} from '@poolmaster/shared/domain';
import { DateTimeSchema, EventSyncKindSchema, JsonObjectSchema } from './common.dto';
import { registerSchema } from './schema-registry';
import { API_ERROR_CODES } from '@poolmaster/contract';

const SportDtoSchema = z.enum(Sport);

export const EventSyncRequestSchema = z.object({
  kinds: z.array(EventSyncKindSchema).min(1).describe(
    'The sync kinds to run for the event, each once.',
  ),
}).describe('A manual event sync request.');
export type EventSyncRequest = z.infer<typeof EventSyncRequestSchema>;

// --- Providers ---

export const ProviderHealthStatusSchema = z.enum(ProviderHealthStatus);

const RequestsPerMinuteSchema = z.number().int().min(PROVIDER_REQUESTS_PER_MINUTE_RANGE.min).max(PROVIDER_REQUESTS_PER_MINUTE_RANGE.max);
const PollMinutesSchema = z.number().int().min(PROVIDER_POLL_MINUTES_RANGE.min).max(PROVIDER_POLL_MINUTES_RANGE.max);
const LeagueMinutesSchema = z.number().int().min(PROVIDER_LEAGUE_MINUTES_RANGE.min).max(PROVIDER_LEAGUE_MINUTES_RANGE.max);
const StatCorrectionHoursSchema = z.number().int().min(PROVIDER_STAT_CORRECTION_HOURS_RANGE.min).max(PROVIDER_STAT_CORRECTION_HOURS_RANGE.max);

export const ProviderLoadExpectationDtoSchema = z.object({
  syncKind: z.enum(ProviderSyncKind).describe('The sync kind whose loads are expected.'),
  expectedGapMinutes: z.number().int().min(PROVIDER_LOAD_GAP_MINUTES_RANGE.min).max(PROVIDER_LOAD_GAP_MINUTES_RANGE.max)
    .describe('The longest the league may go between two loads of the kind while a Season slot of a league syncing from it is in progress (by the slot\'s own dates), in minutes. Past it the findings check raises PROVIDER_LOAD_OVERDUE; the next load of the kind resolves it.'),
}).describe('The expected gap between a provider league\'s loads of one sync kind (#3282).');

const ProviderLoadExpectationsSchema = z.array(ProviderLoadExpectationDtoSchema).max(Object.values(ProviderSyncKind).length)
  .refine((expectations) => new Set(expectations.map((expectation) => expectation.syncKind)).size === expectations.length, { error: 'A sync kind may have one expected gap.' });

export const ProviderLeagueDtoSchema = z.object({
  id: z.uuid().describe('The provider league.'),
  code: z.string().describe('The provider\'s own code for the league, as its API names it, e.g. "nfl".'),
  name: z.string().describe('The provider\'s own name for the league.'),
  sport: SportDtoSchema.describe('The sport the league plays.'),
  webhookEventSet: z.enum(ProviderWebhookEventSet).describe('Which of the provider\'s webhook events the league sends for its games.'),
  quietAfterMinutes: LeagueMinutesSchema.describe('How long a game may go between two of its notifications in normal play, in minutes; past it the live-score sweep warns that the webhook may have stopped.'),
  typicalGameMinutes: LeagueMinutesSchema.describe('How long one of its games usually takes from its scheduled start, in minutes: a Game\'s start plus this is when it should have ended, for the Game result overdue finding (GAME_OVERDUE).'),
  statCorrectionHours: StatCorrectionHoursSchema.describe('How long after a contest that picks players settles its Games\' box scores are still read, in hours, so a stat the provider corrects late is seen and raises STATS_CHANGED_AFTER_SETTLEMENT.'),
  loadExpectations: z.array(ProviderLoadExpectationDtoSchema).describe('The expected gap between the league\'s loads, one per sync kind that has one, by sync kind (#3282). Empty for a league with none, which is never overdue.'),
  isEnabled: z.boolean().describe('Whether the provider\'s adapter reads the league. Read for each sync, so a change takes effect at the next one.'),
  pollRankCount: z.number().int().min(1).nullable().describe('How many teams the league\'s weekly poll ranks (the AP Top 25: 25), null for a league that sends no poll (#2165). A ranked pick\'em is offered only on a league whose selected provider league has one, and ranks at most this many teams.'),
}).describe('One of a provider\'s own leagues (#1997).');
export type ProviderLeagueDto = z.infer<typeof ProviderLeagueDtoSchema>;

const ProviderConnectionDtoSchema = z.object({
  baseUrl: z.url().describe('Where the adapter calls the provider. Read with each call.'),
  requestsPerMinute: RequestsPerMinuteSchema.describe('The provider plan\'s request limit a minute, which every sync service holds its calls to. Read with each call.'),
  webhookPollMinutes: PollMinutesSchema.describe('How often a notified event\'s scores are polled anyway while it is in play, in minutes.'),
  webhookRoundPollMinutes: PollMinutesSchema.describe('How often a notified event played in rounds is polled while a round is under way, in minutes.'),
}).describe('A provider\'s connection (#3282): one group, present for a provider the API calls over the network.');

export const ProviderSettingsDtoSchema = z.object({
  id: z.uuid().describe('The Provider row.'),
  code: z.enum(ProviderCode).describe('Which provider the row is; it picks the adapter.'),
  name: z.string().describe('The provider\'s display name.'),
  syncStart: z.enum(ProviderSyncStart).describe('What starts the provider\'s syncs: SCHEDULED, the sync tick queues each kind on its interval; ON_LOAD, a kind syncs when a document of that kind is loaded. "Sync now" works for both. Read only.'),
  connection: ProviderConnectionDtoSchema.nullable().describe('What the API calls the provider with; null for a provider the API never calls, whose reads return loaded documents. A SCHEDULED provider always has one.'),
  webhooksEnabled: z.boolean().describe('Whether the provider\'s webhook notifications are taken. They are only while its signing secret is set too (webhookSecretSet).'),
  webhookSecretSet: z.boolean().describe('Whether the provider\'s webhook signing secret is set in this environment (Secrets Manager). Read only.'),
  hasPlayerStats: z.boolean().describe('Whether the provider plan includes player box scores.'),
  namesOurKeys: z.boolean().describe('Whether the provider names a league\'s slots, positions, conferences, divisions and seed groups by our own keys and codes, so a league syncing from it can have its mapping rows written from its own definitions.'),
  isEnabled: z.boolean().describe('Whether the provider is used at all. Read for each sync, so a change takes effect at the next one.'),
  leagues: z.array(ProviderLeagueDtoSchema).describe('The provider\'s own leagues, by code.'),
}).describe('A data provider\'s settings (#1997): its Provider row and its leagues. The API key and webhook secret are not here: they stay in Secrets Manager.');
export type ProviderSettingsDto = z.infer<typeof ProviderSettingsDtoSchema>;

export const ProviderSummaryDtoSchema = z.object({
  providerCode: z.enum(ProviderCode).describe('The provider.'),
  providerName: z.string().describe('Provider display name.'),
  status: ProviderHealthStatusSchema.nullable().describe('Health from the provider\'s sync runs submitted in the last hour (#1999): HEALTHY when none failed, DOWN when all did, DEGRADED when some did; null when none finished. No route calls the provider live.'),
  errorRate: z.number().nullable().describe('The share of the provider\'s sync runs of the last hour that failed, 0 to 1; null when none finished.'),
  lastEventAt: DateTimeSchema.nullable().describe('When one of the provider\'s events last changed; null when none is known.'),
  activeEventCount: z.number().int().describe('The provider\'s events that are scheduled or in progress.'),
  requestsPerMinute: z.number().int().min(1).nullable().describe('The request rate core-api holds its calls to the provider to, a minute: its Provider row\'s requestsPerMinute. Null when the provider is not paced.'),
  webhooksEnabled: z.boolean().describe('True when the provider\'s webhooks are on: switched on for it and its signing secret is set, so its notifications are accepted.'),
  syncedSportLeagueCount: z.number().int().min(0).describe('How many active, synced sport leagues have at least one sync that reads this provider.'),
  rateLimitedJobsLast24h: z.number().int().min(0).describe(
    'Background jobs for this provider whose latest try hit its rate limit in the last 24 hours: ended FAILED on it, or waiting to retry after it. '
    + 'A job belongs to the provider syncing its sport league, or the provider its event is linked to.',
  ),
  settings: ProviderSettingsDtoSchema.describe('The provider\'s row and leagues, which the Providers page edits. Every provider listed has its row.'),
}).describe('A sports-data provider with its health from its sync runs, and its settings.');
export type ProviderSummaryDto = z.infer<typeof ProviderSummaryDtoSchema>;

export const UpdateProviderRequestSchema = z.object({
  connection: z.object({
    baseUrl: z.url({ protocol: /^https$/ }).optional().describe('An https URL.'),
    requestsPerMinute: RequestsPerMinuteSchema.optional(),
    webhookPollMinutes: PollMinutesSchema.optional(),
    webhookRoundPollMinutes: PollMinutesSchema.optional(),
  }).refine((value) => Object.keys(value).length > 0, { error: 'At least one connection setting must be given.' })
    .optional().describe('Changes to the provider\'s connection. Refused with 422 PROVIDER_NOT_CALLED for a provider that has none (its connection is null).'),
  webhooksEnabled: z.boolean().optional().describe('true is refused with 409 PROVIDER_WEBHOOK_SECRET_MISSING while the provider\'s signing secret is not set in this environment, and with 422 PROVIDER_NOT_CALLED for a provider with no connection.'),
  hasPlayerStats: z.boolean().optional(),
  isEnabled: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 0, { error: 'At least one provider setting must be given.' })
  .describe('Changes to a provider\'s settings; omitted fields are left alone.');
export type UpdateProviderRequest = z.infer<typeof UpdateProviderRequestSchema>;

export const ProviderSettingsResponseSchema = z.object({
  provider: ProviderSettingsDtoSchema,
}).describe('A provider\'s settings as saved.');
export type ProviderSettingsResponse = z.infer<typeof ProviderSettingsResponseSchema>;

export const UpdateProviderLeagueRequestSchema = z.object({
  quietAfterMinutes: LeagueMinutesSchema.optional(),
  typicalGameMinutes: LeagueMinutesSchema.optional(),
  statCorrectionHours: StatCorrectionHoursSchema.optional(),
  loadExpectations: ProviderLoadExpectationsSchema.optional().describe('The league\'s expected gaps between loads, replacing the ones it has as one set; an empty list removes them all. 422 PROVIDER_TAKES_NO_DOCUMENTS for a league of a provider the API calls over the network.'),
  isEnabled: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 0, { error: 'At least one league setting must be given.' })
  .describe('Changes to one of a provider\'s leagues; omitted fields are left alone.');
export type UpdateProviderLeagueRequest = z.infer<typeof UpdateProviderLeagueRequestSchema>;

const CreateProviderLeagueRequestSchema = z.object({
  code: z.string().trim().min(1).max(CODE_MAX_LENGTH).describe('The provider\'s own code for the league, unique among the provider\'s leagues. A loaded document names the league by it.'),
  name: z.string().trim().min(1).max(NAME_MAX_LENGTH).describe('The provider\'s own name for the league.'),
  sport: z.enum(Sport).describe('The sport the league plays.'),
  quietAfterMinutes: LeagueMinutesSchema,
  typicalGameMinutes: LeagueMinutesSchema,
  statCorrectionHours: StatCorrectionHoursSchema,
  pollRankCount: z.number().int().min(1).max(POLL_RANK_COUNT_MAX).optional().describe('How many teams the league\'s weekly poll ranks, for a league whose documents state weekly polls (#2165): the real league\'s own count (college football\'s AP Top 25: 25). Left out: the league sends no poll. Set once, when the league is added.'),
}).describe('A league to add to a provider whose reads return loaded documents (#3282). It starts enabled, with no webhook events.');
export type CreateProviderLeagueRequest = z.infer<typeof CreateProviderLeagueRequestSchema>;

export const ProviderLeagueResponseSchema = z.object({
  league: ProviderLeagueDtoSchema,
}).describe('A provider league as saved.');
export type ProviderLeagueResponse = z.infer<typeof ProviderLeagueResponseSchema>;

export const ProviderCreatedResponseSchema = z.object({
  providerId: z.uuid().describe('The Provider row (ProviderSettingsDto.id).'),
}).describe('The provider row a create answered: the one made, or the one that was already there.');
export type ProviderCreatedResponse = z.infer<typeof ProviderCreatedResponseSchema>;

const SettingRangeDtoSchema = z.object({
  min: z.number().int().describe('The smallest value the API takes.'),
  max: z.number().int().describe('The largest value the API takes.'),
}).describe('The whole numbers a provider setting may take, inclusive.');

export const ProviderSettingRangesDtoSchema = z.object({
  requestsPerMinute: SettingRangeDtoSchema.describe('A provider\'s requestsPerMinute.'),
  pollMinutes: SettingRangeDtoSchema.describe('A provider\'s webhookPollMinutes and webhookRoundPollMinutes.'),
  leagueMinutes: SettingRangeDtoSchema.describe('A provider league\'s quietAfterMinutes and typicalGameMinutes.'),
  statCorrectionHours: SettingRangeDtoSchema.describe('A provider league\'s statCorrectionHours.'),
  loadGapMinutes: SettingRangeDtoSchema.describe('A provider league\'s expected gap between loads (ProviderLeagueDto.loadExpectations[].expectedGapMinutes).'),
}).describe('The ranges the API and the database hold each provider setting to (#1997), so the Providers page checks a value before it saves without holding the ranges itself.');
export type ProviderSettingRangesDto = z.infer<typeof ProviderSettingRangesDtoSchema>;

export const ProviderListResponseSchema = z.object({
  providers: z.array(ProviderSummaryDtoSchema),
  settingRanges: ProviderSettingRangesDtoSchema,
}).describe('Every registered provider, and the ranges their settings may take.');
export type ProviderListResponse = z.infer<typeof ProviderListResponseSchema>;

// --- Sync runs ---

export const ProviderSyncRunStatusSchema = z.enum(ProviderSyncRunStatus);
const ProviderSyncRunOutcomeCodeSchema = z.enum(ProviderSyncRunOutcomeCode).describe('Why a run ended as it did, where its status alone does not say (#2095): NOTHING_MAPPED (completed, nothing mapped to read), NO_PLAYER_STATS (completed, the provider\'s plan has no player stats) or INTERRUPTED (failed, an earlier try stopped before it finished).');
export const ProviderSyncKindSchema = z.enum(ProviderSyncKind).describe('What a sync run syncs: a sport league\'s EVENTS, an event\'s FIELD, or an event\'s SCORES.');
export const JobTriggerSchema = z.enum(JobTrigger).describe('What started a job or sync run: a SCHEDULE, the provider\'s WEBHOOK, a person acting through a root ADMIN route (Sync now, Release) or a league\'s COMMISSIONER tools, or the SYSTEM (another job, or upkeep a request starts). A person\'s trigger is the role the route requires, not their highest role. A sync run has its job\'s.');

export const ProviderSyncProviderPayloadDtoSchema = z.object({
  rawCaptured: z.boolean().describe('Whether raw provider response JSON was captured for this run.'),
  rawTruncated: z.boolean().describe('Whether the captured raw provider payload was truncated before storage.'),
  raw: z.unknown().optional().describe('Raw provider response JSON retained for debugging when capture is available.'),
}).loose().describe('Raw/debug provider payload captured for a provider sync run.');
export type ProviderSyncProviderPayloadDto = z.infer<typeof ProviderSyncProviderPayloadDtoSchema>;

export const IngestionErrorLogEntryDtoSchema = z.object({
  error: z.string().describe('Failure message the ingestion job recorded.'),
  at: z.iso.datetime().describe('When the failure was recorded.'),
}).describe('One ingestion job error-log entry.');
export type IngestionErrorLogEntryDto = z.infer<typeof IngestionErrorLogEntryDtoSchema>;

const ProviderSyncJobWarningDtoSchema = z.object({
  code: z.enum(ProviderSyncFindingKind).describe('The finding kind the warning is about.'),
  reasonCode: z.enum(API_ERROR_CODES).nullable().describe('The domain refusal\'s code behind the warning, worded by error.<CODE>: for a refused games slate, e.g. BRACKET_INVALID. Null when the warning has no refusal behind it.'),
  message: z.string().describe('Audit text as the run recorded it, for investigation only; never shown as the warning\'s wording.'),
}).describe('A problem a provider sync run found.');

export const ProviderSyncJobPayloadDtoSchema = z.object({
  jobType: z.string().describe('Internal ingestion job type that executed this sync feed.'),
  providerCode: z.enum(ProviderCode).describe('Provider that executed the ingestion job.'),
  sport: SportDtoSchema,
  eventExternalId: z.string().optional().describe('External event id for event-scoped jobs, when applicable.'),
  status: z.enum(IngestionJobStatus).describe('Internal ingestion job status.'),
  startedAt: z.iso.datetime().optional().describe('When the ingestion job started.'),
  completedAt: z.iso.datetime().optional().describe('When the ingestion job completed.'),
  recordsProcessed: z.number().int().min(0).describe('Canonical records processed by the ingestion job.'),
  errors: z.number().int().min(0).describe('Error count captured by the ingestion job.'),
  errorLog: z.array(IngestionErrorLogEntryDtoSchema).describe('Ingestion error-log entries for root-admin investigation.'),
  warnings: z.array(ProviderSyncJobWarningDtoSchema).describe('What the run found wrong (#3433), empty when nothing was: each a finding kind and the refusal\'s code behind it, so a games slate a domain rule refused is GAMES_NOT_SYNCED with its reason code.'),
}).describe('Serialized ingestion job details for a provider sync run.');
export type ProviderSyncJobPayloadDto = z.infer<typeof ProviderSyncJobPayloadDtoSchema>;

export const ProviderSyncWriteDispositionSchema = z.enum(SyncWriteDisposition);
export type ProviderSyncWriteDisposition = z.infer<typeof ProviderSyncWriteDispositionSchema>;

export const ProviderSyncWriteDetailRowDtoSchema = z.object({
  position: z.number().int().min(0).describe('The row\'s place in the list this run stored, from 0. It only tells one row of this answer from another, since a row has no id of its own: no route takes it, and it names nothing outside the answer.'),
  entityType: z.enum(SyncWriteSubject).describe('The kind of row this change row is about, named by its model.'),
  disposition: ProviderSyncWriteDispositionSchema.describe('Write effect for the normalized row; FAILED for a row the provider sent that could not be used, so nothing of it was written.'),
  failureReason: z.enum(SyncRowFailureReason).optional().describe('On a FAILED row, which kind of problem it was. Absent on every other row.'),
  error: z.string().optional().describe('On a FAILED row, what was wrong with it as the sync found it: audit text for a root admin. Absent on every other row.'),
  providerCode: z.enum(ProviderCode).optional().describe('Provider associated with this row, when applicable.'),
  externalId: z.string().optional().describe('Provider external id associated with this row, when applicable.'),
  participantExternalId: z.string().optional().describe('Provider participant id associated with this row, when applicable.'),
  internalId: z.string().optional().describe('PoolMaster internal id associated with this row, when known.'),
  adminOverrideId: z.uuid().optional().describe('On a row about a root admin\'s override (entityType AdminOverride), the override\'s id (AdminOverrideDto.id); internalId names the row it stands on. Absent on every other row.'),
  name: z.string().optional().describe('Display name for the row, when known.'),
  // Open JSON on purpose: a row is a snapshot of whichever entity `entityType` names (an event,
  // a field row, a standing, a round), and each carries the provider's own open-ended metadata.
  // The diagnostics page only diffs and prints them; nothing reads a field out of one.
  before: JsonObjectSchema.optional().describe('Normalized before-state of the entity `entityType` names, for UPDATED or DELETED rows; shaped by that entity and shown only as a diff.'),
  after: JsonObjectSchema.optional().describe('Normalized after-state of the entity `entityType` names, for CREATED or UPDATED rows; shaped by that entity and shown only as a diff.'),
}).describe('Single normalized write diagnostic row for a provider sync run. A row carries no id of its own: `position` tells it from the run\'s other rows, and the rows come in the order the run stored them.');
export type ProviderSyncWriteDetailRowDto = z.infer<typeof ProviderSyncWriteDetailRowDtoSchema>;

export const ProviderSyncWriteSummaryDtoSchema = z.object({
  total: z.number().int().min(0),
  unchanged: z.number().int().min(0),
  created: z.number().int().min(0),
  updated: z.number().int().min(0),
  deleted: z.number().int().min(0),
}).describe('Aggregate normalized write-effect counts for a provider sync run.');
export type ProviderSyncWriteSummaryDto = z.infer<typeof ProviderSyncWriteSummaryDtoSchema>;

export const ProviderSyncWriteDiagnosticsDtoSchema = z.object({
  summary: ProviderSyncWriteSummaryDtoSchema,
  rows: z.array(ProviderSyncWriteDetailRowDtoSchema),
}).describe('Normalized write-effect diagnostics for a provider sync run. The summary counts every row the sync compared; `rows` keeps every one but those left unchanged, so an unchanged golf field stores no rows, and at most a fixed number of FAILED ones: the run\'s `errorCount` is how many there were. Raw provider payload JSON is a separate debug payload.');
export type ProviderSyncWriteDiagnosticsDto = z.infer<typeof ProviderSyncWriteDiagnosticsDtoSchema>;

export const SyncRequestSourceSchema = z.enum(['SCHEDULED', 'MANUAL', 'WEBHOOK']).describe('Who asked for the sync: the scheduler, a root admin, or a provider\'s webhook saying something happened in the event (#1498).');
export type SyncRequestSource = z.infer<typeof SyncRequestSourceSchema>;

export const ProviderSyncFailurePayloadDtoSchema = z.object({
  error: z.object({
    name: z.string().optional().describe('The error\'s class name, when it was an Error.'),
    message: z.string(),
  }).describe('The error that failed the run.'),
}).describe('Why a sync run failed unexpectedly, before the ingestion job could report it.');
export type ProviderSyncFailurePayloadDto = z.infer<typeof ProviderSyncFailurePayloadDtoSchema>;

export const ProviderSyncRunDetailsDtoSchema = z.object({
  providerPayload: ProviderSyncProviderPayloadDtoSchema.optional().describe('Raw/debug provider payload captured for this run.'),
  jobPayload: ProviderSyncJobPayloadDtoSchema.optional().describe('Serialized ingestion job details after an ingestion job is available.'),
  writeDiagnostics: ProviderSyncWriteDiagnosticsDtoSchema.optional().describe('Normalized write-effect diagnostics for PoolMaster writes: every row counted, changed rows kept.'),
  failurePayload: ProviderSyncFailurePayloadDtoSchema.optional().describe('Present when the run failed unexpectedly.'),
}).loose().describe('A provider sync run\'s detailed diagnostics.');
export type ProviderSyncRunDetailsDto = z.infer<typeof ProviderSyncRunDetailsDtoSchema>;

export const ProviderSyncRunDtoSchema = z.object({
  id: z.string(),
  providerId: z.uuid().describe('The Provider the run read.'),
  providerName: z.string().describe('That Provider\'s name.'),
  sport: SportDtoSchema.nullable().describe('The run\'s sport, its sport league\'s; null for a run with no sport league.'),
  eventId: z.string().nullable().describe('The provider\'s id for the run\'s event, read through sportEventId; null for a whole-sport run and for a provider event linked to no event of ours.'),
  kind: ProviderSyncKindSchema,
  trigger: JobTriggerSchema,
  sportLeagueId: z.uuid().nullable().describe('The sport league an EVENTS run synced, or a FIELD or SCORES run\'s event\'s league, where known.'),
  sportEventId: z.uuid().nullable().describe('The PoolMaster event a FIELD or SCORES run synced, where known.'),
  backgroundJobId: z.uuid().nullable().describe('The background job that ran it (its Activity row); null when no job ran it.'),
  status: ProviderSyncRunStatusSchema,
  startedAt: DateTimeSchema.nullable(),
  completedAt: DateTimeSchema.nullable(),
  createdAt: DateTimeSchema.describe('When the run was submitted.'),
  outcomeCode: ProviderSyncRunOutcomeCodeSchema.nullable().describe('Why the run ended as it did, where its status alone does not say; null otherwise. The web words it with the status and counts (#2095).'),
  errorMessage: z.string().nullable().describe('A FAILED run\'s error, as the provider or the sync raised it; null for any other run.'),
  stats: z.record(z.string(), z.number()).describe('The run\'s numeric counts by name, for diagnostics; empty until it reports any.'),
  changedCount: z.number().int().min(0).nullable().describe('The rows the run created, updated or deleted; null until it completes, and for a failed run.'),
  errorCount: z.number().int().min(0).describe('The errors the run hit: of one that used some of the provider\'s rows, how many it could not (its FAILED change rows); a FAILED run has at least one. A problem the sync found is a sync finding, not part of the run.'),
}).describe('One sync against a provider: its kind, status and outcome.');
export type ProviderSyncRunDto = z.infer<typeof ProviderSyncRunDtoSchema>;

export const ProviderSyncRunDetailDtoSchema = ProviderSyncRunDtoSchema.extend({
  details: ProviderSyncRunDetailsDtoSchema.nullable().describe('The run\'s detailed diagnostics; null before the run starts and once they are cleared, 30 days after submission.'),
}).describe('One feed\'s sync against a provider, with its outcome and its detailed diagnostics.');
export type ProviderSyncRunDetailDto = z.infer<typeof ProviderSyncRunDetailDtoSchema>;

export const LeagueEventsSyncRequestSchema = z.object({
  sportLeagueSeasonId: z.uuid().optional().describe('The one Season to sync (SportLeagueSeasonDto); omitted, the league\'s current Season and every later one, as the schedule syncs. 404 SPORT_LEAGUE_SEASON_NOT_FOUND for one that is not the league\'s.'),
}).describe('A root admin\'s Sync now on a sport league\'s events.');
export type LeagueEventsSyncRequest = z.infer<typeof LeagueEventsSyncRequestSchema>;

const ProviderRemapRequestSchema = z.object({
  syncProviderLeagueId: z.uuid().describe('The provider league (ProviderLeagueDto) the syncs will switch to: one the sport league is mapped to, other than the one they sync from now. 404 PROVIDER_LEAGUE_NOT_FOUND for one it is not mapped to.'),
  syncKinds: z.array(z.enum(ProviderSyncKind)).min(1).optional().describe('The syncs that will switch (#3288); omitted, every sync the league runs. They must all read one provider league now: 422 PROVIDER_REMAP_KINDS_DIFFER otherwise.'),
}).describe('A root admin\'s Run re-mapping on a sport league, before switching its provider (#2032).');
export type ProviderRemapRequest = z.infer<typeof ProviderRemapRequestSchema>;

export const ProviderManualSyncSubmissionResponseSchema = z.object({
  sport: SportDtoSchema,
  eventId: z.string().describe('Provider event identifier the submitted runs sync.'),
  requestedKinds: z.array(EventSyncKindSchema).describe('The sync kinds the submission runs, each once.'),
  submittedAt: DateTimeSchema,
  syncRuns: z.array(ProviderSyncRunDtoSchema),
}).describe('A manual sync submission. The runs execute asynchronously after the request is accepted.');
export type ProviderManualSyncSubmissionResponse = z.infer<typeof ProviderManualSyncSubmissionResponseSchema>;

// --- Published contract (#192) -------------------------------------------------
registerSchema('EventSyncRequest', EventSyncRequestSchema);
registerSchema('ProviderLeagueDto', ProviderLeagueDtoSchema);
registerSchema('ProviderSettingsDto', ProviderSettingsDtoSchema);
registerSchema('ProviderSummaryDto', ProviderSummaryDtoSchema);
registerSchema('UpdateProviderRequest', UpdateProviderRequestSchema);
registerSchema('ProviderSettingsResponse', ProviderSettingsResponseSchema);
registerSchema('UpdateProviderLeagueRequest', UpdateProviderLeagueRequestSchema);
registerSchema('CreateProviderLeagueRequest', CreateProviderLeagueRequestSchema);
registerSchema('ProviderLeagueResponse', ProviderLeagueResponseSchema);
registerSchema('ProviderCreatedResponse', ProviderCreatedResponseSchema);
registerSchema('ProviderSettingRangesDto', ProviderSettingRangesDtoSchema);
registerSchema('ProviderListResponse', ProviderListResponseSchema);
registerSchema('ProviderSyncRunDto', ProviderSyncRunDtoSchema);
registerSchema('ProviderSyncRunDetailDto', ProviderSyncRunDetailDtoSchema);
registerSchema('ProviderManualSyncSubmissionResponse', ProviderManualSyncSubmissionResponseSchema);
registerSchema('LeagueEventsSyncRequest', LeagueEventsSyncRequestSchema);
registerSchema('ProviderRemapRequest', ProviderRemapRequestSchema);
