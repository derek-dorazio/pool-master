import { useQuery, type QueryKey } from '@tanstack/react-query';
import {
  getIngestionScheduleQueryKey,
  getSettingsGroupOptions,
  getSettingsGroupQueryKey,
  type GetSettingsGroupResponse,
  type SettingsGroup,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { ApiUnexpectedAnswerError } from '@/lib/errors';
import { systemEmailReads } from './use-system-emails';

/** The settings every system email obeys, and each email's own switch. */
export type EmailSettingsGroup = Extract<SettingsGroup, { key: 'EMAIL_CONFIG' }>;

/** The status a settings group read answers with: the read itself succeeded. */
const READ_OK = 200;

/**
 * Every read a settings save makes stale (#450): each group read alone, the ingestion schedule,
 * and the system emails, whose On/Off status an EMAIL_CONFIG save changes.
 */
export function settingsReads(): QueryKey[] {
  return [readsOf(getSettingsGroupQueryKey), getIngestionScheduleQueryKey(), ...systemEmailReads()];
}

/**
 * One settings group as query options, for a shared piece that runs its own read, so a screen
 * that needs one group does not load every group (#1241).
 */
export function settingsGroupRead<K extends SettingsGroup['key']>(key: K) {
  return {
    ...getSettingsGroupOptions({ path: { key } }),
    // The API answers the group it was asked for; this narrows the union to it.
    select: (group: GetSettingsGroupResponse) => settingsGroupOf(group, key),
    retry: false,
  };
}

/** `settingsGroupRead` as a hook, for a component that reads the group itself. */
export function useSettingsGroupQuery<K extends SettingsGroup['key']>(key: K) {
  return useQuery(settingsGroupRead(key));
}

/** The group read as the one asked for, or an unexpected answer when the API sent another. */
export function settingsGroupOf<K extends SettingsGroup['key']>(group: SettingsGroup, key: K): Extract<SettingsGroup, { key: K }> {
  if (!isGroup(group, key)) throw new ApiUnexpectedAnswerError(READ_OK);
  return group;
}

function isGroup<K extends SettingsGroup['key']>(group: SettingsGroup, key: K): group is Extract<SettingsGroup, { key: K }> {
  return group.key === key;
}
