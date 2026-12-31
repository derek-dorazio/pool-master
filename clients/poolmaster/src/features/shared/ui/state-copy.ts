import { displayString } from '@poolmaster/contract/display-strings';
import type { ReactNode } from 'react';
import { errorCodeMessage } from '@/lib/errors';
import type { ReadFailure } from './use-reads';

/** What a loading spot says when it has nothing more specific to say. */
export function loadingText(): string {
  return displayString('page.shared.stateLoading');
}

/** What a failed read says when it has nothing more specific to say, and why it may be so. */
export function readFailureText(kind: ReadFailure['kind'] = 'wentWrong'): { title: string; body?: string } {
  switch (kind) {
    case 'notFound':
      return { title: displayString('page.shared.stateNotFound'), body: displayString('page.shared.stateNotFoundWhy') };
    case 'noAccess':
      return { title: displayString('page.shared.stateNoAccess'), body: displayString('page.shared.stateNoAccessWhy') };
    case 'refused':
    case 'wentWrong':
      return { title: displayString('page.shared.stateQueryError') };
  }
}

/**
 * The failed line's words. A refusal's own words win, because they say why; otherwise the piece's
 * sentence for what did not load, or the shared one.
 */
export function failedLineText(failure: ReadFailure, sentence?: ReactNode): ReactNode {
  if (failure.kind === 'refused' && failure.code !== undefined) return errorCodeMessage(failure.code);
  return sentence ?? readFailureText(failure.kind).title;
}
