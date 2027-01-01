import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AccessRole, type DeliveryVerifier } from '../../../packages/core-api/src/plugins/route-access';
import { authGuard } from '../../../packages/core-api/src/plugins/auth-guard';
import { globalErrorHandler, sendError } from '../../../packages/core-api/src/core/error-handler';
import { buildTestFastify } from '../../support/test-fastify';
import { TEST_JWT_CREDENTIAL } from '../../support/system-config';

// #3161 — a WEBHOOK_SIGNED route names the verifier that checks a delivery's signature, and the
// auth guard runs it, after the body is parsed and before its schema, so no handler checks its
// own signature and an unsigned caller learns nothing about the body's shape.

/** A stand-in signature: the `x-signature` header must be `signed`. Records the body it was shown. */
function headerVerifier(seen: unknown[]): DeliveryVerifier {
  return {
    async verify(request: FastifyRequest, reply: FastifyReply): Promise<void> {
      seen.push(request.body);
      if (request.headers['x-signature'] === 'signed') return;
      await sendError(reply, 403, 'PROVIDER_WEBHOOK_UNVERIFIED', 'Not signed.');
    },
  };
}

async function buildApp(): Promise<{ app: FastifyInstance; seen: unknown[]; handled: unknown[] }> {
  const seen: unknown[] = [];
  const handled: unknown[] = [];
  const app = buildTestFastify();
  app.setErrorHandler(globalErrorHandler);
  await app.register(authGuard, { jwtSecret: TEST_JWT_CREDENTIAL });
  app.post('/deliveries', {
    access: { roles: [AccessRole.WEBHOOK_SIGNED], verify: headerVerifier(seen) },
    schema: { body: { type: 'object', required: ['event'], properties: { event: { type: 'string' } } } },
  }, async (request) => {
    handled.push(request.body);
    return { received: true };
  });
  await app.ready();
  return { app, seen, handled };
}

describe('auth guard checks a signed delivery with its route\'s verifier', () => {
  let app: FastifyInstance;
  let seen: unknown[];
  let handled: unknown[];

  beforeEach(async () => {
    ({ app, seen, handled } = await buildApp());
  });

  afterEach(async () => {
    await app.close();
  });

  it('refuses an unsigned delivery with the verifier\'s 403, and the handler never runs', async () => {
    const response = await app.inject({ method: 'POST', url: '/deliveries', payload: { event: 'game.ended' } });

    expect(response.statusCode).toBe(403);
    expect(response.json<{ error: { code: string } }>().error.code).toBe('PROVIDER_WEBHOOK_UNVERIFIED');
    expect(handled).toEqual([]);
  });

  it('refuses an unsigned delivery whose body breaks the schema with 403, not 400, so its shape stays hidden', async () => {
    const response = await app.inject({ method: 'POST', url: '/deliveries', payload: { other: 1 } });

    expect(response.statusCode).toBe(403);
    expect(handled).toEqual([]);
  });

  it('shows the verifier the parsed body, then validates a signed one: a bad shape answers 400, a good one reaches the handler', async () => {
    const badShape = await app.inject({ method: 'POST', url: '/deliveries', headers: { 'x-signature': 'signed' }, payload: { other: 1 } });
    const good = await app.inject({ method: 'POST', url: '/deliveries', headers: { 'x-signature': 'signed' }, payload: { event: 'game.ended' } });

    expect(badShape.statusCode).toBe(400);
    expect(good.statusCode).toBe(200);
    expect(seen).toEqual([{ other: 1 }, { event: 'game.ended' }]);
    expect(handled).toEqual([{ event: 'game.ended' }]);
  });
});
