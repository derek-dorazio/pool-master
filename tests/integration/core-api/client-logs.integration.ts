import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ClientLogBatch } from '@poolmaster/shared/dto';
import { setIntegrationFirstRootAdminSignIn } from '../helpers';

// The web app's log batches (#2687): the public route takes a batch and answers 204, refuses one
// over its size cap with 400 CLIENT_LOG_BATCH_TOO_LARGE, and refuses an address over its
// per-minute limit with 429 CLIENT_LOG_RATE_LIMITED. Each test sends from an address of its own,
// so the in-memory limit of one never reaches another.

const RATE_LIMIT_PER_MINUTE = 60;
const MAX_BATCH_BYTES = 64 * 1024;

const savedEnv = { ...process.env };
let app: FastifyInstance;

// The real app (`buildApp`), as the deployed task runs it: the client log route is registered there.
beforeAll(async () => {
  Object.assign(process.env, {
    JWT_SECRET: process.env.JWT_SECRET ?? 'integration-client-logs-jwt-secret',
    POOLMASTER_ENVIRONMENT: 'test',
    APP_BASE_URL: 'http://localhost:5173',
    AUTO_START_SCHEDULER: 'false',
    // Importing the entry point would otherwise start a listening server.
    POOLMASTER_DISABLE_AUTO_START: 'true',
  });
  delete process.env['SYSTEM_CONFIG_REQUEST_LIMITS_GUARDED_PER_MINUTE'];
  setIntegrationFirstRootAdminSignIn('client-logs');
  const { buildApp } = await import('../../../packages/core-api/src/index');
  app = buildApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  process.env = { ...savedEnv };
});

function batch(entryData: string = 'ok'): ClientLogBatch {
  return {
    schemaVersion: 1,
    clientTraceId: randomUUID(),
    webappVersion: 'integration',
    userAgent: 'jest',
    entries: [{ level: 'info', action: 'integration.clientLog', ts: new Date().toISOString(), data: { note: entryData } }],
  };
}

function send(remoteAddress: string, payload: ClientLogBatch) {
  return app.inject({ method: 'POST', url: '/api/v1/client-logs/', remoteAddress, payload });
}

describe('Client log ingest (#2687)', () => {
  it('takes a batch with 204 and refuses one over its size cap with 400 CLIENT_LOG_BATCH_TOO_LARGE', async () => {
    const accepted = await send('198.51.100.71', batch());
    const tooLarge = await send('198.51.100.72', batch('x'.repeat(MAX_BATCH_BYTES)));

    expect(accepted.statusCode).toBe(204);
    expect(tooLarge.statusCode).toBe(400);
    expect(tooLarge.json()).toMatchObject({ error: { code: 'CLIENT_LOG_BATCH_TOO_LARGE' } });
  });

  it('refuses an address its next batch past the per-minute limit with 429 CLIENT_LOG_RATE_LIMITED, and still takes another address\'s', async () => {
    const statuses: number[] = [];
    for (let sent = 0; sent < RATE_LIMIT_PER_MINUTE; sent += 1) statuses.push((await send('198.51.100.73', batch())).statusCode);

    const over = await send('198.51.100.73', batch());
    const other = await send('198.51.100.74', batch());

    expect(statuses).toEqual(Array(RATE_LIMIT_PER_MINUTE).fill(204));
    expect(over.statusCode).toBe(429);
    expect(over.json()).toMatchObject({ error: { code: 'CLIENT_LOG_RATE_LIMITED' } });
    expect(other.statusCode).toBe(204);
  });
});
