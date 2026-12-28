/**
 * A typed double of the Provider table's reads (#3383), answering the rows a test scripts. It
 * filters nothing: `findAll` answers `rows` as given, and `findEnabled` answers `enabled` as given
 * (the rows themselves when a test scripts none), so a test that needs a switched-off provider or
 * league left out scripts the enabled rows itself. The lookups by id and code read the scripted rows.
 */
import type { ProviderSettingsRepository } from '@poolmaster/shared/db';
import type { ProviderCode, ProviderSettings } from '@poolmaster/shared/domain';

export type ProviderRowsReading = Pick<ProviderSettingsRepository, 'findAll' | 'findById' | 'findRowByCode' | 'findByCode' | 'findEnabled' | 'findIdsByCodes'>;

export function providerRowsReading(rows: readonly ProviderSettings[], scripted: { enabled?: readonly ProviderSettings[] } = {}): ProviderRowsReading {
  return {
    findAll: () => Promise.resolve([...rows]),
    findById: (id) => Promise.resolve(rows.find((row) => row.id === id) ?? null),
    findRowByCode: (code) => Promise.resolve(rows.find((row) => row.code === code) ?? null),
    findByCode: (code) => Promise.resolve(rows.find((row) => row.code === code) ?? null),
    findEnabled: () => Promise.resolve([...(scripted.enabled ?? rows)]),
    findIdsByCodes: (codes: readonly ProviderCode[]) => Promise.resolve(new Map(rows.filter((row) => codes.includes(row.code)).map((row) => [row.code, row.id] as const))),
  };
}
