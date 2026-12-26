/**
 * IngestionConfigService — admin-configurable lifecycle-aware ingestion policy, stored as the
 * INGESTION_SCHEDULE_CONFIG settings group (#450) and read by the sync tick on every pass and by
 * the root-admin configuration routes.
 */

import type { FastifyBaseLogger } from 'fastify';
import type {
  IngestionAlwaysOnSchedulePolicy,
  IngestionFeedSchedulePolicy,
  IngestionScheduleConfig,
  IngestionScheduleConfigPatch,
} from '@poolmaster/shared/dto/config.dto';
import { IngestionScheduleConfigSchema } from '@poolmaster/shared/dto/config.dto';
import { ProviderSyncKind, SyncSeasonState } from '@poolmaster/shared/domain';
import type { AppSettingsService } from './app-settings-service';
import { defineSettingsGroup } from './settings-group';

export const INGESTION_SCHEDULE_SETTINGS = defineSettingsGroup<IngestionScheduleConfig>({
  key: 'INGESTION_SCHEDULE_CONFIG',
  title: 'Ingestion schedule',
  description: 'How often each provider feed runs: one schedule for every sport league.',
  schema: IngestionScheduleConfigSchema,
  defaults: () => ({
    // The synced sport leagues' events sync: every six hours in season (#1871), daily off it (#2009).
    [ProviderSyncKind.EVENTS]: {
      enabled: true,
      intervals: {
        [SyncSeasonState.IN_SEASON]: { intervalMinutes: 360 },
        [SyncSeasonState.OFFSEASON]: { intervalMinutes: 1440 },
      },
    },
    // The field sync has no switch (#2086): it always runs, for synced sport leagues.
    [ProviderSyncKind.FIELD]: {
      intervals: {
        [SyncSeasonState.IN_SEASON]: { intervalMinutes: 360 },
        [SyncSeasonState.OFFSEASON]: { intervalMinutes: 1440 },
      },
    },
    // Live scores poll only events with a Game due or in play, whatever the state.
    [ProviderSyncKind.SCORES]: {
      enabled: true,
      intervals: {
        [SyncSeasonState.IN_SEASON]: { intervalSeconds: 300 },
        [SyncSeasonState.OFFSEASON]: { intervalSeconds: 300 },
      },
    },
    // Rosters have no switch, as the field has none: daily, whatever the state (#2025).
    [ProviderSyncKind.ROSTER]: {
      intervals: {
        [SyncSeasonState.IN_SEASON]: { intervalMinutes: 1440 },
        [SyncSeasonState.OFFSEASON]: { intervalMinutes: 1440 },
      },
    },
    // Box scores poll only events with a Game a player-pick contest covers, in play or final until it settles (#2026).
    [ProviderSyncKind.BOX_SCORES]: {
      enabled: true,
      intervals: {
        [SyncSeasonState.IN_SEASON]: { intervalSeconds: 600 },
        [SyncSeasonState.OFFSEASON]: { intervalSeconds: 600 },
      },
    },
    // A league goes in season two weeks before a Season starts (#2259), so its opening slot's field
    // (odds, spreads) syncs at the in-season interval before the first game.
    seasonLeadDays: 14,
    // A league's next Season is asked for (NEXT_SEASON_MISSING, #3303) 60 days before its current
    // one ends: time to find the new year's dates and the provider's id for it.
    nextSeasonLeadDays: 60,
  }),
});

/** Owns the ingestion schedule settings group the sync tick reads. */
export class IngestionConfigService {
  constructor(
    private readonly settings: AppSettingsService,
    private readonly logger?: FastifyBaseLogger,
  ) {}

  // The reads return promises for the sync tick's and the routes' sake; the read itself is
  // synchronous. Each is built in an executor so a throw still arrives as a rejection.
  /**
   * How often each provider sync runs and whether it is on, for the sync jobs and checks that
   * follow the schedule and for the root admin's schedule settings.
   */
  getConfig(): Promise<IngestionScheduleConfig> {
    return new Promise((resolve) => {
      this.logger?.debug({
        action: 'adminIngestionConfig.get.start',
      }, 'Loading ingestion config');
      const config = this.current();
      this.logger?.info({
        action: 'adminIngestionConfig.get.success',
      }, 'Loaded ingestion config');
      resolve(config);
    });
  }

  /**
   * A root admin's change to part of the sync schedule: what is left out keeps the value stored
   * now.
   * Don't use for: replacing a whole settings group. Use `PlatformSettingsService.save`.
   */
  async updateConfig(
    partial: IngestionScheduleConfigPatch,
    rootAdminUserId: string,
  ): Promise<IngestionScheduleConfig> {
    this.logger?.debug({
      action: 'adminIngestionConfig.update.start',
      data: {
        keys: Object.keys(partial),
      },
    }, 'Updating ingestion config');

    const saved = await this.update((current) => applyPatch(current, partial), rootAdminUserId);

    this.logger?.info({
      action: 'adminIngestionConfig.update.success',
      data: {
        keys: Object.keys(partial),
      },
    }, 'Updated ingestion config');
    return saved;
  }

  private current(): IngestionScheduleConfig {
    return this.settings.get(INGESTION_SCHEDULE_SETTINGS);
  }

  /** Applies a partial change to the stored version, never over another task's newer save. */
  private async update(
    change: (current: IngestionScheduleConfig) => IngestionScheduleConfig,
    rootAdminUserId: string,
  ): Promise<IngestionScheduleConfig> {
    const saved = await this.settings.update(INGESTION_SCHEDULE_SETTINGS, change, { changedById: rootAdminUserId });
    return saved.value;
  }
}

function applyPatch(
  config: IngestionScheduleConfig,
  patch: IngestionScheduleConfigPatch,
): IngestionScheduleConfig {
  return {
    [ProviderSyncKind.EVENTS]: mergePolicy(config.EVENTS, patch.EVENTS),
    [ProviderSyncKind.FIELD]: mergePolicy(config.FIELD, patch.FIELD),
    [ProviderSyncKind.SCORES]: mergePolicy(config.SCORES, patch.SCORES),
    [ProviderSyncKind.ROSTER]: mergePolicy(config.ROSTER, patch.ROSTER),
    [ProviderSyncKind.BOX_SCORES]: mergePolicy(config.BOX_SCORES, patch.BOX_SCORES),
    seasonLeadDays: patch.seasonLeadDays ?? config.seasonLeadDays,
    nextSeasonLeadDays: patch.nextSeasonLeadDays ?? config.nextSeasonLeadDays,
  };
}

/** A policy with the patch's switch and intervals over it: each Season state's interval is replaced whole. */
function mergePolicy<P extends IngestionFeedSchedulePolicy | IngestionAlwaysOnSchedulePolicy>(
  base: P,
  patch?: { enabled?: boolean; intervals?: Partial<P['intervals']> },
): P {
  if (patch === undefined) return base;
  const { intervals, ...rest } = patch;
  return {
    ...base,
    ...rest,
    intervals: { ...base.intervals, ...intervals },
  };
}
