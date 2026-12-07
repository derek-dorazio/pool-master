import { describe, expect, it } from 'vitest';

import { isAtOrUnder } from './route-paths';

describe('isAtOrUnder', () => {
  it('holds for the path itself and its sub-pages, but not for a sibling sharing its prefix', () => {
    expect(isAtOrUnder('/leagues/abc/admin', '/leagues/abc/admin')).toBe(true);
    expect(isAtOrUnder('/leagues/abc/admin/teams', '/leagues/abc/admin')).toBe(true);
    expect(isAtOrUnder('/leagues/abc/administrators', '/leagues/abc/admin')).toBe(false);
  });
});
