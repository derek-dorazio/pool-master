import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

/**
 * #3172 — every scheduled workflow is watched by the scheduled-run alarm, so a new one cannot be
 * added that fails unseen. GitHub's `workflow_run` trigger names the workflows it watches; it has
 * no wildcard, so the list and the workflows are compared here.
 */
const WORKFLOWS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.github/workflows');
const ALARM = 'scheduled-run-alarm.yml';

function readWorkflows() {
  return readdirSync(WORKFLOWS)
    .filter((file) => file.endsWith('.yml') || file.endsWith('.yaml'))
    .map((file) => ({ file, workflow: parse(readFileSync(path.join(WORKFLOWS, file), 'utf8')) }));
}

describe('scheduled-run alarm', () => {
  it('watches every workflow that runs on a schedule, by its name, and nothing else', () => {
    const workflows = readWorkflows();
    const scheduled = workflows
      .filter(({ workflow }) => workflow.on?.schedule !== undefined)
      .map(({ workflow }) => workflow.name)
      .sort();
    const alarm = workflows.find(({ file }) => file === ALARM)?.workflow;
    assert.ok(alarm, `${ALARM} is missing`);
    assert.ok(scheduled.length > 0, 'found no scheduled workflow, so the comparison proves nothing');
    assert.deepEqual([...alarm.on.workflow_run.workflows].sort(), scheduled);
  });
});
