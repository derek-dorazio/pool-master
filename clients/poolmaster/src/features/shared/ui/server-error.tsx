import { displayString } from '@poolmaster/contract/display-strings';
import type { ReactNode } from "react";
import { extractErrorMessage, type ExtractErrorMessageOptions } from "@/lib/errors";
import { Notice } from "./notice";
import { RetryButton } from "./frame-buttons";

export type ServerErrorDisplayProps = ExtractErrorMessageOptions & {
  action?: ReactNode;
  className?: string;
  error: Error | null | undefined;
  onRetry?: () => void;
  retryLabel?: string;
  testId?: string;
  title?: string;
};

/**
 * A failure bar with an optional Retry, for a form's blocking server error.
 *
 * - Props that matter: `error`, `title`, `onRetry`.
 */
export function ServerErrorBar({
  action,
  className,
  context,
  error,
  fallback,
  onRetry,
  retryLabel = displayString('page.shared.serverErrorTryAgain'),
  testId,
  title = displayString('page.shared.serverErrorTitle'),
  values,
}: ServerErrorDisplayProps) {
  const retryAction = onRetry ? (
    <RetryButton label={retryLabel} onClick={onRetry} type="button" />
  ) : null;

  return (
    <Notice
      action={action ?? retryAction}
      className={className}
      data-testid={testId}
      title={title}
      tone="danger"
    >
      <p>{extractErrorMessage(error, { context, fallback, values })}</p>
    </Notice>
  );
}
