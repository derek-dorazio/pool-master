import { displayString } from '@poolmaster/contract/display-strings';
import * as Dialog from "@radix-ui/react-dialog";
import { Check, X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { Button } from "./button";
import { cn } from "./class-names";
import { CopyButton } from "./copy-button";
import { DialogActions } from "./dialog-actions";
import { Eyebrow } from "./eyebrow";
import { FactList, type Fact } from "./fact-list";
import { FormField, Input } from "./form-field";
import { Heading } from "./heading";
import { Notice } from "./notice";
import { SectionRow, SectionRows } from "./section-card";
import { ServerErrorBar, type ServerErrorDisplayProps } from "./server-error";
import { StatusBadge } from "./status-badge";

type ModalProps = {
  children: ReactNode;
  className?: string;
  closeLabel?: string;
  contentClassName?: string;
  description?: ReactNode;
  descriptionId?: string;
  footer?: ReactNode;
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
  title: ReactNode;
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
 * PickerModal, ReadOnlyDetailModal, DetailEditModal), each of which owns its buttons, its
 * pending state and where a failure shows (rules/ux-rules.md §3 *Dialogs and save feedback*).
 */
function Modal({
  children,
  className,
  closeLabel = displayString('page.shared.modalClose'),
  contentClassName,
  description,
  descriptionId,
  footer,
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

  useEffect(() => {
    if (!open || typeof document === "undefined") {
      return;
    }

    const activeElement = document.activeElement;
    returnFocusRef.current =
      activeElement instanceof HTMLElement ? activeElement : null;
  }, [open]);

  function returnFocusToTrigger() {
    const target = returnFocusRef.current;
    returnFocusRef.current = null;

    if (!target || !document.contains(target)) {
      return;
    }

    window.requestAnimationFrame(() => {
      target.focus();
    });
  }

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen && isCloseDisabled) {
      return;
    }

    if (!nextOpen) {
      onClose?.();
      returnFocusToTrigger();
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
            "fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-3xl border border-border bg-card p-5 shadow-2xl sm:rounded-4xl sm:p-6",
            modalSizeClassNames[size],
            isFullScreenOnPhone
              ? "max-sm:left-0 max-sm:top-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0"
              : null,
            className,
          )}
          data-testid={testId}
        >
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 space-y-2">
              <Dialog.Title asChild>
                <Heading level={2} tone="inherit" variant="section" {...(titleId ? { id: titleId } : {})}>
                  {title}
                </Heading>
              </Dialog.Title>
              {description ? (
                <Dialog.Description
                  className="text-sm text-muted-foreground"
                  id={resolvedDescriptionId}
                >
                  {description}
                </Dialog.Description>
              ) : null}
            </div>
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

          {onSubmit ? (
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                onSubmit();
              }}
            >
              <ModalBody contentClassName={contentClassName} footer={footer}>{children}</ModalBody>
            </form>
          ) : (
            <ModalBody contentClassName={contentClassName} footer={footer}>{children}</ModalBody>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** A dialog's content, then its footer of buttons. */
function ModalBody({ children, contentClassName, footer }: { children: ReactNode; contentClassName?: string; footer?: ReactNode }) {
  return (
    <>
      <div className={cn("mt-6", contentClassName)}>{children}</div>

      {footer ? (
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          {footer}
        </div>
      ) : null}
    </>
  );
}

type BaseModalTemplateProps = {
  description?: ReactNode;
  onCancel: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  testId?: string;
  title: ReactNode;
};

export type FormModalProps = BaseModalTemplateProps & {
  canSave?: boolean;
  cancelLabel?: string;
  children: ReactNode;
  error?: Error | null;
  /** What a refused save says for a code whose own message would mislead here. */
  errorContext?: ServerErrorDisplayProps["context"];
  errorFallback?: string;
  errorMessage?: ReactNode;
  errorTitle?: string;
  isPending?: boolean;
  onSave: () => void;
  pendingLabel?: string;
  saveLabel: string;
  saveTestId?: string;
  size?: "sm" | "md" | "lg" | "xl";
};

export function FormModal({
  canSave = true,
  cancelLabel = "Cancel",
  children,
  description,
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
        <ServerErrorBar
          className="mt-4"
          context={errorContext}
          error={error}
          fallback={errorFallback}
          title={errorTitle ?? displayString('page.shared.modalTemplatesSaveFailed')}
        />
      ) : errorMessage ? (
        <Notice className="mt-4" tone="danger">
          {errorMessage}
        </Notice>
      ) : null}
    </Modal>
  );
}

/** One action in a detail dialog's Actions section: its name, a line on what it does, and its button. */
export type DetailAction = {
  id: string;
  name: ReactNode;
  description: ReactNode;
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
      footer={props.mode === "view" ? (
        <>
          <Button onClick={onCancel} type="button" variant="secondary">
            {displayString('page.shared.modalTemplatesClose')}
          </Button>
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
          {error ? <ServerErrorBar className="mt-4" error={error} fallback={errorFallback} title={displayString('page.shared.modalTemplatesSaveFailed')} /> : null}
        </>
      )}
    </Modal>
  );
}

export type PickerModalItem = {
  id: string;
};

export type PickerModalProps<TItem extends PickerModalItem> =
  BaseModalTemplateProps & {
    /** The apply button's words; defaults to "Apply". A multi-pick says how many, as "Add selected (3)". */
    applyLabel?: ReactNode;
    canApply?: boolean;
    emptyMessage?: ReactNode;
    errorMessage?: ReactNode;
    /** Fields shown above the search, such as a choice of source. */
    filters?: ReactNode;
    getItemLabel: (item: TItem) => string;
    isPending?: boolean;
    itemTestIdPrefix?: string;
    items: readonly TItem[];
    onApply: () => void;
    onSelect: (item: TItem) => void;
    renderItem?: (item: TItem, selected: boolean) => ReactNode;
    search?: {
      label: string;
      onChange: (value: string) => void;
      placeholder?: string;
      testId?: string;
      value: string;
    };
    /** One pick: the chosen item's id. */
    selectedId?: string | null;
    /** Several picks: every chosen item's id. Takes the place of `selectedId`. */
    selectedIds?: ReadonlySet<string>;
  };

export function PickerModal<TItem extends PickerModalItem>({
  applyLabel = "Apply",
  canApply = true,
  description,
  emptyMessage = displayString('page.shared.modalNoOptions'),
  errorMessage,
  filters,
  getItemLabel,
  isPending = false,
  itemTestIdPrefix = "picker-modal-item",
  items,
  onApply,
  onCancel,
  onOpenChange,
  onSelect,
  open,
  renderItem,
  search,
  selectedId,
  selectedIds,
  testId,
  title,
}: PickerModalProps<TItem>) {
  return (
    <Modal
      description={description}
      footer={
        <>
          <Button
            disabled={isPending}
            onClick={onCancel}
            type="button"
            variant="secondary"
          >
            {displayString('page.shared.filterPopupCancel')}
          </Button>
          <Button
            data-testid={testId ? `${testId}-apply` : undefined}
            disabled={!canApply || isPending}
            isLoading={isPending}
            onClick={onApply}
            type="button"
          >
            {applyLabel}
          </Button>
        </>
      }
      isCloseDisabled={isPending}
      onClose={onCancel}
      onOpenChange={onOpenChange}
      open={open}
      size="lg"
      testId={testId}
      title={title}
    >
      {filters ? <div className={search ? "mb-4" : undefined}>{filters}</div> : null}
      {search ? (
        <FormField label={search.label}>
          <Input
            data-testid={search.testId}
            onChange={(event) => search.onChange(event.target.value)}
            placeholder={search.placeholder}
            type="search"
            value={search.value}
          />
        </FormField>
      ) : null}

      <div
        className={cn(
          "grid max-h-96 gap-2 overflow-y-auto pr-1",
          search ? "mt-4" : null,
        )}
      >
        {items.length > 0 ? (
          items.map((item) => {
            const selected = selectedIds ? selectedIds.has(item.id) : item.id === selectedId;

            return (
              <button
                aria-pressed={selected}
                className={cn(
                  "flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-left transition",
                  selected
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border bg-card text-foreground hover:bg-muted/40",
                )}
                data-testid={`${itemTestIdPrefix}-${item.id}`}
                key={item.id}
                onClick={() => onSelect(item)}
                type="button"
              >
                <span className="min-w-0">
                  {renderItem ? renderItem(item, selected) : getItemLabel(item)}
                </span>
                {selected ? (
                  <StatusBadge tone="active">
                    <Check aria-hidden size={14} />
                    {displayString('page.shared.modalTemplatesSelected')}
                  </StatusBadge>
                ) : null}
              </button>
            );
          })
        ) : (
          <p className="rounded-lg border border-border bg-background px-4 py-5 text-sm text-muted-foreground">
            {emptyMessage}
          </p>
        )}
      </div>
      {errorMessage ? (
        <Notice className="mt-4" tone="danger">
          {errorMessage}
        </Notice>
      ) : null}
    </Modal>
  );
}

export type ReadOnlyDetailModalProps = BaseModalTemplateProps & {
  copyLabel?: string;
  details?: Array<{
    id: string;
    label: ReactNode;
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

export function ReadOnlyDetailModal({
  action,
  copyLabel = displayString('page.shared.modalCopyDetails'),
  copyText,
  description,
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
              : "max-h-96 overflow-auto rounded-lg border border-border bg-background p-4 text-sm text-foreground",
            details?.length ? "mt-4" : null,
          )}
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
  helperText?: ReactNode;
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
  error?: ReactNode;
  isConfirmDisabled?: boolean;
  isPending?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  pendingLabel?: string;
  testId?: string;
  title: ReactNode;
  /** `danger` for an action that destroys, removes or cannot be undone. */
  tone?: "default" | "danger";
};

/**
 * The one yes/no dialog: Cancel and one action, `danger` toned for destructive ones, with an
 * optional type-to-confirm box. A failure shows inside it and keeps it open; a success closes it
 * and the caller confirms with a toast (rules/ux-rules.md §3 *Dialogs and save feedback*).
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
    ? confirmationInput.value === confirmationInput.expectedValue
    : true;

  return (
    <Modal
      closeLabel={typeof title === "string" ? displayString('page.shared.confirmDialogClose', { title }) : undefined}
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
        <Notice className="mt-4" data-testid={testId ? `${testId}-error` : undefined} tone="danger">
          {error}
        </Notice>
      ) : null}
    </Modal>
  );
}
