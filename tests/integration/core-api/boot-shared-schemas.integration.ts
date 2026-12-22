/**
 * #2555: core-api registers the shared DTO components once, on the root instance.
 *
 * Every route module also registers them so it can be built on its own, but on the real app the
 * root's copy must already be there: otherwise each module converts every component again and
 * gets its own schema compilers, and boot on QA's quarter-vCPU task took about 150 s.
 */
import { expect } from '@jest/globals';
import type { FastifyInstance } from 'fastify';
import { registeredSchemas } from '@poolmaster/shared/dto/schema-registry';
import { setupIntegrationTests, teardownIntegrationTests, setIntegrationFirstRootAdminSignIn } from '../helpers';

let app: FastifyInstance | undefined;

beforeAll(async () => {
  await setupIntegrationTests();
  // Importing the entry point would otherwise start a listening server.
  process.env.POOLMASTER_DISABLE_AUTO_START = 'true';
  setIntegrationFirstRootAdminSignIn('boot-shared-schemas');
  const { buildApp } = await import('../../../packages/core-api/src/index');
  app = buildApp();
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await teardownIntegrationTests();
});

describe('core-api shared DTO components', () => {
  it('registers every shared component on the root instance, so route modules reuse it rather than add their own', () => {
    const names = registeredSchemas().map(({ name }) => name);
    const missing = names.filter((name) => app?.getSchema(name) === undefined);

    expect(names.length).toBeGreaterThan(0);
    expect(missing).toEqual([]);
  });
});
