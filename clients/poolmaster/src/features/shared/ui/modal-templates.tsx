import { displayString } from '@poolmaster/contract/display-strings';
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery, type UseQueryOptions } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { consequenceParts, isTypedName, type AskedConsequence, type WriteAsks } from "@/lib/api-writes";
import { Button } from "./button";
import { cn } from "./class-names";
import { CopyButton } from "./copy-button";
import { DialogActions } from "./dialog-actions";
import { Eyebrow } from "./eyebrow";
import { FactList, type Fact } from "./fact-list";
import { FormField, Input } from "./form-field";
import { CloseButton } from "./frame-buttons";
import { Heading } from "./heading";
import { HelpTip, type WordsHelp } from "./help-tip";
import { Notice } from "./notice";
import { PlainList } from "./plain-list";
import { ReadStates } from "./read-states";
import { focusInstead, noteFrames } from "./row-focus";
import { SectionRow, SectionRows } from "./section-card";
import { ServerErrorBar, type ServerErrorDisplayProps } from "./server-error";
import { Text } from "./text";
import { readsState } from "./use-reads";

type ModalProps = {
  children: ReactNode;
  closeLabel?: string;
  description?: ReactNode;
  descriptionId?: string;
  footer?: ReactNode;
  /** How the dialog works, behind one (?) after its title. */
  help?: WordsHelp;
  /** Fills a phone's screen, for a dialog that holds a whole page (a pick screen's preview). */
  isFullScreenOnPhone?: boolean;
  isCloseDisabled?: boolean;
  onClose?: () => void;
  onOpenChange: (open: boolean) => void;
  /**
   * Makes the body and footer one form (#3435) whose submit calls this: Enter in a field submits
   * it, as the footer's submit button does. The browser's own field checks stay off; the page's
   * validation speaks for the form.
   */
  onSubmit?: () => void;
  open: boolean;
  size?: "sm" | "md" | "lg" | "xl";
  testId?: string;
  title: string;
  titleId?: string;
};

const modalSizeClassNames = {
  sm: "max-w-lg",
  md: "max-w-2xl",
  lg: "max-w-3xl",
  xl: "max-w-5xl",
};

/**
 * The dialog frame every shared dialog draws: title, description, close button, focus return and
 * a footer. Not exported: a page opens one of the dialog types below (FormModal, ConfirmDialog,
 * ReadOnlyDetailModal, DetailEditModal), each of which owns its buttons, its
 * pending state and where a failure shows (rules/ux-rules.md §3 *Dialogs and save feedback*).
 */
export function Modal({
  children,
  closeLabel = displayString('page.shared.modalClose'),
  description,
  descriptionId,
  footer,
  help,
  isFullScreenOnPhone = false,
  isCloseDisabled = false,
  onClose,
  onOpenChange,
  onSubmit,
  open,
  size = "md",
  testId,
  title,
  titleId,
}: ModalProps) {
  const returnFocusRef = useRef<HTMLElement | null>(null);
  // Without an id of its own the description still has to name the dialog for screen readers:
  // `aria-describedby` below replaces Radix's own link to it.
  const generatedDescriptionId = useId();
  const resolvedDescriptionId = descriptionId ?? generatedDescriptionId;

  function returnFocusToTrigger() {
    const from = returnFocusRef.current;
    returnFocusRef.current = null;

    if (!from) {
      return;
    }

    window.requestAnimationFrame(() => {
      // A frame has passed since the close. A person who has already moved on, to another control
      // say, keeps the keyboard there: taking it back would also close a popover they just opened.
      const active = document.activeElement;
      if (active && active !== document.body && active !== from) {
        return;
      }
      if (document.contains(from)) {
        from.focus();
      } else {
        // What it was opened from has left: a deleted row, or a button its own write replaced.
        focusInstead(from);
      }
    });
  }

  useEffect(() => {
    if (!open || typeof document === "undefined") {
      return;
    }

    const activeElement = document.activeElement;
    returnFocusRef.current =
      activeElement instanceof HTMLElement ? activeElement : null;
    // What it was opened from may be gone when it closes, so what that stood in is noted now.
    if (activeElement) noteFrames(activeElement);
    // A dialog its owner closes (a save that landed) hands the keyboard back as one the person
    // closes does. After a close of the person's own this finds nothing left to do.
    return returnFocusToTrigger;
  }, [open]);

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen && isCloseDisabled) {
      return;
    }

    if (!nextOpen) {
      // The keyboard goes back when the dialog has closed (the effect above), not here: an owner
      // may keep it open to ask before discarding changes.
      onClose?.();
    }

    onOpenChange(nextOpen);
  }

  return (
    <Dialog.Root onOpenChange={handleOpenChange} open={open}>
      <Dialog.Portal>
        <Dialog.Overlay data-testid="modal-backdrop" className="fixed inset-0 z-50 bg-background/70 backdrop-blur-sm" />
        <Dialog.Content
          aria-describedby={description ? resolvedDescriptionId : undefined}
          className={cn(
            // dvh, not vh: on iOS Safari 100vh counts the area under the toolbar, so a tall dialog's
            // buttons would sit behind it.
            "fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-3xl border border-border bg-card p-5 shadow-2xl focus-ring-inset sm:rounded-4xl sm:p-6",
            modalSizeClassNames[size],
            isFullScreenOnPhone
              ? "max-sm:left-0 max-sm:top-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0"
              : null,
          )}
          data-full-screen={isFullScreenOnPhone ? "phone" : undefined}
          data-testid={testId}
        >
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 space-y-2">
              <div className="flex items-center gap-2">
                <Dialog.Title asChild>
                  <Heading level={2} tone="inherit" variant="section" {...(titleId ? { id: titleId } : {})}>
                    {title}
                  </Heading>
                </Dialog.Title>
                {help ? <HelpTip label={help.label} testId={help.testId}>{help.text}</HelpTip> : null}
              </div>
              {description ? (
                <Dialog.Description
                  className="text-sm text-muted-foreground"
                  id={resolvedDescriptionId}
                >
                  {description}
                </Dialog.Description>
              ) : null}
            </div>
            <div className="flex-none">
              <Dialog.Close asChild>
                <Button
                  aria-label={closeLabel}
                  disabled={isCloseDisabled}
                  size="icon"
                  type="button"
                  variant="icon"
                >
                  <X aria-hidden size={18} />
                </Button>
              </Dialog.Close>
            </div>
          </div>

          {onSubmit ? (
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                onSubmit();
              }}
            >
              <ModalBody footer={footer}>{children}</ModalBody>
            </form>
          ) : (
            <ModalBody footer={footer}>{children}</ModalBody>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** A dialog's row of buttons, under its content. For a frame whose content draws its own (`FormDialog`). */
export function ModalFooter({ children }: { children: ReactNode }) {
  return <div className="mt-6 flex flex-wrap justify-end gap-3">{children}</div>;
}

/** A dialog's content, then its footer of buttons. */
function ModalBody({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return (
    <>
      <div className="mt-6">{children}</div>

      {footer ? <ModalFooter>{footer}</ModalFooter> : null}
    </>
  );
}

type BaseModalTemplateProps = {
  description?: string;
  /** How it works, behind one (?) after the title. */
  help?: WordsHelp;
  onCancel: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  testId?: string;
  title: string;
};

export type FormModalProps = BaseModalTemplateProps & {
  canSave?: boolean;
  cancelLabel?: string;
  children: ReactNode;
  error?: Error | null;
  /** What a refused save says for a code whose own message would mislead here. */
  errorContext?: ServerErrorDisplayProps["context"];
  errorFallback?: string;
  errorMessage?: string | null;
  errorTitle?: string;
  isPending?: boolean;
  onSave: () => void;
  pendingLabel?: string;
  saveLabel: string;
  saveTestId?: string;
  size?: "sm" | "md" | "lg" | "xl";
};

/**
 * In transition (#4236): the dialog frame before `FormDialog`. New code uses `FormDialog`; each
 * caller moves in its area's rebuild, and this leaves with the last one. Edit or create something
 * of up to three simple fields, opened by a query parameter so Back and links still work. A save
 * closes it and confirms with a toast, never a success box.
 *
 * - Props that matter: `saveLabel`, `onSave`, `isPending` and `pendingLabel`, `canSave`, `error`.
 */
export function FormModal({
  canSave = true,
  cancelLabel = "Cancel",
  children,
  description,
  help,
  error,
  errorContext,
  errorFallback,
  errorMessage,
  errorTitle,
  isPending = false,
  onCancel,
  onOpenChange,
  onSave,
  open,
  pendingLabel,
  saveLabel,
  saveTestId,
  size = "md",
  testId,
  title,
}: FormModalProps) {
  return (
    <Modal
      description={description}
      help={help}
      footer={(
        <DialogActions
          actionLabel={saveLabel}
          actionTestId={saveTestId ?? (testId ? `${testId}-save` : undefined)}
          cancelLabel={cancelLabel}
          isActionDisabled={!canSave}
          isPending={isPending}
          onAction={onSave}
          onCancel={onCancel}
          pendingLabel={pendingLabel}
          submitsForm
        />
      )}
      isCloseDisabled={isPending}
      onClose={onCancel}
      onOpenChange={onOpenChange}
      // Enter in a field saves, as Save does (#3435); a held or refused Save refuses it too.
      onSubmit={() => {
        if (canSave && !isPending) onSave();
      }}
      open={open}
      size={size}
      testId={testId}
      title={title}
    >
      {children}
      {error ? (
        <div className="mt-4">
          <ServerErrorBar
            context={errorContext}
            error={error}
            fallback={errorFallback}
            title={errorTitle ?? displayString('page.shared.modalTemplatesSaveFailed')}
          />
        </div>
      ) : errorMessage ? (
        <div className="mt-4">
          <Notice tone="danger">
            {errorMessage}
          </Notice>
        </div>
      ) : null}
    </Modal>
  );
}

/** One action in a detail dialog's Actions section: its name, a line on what it does, and its button. */
export type DetailAction = {
  id: string;
  /** How it works, behind one (?) after its name. */
  help?: WordsHelp;
  name: string;
  description: string;
  /** The button, which usually opens the action's own confirm dialog. */
  control: ReactNode;
  testId?: string;
};

/** A titled part of a dialog's body, such as Details or Actions: a small caption over its content. */
export function DialogSection({ children, testId, title }: { children: ReactNode; testId?: string; title: string }) {
  return (
    <section aria-label={title} className="space-y-2" data-testid={testId}>
      <Eyebrow tone="muted">{title}</Eyebrow>
      {children}
    </section>
  );
}

type DetailEditModalCommonProps = BaseModalTemplateProps & {
  /** Every setting as it stands, shown first. */
  facts: Fact[];
  /**
   * What can be done to the thing, each with its own button, under the facts in `view`. Given, the
   * facts sit in a Details section and these in an Actions section.
   */
  actions?: DetailAction[];
  /**
   * The facts' section title, such as "Subscription", when the dialog has more than one
   * section; `viewContent` then carries the others under their own `Eyebrow`.
   */
  factsTitle?: string;
  /** More to see under the facts in `view`, such as the sport leagues naming a profile. */
  viewContent?: ReactNode;
  editTestId?: string;
  /** Switches to `edit`. Without it the view has no Edit button: nothing about the thing can be changed. */
  onEdit?: () => void;
  /**
   * A few more buttons in the view's footer, between Close and Edit, for what the thing itself
   * can do, such as an email's Preview. The form never shows them.
   */
  viewActions?: ReactNode;
  canSave?: boolean;
  isPending?: boolean;
  pendingLabel?: string;
  error?: Error | null;
  errorFallback?: string;
  saveTestId?: string;
};

/** A thing that can be edited here: the form and its Cancel and Save. */
type DetailEditModalEditableProps = {
  /** `view` shows the facts with Close and Edit; `edit` shows the form with Cancel and Save. */
  mode: "view" | "edit";
  /**
   * The Edit button's words, named for what the form changes ("Change tiebreaker game", "Correct
   * seed and rank"), never a bare "Edit": a reader knows what it opens before pressing it.
   */
  editLabel: string;
  /** The form's fields, shown in `edit`. */
  children: ReactNode;
  /** Cancel in `edit`: back to the facts, unsaved. */
  onCancelEdit: () => void;
  onSave: () => void;
  saveLabel: string;
};

/** A thing nothing here can change, such as a customer's contest: only ever the view, with no Edit. */
type DetailEditModalViewOnlyProps = {
  mode: "view";
  children?: never;
  editLabel?: never;
  onCancelEdit?: never;
  onEdit?: never;
  onSave?: never;
  saveLabel?: never;
};

export type DetailEditModalProps = DetailEditModalCommonProps & (DetailEditModalEditableProps | DetailEditModalViewOnlyProps);

/**
 * A dialog that shows a thing's settings first and edits them on Edit (rules/ux-rules.md §12
 * item 14): Close and Edit under the facts, then the form with Cancel, which goes back to the
 * facts, and Save. A refused save stays in the form with a red bar above the buttons.
 */
export function DetailEditModal(props: DetailEditModalProps) {
  const {
    actions,
    canSave = true,
    description,
  help,
    editTestId,
    error,
    errorFallback,
    facts,
    factsTitle,
    isPending = false,
    onCancel,
    onEdit,
    onOpenChange,
    open,
    pendingLabel,
    saveTestId,
    testId,
    title,
    viewActions,
    viewContent,
  } = props;
  return (
    <Modal
      description={description}
      help={help}
      footer={props.mode === "view" ? (
        <>
          <CloseButton onClick={onCancel} type="button" />
          {viewActions}
          {onEdit ? (
            <Button data-testid={editTestId ?? (testId ? `${testId}-edit` : undefined)} onClick={onEdit} type="button" variant="primary">
              {props.editLabel}
            </Button>
          ) : null}
        </>
      ) : (
        <DialogActions
          actionLabel={props.saveLabel}
          actionTestId={saveTestId ?? (testId ? `${testId}-save` : undefined)}
          cancelLabel={displayString('page.shared.filterPopupCancel')}
          isActionDisabled={!canSave}
          isPending={isPending}
          onAction={props.onSave}
          onCancel={props.onCancelEdit}
          pendingLabel={pendingLabel}
        />
      )}
      isCloseDisabled={isPending}
      onClose={onCancel}
      onOpenChange={onOpenChange}
      open={open}
      size="md"
      testId={testId}
      title={title}
    >
      {props.mode === "view" && actions ? (
        <div className="space-y-5">
          <DialogSection testId={testId ? `${testId}-details` : undefined} title={factsTitle ?? displayString('page.shared.modalTemplatesDetails')}>
            <FactList facts={facts} testId={testId ? `${testId}-facts` : undefined} />
            {viewContent ? <div className="mt-4">{viewContent}</div> : null}
          </DialogSection>
          <DialogSection testId={testId ? `${testId}-actions` : undefined} title={displayString('page.shared.dataGridActions')}>
            <SectionRows>
              {actions.map((action) => (
                <SectionRow
                  aside={action.control}
                  facts={action.description}
                  help={action.help}
                  key={action.id}
                  layout="action"
                  name={action.name}
                  testId={action.testId}
                />
              ))}
            </SectionRows>
          </DialogSection>
        </div>
      ) : props.mode === "view" ? (
        <>
          {factsTitle ? <Eyebrow tone="muted">{factsTitle}</Eyebrow> : null}
          <FactList facts={facts} testId={testId ? `${testId}-facts` : undefined} />
          {viewContent ? <div className="mt-4">{viewContent}</div> : null}
        </>
      ) : (
        <>
          {props.children}
          {error ? <div className="mt-4"><ServerErrorBar error={error} fallback={errorFallback} title={displayString('page.shared.modalTemplatesSaveFailed')} /></div> : null}
        </>
      )}
    </Modal>
  );
}

export type ReadOnlyDetailModalProps = BaseModalTemplateProps & {
  copyLabel?: string;
  details?: Array<{
    id: string;
    label: string;
    value: ReactNode;
  }>;
  /** What it shows under the details; without it the details stand alone. */
  detailContent?: ReactNode;
  /** What Copy puts on the clipboard; without it the modal has no Copy button. */
  copyText?: string;
  /** Fills a phone's screen, for a dialog that holds a whole page. */
  isFullScreenOnPhone?: boolean;
  /**
   * `sm` for a sentence or two, such as why an action isn't available. `xl` for a whole page,
   * such as a pick screen's preview: the content sits unboxed and the dialog itself scrolls.
   */
  size?: "sm" | "lg" | "xl";
  /**
   * One thing the dialog can do besides Close that changes nothing, such as checking a provider
   * again; the primary button after Close. Held while it runs.
   */
  action?: {
    label: string;
    onClick: () => void;
    isPending?: boolean;
    pendingLabel?: string;
    testId?: string;
    /** Held off, such as a release while a check it needs still fails. */
    isDisabled?: boolean;
  };
};

/**
 * Look only: payloads and metadata, a sentence on why an action isn't available (`size="sm"`), or
 * a whole page shown unboxed (`size="xl"`, `isFullScreenOnPhone`), such as a pick screen's
 * preview. A look-only dialog may carry one `action` that changes nothing, such as a provider's
 * Check now, after Close. Without `detailContent` its details stand alone, with no box under them.
 */
export function ReadOnlyDetailModal({
  action,
  copyLabel = displayString('page.shared.modalCopyDetails'),
  copyText,
  description,
  help,
  detailContent,
  details,
  isFullScreenOnPhone = false,
  onCancel,
  onOpenChange,
  open,
  size = "lg",
  testId,
  title,
}: ReadOnlyDetailModalProps) {
  return (
    <Modal
      description={description}
      help={help}
      footer={
        <>
          {copyText === undefined ? null : <CopyButton label={copyLabel} text={copyText} />}
          <Button onClick={onCancel} type="button" variant={action ? "secondary" : undefined}>
            {displayString('page.shared.modalTemplatesClose')}
          </Button>
          {action ? (
            <Button
              data-testid={action.testId}
              disabled={action.isPending || action.isDisabled}
              onClick={action.onClick}
              type="button"
              variant="primary"
            >
              {action.isPending ? (action.pendingLabel ?? action.label) : action.label}
            </Button>
          ) : null}
        </>
      }
      isFullScreenOnPhone={isFullScreenOnPhone}
      onClose={onCancel}
      onOpenChange={onOpenChange}
      open={open}
      size={size}
      testId={testId}
      title={title}
    >
      {details?.length ? (
        <FactList columns={2} facts={details} layout="columns" />
      ) : null}
      {detailContent === undefined ? null : (
        <div
          className={cn(
            size === "xl"
              ? null
              : "max-h-96 overflow-auto rounded-lg border border-border bg-background p-4 text-sm text-foreground focus-ring-inset",
            details?.length ? "mt-4" : null,
          )}
          data-boxed={size === "xl" ? undefined : true}
          data-testid={testId ? `${testId}-content` : undefined}
        >
          {detailContent}
        </div>
      )}
    </Modal>
  );
}

/** A box the person must type a value into before a destructive action unlocks. */
export type ConfirmationInput = {
  expectedValue: string;
  helperText?: string;
  label: string;
  onChange: (value: string) => void;
  testId?: string;
  value: string;
};

export type ConfirmDialogProps = {
  cancelLabel?: string;
  children?: ReactNode;
  confirmLabel: string;
  confirmTestId?: string;
  /** Type-to-confirm: the action stays disabled until `value` matches `expectedValue`. */
  confirmationInput?: ConfirmationInput;
  /** Only when it says what will happen ("Sam Lee will no longer be an owner of Incubus"). */
  description?: ReactNode;
  /** Why the last attempt failed: a red Notice above the buttons, and the dialog stays open. */
  error?: string | null;
  isConfirmDisabled?: boolean;
  isPending?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  pendingLabel?: string;
  testId?: string;
  title: string;
  /** `danger` for an action that destroys, removes or cannot be undone. */
  tone?: "default" | "danger";
};

/**
 * The one yes/no dialog: Cancel and one action, `danger` toned for destructive ones, with an
 * optional type-to-confirm box. A failure shows inside it and keeps it open; a success closes it
 * and the caller confirms with a toast (rules/ux-rules.md §3 *Dialogs and save feedback*).
 *
 * - Props that matter: `tone="danger"` when it destroys or removes; `confirmationInput` for
 *   type-to-confirm; `error` for why the last try failed (a red `Notice` above the buttons, and
 *   the dialog stays open).
 */
export function ConfirmDialog({
  cancelLabel = "Cancel",
  children,
  confirmLabel,
  confirmTestId,
  confirmationInput,
  description,
  error,
  isConfirmDisabled = false,
  isPending = false,
  onCancel,
  onConfirm,
  onOpenChange,
  open,
  pendingLabel,
  testId,
  title,
  tone = "default",
}: ConfirmDialogProps) {
  const confirmationMatches = confirmationInput
    ? isTypedName(confirmationInput.value, confirmationInput.expectedValue)
    : true;

  return (
    <Modal
      closeLabel={displayString('page.shared.confirmDialogClose', { title })}
      description={description}
      footer={(
        <DialogActions
          actionLabel={confirmLabel}
          actionTestId={confirmTestId ?? (testId ? `${testId}-confirm` : undefined)}
          cancelLabel={cancelLabel}
          isActionDisabled={isConfirmDisabled || !confirmationMatches}
          isPending={isPending}
          onAction={onConfirm}
          onCancel={onCancel}
          pendingLabel={pendingLabel}
          tone={tone}
        />
      )}
      isCloseDisabled={isPending}
      onClose={onCancel}
      onOpenChange={onOpenChange}
      open={open}
      size="sm"
      testId={testId}
      title={title}
    >
      {confirmationInput ? (
        <FormField helperText={confirmationInput.helperText} label={confirmationInput.label}>
          <Input
            data-testid={confirmationInput.testId}
            disabled={isPending}
            onChange={(event) => confirmationInput.onChange(event.target.value)}
            value={confirmationInput.value}
          />
        </FormField>
      ) : null}
      {children}
      {error ? (
        <div className="mt-4">
          <Notice data-testid={testId ? `${testId}-error` : undefined} tone="danger">
            {error}
          </Notice>
        </div>
      ) : null}
    </Modal>
  );
}

export type AskedQuestionProps<TRequest, TShown> = {
  asks: WriteAsks<TRequest, TShown>;
  isOpen: boolean;
  isPending: boolean;
  onClose: () => void;
  onConfirm: (request: TRequest) => void;
  onType: (typed: string) => void;
  refusal: string | null;
  request: TRequest;
  shown: TShown;
  testId: string | undefined;
  typed: string;
};

/** What a consequence's read says of the question's action: whether it may be pressed, and the request it sends. */
type Consequence<TRequest> = { body: ReactNode; isConfirmOff: boolean; request: TRequest };

/**
 * The question a write's definition asks, in either of its two shapes. Internal to shared UI:
 * `useAskedWrite` draws it for a `Button` given an action and for a menu row that runs a write, and
 * the form engine for a form whose write asks.
 */
export function AskedQuestion<TRequest, TShown>(props: AskedQuestionProps<TRequest, TShown>) {
  const { asks } = props;
  if (asks.consequence === undefined) {
    return <QuestionDialog {...props} consequence={null} sentence={asks.sentence?.(props.request, props.shown)} />;
  }
  return <ConsequenceQuestion {...props} asked={asks.consequence} />;
}

/**
 * The question that says what the action will do as the API answers it. The consequence is what
 * will happen now, so it is read again every time the question opens and a kept answer is never
 * shown: the action is off while it loads, while it is read again, when the read fails and when
 * the answer says the action is not offered. Nothing is read while the question is closed.
 */
function ConsequenceQuestion<TRequest, TShown>({ asked, ...props }: AskedQuestionProps<TRequest, TShown> & { asked: AskedConsequence<TRequest> }) {
  const parts = consequenceParts(asked);
  // The read keeps its own answer type inside `askedConsequence`; here it is one query like any other.
  const query = useQuery({ ...(parts.read(props.request) as UseQueryOptions), enabled: props.isOpen, staleTime: 0 });
  const { data, error, errorUpdatedAt, isError, isFetching, refetch } = query;
  // An answer being read again, or kept from before a read that failed, is not shown: what it
  // said may no longer be what will happen.
  const answer: unknown = isFetching || isError ? undefined : data;
  const state = readsState([{ data: answer, error, errorUpdatedAt, isError, isFetching, refetch }], () => answer);
  const words = state.status === "ready" ? parts.wordsOf(state.data) : null;
  const idOf = (part: string) => (props.testId ? `${props.testId}-${part}` : undefined);
  const consequence: Consequence<TRequest> = {
    body: (
      <ReadStates size="plain" state={state} testId={idOf("consequence")}>
        {(consequenceData) => {
          const { lead, lines = [], notOffered } = parts.wordsOf(consequenceData);
          return (
            <div className="space-y-3" data-testid={idOf("consequence")}>
              <Text as="p" variant="body">{lead}</Text>
              <PlainList dense items={lines} />
              {notOffered === undefined ? null : <Notice data-testid={idOf("not-offered")} tone="warning">{notOffered}</Notice>}
            </div>
          );
        }}
      </ReadStates>
    ),
    isConfirmOff: words === null || words.notOffered !== undefined,
    request: state.status === "ready" ? parts.requestWith(props.request, state.data) : props.request,
  };
  return <QuestionDialog {...props} consequence={consequence} sentence={undefined} />;
}

function QuestionDialog<TRequest, TShown>({
  asks,
  consequence,
  isOpen,
  isPending,
  onClose,
  onConfirm,
  onType,
  refusal,
  request,
  sentence,
  shown,
  testId,
  typed,
}: AskedQuestionProps<TRequest, TShown> & { consequence: Consequence<TRequest> | null; sentence: string | undefined }) {
  const expected = asks.typed?.expects(request, shown);
  const isTyped = expected === undefined || isTypedName(typed, expected);
  return (
    <ConfirmDialog
      cancelLabel={asks.cancelLabel}
      confirmLabel={typeof asks.confirmLabel === "function" ? asks.confirmLabel(request, shown) : asks.confirmLabel}
      confirmTestId={testId ? `${testId}-confirm` : undefined}
      confirmationInput={asks.typed === undefined || expected === undefined ? undefined : {
        expectedValue: expected,
        label: asks.typed.label(request, shown),
        onChange: onType,
        testId: testId ? `${testId}-typed` : undefined,
        value: typed,
      }}
      description={sentence}
      error={refusal}
      isConfirmDisabled={!isTyped || consequence?.isConfirmOff === true}
      isPending={isPending}
      onCancel={onClose}
      onConfirm={() => onConfirm(consequence === null ? request : consequence.request)}
      onOpenChange={onClose}
      open={isOpen}
      testId={testId ? `${testId}-dialog` : undefined}
      title={asks.title(request, shown)}
      tone={asks.tone}
    >
      {consequence?.body}
    </ConfirmDialog>
  );
}
