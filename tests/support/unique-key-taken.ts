/**
 * The error a repository create throws when it loses a unique key (#2869), made the way the
 * repository makes it: a Prisma P2002 refusal by the key's index, run through `refusingTakenKeys`.
 * Service tests hand it to a fake repository's create to stand in for a request sent at the same
 * moment that wrote the row first.
 */
import { Prisma } from '@prisma/client';
import { refusingTakenKeys, type UniqueKey } from '../../packages/core-api/src/core/unique-key-taken';

export async function takenKeyError(key: UniqueKey): Promise<Error> {
  const refusal = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test', meta: { target: ['key'] } });
  const thrown: unknown = await refusingTakenKeys([{ columns: ['key'], key }], () => Promise.reject(refusal)).catch((error: unknown) => error);
  if (!(thrown instanceof Error)) throw new Error('Expected refusingTakenKeys to throw');
  return thrown;
}
