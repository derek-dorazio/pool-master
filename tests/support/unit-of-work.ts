import type { UnitOfWork } from '@poolmaster/shared/db';

/**
 * A unit of work that only runs its work: for tests whose repositories are fakes, or a plain
 * client, where there is no transaction to open. Tests of the unit of work itself use the
 * Prisma one (#3005).
 */
export const passThroughUnitOfWork: UnitOfWork = {
  run: (work) => work(),
  runApart: (work) => work(),
  runOrUndo: (work) => work(),
};
