import { describe, expect, it } from 'vitest';
import { oneLeaguePath } from './one-league-path';

const paths = { one: ({ code }: { code: string }) => `/league/${code}`, otherwise: '/choose' };

describe('oneLeaguePath', () => {
  it('goes straight to the only league there is', () => {
    expect(oneLeaguePath([{ code: 'DAWGS' }], paths)).toBe('/league/DAWGS');
  });

  it('goes to the page where a league is chosen when there are several, or none', () => {
    expect(oneLeaguePath([{ code: 'DAWGS' }, { code: 'CATS' }], paths)).toBe('/choose');
    expect(oneLeaguePath([], paths)).toBe('/choose');
  });
});
