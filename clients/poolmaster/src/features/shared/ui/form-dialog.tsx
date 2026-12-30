import { displayString } from '@poolmaster/contract/display-strings';
import type { WriteRequest } from "@/lib/api-writes";
import { DialogActions } from "./dialog-actions";
import { useFormEngine, type FormOf, type FormSchema } from "./form";
import { Modal } from "./modal-templates";

type FormDialogFrame = {
  open: boolean;
  /** Closes the dialog: after a save, and when the person leaves without saving. */
  onClose: () => void;
  title: string;
  /** Only when the dialog needs one line on what it changes. */
  description?: string;
  size?: "sm" | "md" | "lg" | "xl";
};

export type FormDialogProps<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest> = FormDialogFrame & FormOf<Schema, TAnswer, TRequest>;

/**
 * The form in a dialog, for editing: up to three simple fields, opened from an Edit button, with
 * the page behind it left as it is. It has no create mode yet (a create form's button is on from
 * the start and carries the create word); that arrives with its first screen (#4290), so do not
 * open this from a Create button. The dialog places Cancel and Save itself and closes when the save
 * has landed; the write's own confirmation says it was saved.
 *
 * Give it the dialog's title and whether it is open, and the form's five things (`schema`,
 * `fields`, `values`, `write`, `request`; see `form.tsx`). It needs no busy flag, no refusal, no
 * Save handler and no reset: each opening starts from `values` as they are then.
 *
 * Do not use it for: more than three fields, a field that needs room (choice cards, a list, a
 * preview), or a form with sections (the form page); a small add form that stays on the page and
 * is used again and again (the form card); a thing the person looks at before changing
 * (`DetailEditModal`); a one-way action with nothing to fill in (a `Button` whose write asks).
 */
export function FormDialog<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>(props: FormDialogProps<Schema, TAnswer, TRequest>) {
  // Mounted only while open, so each opening starts from the thing as it is now.
  return props.open ? <OpenFormDialog {...props} /> : null;
}

function OpenFormDialog<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>({ description, onClose, size = "md", title, ...formOf }: FormDialogProps<Schema, TAnswer, TRequest>) {
  const engine = useFormEngine(formOf, { onLeft: onClose, onSaved: onClose });
  return (
    <>
      <Modal
        description={description}
        footer={(
          <DialogActions
            actionLabel={displayString('page.shared.buttonSave')}
            actionTestId={`${formOf.testId}-save`}
            cancelLabel={displayString('page.shared.buttonCancel')}
            isActionDisabled={!engine.hasChanges}
            offBecause={engine.hasChanges ? undefined : displayString('page.shared.formNothingChanged')}
            isPending={engine.isBusy}
            onAction={engine.submit}
            onCancel={engine.leave}
            submitsForm
          />
        )}
        isCloseDisabled={engine.isBusy}
        // The X and Escape leave as Cancel does, asking first when something was changed.
        onOpenChange={(isOpen) => {
          if (!isOpen) engine.leave();
        }}
        onSubmit={engine.submit}
        open
        size={size}
        testId={`${formOf.testId}-dialog`}
        title={title}
      >
        {engine.message}
        {engine.fields}
      </Modal>
      {engine.discardQuestion}
    </>
  );
}
