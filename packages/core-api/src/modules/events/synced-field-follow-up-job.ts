/**
 * What follows a provider's field sync of an event (#1952): its games from the provider (domain-model-concepts §1 *The sync owns events*,
 * #1728), then its tiers and prices from the field just written (#1822), in that order, as one
 * background job. The field sync writes the job with the field, so a task that stops between the
 * field and its follow-ups loses neither; until #1952 both ran inline after the write.
 *
 * The provider's games and bracket are the job's payload: they come with the field's detail and are
 * stored nowhere else. Its handler is `SyncedFieldFollowUps.run` (`synced-field-follow-ups.ts`).
 */

import { z } from 'zod';
import {
  BackgroundJobType,
  isSportEventStatusFinished,
  ProviderSeasonType,
  SlotProviderMatchType,
  type BackgroundJobRequest,
  StartPrecision,
  type StartWithPrecision,
} from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { DomainEventType, SportEventFieldSynced } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';
import type { ProviderScheduledGame, ProviderScheduledGameId } from '../ingestion/core/provider-interface';

/** A game's place as the port types it (`ProviderPlace`, #2442): a season type and place, or a vendor id. */
const ProviderPlaceSchema = z.discriminatedUnion('matchType', [
  z.object({ matchType: z.literal(SlotProviderMatchType.SEASON_PLACE), seasonType: z.enum(ProviderSeasonType), place: z.number().int().nullable() }),
  z.object({ matchType: z.literal(SlotProviderMatchType.PROVIDER_CODE), code: z.string().min(1) }),
]);

/** A fed start as an instant, with how precise the feed sent it (#3068). */
const StartSchema = z.object({ at: z.iso.datetime(), precision: z.enum(StartPrecision) });

const ProviderScheduledGameSchema = z.object({
  // A series' later game carries its own start (#2773), as an instant.
  games: z.array(z.object({ providerGameId: z.string().min(1), gameNumber: z.number().int().min(1), startsAt: StartSchema.optional() })).min(1),
  // The place the provider puts the game in (#2341), absent where the feed names none (#2442).
  slotPlace: ProviderPlaceSchema.optional(),
  // Both teams, or null for a game listed before its teams are known (#3252).
  teams: z.object({ homeExternalId: z.string().min(1), awayExternalId: z.string().min(1) }).nullable(),
  scheduledAt: StartSchema.nullable(),
});

/** True when each type is assignable to the other. */
type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/** True when two object types have the same fields, and the same fields in each of their games. */
type SameGame<A extends { games: ReadonlyArray<object> }, B extends { games: ReadonlyArray<object> }> =
  [Mutual<A, B>, Mutual<keyof A, keyof B>, Mutual<keyof A['games'][number], keyof B['games'][number]>] extends [true, true, true] ? true : false;
/** Compiles only when its argument is `true`. */
type Holds<Check extends true> = Check;
/**
 * The job carries the port's games as they are, each kickoff and later game's start as an instant: a field the port adds
 * and this schema does not fails typecheck here, never dropped by the runner's parse (#2442).
 */
export type JobGameIsPortGame = Holds<SameGame<z.infer<typeof ProviderScheduledGameSchema>, Omit<ProviderScheduledGame, 'scheduledAt' | 'games'> & {
  scheduledAt: JobStart | null;
  games: Array<Omit<ProviderScheduledGameId, 'startsAt'> & { startsAt?: JobStart }>;
}>>;

// poolmaster-allow-job-payload-shape: the games field copies the feed's games until the field sync writes them in its own transaction and this job reads ids (waits on #3061)
export const SyncEventGamesAndTiersJobPayloadSchema = z.object({
  sportEventId: z.string().min(1),
  /** The provider and its event id the field came from, which the games are matched by. */
  providerId: z.string().min(1),
  /** The Provider row the field's sync read it from (#3406): what the follow-up's findings are raised against. */
  providerRowId: z.uuid(),
  externalId: z.string().min(1),
  /** The provider's games of the event, when it listed any. */
  games: z.array(ProviderScheduledGameSchema).optional(),
});
export type SyncEventGamesAndTiersJobPayload = z.infer<typeof SyncEventGamesAndTiersJobPayloadSchema>;

/** A fed start as the job carries it: its instant as an ISO string. */
type JobStart = { at: string; precision: StartPrecision };
const jobStartOf = (start: StartWithPrecision): JobStart => ({ at: start.at.toISOString(), precision: start.precision });
/**
 * The job for one event whose field a sync just wrote. Its dedupe key holds one such job per event
 * waiting for its first try: a second sync of the event before it runs queues nothing more, and the
 * waiting job syncs the games the first one brought. The next sync after it is claimed queues a
 * fresh job, so games a provider changed in between are taken then.
 */
export function syncEventGamesAndTiersJob(jobs: JobRequests, synced: Omit<SportEventFieldSynced, 'type'>): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.SYNC_EVENT_GAMES_AND_TIERS, {
    sportEventId: synced.sportEvent.id,
    providerId: synced.providerId,
    providerRowId: synced.providerRowId,
    externalId: synced.externalId,
    ...(synced.games !== undefined && { games: synced.games.map((game) => ({ ...game, scheduledAt: game.scheduledAt === null ? null : jobStartOf(game.scheduledAt), games: game.games.map(({ startsAt, ...each }) => ({ ...each, ...(startsAt !== undefined && { startsAt: jobStartOf(startsAt) }) })) })) }),
  }, {
    dedupeKey: `${BackgroundJobType.SYNC_EVENT_GAMES_AND_TIERS}:${synced.sportEvent.id}`,
  });
}

/**
 * A field sync of an event still to be played takes the provider's games, then tiers and prices
 * the field (#1952). A finished or cancelled event takes neither: its games are played and its
 * tiers and prices locked since its release.
 */
export const syncGamesThenTierFieldHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_FIELD_SYNCED> = {
  key: 'sync-games-then-tier-field',
  queues: [BackgroundJobType.SYNC_EVENT_GAMES_AND_TIERS],
  when: (event) => !isSportEventStatusFinished(event.sportEvent.status),
  jobs: (event, { queue }) => [syncEventGamesAndTiersJob(queue, event)],
};
