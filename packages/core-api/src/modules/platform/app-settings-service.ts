/**
 * AppSettingsService — the one owner of every settings group (#450).
 *
 * Reads are synchronous and come from memory, so hot paths (a mail send, a
 * scheduler tick) never wait on the database. The cache is loaded once before the server reports
 * ready and then refreshed from one query on a timer (the fast check), which is how a save on one
 * core-api task reaches the others. Reads never write: a missing row means the group's defaults, and a
 * stored row that no longer validates is logged and left alone for an admin to fix while the
 * defaults are used in its place.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { PlatformRuntimeConfigRepository } from '@poolmaster/shared/db';
import type { PlatformRuntimeConfig } from '@poolmaster/shared/domain';
import type { AppEnvironment } from '../../core/config';
import type { SettingsGroup } from './settings-group';
import type { JobsForWrite } from '../background-jobs/background-job-queue';
import type { ApiErrorCode } from '@poolmaster/contract';
import { afterCommit } from '../../core/unit-of-work';

/** What a group currently resolves to, and where that value came from. */
export interface SettingsState<T> {
  value: T;
  defaults: T;
  /** `stored` when a valid saved payload is in use; `defaults` when none is stored or it is invalid. */
  source: 'stored' | 'defaults';
  /** The stored row's `updatedAt`, or null when nothing is stored. The token a save checks against. */
  updatedAt: Date | null;
  updatedById: string | null;
}

export interface SaveSettingsOptions {
  changedById: string;
  /**
   * The `updatedAt` the caller last read (`null` for "nothing stored"). When another save has
   * landed since, the save is refused with `SettingsConflictError`. Omitted, the save does not
   * check.
   */
  expectedUpdatedAt?: Date | null;
  /**
   * The jobs of the group's `followUps` events (#1366), collected by the caller: written in the
   * save's transaction when the group's `changed` finds the value differs from the one replaced.
   */
  followUps?: JobsForWrite;
}

export class SettingsConflictError extends Error {
  readonly statusCode = 409;
  readonly code: ApiErrorCode = 'SETTINGS_CONFLICT';

  constructor(key: string) {
    super(`Settings group ${key} was changed by someone else; reload and try again.`);
    this.name = 'SettingsConflictError';
  }
}

export class SettingsValidationError extends Error {
  readonly statusCode = 400;
  readonly code: ApiErrorCode = 'SETTINGS_INVALID';

  /** The Zod issues; the error handler sends a refused request's `validation` as the envelope's `details`. */
  constructor(key: string, readonly validation: unknown) {
    super(`The payload for settings group ${key} is invalid.`);
    this.name = 'SettingsValidationError';
  }
}

export interface AppSettingsServiceOptions {
  repository: Pick<PlatformRuntimeConfigRepository, 'findAll' | 'save'>;
  groups: readonly SettingsGroup<unknown>[];
  /** Which environment this is: a group's defaults may depend on it. */
  environment: AppEnvironment;
  logger?: FastifyBaseLogger;
  /** How often another task's save is read in. */
  refreshIntervalMs: number;
}

interface GroupEntry {
  group: SettingsGroup<unknown>;
  state: SettingsState<unknown>;
  /** The `updatedAt` of the invalid stored row last logged, so a bad row is logged once, not every refresh. */
  invalidRowLoggedFor: number | null;
  /**
   * When this task last put a row in place itself (a save, or the row that won a conflict), by
   * `AppSettingsService.reads`: a refresh whose read began before it holds an older row and leaves
   * this group alone (#3646).
   */
  setAtRead: number;
}

/** The one owner of every settings group; read settings here, never from env or a copy. */
export class AppSettingsService {
  private readonly entries = new Map<string, GroupEntry>();
  private readonly repository: Pick<PlatformRuntimeConfigRepository, 'findAll' | 'save'>;
  private readonly logger?: FastifyBaseLogger;
  private readonly refreshIntervalMs: number;
  private timer: NodeJS.Timeout | null = null;
  private loaded = false;
  /** Counts the reads and saves this task makes, in order, so a refresh can tell it began before a save. */
  private reads = 0;

  constructor(options: AppSettingsServiceOptions) {
    this.repository = options.repository;
    this.logger = options.logger;
    this.refreshIntervalMs = options.refreshIntervalMs;

    for (const group of options.groups) {
      if (this.entries.has(group.key)) {
        throw new Error(`Settings group ${group.key} is declared twice`);
      }
      const defaults = group.schema.parse(group.defaults(options.environment));
      this.entries.set(group.key, {
        group,
        state: { value: defaults, defaults, source: 'defaults', updatedAt: null, updatedById: null },
        invalidRowLoggedFor: null,
        setAtRead: 0,
      });
    }
  }

  /** Every registered group, in registry order. */
  groups(): SettingsGroup<unknown>[] {
    return [...this.entries.values()].map((entry) => entry.group);
  }

  /** The registered group stored under `key`, or null. */
  findGroup(key: string): SettingsGroup<unknown> | null {
    return this.entries.get(key)?.group ?? null;
  }

  /**
   * The value a group currently resolves to. A copy: changing it changes nothing.
   * Don't use for: who saved the group and when. Use `getState`.
   */
  get<T>(group: SettingsGroup<T>): T {
    return structuredClone(this.entry(group).state.value as T);
  }

  /**
   * A stored payload of the group as the group reads it now: over its defaults, so a field added
   * since it was saved reads as its default (the settings history reads old changes this way).
   * Null when it does not validate even then.
   */
  readStored<T>(group: SettingsGroup<T>, stored: unknown): T | null {
    const parsed = parseStored(group, this.entry(group).state.defaults as T, stored);
    return parsed.success ? parsed.data : null;
  }

  /**
   * A settings group's value with when and by whom it was last saved, for the root admin's settings
   * pages and for checking a save against.
   * Don't use for: reading a setting to act on it. Use `get`.
   */
  getState<T>(group: SettingsGroup<T>): SettingsState<T> {
    return structuredClone(this.entry(group).state as SettingsState<T>);
  }

  /** The first load, before the server reports ready. A database failure here fails startup. */
  async load(): Promise<void> {
    const readAt = ++this.reads;
    this.applyRows(await this.repository.findAll(), readAt);
    this.loaded = true;
  }

  /**
   * Re-reads every group in one query, for a reader that must see what is stored now rather than
   * what this task last refreshed: the root admin's settings page, whose `updatedAt` a save then
   * checks against the stored row (#3646). Another task's save reaches this cache only at its next
   * refresh, up to a refresh interval later, so a page read from the cache could not be saved until then. A
   * failure throws.
   */
  async reloadStored(): Promise<void> {
    const readAt = ++this.reads;
    this.applyRows(await this.repository.findAll(), readAt);
  }

  /** Re-reads every group in one query. A failure keeps the last good values and is logged. */
  async refresh(): Promise<void> {
    const readAt = ++this.reads;
    let rows: PlatformRuntimeConfig[];
    try {
      rows = await this.repository.findAll();
    } catch (error) {
      this.logger?.warn({
        action: 'appSettings.refresh.failed',
        err: error,
      }, 'Settings refresh failed; keeping the last loaded values');
      return;
    }
    this.applyRows(rows, readAt);
  }

  /** Starts the background refresh. The timer never keeps the process alive on its own. */
  start(): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => {
      void this.refresh();
    }, this.refreshIntervalMs);
    this.timer.unref();
  }

  /** Ends the background refresh on this server task, for shutdown. */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Validates and stores a whole payload, recording the change in the history in the same
   * transaction. The saving task holds the new value once the transaction commits, and never if it
   * rolls back; the others see it at their next refresh. A refresh that read before the save keeps
   * its older rows off this group (#3646).
   */
  async save<T>(group: SettingsGroup<T>, value: T, options: SaveSettingsOptions): Promise<SettingsState<T>> {
    const entry = this.entry(group);
    const parsed = group.schema.safeParse(value);
    if (!parsed.success) {
      throw new SettingsValidationError(group.key, parsed.error.issues);
    }

    this.logger?.debug({
      action: 'appSettings.save.start',
      data: { key: group.key },
    }, 'Saving settings group');
    const followUpsOfGroup = group.followUps;
    const followUps = options.followUps;
    const result = await this.repository.save({
      configKey: group.key,
      configJson: parsed.data,
      changedById: options.changedById,
      expectedUpdatedAt: options.expectedUpdatedAt,
      ...(followUpsOfGroup !== undefined && followUps !== undefined && followUps.jobs.length > 0 && {
        followUps: {
          jobs: followUps.jobs,
          // The stored value replaced, read as the group reads one: an invalid or missing one is the defaults.
          when: (previousJson: unknown) => followUpsOfGroup.changed(parsed.data, this.readStored(group, previousJson) ?? entry.state.defaults as T),
        },
      }),
    });
    if (result.status === 'conflict') {
      // The conflict carries the stored row that won, so this task is current again at once.
      this.setRow(entry, result.current);
      this.logger?.info({
        action: 'appSettings.save.conflict',
        data: { key: group.key },
      }, 'Settings group was saved by someone else first');
      throw new SettingsConflictError(group.key);
    }

    const saved = result.config;
    afterCommit(() => this.setRow(entry, saved));
    followUps?.queued();
    this.logger?.info({
      action: 'appSettings.save.success',
      data: { key: group.key },
    }, 'Saved settings group');
    return this.stateOf(entry, saved) as SettingsState<T>;
  }

  /**
   * Changes part of a group's value. `change` is applied to the stored version this task holds
   * and saved against that version, so a save another task made since this task's last refresh is
   * never silently overwritten: on a conflict the cache takes the newer version and `change` is
   * applied to it once more. A second conflict in a row is refused.
   */
  async update<T>(group: SettingsGroup<T>, change: (current: T) => T, options: { changedById: string }): Promise<SettingsState<T>> {
    for (let attempt = 1; ; attempt += 1) {
      const current = this.getState(group);
      try {
        return await this.save(group, change(current.value), {
          changedById: options.changedById,
          expectedUpdatedAt: current.updatedAt,
        });
      } catch (error) {
        if (!(error instanceof SettingsConflictError) || attempt >= 2) {
          throw error;
        }
      }
    }
  }

  private entry(group: SettingsGroup<unknown> | { key: string }): GroupEntry {
    const entry = this.entries.get(group.key);
    if (!entry) {
      throw new Error(`Settings group ${group.key} is not registered`);
    }
    return entry;
  }

  /** Rows read at `readAt`, put in place for each group this task has not set itself since. */
  private applyRows(rows: readonly PlatformRuntimeConfig[], readAt: number): void {
    const byKey = new Map(rows.map((row) => [row.configKey, row]));
    for (const entry of this.entries.values()) {
      if (entry.setAtRead > readAt) continue;
      this.applyRow(entry, byKey.get(entry.group.key) ?? null);
    }
  }

  /** A row this task put in place itself, newer than any read already under way. */
  private setRow(entry: GroupEntry, row: PlatformRuntimeConfig | null): void {
    entry.setAtRead = ++this.reads;
    this.applyRow(entry, row);
  }

  private applyRow(entry: GroupEntry, row: PlatformRuntimeConfig | null): void {
    const previous = entry.state.value;
    entry.state = this.stateOf(entry, row);
    if (this.loaded && JSON.stringify(previous) !== JSON.stringify(entry.state.value)) {
      this.notifyChange(entry, previous);
    }
  }

  /** The state `row` gives the group: its defaults when nothing is stored or the row no longer validates. */
  private stateOf(entry: GroupEntry, row: PlatformRuntimeConfig | null): SettingsState<unknown> {
    const { defaults } = entry.state;
    if (!row) {
      return { value: defaults, defaults, source: 'defaults', updatedAt: null, updatedById: null };
    }
    const parsed = parseStored(entry.group, defaults, row.configJson);
    if (parsed.success) {
      entry.invalidRowLoggedFor = null;
      return { value: parsed.data, defaults, source: 'stored', updatedAt: row.updatedAt, updatedById: row.updatedById };
    }
    if (entry.invalidRowLoggedFor !== row.updatedAt.getTime()) {
      entry.invalidRowLoggedFor = row.updatedAt.getTime();
      this.logger?.error({
        action: 'appSettings.load.invalidStoredValue',
        data: { key: entry.group.key },
        issues: parsed.issues,
      }, 'Stored settings value is invalid; using the defaults until an admin saves a valid one');
    }
    return { value: defaults, defaults, source: 'defaults', updatedAt: row.updatedAt, updatedById: row.updatedById };
  }

  private notifyChange(entry: GroupEntry, previous: unknown): void {
    if (!entry.group.onChange) {
      return;
    }
    try {
      entry.group.onChange(structuredClone(entry.state.value), structuredClone(previous));
    } catch (error) {
      this.logger?.error({
        action: 'appSettings.onChange.failed',
        data: { key: entry.group.key },
        err: error,
      }, 'Settings change hook failed');
    }
  }
}

/**
 * A stored payload is read over the defaults, nested objects included, so a field added to a
 * group since the row was saved takes its default instead of invalidating the row. Unknown keys
 * are dropped by the schema.
 */
function parseStored<T>(
  group: SettingsGroup<T>,
  defaults: T,
  stored: unknown,
): { success: true; data: T } | { success: false; issues: unknown } {
  if (!isPlainObject(stored) || !isPlainObject(defaults)) {
    return { success: false, issues: [{ message: 'Stored settings value is not an object' }] };
  }
  const parsed = group.schema.safeParse(overDefaults(defaults, stored));
  return parsed.success
    ? { success: true, data: parsed.data }
    : { success: false, issues: parsed.error.issues };
}

/** `stored` over `defaults`, object by object: a nested field missing from `stored` takes its default. Arrays replace. */
function overDefaults(defaults: Record<string, unknown>, stored: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...defaults };
  for (const [key, value] of Object.entries(stored)) {
    const fallback = defaults[key];
    merged[key] = isPlainObject(fallback) && isPlainObject(value) ? overDefaults(fallback, value) : value;
  }
  return merged;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
