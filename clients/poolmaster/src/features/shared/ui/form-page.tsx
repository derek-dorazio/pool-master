import { displayString } from '@poolmaster/contract/display-strings';
import { useRef, type ReactNode, type SubmitEventHandler } from "react";
import { Notice } from "./notice";
import { Button, LinkButton } from "./button";
import { Tile } from "./tile";
import { HelpTip } from "./help-tip";
import { PageHeader, type PageHeaderProps } from "./page-header";
import { StickyActionBar } from "./sticky-action-bar";

type FormPageProps = {
  /** The trail up to this page, on the header's first line (`PageHeader`'s). */
  breadcrumbs?: PageHeaderProps['breadcrumbs'];
  /** Shown above the footer when the save fails. */
  errorMessage?: string | null;
  cancelTo: string;
  children: ReactNode;
  /** One more action beside Cancel and Save, first in the row: a check, never a second save. */
  extraAction?: ReactNode;
  /** How the form works, behind a (?) after the title, never a sentence on the page. */
  help?: ReactNode;
  isPending: boolean;
  /** One fact line under the title: the facts the form acts on, never how it works. */
  meta?: ReactNode;
  /**
   * What the form will make, drawn as the reader will meet it (a contest's "Members will see"):
   * outside the form's card, just above its buttons, as the last check before saving.
   */
  preview?: ReactNode;
  isSubmitDisabled?: boolean;
  onSubmit: SubmitEventHandler<HTMLFormElement>;
  pendingLabel: string;
  submitLabel: string;
  submitTestId?: string;
  testId?: string;
  title: string;
};

/**
 * A full-page edit: the page's `PageHeader`, the fields, and one Cancel/Save footer. Every
 * property the entity lets you edit sits on the one form with one Save. A root admin page that
 * uses it claims the heading, so the Manage header shows only its breadcrumbs. On a phone, while
 * the footer is out of view, a bar at the bottom of the screen keeps Save in reach.
 */
export function FormPage({
  breadcrumbs,
  cancelTo,
  children,
  errorMessage,
  extraAction,
  help,
  isPending,
  isSubmitDisabled = false,
  meta,
  onSubmit,
  pendingLabel,
  preview,
  submitLabel,
  submitTestId,
  testId,
  title,
}: FormPageProps) {
  const footer = useRef<HTMLDivElement>(null);
  const submitButton = { disabled: isSubmitDisabled, isLoading: isPending, type: "submit" } as const;
  const submitText = isPending ? pendingLabel : submitLabel;
  return (
    <form className="space-y-5 pb-20 md:pb-0" data-testid={testId} noValidate onSubmit={onSubmit}>
      <PageHeader
        breadcrumbs={breadcrumbs}
        meta={meta}
        title={title}
        titleAside={help ? (
          <HelpTip className="-my-2" label={displayString('page.shared.formHowThisForm')} testId={testId ? `${testId}-help` : "form-page-help"}>
            {help}
          </HelpTip>
        ) : null}
      />
      <Tile className="space-y-5 p-5" data-testid={testId ? `${testId}-fields` : undefined} padding="none">{children}</Tile>
      {preview}
      {errorMessage ? <Notice tone="danger">{errorMessage}</Notice> : null}
      <div ref={footer}>
        <div className="flex flex-wrap items-center justify-end gap-3">
          {extraAction}
          <LinkButton isDisabled={isPending} to={cancelTo} variant="secondary">
            {displayString('page.shared.filterPopupCancel')}
          </LinkButton>
          <Button data-testid={submitTestId} {...submitButton}>{submitText}</Button>
        </div>
        <StickyActionBar testId={`${testId ?? "form-page"}-sticky`} watch={footer}>
          <Button data-testid={submitTestId ? `${submitTestId}-sticky` : undefined} placement={{ width: "full" }} {...submitButton}>
            {submitText}
          </Button>
        </StickyActionBar>
      </div>
    </form>
  );
}
