import { ProviderCode, providerRowOf, type ProviderRowRef } from '@poolmaster/shared/domain';
import { balldontlieTestProvider } from '../../support/balldontlie-provider-rows';
import { buildProviderMapping } from '../../factories';

/** Compiles only when `value` is a ProviderRowRef; each refusal below is checked by `tsc`, not at run time. */
function accepts(value: ProviderRowRef): ProviderRowRef {
  return value;
}

describe('a Provider row is named by its row reference, never by a bare id or code (#3421)', () => {
  it('refuses at compile time a row id string or a ProviderCode where the findings questions take a Provider row', () => {
    // @ts-expect-error A bare string could be a row id, a source id or any other id: the row reference names it.
    accepts('0b3c1f9e-6d1a-4c55-9a5e-2f1d8e7c6b40');
    // @ts-expect-error A ProviderCode names the adapter, not the row a finding is raised under.
    accepts(ProviderCode.BALLDONTLIE);
    // @ts-expect-error A row id with no code is not a Provider row: any row has an id.
    accepts({ id: '0b3c1f9e-6d1a-4c55-9a5e-2f1d8e7c6b40' });
    expect(true).toBe(true);
  });

  it('accepts a Provider row as read, and reads the row a provider mapping names with its id and code', () => {
    const row = balldontlieTestProvider();
    const mapping = buildProviderMapping({ providerCode: ProviderCode.POOLMASTER, providerRowId: 'provider-row-1' });

    expect(accepts(row)).toBe(row);
    expect(providerRowOf(mapping)).toEqual({ id: 'provider-row-1', code: ProviderCode.POOLMASTER });
  });
});
