/**
 * What one core-api task does (#1186): CORE_API_ROLE picks serving requests, the background
 * work, or both, and a task with a role it does not know refuses to start.
 */
import { readSystemConfig } from '../../../packages/core-api/src/core/config';
import { TaskRole, taskRolePlan } from '../../../packages/core-api/src/core/task-role';

const roleOf = (env: { CORE_API_ROLE?: string }) =>
  readSystemConfig({ POOLMASTER_ENVIRONMENT: 'test', JWT_SECRET: 'a-secret-long-enough-to-sign-with', DATABASE_URL: 'postgresql://no-database.test/none', ...env }).deployment.role;

describe('task role', () => {
  it('runs everything in one process when CORE_API_ROLE is unset or blank, as QA and local dev do', () => {
    expect(roleOf({})).toBe(TaskRole.ALL);
    expect(roleOf({ CORE_API_ROLE: '  ' })).toBe(TaskRole.ALL);
  });

  it('reads each named role, ignoring surrounding spaces', () => {
    expect(roleOf({ CORE_API_ROLE: 'all' })).toBe(TaskRole.ALL);
    expect(roleOf({ CORE_API_ROLE: ' api ' })).toBe(TaskRole.API);
    expect(roleOf({ CORE_API_ROLE: 'worker' })).toBe(TaskRole.WORKER);
  });

  it('refuses a role it does not know, so a mistyped deployment fails at startup instead of running no jobs', () => {
    expect(() => roleOf({ CORE_API_ROLE: 'Worker' })).toThrow('CORE_API_ROLE "Worker" must be one of all, api, worker.');
  });

  it('runs the background work on an all-in-one task and a worker, and not on an API-only task', () => {
    expect(taskRolePlan(TaskRole.ALL)).toEqual({ runsBackgroundWork: true });
    expect(taskRolePlan(TaskRole.API)).toEqual({ runsBackgroundWork: false });
    expect(taskRolePlan(TaskRole.WORKER)).toEqual({ runsBackgroundWork: true });
  });
});
