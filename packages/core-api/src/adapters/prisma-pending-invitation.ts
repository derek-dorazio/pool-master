import { Prisma } from '@prisma/client';
import { PendingInvitationTakenError } from '../core/pending-invitation-race';

/**
 * The columns of the partial unique indexes that hold one PENDING invitation per address in a
 * league (#2870): `league_invitations_one_pending_per_email` and
 * `squad_owner_invitations_one_pending_per_email`, which the migration adds because Prisma cannot
 * declare them. Prisma names a refused index by its columns, and on both tables no other unique
 * index covers these two.
 */
const PENDING_INVITATION_COLUMNS = ['league_id', 'email'];

/**
 * Runs an invitation write, answering `PendingInvitationTakenError` when the pending index refused
 * it: another request's pending invitation to the same address in the league committed first.
 */
export async function refusingSecondPendingInvitation<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isPendingIndexRefusal(error)) throw new PendingInvitationTakenError();
    throw error;
  }
}

function isPendingIndexRefusal(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  const target = error.meta?.['target'];
  return Array.isArray(target)
    && target.length === PENDING_INVITATION_COLUMNS.length
    && PENDING_INVITATION_COLUMNS.every((column) => target.includes(column));
}
