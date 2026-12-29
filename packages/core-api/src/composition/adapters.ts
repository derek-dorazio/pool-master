// The one place that builds a database adapter (rules/architecture-principles.md §4 *The target shape*).

import type { AppDatabase } from '../core/unit-of-work';
import type {
  ContestConfigTemplateRepository,
  ContestConfigurationRepository,
  ContestRepository,
} from '@poolmaster/shared/db';
import { PrismaContestConfigurationRepository, PrismaContestConfigTemplateRepository } from '../adapters/prisma-contest-management-repositories';
import { PrismaContestRepository } from '../adapters/prisma-contest-repository';
import { RowLocks } from '../adapters/row-locks';
import type { RepositoryClient } from '../core/repository-client';

/**
 * Builds every repository, reader and transaction adapter whose data has no owner builder yet
 * (#3975), once, over the one client. A kind of data that gets its owner in `composition/owners.ts`
 * leaves this function and its keys leave `Adapters`; no key is added here again.
 *
 * Each is declared as its port, so what the root hands out is the port and nothing an adapter
 * class adds to it. No logic belongs here: one construction per line.
 */
export function buildAdapters(fullClient: AppDatabase) {
  // Every adapter holds the client without raw statements; only the locks hold the full one (#3154).
  const prisma: RepositoryClient = fullClient;
  const locks = new RowLocks(fullClient);
  const contests: ContestRepository = new PrismaContestRepository(prisma, locks);
  const contestConfigurations: ContestConfigurationRepository = new PrismaContestConfigurationRepository(prisma);
  const contestConfigTemplates: ContestConfigTemplateRepository = new PrismaContestConfigTemplateRepository(prisma);
  return {
    contests,
    contestConfigurations,
    contestConfigTemplates,
  };
}

/** What the composition root hands to a module's factory or a route plugin: ports only, each built once. */
export type Adapters = Readonly<ReturnType<typeof buildAdapters>>;
