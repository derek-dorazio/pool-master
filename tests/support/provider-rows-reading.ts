/**
 * The Provider table's reads over rows a test hands in (#3383): for a test that stands in for the
 * table, as the services now read their rows each time rather than hold them.
 */
import type { ProviderSettingsRepository } from '@poolmaster/shared/db';
import type { ProviderCode, ProviderSettings } from '@poolmaster/shared/domain';

export type ProviderRowsReading = Pick<ProviderSettingsRepository, 'findAll' | 'findById' | 'findByCode' | 'findEnabled' | 'findIdsByCodes'>;

export function providerRowsReading(rows: readonly ProviderSettings[]): ProviderRowsReading {
  return {
    findAll: () => Promise.resolve([...rows]),
    findById: (id) => Promise.resolve(rows.find((row) => row.id === id) ?? null),
    findByCode: (code) => Promise.resolve(rows.find((row) => row.code === code) ?? null),
    findEnabled: () => Promise.resolve(rows.filter((row) => row.isEnabled).map((row) => ({ ...row, leagues: row.leagues.filter((league) => league.isEnabled) }))),
    findIdsByCodes: (codes: readonly ProviderCode[]) => Promise.resolve(new Map(rows.filter((row) => codes.includes(row.code)).map((row) => [row.code, row.id] as const))),
  };
}
