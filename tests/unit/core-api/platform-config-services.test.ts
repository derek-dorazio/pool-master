import { expect } from '@jest/globals';
import { z } from 'zod';
import {
  AppSettingsService,
  SettingsConflictError,
  SettingsValidationError,
} from '../../../packages/core-api/src/modules/platform/app-settings-service';
import {
  INGESTION_SCHEDULE_SETTINGS,
  IngestionConfigService,
} from '../../../packages/core-api/src/modules/platform/ingestion-config-service';
import type { AppEnvironment } from '../../../packages/core-api/src/core/config';
import { defineSettingsGroup } from '../../../packages/core-api/src/modules/platform/settings-group';
import type { SettingsGroup } from '../../../packages/core-api/src/modules/platform/settings-group';
import { SETTINGS_GROUPS } from '../../../packages/core-api/src/modules/platform/settings-groups';
import { fakeLogger } from '../../support/fake-logger';
import { inMemoryRuntimeConfigs } from '../../support/in-memory-runtime-configs';
import type { InMemoryRuntimeConfigs } from '../../support/in-memory-runtime-configs';
import { TEST_TUNING } from '../../support/system-config';

const SampleSchema = z.object({
  enabled: z.boolean(),
  limit: z.number().int().min(1),
  label: z.string().nullable(),
});
type Sample = z.infer<typeof SampleSchema>;

function sampleGroup(onChange?: (next: Sample, previous: Sample) => void): SettingsGroup<Sample> {
  return defineSettingsGroup<Sample>({
    key: 'SAMPLE_CONFIG',
    title: 'Sample',
    description: 'A group for exercising the settings service.',
    schema: SampleSchema,
    defaults: (environment) => ({ enabled: environment !== 'qa', limit: 5, label: null }),
    onChange,
  });
}

function settingsFor(
  repository: InMemoryRuntimeConfigs,
  groups: readonly SettingsGroup<unknown>[],
  environment: AppEnvironment = 'prod',
  logger = fakeLogger(),
) {
  return new AppSettingsService({ refreshIntervalMs: TEST_TUNING.checkEvery.fastMs, repository, groups, environment, logger });
}

const asGroups = (...groups: SettingsGroup<Sample>[]): SettingsGroup<unknown>[] => groups;

describe('AppSettingsService', () => {
  it('serves the defaults, marked as defaults, when nothing is stored, and boot writes nothing', async () => {
    const repository = inMemoryRuntimeConfigs();
    const group = sampleGroup();
    const settings = settingsFor(repository, asGroups(group));

    await settings.load();

    expect(settings.get(group)).toEqual({ enabled: true, limit: 5, label: null });
    expect(settings.getState(group)).toEqual(expect.objectContaining({ source: 'defaults', updatedAt: null }));
    expect(repository.rows.size).toBe(0);
    expect(repository.history).toHaveLength(0);
  });

  it('computes defaults from the environment, so the same group can default differently on QA', async () => {
    const group = sampleGroup();
    const settings = settingsFor(inMemoryRuntimeConfigs(), asGroups(group), 'qa');

    await settings.load();

    expect(settings.get(group).enabled).toBe(false);
  });

  it('fills a field missing from a stored payload with its default instead of rejecting the row', async () => {
    const repository = inMemoryRuntimeConfigs();
    repository.put('SAMPLE_CONFIG', { enabled: false });
    const group = sampleGroup();
    const settings = settingsFor(repository, asGroups(group));

    await settings.load();

    expect(settings.get(group)).toEqual({ enabled: false, limit: 5, label: null });
    expect(settings.getState(group).source).toBe('stored');
  });

  it('drops keys the group no longer has from a stored payload and keeps the rest', async () => {
    const repository = inMemoryRuntimeConfigs();
    repository.put('SAMPLE_CONFIG', { enabled: false, limit: 9, label: 'x', retiredField: true });
    const group = sampleGroup();
    const settings = settingsFor(repository, asGroups(group));

    await settings.load();

    expect(settings.get(group)).toEqual({ enabled: false, limit: 9, label: 'x' });
  });

  it('uses the defaults for an invalid stored payload, logs it once, and leaves the row for an admin to fix', async () => {
    const repository = inMemoryRuntimeConfigs();
    const stored = repository.put('SAMPLE_CONFIG', { enabled: false, limit: 0, label: null });
    const group = sampleGroup();
    const logger = fakeLogger();
    const settings = settingsFor(repository, asGroups(group), undefined, logger);

    await settings.load();
    await settings.refresh();

    expect(settings.get(group)).toEqual({ enabled: true, limit: 5, label: null });
    expect(settings.getState(group)).toEqual(expect.objectContaining({
      source: 'defaults',
      updatedAt: stored.updatedAt,
    }));
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(repository.rows.get('SAMPLE_CONFIG')?.configJson).toEqual({ enabled: false, limit: 0, label: null });
    expect(repository.history).toHaveLength(0);
  });

  it('picks up a value another task saved at its next refresh, not before', async () => {
    const repository = inMemoryRuntimeConfigs();
    const group = sampleGroup();
    const saver = settingsFor(repository, asGroups(group));
    const reader = settingsFor(repository, asGroups(group));
    await saver.load();
    await reader.load();

    await saver.save(group, { enabled: true, limit: 7, label: null }, { changedById: 'admin-1' });

    expect(saver.get(group).limit).toBe(7);
    expect(reader.get(group).limit).toBe(5);
    await reader.refresh();
    expect(reader.get(group).limit).toBe(7);
  });

  it('keeps a value this task saved when a refresh that read before the save lands after it, so the next save checks against the saved version', async () => {
    const repository = inMemoryRuntimeConfigs();
    const group = sampleGroup();
    const settings = settingsFor(repository, asGroups(group));
    await settings.load();
    const first = await settings.save(group, { enabled: true, limit: 6, label: null }, { changedById: 'admin-1' });
    // A refresh whose read returns the rows as they stood before the next save, then lands after it.
    const before = await repository.findAll();
    let land: () => void = () => undefined;
    const read = new Promise<void>((resolve) => { land = resolve; });
    const findAll = jest.spyOn(repository, 'findAll').mockImplementationOnce(async () => { await read; return before; });

    const refreshing = settings.refresh();
    const saved = await settings.save(group, { enabled: true, limit: 7, label: null }, { changedById: 'admin-1', expectedUpdatedAt: first.updatedAt });
    land();
    await refreshing;
    findAll.mockRestore();

    expect(settings.get(group).limit).toBe(7);
    expect(settings.getState(group).updatedAt).toEqual(saved.updatedAt);
    await expect(settings.save(group, { enabled: true, limit: 8, label: null }, { changedById: 'admin-1', expectedUpdatedAt: settings.getState(group).updatedAt }))
      .resolves.toEqual(expect.objectContaining({ value: { enabled: true, limit: 8, label: null } }));
  });

  it('keeps the last loaded values and warns when a refresh cannot reach the database', async () => {
    const repository = inMemoryRuntimeConfigs();
    repository.put('SAMPLE_CONFIG', { enabled: false, limit: 3, label: null });
    const group = sampleGroup();
    const logger = fakeLogger();
    const settings = settingsFor(repository, asGroups(group), undefined, logger);
    await settings.load();

    repository.failNextRead();
    await settings.refresh();

    expect(settings.get(group).limit).toBe(3);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'appSettings.refresh.failed' }),
      expect.any(String),
    );
  });

  it('records each save in the history with the previous value, the new value and who saved it', async () => {
    const repository = inMemoryRuntimeConfigs();
    const group = sampleGroup();
    const settings = settingsFor(repository, asGroups(group));
    await settings.load();

    await settings.save(group, { enabled: true, limit: 7, label: null }, { changedById: 'admin-1' });
    await settings.save(group, { enabled: false, limit: 7, label: null }, { changedById: 'admin-2' });

    expect(repository.history).toEqual([
      expect.objectContaining({ previousJson: null, newJson: { enabled: true, limit: 7, label: null }, changedById: 'admin-1' }),
      expect.objectContaining({
        previousJson: { enabled: true, limit: 7, label: null },
        newJson: { enabled: false, limit: 7, label: null },
        changedById: 'admin-2',
      }),
    ]);
  });

  it('refuses a save made against a version someone else has since replaced, and stores nothing', async () => {
    const repository = inMemoryRuntimeConfigs();
    const group = sampleGroup();
    const first = settingsFor(repository, asGroups(group));
    const second = settingsFor(repository, asGroups(group));
    await first.load();
    await second.load();
    const seenBySecond = second.getState(group).updatedAt;

    await first.save(group, { enabled: true, limit: 7, label: null }, { changedById: 'admin-1', expectedUpdatedAt: null });
    const attempt = second.save(group, { enabled: true, limit: 9, label: null }, {
      changedById: 'admin-2',
      expectedUpdatedAt: seenBySecond,
    });

    await expect(attempt).rejects.toBeInstanceOf(SettingsConflictError);
    await expect(attempt).rejects.toMatchObject({ statusCode: 409, code: 'SETTINGS_CONFLICT' });
    expect(repository.rows.get('SAMPLE_CONFIG')?.configJson).toEqual({ enabled: true, limit: 7, label: null });
    expect(repository.history).toHaveLength(1);
  });

  it('a refused save leaves the task holding the version that won, so the next read is current', async () => {
    const repository = inMemoryRuntimeConfigs();
    const group = sampleGroup();
    const first = settingsFor(repository, asGroups(group));
    const second = settingsFor(repository, asGroups(group));
    await first.load();
    await second.load();

    await first.save(group, { enabled: true, limit: 7, label: null }, { changedById: 'admin-1', expectedUpdatedAt: null });
    await expect(second.save(group, { enabled: true, limit: 9, label: null }, {
      changedById: 'admin-2',
      expectedUpdatedAt: null,
    })).rejects.toBeInstanceOf(SettingsConflictError);

    expect(second.get(group).limit).toBe(7);
  });

  it('a partial update applies its change over a save another task made since the last refresh', async () => {
    const repository = inMemoryRuntimeConfigs();
    const group = sampleGroup();
    const first = settingsFor(repository, asGroups(group));
    const second = settingsFor(repository, asGroups(group));
    await first.load();
    await second.load();

    await first.update(group, (current) => ({ ...current, limit: 7 }), { changedById: 'admin-1' });
    await second.update(group, (current) => ({ ...current, label: 'kept' }), { changedById: 'admin-2' });

    expect(repository.rows.get('SAMPLE_CONFIG')?.configJson).toEqual({ enabled: true, limit: 7, label: 'kept' });
    expect(repository.history).toHaveLength(2);
  });

  it('fills a field missing from a nested object of a stored payload with its nested default', async () => {
    const NestedSchema = z.object({ feed: z.object({ enabled: z.boolean(), every: z.number() }) });
    const group = defineSettingsGroup<z.infer<typeof NestedSchema>>({
      key: 'NESTED_CONFIG',
      title: 'Nested',
      description: 'A group with a nested object.',
      schema: NestedSchema,
      defaults: () => ({ feed: { enabled: true, every: 30 } }),
    });
    const repository = inMemoryRuntimeConfigs();
    repository.put('NESTED_CONFIG', { feed: { enabled: false } });
    const settings = new AppSettingsService({ refreshIntervalMs: TEST_TUNING.checkEvery.fastMs, repository, groups: [group], environment: 'test', logger: fakeLogger() });

    await settings.load();

    expect(settings.get(group)).toEqual({ feed: { enabled: false, every: 30 } });
    expect(settings.getState(group).source).toBe('stored');
  });

  it('rejects an invalid payload with a 400 before anything is stored', async () => {
    const repository = inMemoryRuntimeConfigs();
    const group = sampleGroup();
    const settings = settingsFor(repository, asGroups(group));
    await settings.load();

    await expect(settings.save(group, { enabled: true, limit: 0, label: null }, { changedById: 'admin-1' }))
      .rejects.toMatchObject({ statusCode: 400, code: 'SETTINGS_INVALID' });
    await expect(settings.save(group, { enabled: true, limit: 0, label: null }, { changedById: 'admin-1' }))
      .rejects.toBeInstanceOf(SettingsValidationError);
    expect(repository.rows.size).toBe(0);
  });

  it('runs the change hook when a refresh brings in a different value, and not for the first load or an unchanged one', async () => {
    const repository = inMemoryRuntimeConfigs();
    repository.put('SAMPLE_CONFIG', { enabled: true, limit: 2, label: null });
    const onChange = jest.fn();
    const group = sampleGroup(onChange);
    const settings = settingsFor(repository, asGroups(group));

    await settings.load();
    await settings.refresh();
    expect(onChange).not.toHaveBeenCalled();

    repository.put('SAMPLE_CONFIG', { enabled: true, limit: 4, label: null });
    await settings.refresh();
    expect(onChange).toHaveBeenCalledWith(
      { enabled: true, limit: 4, label: null },
      { enabled: true, limit: 2, label: null },
    );
  });

  it('hands out copies, so changing a value read from the cache changes nothing stored or served', async () => {
    const group = sampleGroup();
    const settings = settingsFor(inMemoryRuntimeConfigs(), asGroups(group));
    await settings.load();

    const value = settings.get(group);
    value.limit = 99;

    expect(settings.get(group).limit).toBe(5);
  });

  it('logs a change hook that throws and keeps the new value, so one bad hook cannot hold a setting back', async () => {
    const repository = inMemoryRuntimeConfigs();
    repository.put('SAMPLE_CONFIG', { enabled: true, limit: 2, label: null });
    const logger = fakeLogger();
    const group = sampleGroup(() => { throw new Error('hook broke'); });
    const settings = settingsFor(repository, asGroups(group), undefined, logger);
    await settings.load();

    repository.put('SAMPLE_CONFIG', { enabled: true, limit: 4, label: null });
    await settings.refresh();

    expect(settings.get(group).limit).toBe(4);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'appSettings.onChange.failed' }), expect.any(String));
  });

  it('uses the defaults for a stored value that is not an object at all', async () => {
    const repository = inMemoryRuntimeConfigs();
    repository.put('SAMPLE_CONFIG', 'not settings');
    const group = sampleGroup();
    const settings = settingsFor(repository, asGroups(group));

    await settings.load();

    expect(settings.get(group)).toEqual({ enabled: true, limit: 5, label: null });
  });

  it('refuses a group it was not given', async () => {
    const settings = settingsFor(inMemoryRuntimeConfigs(), asGroups(sampleGroup()));
    await settings.load();
    const stranger = defineSettingsGroup<Sample>({ ...sampleGroup(), key: 'STRANGER' });

    expect(() => settings.get(stranger)).toThrow('Settings group STRANGER is not registered');
  });

  it('refreshes on its interval once started, starts once however often asked, and stops refreshing when stopped', async () => {
    jest.useFakeTimers();
    try {
      const repository = inMemoryRuntimeConfigs();
      const group = sampleGroup();
      const settings = settingsFor(repository, asGroups(group));
      await settings.load();
      const refresh = jest.spyOn(settings, 'refresh').mockResolvedValue();

      settings.start();
      settings.start();
      jest.advanceTimersByTime(60_000 * 5);
      const whileRunning = refresh.mock.calls.length;
      settings.stop();
      settings.stop();
      jest.advanceTimersByTime(60_000 * 5);

      expect(whileRunning).toBeGreaterThan(0);
      expect(refresh).toHaveBeenCalledTimes(whileRunning);
    } finally {
      jest.useRealTimers();
    }
  });

  it('refuses two groups declared with the same key', () => {
    expect(() => settingsFor(inMemoryRuntimeConfigs(), asGroups(sampleGroup(), sampleGroup())))
      .toThrow('Settings group SAMPLE_CONFIG is declared twice');
  });

  it('every registered group has defaults its own schema accepts', () => {
    for (const environment of ['qa', 'prod'] as const) {
      expect(() => settingsFor(inMemoryRuntimeConfigs(), SETTINGS_GROUPS, environment)).not.toThrow();
    }
  });
});

describe('platform config services on the settings registry', () => {
  async function loaded(repository = inMemoryRuntimeConfigs()) {
    const settings = settingsFor(repository, SETTINGS_GROUPS);
    await settings.load();
    return { repository, settings };
  }

  const seasonal = (inSeason: Record<string, number>, offseason: Record<string, number>) => ({ IN_SEASON: inSeason, OFFSEASON: offseason });

  it('ingestion config gives the field and roster syncs no switch, keeps live scores and box scores on, syncs event lists and fields every six hours in season and daily off it, rosters daily, box scores every ten minutes, and has no per-sport overrides', async () => {
    const { settings } = await loaded();
    const service = new IngestionConfigService(settings, fakeLogger());

    const config = await service.getConfig();

    expect(config.FIELD).toEqual({ intervals: seasonal({ intervalMinutes: 360 }, { intervalMinutes: 1440 }) });
    expect(config.SCORES).toEqual({ enabled: true, intervals: seasonal({ intervalSeconds: 300 }, { intervalSeconds: 300 }) });
    expect(config.EVENTS).toEqual({ enabled: true, intervals: seasonal({ intervalMinutes: 360 }, { intervalMinutes: 1440 }) });
    expect(config.ROSTER).toEqual({ intervals: seasonal({ intervalMinutes: 1440 }, { intervalMinutes: 1440 }) });
    expect(config.BOX_SCORES).toEqual({ enabled: true, intervals: seasonal({ intervalSeconds: 600 }, { intervalSeconds: 600 }) });
    expect(config.seasonLeadDays).toBe(14);
    expect(config.nextSeasonLeadDays).toBe(60);
    expect(Object.keys(config).sort()).toEqual(['BOX_SCORES', 'EVENTS', 'FIELD', 'ROSTER', 'SCORES', 'nextSeasonLeadDays', 'seasonLeadDays']);
  });

  it('a partial update changes only the policies, Season states and properties it names', async () => {
    const { settings } = await loaded();
    const service = new IngestionConfigService(settings, fakeLogger());

    await expect(
      service.updateConfig({
        SCORES: { intervals: { IN_SEASON: { intervalSeconds: 45 } } },
        EVENTS: { enabled: false, intervals: { OFFSEASON: { intervalMinutes: 720 } } },
        BOX_SCORES: { enabled: false },
      }, 'admin-1'),
    ).resolves.toEqual({
      SCORES: { enabled: true, intervals: seasonal({ intervalSeconds: 45 }, { intervalSeconds: 300 }) },
      EVENTS: { enabled: false, intervals: seasonal({ intervalMinutes: 360 }, { intervalMinutes: 720 }) },
      FIELD: { intervals: seasonal({ intervalMinutes: 360 }, { intervalMinutes: 1440 }) },
      ROSTER: { intervals: seasonal({ intervalMinutes: 1440 }, { intervalMinutes: 1440 }) },
      BOX_SCORES: { enabled: false, intervals: seasonal({ intervalSeconds: 600 }, { intervalSeconds: 600 }) },
      seasonLeadDays: 14,
      nextSeasonLeadDays: 60,
    });
  });

  it('a partial update naming only the Season lead changes the lead and leaves every sync\'s intervals as saved', async () => {
    const { settings } = await loaded();
    const service = new IngestionConfigService(settings, fakeLogger());
    await service.updateConfig({ SCORES: { intervals: { IN_SEASON: { intervalSeconds: 45 } } } }, 'admin-1');

    const updated = await service.updateConfig({ seasonLeadDays: 21 }, 'admin-1');

    expect(updated.seasonLeadDays).toBe(21);
    expect(updated.SCORES).toEqual({ enabled: true, intervals: seasonal({ intervalSeconds: 45 }, { intervalSeconds: 300 }) });
  });

  it('a partial update naming only the next-Season lead changes that one platform lead and leaves the Season lead and every sync as saved', async () => {
    const { settings } = await loaded();
    const service = new IngestionConfigService(settings, fakeLogger());
    await service.updateConfig({ seasonLeadDays: 21 }, 'admin-1');

    const updated = await service.updateConfig({ nextSeasonLeadDays: 90 }, 'admin-1');

    expect([updated.nextSeasonLeadDays, updated.seasonLeadDays]).toEqual([90, 21]);
    expect(updated.SCORES).toEqual({ enabled: true, intervals: seasonal({ intervalSeconds: 300 }, { intervalSeconds: 300 }) });
  });

  it('refuses a partial update that empties a Season state\'s interval, keeping the saved schedule, so no sync is set to run every minute', async () => {
    const { settings } = await loaded();
    const service = new IngestionConfigService(settings, fakeLogger());

    await expect(service.updateConfig({ EVENTS: { intervals: { OFFSEASON: {} } } }, 'admin-1'))
      .rejects.toMatchObject({ statusCode: 400, code: 'SETTINGS_INVALID' });
    await expect(service.getConfig()).resolves.toEqual(expect.objectContaining({
      EVENTS: { enabled: true, intervals: seasonal({ intervalMinutes: 360 }, { intervalMinutes: 1440 }) },
    }));
  });

  it('a partial update on a task that has not yet refreshed keeps another task\'s save from moments earlier', async () => {
    const repository = inMemoryRuntimeConfigs();
    const taskA = await loaded(repository);
    const taskB = await loaded(repository);
    const ingestionOnA = new IngestionConfigService(taskA.settings, fakeLogger());
    const ingestionOnB = new IngestionConfigService(taskB.settings, fakeLogger());

    await ingestionOnA.updateConfig({ EVENTS: { intervals: { IN_SEASON: { intervalMinutes: 90 } } } }, 'admin-1');
    await ingestionOnB.updateConfig({ SCORES: { intervals: { IN_SEASON: { intervalSeconds: 45 } } } }, 'admin-2');

    expect(repository.rows.get(INGESTION_SCHEDULE_SETTINGS.key)?.configJson).toEqual(expect.objectContaining({
      SCORES: { enabled: true, intervals: seasonal({ intervalSeconds: 45 }, { intervalSeconds: 300 }) },
      EVENTS: { enabled: true, intervals: seasonal({ intervalMinutes: 90 }, { intervalMinutes: 1440 }) },
    }));
  });

  it('a stored config loads with its sync settings intact, drops keys the schedule no longer names (the health check, per-sport overrides, the sports list, the field sync\'s old switch and look-ahead days), takes the default for a sync it lacks, and is not rewritten on boot', async () => {
    const repository = inMemoryRuntimeConfigs();
    repository.put(INGESTION_SCHEDULE_SETTINGS.key, {
      scheduledSports: ['GOLF'],
      healthCheck: { enabled: true, intervalMinutes: 5 },
      FIELD: { enabled: true, lookaheadDays: 21, intervals: seasonal({ intervalMinutes: 720 }, { intervalMinutes: 2880 }) },
      SCORES: { enabled: true, intervals: seasonal({ intervalSeconds: 45 }, { intervalSeconds: 600 }) },
      perSportOverrides: { GOLF: { SCORES: { intervalSeconds: 20 } } },
    });
    const { settings } = await loaded(repository);
    const service = new IngestionConfigService(settings, fakeLogger());

    await expect(service.getConfig()).resolves.toEqual({
      EVENTS: { enabled: true, intervals: seasonal({ intervalMinutes: 360 }, { intervalMinutes: 1440 }) },
      FIELD: { intervals: seasonal({ intervalMinutes: 720 }, { intervalMinutes: 2880 }) },
      SCORES: { enabled: true, intervals: seasonal({ intervalSeconds: 45 }, { intervalSeconds: 600 }) },
      ROSTER: { intervals: seasonal({ intervalMinutes: 1440 }, { intervalMinutes: 1440 }) },
      BOX_SCORES: { enabled: true, intervals: seasonal({ intervalSeconds: 600 }, { intervalSeconds: 600 }) },
      seasonLeadDays: 14,
      nextSeasonLeadDays: 60,
    });
    expect(repository.history).toHaveLength(0);
  });

  it('the next save of a config stored with the health check, per-sport overrides and a sports list stores it without them', async () => {
    const repository = inMemoryRuntimeConfigs();
    repository.put(INGESTION_SCHEDULE_SETTINGS.key, {
      scheduledSports: ['GOLF'],
      healthCheck: { enabled: true, intervalMinutes: 5 },
      FIELD: { intervals: seasonal({ intervalMinutes: 720 }, { intervalMinutes: 2880 }) },
      SCORES: { enabled: true, intervals: seasonal({ intervalSeconds: 45 }, { intervalSeconds: 600 }) },
      perSportOverrides: { GOLF: { SCORES: { intervalSeconds: 20 } } },
    });
    const { settings } = await loaded(repository);
    const service = new IngestionConfigService(settings, fakeLogger());

    await service.updateConfig({ EVENTS: { intervals: { IN_SEASON: { intervalMinutes: 10 } } } }, 'admin-1');

    const stored = repository.rows.get(INGESTION_SCHEDULE_SETTINGS.key)?.configJson;
    expect(stored).not.toHaveProperty('perSportOverrides');
    expect(stored).not.toHaveProperty('scheduledSports');
    expect(stored).not.toHaveProperty('healthCheck');
    expect(stored).toEqual(expect.objectContaining({ EVENTS: { enabled: true, intervals: seasonal({ intervalMinutes: 10 }, { intervalMinutes: 1440 }) } }));
  });
});
