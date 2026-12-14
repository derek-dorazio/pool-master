import type { DataGridOption } from '@/features/shared/ui';

/** A Status column's filter choices over the API's own on/off flag, in Manage's words. */
export const ON_OFF_OPTIONS: readonly DataGridOption[] = [
  { value: String(true), label: 'On' },
  { value: String(false), label: 'Off' },
];
