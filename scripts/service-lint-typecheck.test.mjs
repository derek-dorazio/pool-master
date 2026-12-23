import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parse } from 'yaml';

// #3674: the service lint passes and the typechecks run as parallel jobs, and the required check
// `service-lint-typecheck` is green only when all of them are. docs/CI-AND-QUALITY-GATES.md.
const workflow = parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'));
const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts;
const jobs = workflow.jobs;
const runs = (job) => job.steps.map((step) => step.run).filter(Boolean);

/** The aggregate's check, run as the runner runs it, with the two jobs' results. */
function aggregateWith(lint, typecheck) {
  const [script] = runs(jobs['service-lint-typecheck']);
  return spawnSync('bash', ['-e', '-c', script], { env: { ...process.env, LINT: lint, TYPECHECK: typecheck }, encoding: 'utf8' }).status;
}

describe('service lint and typecheck jobs (#3674)', () => {
  it('lints in CI every pass the local lint:service runs, and no other, each pass as its own job', () => {
    const localPasses = [...scripts['lint:service'].matchAll(/npm run -s lint:service:([a-z-]+)/g)].map(([, pass]) => pass);
    assert.deepEqual(jobs['service-lint'].strategy.matrix.pass, localPasses);
    assert.equal(jobs['service-lint'].strategy['fail-fast'], false);
    assert.ok(runs(jobs['service-lint']).includes('npm run lint:service:${{ matrix.pass }}'));
    for (const pass of localPasses) assert.match(scripts[`lint:service:${pass}`], /--max-warnings 0/);
  });

  it('typechecks the service packages, the tests and the browser specs in the typecheck job', () => {
    assert.deepEqual(runs(jobs['service-typecheck']), ['npm ci', 'npx prisma generate --schema=packages/core-api/prisma/schema.prisma', 'npm run build --workspace @poolmaster/shared', 'npm run typecheck:service', 'npm run typecheck:tests', 'npm run typecheck:e2e']);
  });

  it('fails the required check unless every lint pass and the typecheck job succeeded, and runs it when one failed or the run was cancelled', () => {
    const aggregate = jobs['service-lint-typecheck'];
    assert.ok(aggregate.needs.includes('service-lint') && aggregate.needs.includes('service-typecheck'));
    // always(), not !cancelled(): a required check skipped on a cancelled run would count as passing.
    assert.match(String(aggregate.if), /^\$\{\{ always\(\) && /);
    assert.equal(aggregateWith('success', 'success'), 0);
    for (const [lint, typecheck] of [['failure', 'success'], ['success', 'failure'], ['cancelled', 'success'], ['success', 'skipped'], ['skipped', 'skipped']]) {
      assert.notEqual(aggregateWith(lint, typecheck), 0, `lint ${lint} and typecheck ${typecheck} passed the check`);
    }
  });
});
