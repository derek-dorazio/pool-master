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

  async runOrUndo<T>(work: () => Promise<T>): Promise<T> {
    // A savepoint with no unit around it is another promise: a refusal would undo everything, and the caller's next write would run in no unit at all.
    if (!inUnitOfWork()) throw new Error('runOrUndo needs an open unit of work: it undoes one step of it');
    return mayFailOnConstraint(work);
  }
}
