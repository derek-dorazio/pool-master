/**
 * A failure the API does not expect, such as the database refusing a write, answers 500
 * INTERNAL_ERROR with the generic message: the database's own words stay in the log.
 */
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { messageOf } from '../../support/api-error-definitions';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const PROBE = `Outage probe ${randomUUID().slice(0, 8)}`;
const FAULT = 'probe fault: relation storage offline';

describe('an unexpected failure', () => {
  beforeAll(async () => {
    // The database refuses this test's league, and only it: a stand-in for an outage mid-request.
    await getPrisma().$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION outage_probe_refuse() RETURNS trigger AS $$
      BEGIN
        IF NEW.name LIKE '${PROBE}%' THEN RAISE EXCEPTION '${FAULT}'; END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await getPrisma().$executeRawUnsafe('CREATE TRIGGER outage_probe BEFORE INSERT ON leagues FOR EACH ROW EXECUTE FUNCTION outage_probe_refuse()');
  });
  afterAll(async () => {
    await getPrisma().$executeRawUnsafe('DROP TRIGGER IF EXISTS outage_probe ON leagues');
    await getPrisma().$executeRawUnsafe('DROP FUNCTION IF EXISTS outage_probe_refuse()');
  });

  it('answers 500 INTERNAL_ERROR, kind INTERNAL, with the code\'s fixed message, not the database\'s, and writes no league', async () => {
    const user = await createTestUser({ displayName: 'Outage Probe Commissioner' });

    const res = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: user.headers,
      payload: buildCreateLeaguePayload(PROBE),
    });

    expect(res.statusCode).toBe(500);
    expect(zErrorEnvelope.parse(res.json()).error).toEqual({ code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: messageOf('INTERNAL_ERROR') });
    expect(res.body).not.toContain('probe fault');
    expect(await getPrisma().league.count({ where: { name: { startsWith: PROBE } } })).toBe(0);
  });
});
