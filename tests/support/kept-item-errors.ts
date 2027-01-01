import { z } from 'zod';
import { JobErrorType } from '@poolmaster/shared/domain';

const KeptItemErrorsSchema = z.object({
  count: z.number().int().nonnegative(),
  items: z.array(z.object({ name: z.string(), subjectId: z.string().optional(), errorType: z.enum(JobErrorType), error: z.string() })),
});

/**
 * The item errors a job's `result` or a sync run's details holds (`keptItemErrors` wrote them), or
 * null when it holds none: read beside the app, for a test to assert what was kept. Throws when
 * what is stored is not the shape the codec writes.
 */
export function keptItemErrorsIn(stored: unknown): z.infer<typeof KeptItemErrorsSchema> | null {
  if (typeof stored !== 'object' || stored === null || !('itemErrors' in stored)) return null;
  return KeptItemErrorsSchema.parse(stored.itemErrors);
}
