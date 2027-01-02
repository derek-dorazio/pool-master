import { FindingsRowSource, type ProviderSyncFindingKind } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { DataGridColumnType } from '@/features/shared/ui';
import type { ListFindingsResponse, ProviderSyncFindingDto } from '@/lib/api';
import { syncFindingReason, syncFindingSubject } from './sync-finding-labels';

/** One row of Findings: a sync finding, the findings about one row's overrides, a failed job, or a kind of email that was not sent. */
export type FindingsRow = ListFindingsResponse['rows'][number];

/** The sync findings a row stands for, most serious first: one, several about one row's overrides, or none for a job or an email. */
export function findingsOf(row: FindingsRow): readonly ProviderSyncFindingDto[] {
  return row.finding === null ? row.overrideRow?.findings ?? [] : [row.finding];
}

/** What kind of thing a row is: its finding's kind, or for a job or an email that it failed. */
export function rowKindOf(row: FindingsRow): string {
  return findingsOf(row).at(0)?.kind ?? row.source;
}

/** A row's kind in words. */
export function rowKindLabel(kind: string): string {
  return isRowSource(kind) ? enumLabel('FindingsRowSource', kind) : enumLabel('ProviderSyncFindingKind', kind as ProviderSyncFindingKind);
}

function isRowSource(kind: string): kind is FindingsRowSource {
  return kind in FindingsRowSource;
}

/** What a row is about: what its finding names, the job by its name, or the email by its name. */
export function rowSubjectOf(row: FindingsRow): string {
  if (row.failedJob !== null) return enumLabel('BackgroundJobType', row.failedJob.type);
  if (row.failedEmail !== null) return enumLabel('EmailTemplateKey', row.failedEmail.templateKey);
  const finding = findingsOf(row).at(0);
  return (finding && syncFindingSubject(finding)) ?? rowKindLabel(rowKindOf(row));
}

/** The line under what a row is about, as a name column draws it. */
type RowDetail = ReturnType<NonNullable<Extract<DataGridColumnType<FindingsRow>, { kind: 'name' }>['detail']>>;

/** Why a row was raised: when its slot's Re-settle is due where one waits, else the finding's reason, the job's error, or the newest email's. */
export function rowDetailOf(row: FindingsRow): RowDetail {
  const finding = findingsOf(row).at(0);
  const resettleQueuedAt = finding?.resettleQueuedAt ?? null;
  if (resettleQueuedAt !== null) return { kind: 'labelledDate', label: displayString('page.rootAdmin.resettleQueuedAt'), value: resettleQueuedAt };
  const text = finding === undefined ? row.failedJob?.lastError ?? row.failedEmail?.newestError ?? null : syncFindingReason(finding);
  return text === null ? null : { kind: 'text', text };
}
