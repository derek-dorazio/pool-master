import { z } from 'zod';

/**
 * What a form takes from a typed text input (#3162 D3): the text with its outer spaces gone,
 * judged by the generated request schema's own field when there is one.
 *
 * The API trims and lower-cases some request strings before it checks them, but a published
 * schema can only say what it checks, not what it rewrites first. So a form trims every
 * non-secret text input here, checks the trimmed text, and submits that trimmed text: the API
 * then judges exactly the string the form judged, and the two cannot disagree. Case is sent as
 * typed; the API lower-cases what it keeps lower-case. A password or other secret is never
 * trimmed, and never goes through here.
 *
 * Every form's text input reads through this; no form writes a `.trim()` of its own.
 */
export function formText(): z.ZodString;
export function formText<Field extends z.ZodType<unknown, string>>(field: Field): z.ZodPipe<z.ZodString, Field>;
export function formText(field?: z.ZodType<unknown, string>): z.ZodString | z.ZodPipe<z.ZodString, z.ZodType<unknown, string>> {
  const trimmed = z.string().trim();
  return field === undefined ? trimmed : trimmed.pipe(field);
}
