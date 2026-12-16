import type { PrismaClient } from '@prisma/client';
import type { UnitOfWork } from '@poolmaster/shared/db';
import { inUnitOfWork, mayFailOnConstraint, outsideUnitOfWork, unitOfWork, type UnitOfWorkLimits } from '../core/unit-of-work';

/** `UnitOfWork` over the app's client (#3005): one interactive transaction per unit of work. */
export class PrismaUnitOfWork implements UnitOfWork {
  constructor(private readonly prisma: PrismaClient, private readonly limits: UnitOfWorkLimits) {}

  run<T>(work: () => Promise<T>): Promise<T> {
    return unitOfWork(this.prisma, work, this.limits);
  }

  runApart<T>(work: () => Promise<T>): Promise<T> {
    return outsideUnitOfWork(() => unitOfWork(this.prisma, work, this.limits));
  }

  runOrUndo<T>(work: () => Promise<T>): Promise<T> {
    return inUnitOfWork() ? mayFailOnConstraint(work) : unitOfWork(this.prisma, work, this.limits);
  }
}
