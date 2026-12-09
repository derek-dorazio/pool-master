import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { codeWithoutComments, findUntestedRules, isNamed, readErrorCodes, readFindingKinds } from './check-untested-rules.mjs';

describe('readErrorCodes and readFindingKinds', () => {
  it('reads the refusal codes and the finding kinds from their declarations', () => {
    assert.deepEqual(readErrorCodes("export const API_ERROR_CODES = [\n  'A_CODE',\n  'B_CODE',\n] as const;"), ['A_CODE', 'B_CODE']);
    assert.deepEqual(readFindingKinds("export const ProviderSyncFindingKind = {\n  /** x */\n  GAMES_UNPLACED: 'GAMES_UNPLACED',\n} as const;"), ['GAMES_UNPLACED']);
  });
});

describe('isNamed', () => {
  it('counts a code named as a string or a member, and not inside a longer code', () => {
    assert.equal(isNamed('MATCH_NOT_FOUND', "expect(body.code).toBe('MATCH_NOT_FOUND')"), true);
    assert.equal(isNamed('GAMES_UNPLACED', 'kind: ProviderSyncFindingKind.GAMES_UNPLACED'), true);
    assert.equal(isNamed('MATCH_NOT_FOUND', "toBe('BRACKET_MATCH_NOT_FOUND')"), false);
  });
});

describe('findUntestedRules', () => {
  it('lists the refusal codes and finding kinds no test names', () => {
    const result = findUntestedRules({ errorCodes: ['A_CODE', 'B_CODE'], findingKinds: ['C_KIND'], testText: "toBe('A_CODE')" });
    assert.deepEqual(result, ['error:B_CODE', 'finding:C_KIND']);
  });
});

describe('codeWithoutComments', () => {
  it('drops a code named only in a line or block comment, so it does not count as asserted', () => {
    const code = codeWithoutComments("// ZZ_PROBE_CODE\n/* ZZ_OTHER_CODE */\nexpect(body.code).toBe('LEAGUE_NOT_FOUND');");
    assert.equal(isNamed('ZZ_PROBE_CODE', code), false);
    assert.equal(isNamed('ZZ_OTHER_CODE', code), false);
    assert.equal(isNamed('LEAGUE_NOT_FOUND', code), true);
  });
});
