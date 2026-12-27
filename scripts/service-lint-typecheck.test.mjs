import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parse } from 'yaml';

// #3674: the service lint passes, the typecheck and the parts of the tests typecheck run as
// parallel jobs, and the required check `service-lint-typecheck` is green only when all of them
// are. docs/CI-AND-QUALITY-GATES.md.
const workflow = parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'));
const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts;
const jobs = workflow.jobs;
const runs = (job) => job.steps.map((step) => step.run).filter(Boolean);

/** The aggregate's check, run as the runner runs it, with the three jobs' results. */
function aggregateWith(lint, typecheck, typecheckTests) {
  const [script] = runs(jobs['service-lint-typecheck']);
  return spawnSync('bash', ['-e', '-c', script], { env: { ...process.env, LINT: lint, TYPECHECK: typecheck, TYPECHECK_TESTS: typecheckTests }, encoding: 'utf8' }).status;
}

describe('service lint and typecheck jobs (#3674)', () => {
  it('lints in CI every pass the local lint:service runs, and no other, each pass as its own job', () => {
    const localPasses = [...scripts['lint:service'].matchAll(/npm run -s lint:service:([a-z-]+)/g)].map(([, pass]) => pass);
    assert.deepEqual(jobs['service-lint'].strategy.matrix.pass, localPasses);
    assert.equal(jobs['service-lint'].strategy['fail-fast'], false);
    assert.ok(runs(jobs['service-lint']).includes('npm run lint:service:${{ matrix.pass }}'));
    for (const pass of localPasses) assert.match(scripts[`lint:service:${pass}`], /--max-warnings 0/);
  });

  it('typechecks the service packages and the browser specs in the typecheck job', () => {
    assert.deepEqual(runs(jobs['service-typecheck']), ['npm ci', 'npx prisma generate --schema=packages/core-api/prisma/schema.prisma', 'npm run build --workspace @poolmaster/shared', 'npm run typecheck:service', 'npm run typecheck:e2e']);
  });

  it('typechecks in CI every part of tests/ the local typecheck:tests checks, and no other, each part as its own job', () => {
    const localParts = [...scripts['typecheck:tests'].matchAll(/npm run -s typecheck:tests:([a-z-]+)/g)].map(([, part]) => part);
    assert.deepEqual(jobs['service-typecheck-tests'].strategy.matrix.part, localParts);
    assert.equal(jobs['service-typecheck-tests'].strategy['fail-fast'], false);
    assert.ok(runs(jobs['service-typecheck-tests']).includes('npm run typecheck:tests:${{ matrix.part }}'));
    for (const part of localParts) assert.ok(scripts[`typecheck:tests:${part}`].endsWith(`tsc --noEmit --project tests/tsconfig.${part}.json`));
  });

  it('fails the required check unless every lint pass and every typecheck succeeded, and runs it when one failed or the run was cancelled', () => {
    const aggregate = jobs['service-lint-typecheck'];
    for (const job of ['service-lint', 'service-typecheck', 'service-typecheck-tests']) assert.ok(aggregate.needs.includes(job), job);
    // always(), not !cancelled(): a required check skipped on a cancelled run would count as passing.
    assert.match(String(aggregate.if), /^\$\{\{ always\(\) && /);
    assert.equal(aggregateWith('success', 'success', 'success'), 0);
    for (const results of [['failure', 'success', 'success'], ['success', 'failure', 'success'], ['success', 'success', 'failure'], ['cancelled', 'success', 'success'], ['success', 'skipped', 'success'], ['success', 'success', 'skipped'], ['skipped', 'skipped', 'skipped']]) {
      assert.notEqual(aggregateWith(...results), 0, `lint, typecheck and tests typecheck passed the check with ${results.join(', ')}`);
    }
  });
});
