/**
 * The system email definitions for tests (#4441), read from the reader the app builds, so no test
 * writes a definition by hand.
 */
import type { EmailTemplateDefinitionOf, EmailTemplateKey } from '@poolmaster/shared/domain';
import { emailTemplateDefinitions } from '../../packages/core-api/src/composition/definitions';

export { emailTemplateDefinitions };

/** One email's definition, with the facts of its own. */
export function emailTemplateOf<Code extends EmailTemplateKey>(code: Code): EmailTemplateDefinitionOf<Code>;
export function emailTemplateOf(code: EmailTemplateKey) {
  return emailTemplateDefinitions.definitionOf(code);
}
