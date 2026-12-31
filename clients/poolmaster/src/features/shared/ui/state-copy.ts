import { displayString } from '@poolmaster/contract/display-strings';
import { createElement, Fragment, type ReactNode } from 'react';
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
 * The failed line's words. The words of the API's code win, because they say why; otherwise the
 * piece's sentence for what did not load, or the shared one. A thing that is not there, or not this
 * viewer's to see, says so after the piece's sentence, since the line has no Try again.
 */
export function failedLineText(failure: ReadFailure, sentence?: ReactNode): ReactNode {
  const reason = failure.code === undefined ? undefined : errorCodeMessage(failure.code);
  const { title } = readFailureText(failure.kind);
  if (!('read' in failure)) return reason ?? sentence ?? title;
  // A screen that passes the code's own words as its sentence has said why already.
  return sentence === undefined || sentence === reason ? sentence ?? title : createElement(Fragment, null, sentence, ' ', title);
}
