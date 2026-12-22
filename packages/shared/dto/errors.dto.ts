import { z } from 'zod';
import { registerSchema } from './schema-registry';
import './error-details.dto';

const ErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string().describe('Stable machine-readable error code.'),
    message: z.string().describe('Human-readable error summary safe to show to clients.'),
    details: z.unknown().optional().describe('Optional structured details for client-specific handling or diagnostics.'),
  }).describe('Error payload object.'),
}).describe('Standard API error envelope. A write that cannot get its row lock or a database connection in time answers 503 with code BUSY_TRY_AGAIN and a Retry-After header: the same request goes through shortly.');

export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;

// Every non-2xx response references this one component instead of inlining the shape (#192).
registerSchema('ErrorEnvelope', ErrorEnvelopeSchema);
