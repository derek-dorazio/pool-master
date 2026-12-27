/**
 * Prisma adapter for PlatformRuntimeConfigRepository — one JSON document per settings group,
 * and the append-only history of saved changes (#450).
 */

import { Prisma } from '@prisma/client';
import type { PlatformRuntimeConfig as PlatformRuntimeConfigRow, PlatformRuntimeConfigHistory as PlatformRuntimeConfigHistoryRow } from '@prisma/client';
import type {
  BackgroundJobRepository,
  PlatformRuntimeConfigRepository,
  PlatformRuntimeConfigSave,
  PlatformRuntimeConfigSaveResult,
} from '@poolmaster/shared/db';
import type { PlatformRuntimeConfig, PlatformRuntimeConfigChange } from '@poolmaster/shared/domain';
import { mayFailOnConstraint } from '../core/unit-of-work';
import { toJsonValue } from './prisma-json-value';
import type { ClientFor } from '../composition/model-owners';
import type { RowLocks } from './row-locks';

export class PrismaPlatformRuntimeConfigRepository implements PlatformRuntimeConfigRepository {
  constructor(private readonly prisma: ClientFor<'platform'>, private readonly locks: RowLocks, private readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>) {}

  async findAll(): Promise<PlatformRuntimeConfig[]> {
    const rows = await this.prisma.platformRuntimeConfig.findMany({ orderBy: { configKey: 'asc' } });
    return rows.map(toPlatformRuntimeConfig);
  }

  async save(input: PlatformRuntimeConfigSave): Promise<PlatformRuntimeConfigSaveResult> {
    try {
      return await mayFailOnConstraint(() => this.prisma.$transaction(async (tx) => {
        // Lock the row so the concurrency check, the write and the history's previous value all
        // see the same version. A row that does not exist yet cannot be locked; two first saves
        // racing meet at the unique key instead, handled below.
        await this.locks.platformRuntimeConfig(input.configKey);
        const current = await tx.platformRuntimeConfig.findUnique({ where: { configKey: input.configKey } });

        if (input.expectedUpdatedAt !== undefined
          && (current?.updatedAt.getTime() ?? null) !== (input.expectedUpdatedAt?.getTime() ?? null)) {
          return { status: 'conflict', current: current ? toPlatformRuntimeConfig(current) : null };
        }

        const configJson = toJsonValue(input.configJson);
        const saved = current
          ? await tx.platformRuntimeConfig.update({
            where: { configKey: input.configKey },
            data: { configJson, updatedById: input.changedById },
          })
          : await tx.platformRuntimeConfig.create({
            data: { configKey: input.configKey, configJson, updatedById: input.changedById },
          });
        await tx.platformRuntimeConfigHistory.create({
          data: {
            configKey: input.configKey,
            previousJson: current ? (current.configJson as Prisma.InputJsonValue) : Prisma.DbNull,
            newJson: configJson,
            changedById: input.changedById,
          },
        });
        // Judged against the locked row the save replaced, so a racing save is compared too (#1366).
        // The job queue's owner writes them in this same unit of work, so they commit with the save.
        if (input.followUps?.when(current?.configJson ?? null)) {
          await this.jobQueue.enqueueAll(input.followUps.jobs);
        }
        return { status: 'saved', config: toPlatformRuntimeConfig(saved) };
      }));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const current = await this.prisma.platformRuntimeConfig.findUnique({ where: { configKey: input.configKey } });
        return { status: 'conflict', current: current ? toPlatformRuntimeConfig(current) : null };
      }
      throw error;
    }
  }

  async findRecentChanges(configKey: string, limit: number): Promise<PlatformRuntimeConfigChange[]> {
    const rows = await this.prisma.platformRuntimeConfigHistory.findMany({
      where: { configKey },
      orderBy: [{ changedAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });
    return rows.map(toPlatformRuntimeConfigChange);
  }
}

function toPlatformRuntimeConfigChange(row: PlatformRuntimeConfigHistoryRow): PlatformRuntimeConfigChange {
  return {
    id: row.id,
    configKey: row.configKey,
    previousJson: row.previousJson,
    newJson: row.newJson,
    changedById: row.changedById,
    changedAt: row.changedAt,
  };
}

function toPlatformRuntimeConfig(row: PlatformRuntimeConfigRow): PlatformRuntimeConfig {
  return {
    id: row.id,
    configKey: row.configKey,
    configJson: row.configJson,
    updatedById: row.updatedById,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
