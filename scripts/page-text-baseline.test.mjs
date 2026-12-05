import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import tseslintParser from '@typescript-eslint/parser';
import { ESLint } from 'eslint';

import poolmaster from '../eslint-rules/index.mjs';

const BASELINE = Object.entries(JSON.parse(readFileSync(new URL('../eslint-rules/page-text-baseline.json', import.meta.url), 'utf8')))
  .filter(([key]) => !key.startsWith('$'));

describe('no-inline-page-text baseline (#1962)', () => {
  it('counts exactly the English strings each listed page file still types, so a moved string lowers its entry', async () => {
    const eslint = new ESLint({
      overrideConfigFile: true,
      overrideConfig: [{
        files: ['**/*.tsx'],
        languageOptions: { parser: tseslintParser, parserOptions: { ecmaFeatures: { jsx: true } } },
        plugins: { poolmaster },
        rules: { 'poolmaster/no-inline-page-text': 'error' },
      }],
    });
    for (const [file, count] of BASELINE) {
      assert.ok(existsSync(file), `${file} is listed but no longer exists; remove it from the baseline`);
      const [result] = await eslint.lintFiles([file]);
      const found = result.messages.filter((message) => message.ruleId === 'poolmaster/no-inline-page-text').length;
      assert.equal(found, count, `${file} types ${found} English strings and the baseline lists ${count}; lower its entry (delete it at 0)`);
    }
  });
});
