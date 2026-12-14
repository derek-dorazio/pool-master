import { hasErrorCode } from '@/lib/errors';

/**
 * Whether a page read's refusal means its address leads nowhere: no page has it
 * (`EVENT_PAGE_NOT_FOUND`), or it is no address a page could have, which the API's route refuses
 * as invalid (`FST_ERR_VALIDATION`). The web does not check the address itself first (#3162): it
 * asks, and shows one screen for both answers.
 */
export function isAddressLeadingNowhere(error: unknown): boolean {
  return hasErrorCode(error, 'EVENT_PAGE_NOT_FOUND') || hasErrorCode(error, 'FST_ERR_VALIDATION');
}
