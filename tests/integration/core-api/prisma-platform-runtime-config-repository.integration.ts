/**
 * The platform runtime config repository against Postgres: a setting's recent changes.
 */
import { randomUUID } from 'node:crypto';
import { PrismaPlatformRuntimeConfigRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, createTestUser, getAppPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

describe('PrismaPlatformRuntimeConfigRepository.findRecentChanges', () => {
  it('reads a setting\'s latest changes newest first up to the limit, and leaves out another setting\'s', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const repository = new PrismaPlatformRuntimeConfigRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const key = `test.settings.${randomUUID().slice(0, 8)}`;
    const other = `test.other.${randomUUID().slice(0, 8)}`;
    for (const value of [1, 2, 3]) {
      await repository.save({ configKey: key, configJson: { value }, changedById: admin.user.id });
    }
    await repository.save({ configKey: other, configJson: { value: 9 }, changedById: admin.user.id });

    const changes = await repository.findRecentChanges(key, 2);

    expect(changes.map((change) => [change.configKey, change.newJson])).toEqual([[key, { value: 3 }], [key, { value: 2 }]]);
  });
});
