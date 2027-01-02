import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parse } from 'yaml';

// The service lint passes run as the steps of one job and the typechecks as the steps of another,
// and the required check `service-lint-typecheck` is green only when both jobs are.
// docs/CI-AND-QUALITY-GATES.md.
const workflow = parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'));
const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts;
const jobs = workflow.jobs;
const runs = (job) => job.steps.map((step) => step.run).filter(Boolean);

/** The aggregate's check, run as the runner runs it, with the two jobs' results. */
function aggregateWith(lint, typecheck) {
  const [script] = runs(jobs['service-lint-typecheck']);
  return spawnSync('bash', ['-e', '-c', script], { env: { ...process.env, LINT: lint, TYPECHECK: typecheck }, encoding: 'utf8' }).status;
}

/** The steps that do the job's checking: those after the set-up step. */
const checkSteps = (job) => job.steps.slice(job.steps.findIndex((step) => step.id === 'setup') + 1).filter((step) => step.if !== '${{ always() }}');
const RUNS_AFTER_A_FAILED_STEP = "${{ !cancelled() && steps.setup.outcome == 'success' }}";

describe('service lint and typecheck jobs', () => {
  it('lints in CI every pass the local lint:service runs, and no other, each pass as its own step in that order', () => {
    const localPasses = [...scripts['lint:service'].matchAll(/npm run -s lint:service:([a-z-]+)/g)].map(([, pass]) => pass);
    assert.deepEqual(checkSteps(jobs['service-lint']).map((step) => step.run), localPasses.map((pass) => `npm run lint:service:${pass}`));
    for (const pass of localPasses) assert.match(scripts[`lint:service:${pass}`], /--max-warnings 0/);
  });

  it('typechecks the service packages, the browser specs and every part of tests/ the local typecheck:tests checks, each as its own step', () => {
    const localParts = [...scripts['typecheck:tests'].matchAll(/npm run -s typecheck:tests:([a-z-]+)/g)].map(([, part]) => part);
    assert.deepEqual(checkSteps(jobs['service-typecheck']).map((step) => step.run), ['npm run typecheck:service', 'npm run typecheck:e2e', ...localParts.map((part) => `npm run typecheck:tests:${part}`)]);
    for (const part of localParts) assert.ok(scripts[`typecheck:tests:${part}`].endsWith(`tsc --noEmit --project tests/tsconfig.${part}.json`));
  });

  it('runs every lint pass and every typecheck step even when an earlier one failed, and names each result in the job summary', () => {
    for (const name of ['service-lint', 'service-typecheck']) {
      const steps = checkSteps(jobs[name]);
      for (const step of steps) assert.equal(step.if, RUNS_AFTER_A_FAILED_STEP, `${name}: ${step.run}`);
      const summary = jobs[name].steps.at(-1);
      assert.equal(summary.if, '${{ always() }}');
      assert.deepEqual(Object.values(summary.env), steps.map((step) => `\${{ steps.${step.id}.outcome }}`), name);
    }
  });

  it('fails the required check unless the lint job and the typecheck job succeeded, and runs it when one failed or the run was cancelled', () => {
    const aggregate = jobs['service-lint-typecheck'];
    for (const job of ['service-lint', 'service-typecheck']) assert.ok(aggregate.needs.includes(job), job);
    // always(), not !cancelled(): a required check skipped on a cancelled run would count as passing.
    assert.match(String(aggregate.if), /^\$\{\{ always\(\) && /);
    assert.equal(aggregateWith('success', 'success'), 0);
    for (const results of [['failure', 'success'], ['success', 'failure'], ['cancelled', 'success'], ['success', 'skipped'], ['skipped', 'skipped']]) {
      assert.notEqual(aggregateWith(...results), 0, `lint and typecheck passed the check with ${results.join(', ')}`);
    }
  });

  it('starts the three service build jobs without waiting for lint, and still holds publishing behind lint', () => {
    for (const name of ['service-build', 'service-image-smoke', 'service-mock-provider-build']) {
      assert.deepEqual(jobs[name].needs, ['contract-output', 'changes'], name);
    }
    assert.ok(jobs['deploy-publish-images'].needs.includes('service-lint-typecheck'));
  });
});
