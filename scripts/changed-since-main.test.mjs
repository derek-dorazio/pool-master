import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { changedArg, DEFAULT_BASE } from './changed-since-main.mjs';

describe('changed-since-main', () => {
  it('reads no local mode when --changed is absent', () => {
    assert.equal(changedArg(['coverage/x.json']), null);
  });

  it('diffs against origin/main when --changed names no ref', () => {
    assert.equal(changedArg(['--changed', 'coverage/x.json']), DEFAULT_BASE);
  });

  it('diffs against the ref --changed=<ref> names', () => {
    assert.equal(changedArg(['--changed=main']), 'main');
  });
});
