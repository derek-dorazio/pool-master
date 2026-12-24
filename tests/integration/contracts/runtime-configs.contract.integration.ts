/**
 * The platform settings store's contract: the same cases against
 * PrismaPlatformRuntimeConfigRepository and the in-memory fake the settings service tests use
 * (rules/testing-rules.md §2 *In-memory fakes*).
 */
import type { PlatformRuntimeConfigRepository } from '@poolmaster/shared/db';
import { PrismaPlatformRuntimeConfigRepository } from '../../../packages/core-api/src/adapters/prisma-platform-runtime-config-repository';
import { inMemoryRuntimeConfigs } from '../../support/in-memory-runtime-configs';
import { everyCallAsWriteRoute, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { describeRepositoryContract } from '../repository-contract';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await clearSettings();
  await teardownIntegrationTests();
});

async function clearSettings() {
  await getPrisma().platformRuntimeConfigHistory.deleteMany();
  await getPrisma().platformRuntimeConfig.deleteMany();
}

const save = (configs: PlatformRuntimeConfigRepository, configKey: string, configJson: unknown) =>
  configs.save({ configKey, configJson, changedById: null });

describeRepositoryContract<{ configs: PlatformRuntimeConfigRepository }>(
  'PlatformRuntimeConfigRepository',
  {
    postgres: async () => {
      await clearSettings();
      return { configs: everyCallAsWriteRoute(new PrismaPlatformRuntimeConfigRepository(getAppPrisma(), rowLocksOver(getAppPrisma()))) };
    },
    inMemory: () => ({ configs: inMemoryRuntimeConfigs() }),
  },
  (world) => {
    describe('PlatformRuntimeConfigRepository.findAll', () => {
      it('answers every stored document in key order, whatever order they were saved in', async () => {
        const { configs } = world();
        await save(configs, 'CONTRACT_B', { b: 1 });
        await save(configs, 'CONTRACT_A', { a: 1 });
        expect((await configs.findAll()).map((config) => [config.configKey, config.configJson])).toEqual([['CONTRACT_A', { a: 1 }], ['CONTRACT_B', { b: 1 }]]);
      });
    });

    describe('PlatformRuntimeConfigRepository.findRecentChanges', () => {
      it('answers the key\'s changes newest first up to the limit, and none of another key', async () => {
        const { configs } = world();
        await save(configs, 'CONTRACT_A', { version: 1 });
        await save(configs, 'CONTRACT_OTHER', { version: 1 });
        await save(configs, 'CONTRACT_A', { version: 2 });
        await save(configs, 'CONTRACT_A', { version: 3 });
        const changes = await configs.findRecentChanges('CONTRACT_A', 2);
        expect(changes.map((change) => [change.configKey, change.previousJson, change.newJson])).toEqual([
          ['CONTRACT_A', { version: 2 }, { version: 3 }],
          ['CONTRACT_A', { version: 1 }, { version: 2 }],
        ]);
      });
    });
  },
);
