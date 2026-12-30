/**
 * PlatformSettingsService — the root-admin operations on settings groups by key (#450): list,
 * read, save, and recent history, each naming the admin behind the stored value.
 *
 * The values themselves are owned by `AppSettingsService`; this service resolves a key to its
 * registered group and attaches who changed it.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { PlatformRuntimeConfigRepository, UserRepository } from '@poolmaster/shared/db';
import type { PlatformRuntimeConfigChange } from '@poolmaster/shared/domain';
import { SETTINGS_HISTORY_LIMIT } from '@poolmaster/shared/dto/settings.dto';
import { formatPersonName, itemAt } from '@poolmaster/shared/domain';
import type { AppSettingsService, SettingsState } from './app-settings-service';
import type { SettingsGroup } from './settings-group';
import type { DomainEvents } from '../domain-events/domain-events';
import type { JobsForWrite } from '../background-jobs/background-job-queue';
import type { ApiErrorCode } from '@poolmaster/contract';

export interface SettingsActorView {
  id: string;
  name: string;
}

export interface SettingsGroupView {
  group: SettingsGroup<unknown>;
  state: SettingsState<unknown>;
  updatedBy: SettingsActorView | null;
}

export interface SettingsChangeView {
  change: PlatformRuntimeConfigChange;
  changedBy: SettingsActorView | null;
}

export class SettingsGroupNotFoundError extends Error {
  readonly statusCode = 404;
  readonly code: ApiErrorCode = 'SETTINGS_GROUP_NOT_FOUND';

  constructor(key: string) {
    super(`There is no settings group ${key}.`);
    this.name = 'SettingsGroupNotFoundError';
  }
}

export class SettingsKeyMismatchError extends Error {
  readonly statusCode = 400;
  readonly code: ApiErrorCode = 'SETTINGS_KEY_MISMATCH';

  constructor(pathKey: string, bodyKey: string) {
    super(`The request body is for ${bodyKey} but the path names ${pathKey}.`);
    this.name = 'SettingsKeyMismatchError';
  }
}

export interface PlatformSettingsServiceDeps {
  settings: AppSettingsService;
  runtimeConfigs: Pick<PlatformRuntimeConfigRepository, 'findRecentChanges'>;
  users: Pick<UserRepository, 'findByIds'>;
  /** Collects the jobs a save that changes a group sets off (#1366), from the group's `followUps`. */
  domainEvents: Pick<DomainEvents, 'collectAll'>;
  logger?: FastifyBaseLogger;
}

/** The root admin's operations on settings groups by key, through `AppSettingsService`. */
export class PlatformSettingsService {
  constructor(private readonly deps: PlatformSettingsServiceDeps) {}

  /** Every group as stored now, read from the database, not this task's cache (#3646). */
  async list(): Promise<SettingsGroupView[]> {
    await this.deps.settings.reloadStored();
    const groups = this.deps.settings.groups();
    const states = groups.map((group) => this.deps.settings.getState(group));
    const actors = await this.actors(states.map((state) => state.updatedById));
    return groups.map((group, index) => ({
      group,
      state: itemAt(states, index, 'settings state'),
      updatedBy: actorFor(actors, itemAt(states, index, 'settings state').updatedById),
    }));
  }

  /** One group as stored now, read from the database, so its `updatedAt` is the version a save checks (#3646). */
  async get(key: string): Promise<SettingsGroupView> {
    const group = this.group(key);
    await this.deps.settings.reloadStored();
    return this.view(group, this.deps.settings.getState(group));
  }

  /**
   * A root admin's save of one whole settings group, with the jobs the change sets off. Refused
   * when someone saved the group after the version being edited was read.
   * Don't use for: changing part of the sync schedule. Use `IngestionConfigService.updateConfig`.
   */
  async save(
    key: string,
    request: { key: string; value: unknown; expectedUpdatedAt: Date | null },
    rootAdminUserId: string,
  ): Promise<SettingsGroupView> {
    const group = this.group(key);
    if (request.key !== key) {
      throw new SettingsKeyMismatchError(key, request.key);
    }
    this.deps.logger?.debug({
      action: 'adminSettings.save.start',
      data: { key },
    }, 'Saving settings group');
    const state = await this.deps.settings.save(group, request.value, {
      changedById: rootAdminUserId,
      expectedUpdatedAt: request.expectedUpdatedAt,
      followUps: await this.followUpsOf(group),
    });
    this.deps.logger?.info({
      action: 'adminSettings.save.success',
      data: { key },
    }, 'Saved settings group');
    return this.view(group, state);
  }

  /**
   * The jobs of the group's follow-up events (#1366), collected before the save, which writes them
   * only when it changes what they follow. None for a group with no follow-ups.
   */
  private async followUpsOf(group: SettingsGroup<unknown>): Promise<JobsForWrite | undefined> {
    return group.followUps === undefined ? undefined : this.deps.domainEvents.collectAll(group.followUps.events);
  }

  /**
   * Each change's values are read as the group reads a stored value: over its defaults, so a field
   * added since the change was saved reads as its default (#2025) and the stored rows stay as
   * saved. A change whose values do not pass the group's schema even then (a field whose shape
   * changed) is logged and left out, the way a stale stored value is: the published history types
   * each value by its group, and one old row must not fail the rest.
   */
  async history(key: string): Promise<SettingsChangeView[]> {
    const group = this.group(key);
    const stored = await this.deps.runtimeConfigs.findRecentChanges(group.key, SETTINGS_HISTORY_LIMIT);
    const changes = stored.flatMap((change) => {
      const newJson = this.deps.settings.readStored(group, change.newJson);
      const previousJson = change.previousJson === null ? null : this.deps.settings.readStored(group, change.previousJson);
      const valid = newJson !== null && (change.previousJson === null || previousJson !== null);
      if (valid) return [{ ...change, newJson, previousJson }];
      this.deps.logger?.warn({
        action: 'adminSettings.history.changeSkipped',
        data: { key, changeId: change.id },
      }, 'Left a settings change out of the history: its stored values no longer validate');
      return [];
    });
    const actors = await this.actors(changes.map((change) => change.changedById));
    return changes.map((change) => ({ change, changedBy: actorFor(actors, change.changedById) }));
  }

  private group(key: string): SettingsGroup<unknown> {
    const group = this.deps.settings.findGroup(key);
    if (!group) {
      throw new SettingsGroupNotFoundError(key);
    }
    return group;
  }

  private async view(group: SettingsGroup<unknown>, state: SettingsState<unknown>): Promise<SettingsGroupView> {
    const actors = await this.actors([state.updatedById]);
    return { group, state, updatedBy: actorFor(actors, state.updatedById) };
  }

  /** The named admins behind a set of user ids. A deleted user is simply absent. */
  private async actors(ids: ReadonlyArray<string | null>): Promise<Map<string, SettingsActorView>> {
    const distinct = [...new Set(ids.filter((id): id is string => id !== null))];
    const users = distinct.length === 0 ? [] : await this.deps.users.findByIds(distinct);
    return new Map(users.map((user) => [user.id, { id: user.id, name: formatPersonName(user) }]));
  }
}

function actorFor(actors: Map<string, SettingsActorView>, id: string | null): SettingsActorView | null {
  return id ? actors.get(id) ?? null : null;
}
