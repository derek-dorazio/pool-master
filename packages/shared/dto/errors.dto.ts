import { z } from 'zod';
import { ApiErrorKind } from '@poolmaster/contract';
import { registerSchema } from './schema-registry';
import './error-details.dto';

const ErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string().describe('Stable machine-readable error code.'),
    kind: z.enum(ApiErrorKind).describe('What kind of answer this is, the same for a code on every route that answers it: NOT_SIGNED_IN (401), NO_ACCESS (403), NOT_FOUND (404), INVALID_LINK (400), INVALID_REQUEST (400: the request does not fit the published schema), VALIDATION (422: a rule refuses the values sent), CONFLICT (409: the state of what the request acts on refuses it now), PLAN_LIMIT (403), RATE_LIMIT (429), BUSY (503) or INTERNAL (500). Branch on this, never on the HTTP status or on a list of codes; the HTTP status is derived from it.'),
    message: z.string().describe('What the code means, in fixed English for developers, agents and logs: the same text for the code on every answer, with no value of the request in it. Not for display: a screen shows the words its display strings hold for the code.'),
    details: z.unknown().optional().describe('Optional structured details for client-specific handling or diagnostics.'),
  }).describe('Error payload object.'),
}).describe('Standard API error envelope. A write that cannot get its row lock or a database connection in time answers 503 with code BUSY_TRY_AGAIN and a Retry-After header: the same request goes through shortly.');

export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;

// Every non-2xx response references this one component instead of inlining the shape (#192).
registerSchema('ErrorEnvelope', ErrorEnvelopeSchema);
