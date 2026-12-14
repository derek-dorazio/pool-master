/**
 * The platform always keeps one active root admin, even when the last two take each other out at
 * the same moment. Each write that removes a root admin checks the rule inside its own
 * transaction, behind a lock on the active root admins' rows, so the second writer counts after
 * the first commits and is refused with 409 `ACCOUNT_LAST_ROOT_ADMIN` (not a deadlock or a 500).
 *
 * Integration suites share one database and run one file at a time (`maxWorkers: 1`), and other
 * suites leave root admins behind. To make two root admins the last ones, each test suspends every
 * other active root admin first, and the file makes them all active again when it ends.
 */
import { expect } from '@jest/globals';
import type { LightMyRequestResponse } from 'fastify';
import type { ErrorEnvelope } from '@poolmaster/shared/dto';
import { UserStatus } from '@poolmaster/shared/domain';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  type TestUserResult,
} from '../helpers';

/** Every root admin this file suspended, to make active again when it ends. */
const setAside: string[] = [];

beforeAll(() => setupIntegrationTests());

afterAll(async () => {
  await getPrisma().user.updateMany({ where: { id: { in: setAside } }, data: { status: UserStatus.ACTIVE } });
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** The last two active root admins; every other root admin is suspended, then put back. */
async function lastTwoRootAdmins(label: string) {
  const others = await getPrisma().user.findMany({ where: { isRootAdmin: true, status: UserStatus.ACTIVE }, select: { id: true } });
  setAside.push(...others.map((user) => user.id));
  await getPrisma().user.updateMany({ where: { id: { in: others.map((user) => user.id) } }, data: { status: UserStatus.SUSPENDED } });
  const first = await createTestUser({ lastName: `${label}One`, isRootAdmin: true });
  const second = await createTestUser({ lastName: `${label}Two`, isRootAdmin: true });
  return { first, second };
}

function suspend(headers: Record<string, string>, userId: string) {
  return getApp().inject({ method: 'PUT', url: `/api/v1/users/${userId}/status`, headers, payload: { status: UserStatus.SUSPENDED } });
}

/** Takes the role away in the one profile save a root admin makes for another user (#3132). */
function demote(headers: Record<string, string>, target: TestUserResult['user']) {
  return getApp().inject({
    method: 'PUT',
    url: `/api/v1/users/${target.id}/profile`,
    headers,
    payload: { email: target.email, firstName: target.firstName, lastName: target.lastName, isRootAdmin: false },
  });
}

async function activeRootAdmins(ids: string[]): Promise<number> {
  return getPrisma().user.count({ where: { id: { in: ids }, isRootAdmin: true, status: UserStatus.ACTIVE } });
}

/** One of the two writes wins; the other is refused as the last root admin, not as an error. */
function expectOneWinnerAndOneRefusal(responses: LightMyRequestResponse[]) {
  const statuses = responses.map((response) => response.statusCode).sort((a, b) => a - b);
  expect(statuses).toEqual([200, 409]);
  const refused = responses.find((response) => response.statusCode === 409);
  expect(refused?.json<ErrorEnvelope>().error.code).toBe('ACCOUNT_LAST_ROOT_ADMIN');
}

describe('the last two root admins removing each other at the same moment', () => {
  it('lets one suspension through and refuses the other with 409, leaving one active root admin', async () => {
    const { first, second } = await lastTwoRootAdmins('SuspendRace');

    const responses = await Promise.all([
      suspend(first.headers, second.user.id),
      suspend(second.headers, first.user.id),
    ]);

    expectOneWinnerAndOneRefusal(responses);
    expect(await activeRootAdmins([first.user.id, second.user.id])).toBe(1);
  });

  it('lets one of a demotion and a suspension through and refuses the other with 409, leaving one active root admin', async () => {
    const { first, second } = await lastTwoRootAdmins('DemoteRace');

    const responses = await Promise.all([
      demote(first.headers, second.user),
      suspend(second.headers, first.user.id),
    ]);

    expectOneWinnerAndOneRefusal(responses);
    expect(await activeRootAdmins([first.user.id, second.user.id])).toBe(1);
  });
});
