import { displayString } from '@poolmaster/contract/display-strings';
import { useEffect, useRef, type ReactNode, type SubmitEventHandler } from "react";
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

/** Centred, so it is clear of the phone's bar; focused, so a screen reader reads it. */
function bringIntoView(refusal: HTMLElement | null) {
  refusal?.focus({ preventScroll: true });
  refusal?.scrollIntoView({ block: "center", behavior: "smooth" });
}

/**
 * Holds a refused save's own notice, one that is more than `errorMessage`'s sentence (a full plan's
 * upgrade): it comes into view and takes focus when it appears, as `errorMessage` does. Draw it in
 * `preview` only as a save's answer, and only once its words are ready.
 */
export function FormPageRefusal({ children }: { children: ReactNode }) {
  const refusal = useRef<HTMLDivElement>(null);
  useEffect(() => bringIntoView(refusal.current), []);
  return <div className="rounded-lg" ref={refusal} tabIndex={-1}>{children}</div>;
}

/**
 * A full-page edit: the page's `PageHeader`, the fields, and one Cancel/Save footer. Every
 * property the entity lets you edit sits on the one form with one Save. A root admin page that
 * uses it claims the heading, so the Manage header shows only its breadcrumbs. On a phone, while
 * the footer is out of view, a bar at the bottom of the screen keeps Save in reach.
 * A refused save scrolls its message into view and focuses it.
 *
 * - Use when: an edit bigger than three simple fields, or one with sub-sections
 *   (`rules/ux-rules.md` §12 *League Pages and Commissioner Tools* item 4).
 * - Don't use when: three simple fields or fewer; that is a `FormDialog`.
 * - Props that matter: `help` for how the form works; `preview` under the fields. A `FormPage`
 *   saved by one write takes its submit, pending state and error from `formPageSave` in
 *   `@/lib/form-page-save`.
 * - On a phone: Save stays in the `StickyActionBar` while the footer is out of view, with its test
 *   id `submitTestId` plus `-sticky`. The page adds no bar or padding of its own. A refused save
 *   scrolls `errorMessage` into view and focuses it, wherever Save was pressed. A refusal that is
 *   its own notice (Create contest's full plan) is wrapped in `FormPageRefusal`, which does the
 *   same.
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
  const refusal = useRef<HTMLDivElement>(null);
  // Save can be pressed far from the message above the footer, in the phone's bar, so a refused
  // save brings its message into view and focuses it. One that comes up while typing moves nothing,
  // so an edit ends the wait.
  const isAwaitingAnswer = useRef(false);
  useEffect(() => {
    if (errorMessage && isAwaitingAnswer.current) {
      isAwaitingAnswer.current = false;
      bringIntoView(refusal.current);
    }
  }, [errorMessage]);
  const submitButton = { disabled: isSubmitDisabled, isLoading: isPending, type: "submit" } as const;
  const submitText = isPending ? pendingLabel : submitLabel;
  return (
    <form
      className="space-y-5 pb-20 md:pb-0"
      data-testid={testId}
      noValidate
      onChange={() => {
        isAwaitingAnswer.current = false;
      }}
      onSubmit={(event) => {
        isAwaitingAnswer.current = true;
        onSubmit(event);
      }}
    >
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
      {errorMessage ? <div className="rounded-lg" ref={refusal} tabIndex={-1}><Notice tone="danger">{errorMessage}</Notice></div> : null}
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
