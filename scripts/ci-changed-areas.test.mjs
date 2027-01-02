import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { classifyChanges, uiBatchViolations } from './ci-changed-areas.mjs';

// #300 — the cases that matter are the ones where skipping would be wrong, so most of these assert
// that something runs rather than that it is skipped.
describe('ci-changed-areas (#300)', () => {
  it('runs the full-season suite for an API, shared-package or season-suite change', () => {
    for (const file of ['packages/core-api/src/modules/events/service.ts', 'packages/shared/domain/match-sides.ts', 'tests/season/journey.ts']) {
      assert.equal(classifyChanges([file]).season, true, file);
    }
  });

  it('skips the full-season suite for a web-app-only, other-test-only or documentation-only change', () => {
    for (const file of ['clients/poolmaster/src/features/leagues/league-detail-page.tsx', 'tests/unit/core-api/provider-game-slate.test.ts', 'docs/CI-AND-QUALITY-GATES.md']) {
      assert.equal(classifyChanges([file]).season, false, file);
    }
  });

  it('runs the full-season suite when a shared build input or an unclassified path changes, or the file list is missing', () => {
    assert.equal(classifyChanges(['.github/workflows/season.yml']).season, true);
    assert.equal(classifyChanges(['a-new-top-level/thing.ts']).season, true);
    assert.equal(classifyChanges([]).season, true);
  });

  it('runs the full-season suite on every code push to main', () => {
    assert.equal(classifyChanges(['clients/poolmaster/src/main.tsx'], { allOrNothing: true }).season, true);
  });

  it('skips every code job for a documentation-only change', () => {
    const r = classifyChanges([
      'docs/CI-AND-QUALITY-GATES.md',
      'plans/146-ci-path-filtered-jobs.md',
      'rules/workflow-rules.md',
      'AGENTS.md',
    ]);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client },
      { code: false, service: false, client: false });
  });

  it('runs the client suites too for a core-api change, because the SDK the web app imports is built from the API\'s routes', () => {
    // #3632: the SDK is built, never committed, so a route change no longer shows up as a
    // changed file under packages/contract. The API's own files are the web app's input.
    const r = classifyChanges(['packages/core-api/src/modules/contests/routes.ts']);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client },
      { code: true, service: true, client: true });
  });

  it('runs the service suites for a test-only change, and not the client ones', () => {
    const r = classifyChanges(['tests/unit/core-api/provider-game-slate.test.ts']);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client },
      { code: true, service: true, client: false });
  });

  it('runs the client suites for a clients/ change, and not the service ones', () => {
    const r = classifyChanges(['clients/poolmaster/src/features/leagues/league-detail-page.tsx']);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client },
      { code: true, service: false, client: true });
  });

  it('runs everything when a dependency changes, because a bump can break any suite', () => {
    for (const file of ['package.json', 'package-lock.json']) {
      const r = classifyChanges([file]);
      assert.deepEqual({ code: r.code, service: r.service, client: r.client },
        { code: true, service: true, client: true }, file);
    }
  });

  it('runs everything when the workflow itself changes, so a CI edit proves itself', () => {
    const r = classifyChanges(['.github/workflows/ci.yml']);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client },
      { code: true, service: true, client: true });
  });

  it('runs everything when a script changes, since the suites execute them', () => {
    const r = classifyChanges(['scripts/merge-service-coverage.mjs']);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client },
      { code: true, service: true, client: true });
  });

  it('runs everything for an unclassified path, so a new directory cannot skip the suites', () => {
    const r = classifyChanges(['infrastructure/terraform/main.tf']);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client },
      { code: true, service: true, client: true });
    assert.match(r.reason, /unclassified/);
  });

  it('runs everything when the file list is empty or missing, since that is not "nothing changed"', () => {
    for (const files of [[], null, undefined]) {
      const r = classifyChanges(files);
      assert.deepEqual({ code: r.code, service: r.service, client: r.client },
        { code: true, service: true, client: true });
    }
  });

  it('does not let one doc file in a code PR suppress the code jobs', () => {
    const r = classifyChanges([
      'docs/CI-AND-QUALITY-GATES.md',
      'tests/unit/core-api/provider-game-slate.test.ts',
    ]);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client },
      { code: true, service: true, client: false });
  });

  it('treats a tests/ change as a service change', () => {
    const r = classifyChanges(['tests/integration/core-api/events.integration.ts']);
    assert.equal(r.service, true);
  });

  it('treats packages/shared as BOTH a service and a client change', () => {
    // shared feeds both tiers: the service imports it directly and the client consumes it through
    // the generated SDK, so a shared change can break either. It was service-only until #303 --
    // a packages/shared/domain change whose run skipped poolmaster-unit-tests. The first
    // qualifying PR found the gap, so this is the regression test for widening it.
    const r = classifyChanges(['packages/shared/domain/contest-scoring.ts']);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client },
      { code: true, service: true, client: true });
  });

  it('runs both tiers for a lint or tsconfig change', () => {
    for (const file of ['eslint.config.js', 'tsconfig.json', 'turbo.json']) {
      const r = classifyChanges([file]);
      assert.deepEqual({ code: r.code, service: r.service, client: r.client },
        { code: true, service: true, client: true }, file);
    }
  });
});

// #778 — a push to main is all-or-nothing: only a documentation-only push skips anything.
describe('ci-changed-areas on a push to main (#778)', () => {
  const areas = (r) => ({ code: r.code, service: r.service, client: r.client });

  it('skips every code job, and so the deploy, for a documentation-only push', () => {
    const r = classifyChanges(['plans/super-bowl-squares.md', 'docs/CI-AND-QUALITY-GATES.md'],
      { allOrNothing: true });
    assert.deepEqual(areas(r), { code: false, service: false, client: false });
  });

  it('runs the client suites too for a service-only push, because main never runs part of the suites', () => {
    const r = classifyChanges(['tests/unit/core-api/provider-game-slate.test.ts'],
      { allOrNothing: true });
    assert.deepEqual(areas(r), { code: true, service: true, client: true });
  });

  it('runs the service suites too for a client-only push', () => {
    const r = classifyChanges(['clients/poolmaster/src/main.tsx'], { allOrNothing: true });
    assert.deepEqual(areas(r), { code: true, service: true, client: true });
  });

  it('runs everything when a docs push also carries code from an earlier, untested commit', () => {
    const r = classifyChanges(['plans/super-bowl-squares.md', 'tests/integration/helpers.ts'],
      { allOrNothing: true });
    assert.deepEqual(areas(r), { code: true, service: true, client: true });
  });

  it('runs everything when the file list could not be built', () => {
    assert.deepEqual(areas(classifyChanges([], { allOrNothing: true })),
      { code: true, service: true, client: true });
  });
});

describe('ci-changed-areas: rule-scanner baselines', () => {
  it('runs only the client suites when a web-app sweep also shrinks a rule baseline', () => {
    const r = classifyChanges([
      'clients/poolmaster/src/features/leagues/league-detail-page.tsx',
      'scripts/text-style-baseline.json',
    ]);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client },
      { code: true, service: false, client: true });
  });

  it('still runs everything when the scanner script beside a baseline changes', () => {
    const r = classifyChanges(['scripts/text-style-baseline.json', 'scripts/check-text-styles.mjs']);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client },
      { code: true, service: true, client: true });
  });

  it('still runs everything when the coverage floors change, since the suites read them', () => {
    const r = classifyChanges(['scripts/coverage-floors.json']);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client },
      { code: true, service: true, client: true });
  });
});

describe('ci-changed-areas: what a rebuilt page carries beside its web-app files', () => {
  it('runs only the client suites when a page also lowers the web baselines and records a raise', () => {
    const r = classifyChanges([
      'clients/poolmaster/src/features/leagues/league-detail-page.tsx',
      'scripts/page-sections-baseline.json',
      'scripts/retired-names.json',
      'scripts/retired-names/4705.json',
      'scripts/dead-exports.json',
      'scripts/baseline-raises.json',
    ]);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client, season: r.season },
      { code: true, service: false, client: true, season: false });
  });

  it('runs only the client suites when a page also changes a test of a script, which all-contract-gates runs anyway', () => {
    const r = classifyChanges(['clients/poolmaster/src/main.tsx', 'scripts/check-page-sections.test.mjs']);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client, season: r.season },
      { code: true, service: false, client: true, season: false });
  });

  it('for now runs the client suites and no service or season suite when a page adds its display strings', () => {
    const r = classifyChanges([
      'clients/poolmaster/src/features/leagues/league-detail-page.tsx',
      'packages/contract/display-strings/en-US.ts',
      'packages/contract/display-strings/display-strings-module.ts',
    ]);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client, season: r.season },
      { code: true, service: false, client: true, season: false });
  });

  it('still runs the service and season suites when any other file of the contract package changes with the display strings', () => {
    const r = classifyChanges(['packages/contract/display-strings/en-US.ts', 'packages/contract/brand.ts']);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client, season: r.season },
      { code: true, service: true, client: true, season: true });
  });

  it('still runs the service and season suites when a display-strings function the API runs changes', () => {
    for (const file of ['slot-label.ts', 'tier-label.ts', 'display-strings-factory.ts']) {
      const r = classifyChanges(['clients/poolmaster/src/main.tsx', `packages/contract/display-strings/${file}`]);
      assert.deepEqual({ service: r.service, season: r.season }, { service: true, season: true }, file);
    }
  });

  it('runs every suite when the documentation page a unit test reads changes alone', () => {
    const r = classifyChanges(['docs/PROVIDER-DOCUMENT-LOADING.md']);
    assert.deepEqual({ code: r.code, service: r.service, client: r.client, season: r.season },
      { code: true, service: true, client: true, season: true });
  });

  it('still refuses display strings in a UI batch pull request, whose quick check runs no service job', () => {
    assert.deepEqual(uiBatchViolations(['clients/poolmaster/src/main.tsx', 'packages/contract/display-strings/en-US.ts']),
      ['packages/contract/display-strings/en-US.ts']);
  });
});

describe('ci-changed-areas: UI batch pull requests', () => {
  it('accepts web-app files, docs and rule baselines', () => {
    assert.deepEqual(uiBatchViolations([
      'clients/poolmaster/src/features/shared/ui/text.tsx',
      'scripts/text-style-baseline.json',
      'rules/ux-rules.md',
    ]), []);
  });

  it('accepts a sweep that lowers the titled-tile baseline, like the other rule baselines', () => {
    assert.deepEqual(uiBatchViolations([
      'clients/poolmaster/src/features/contests/squares-winners.tsx',
      'scripts/titled-tile-baseline.json',
    ]), []);
  });

  it('refuses shared, service, test, script and dependency changes (the web app\'s package.json too), which need the full suites', () => {
    const refused = [
      'packages/contract/brand.ts',
      'packages/core-api/src/index.ts',
      'tests/integration/helpers.ts',
      'scripts/check-text-styles.mjs',
      'package-lock.json',
      '.github/workflows/ci.yml',
      'infrastructure/terraform/main.tf',
      'clients/poolmaster/package.json',
    ];
    assert.deepEqual(uiBatchViolations(['clients/poolmaster/src/main.tsx', ...refused]), refused);
  });

  it('refuses a pull request whose file list could not be built', () => {
    assert.deepEqual(uiBatchViolations([]), ['(no file list)']);
  });
});
