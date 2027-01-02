import { displayString } from '@poolmaster/contract/display-strings';
import { useNavigate } from "react-router";
import type { WriteRequest } from "@/lib/api-writes";
import { DialogActions } from "./dialog-actions";
import { useFormEngine, type FormOf, type FormSchema } from "./form";
import { RefusableFields } from "./form-refusal";
import { Modal } from "./modal-templates";
import type { StatedRefusal } from "./refusal";

type FormDialogFrame = {
  open: boolean;
  /** Closes the dialog: after a save, and when the person leaves without saving. */
  onClose: () => void;
  title: string;
  /** Only when the dialog needs one line on what it changes. */
  description?: string;
  size?: "sm" | "md" | "lg" | "xl";
  /** Why the API says the form cannot be saved now. The dialog says so above the fields, which are held, and the button is off. */
  refusal?: StatedRefusal | null;
};

export type FormDialogProps<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest> = FormDialogFrame & FormOf<Schema, TAnswer, TRequest>;

/**
 * The form in a dialog, for editing: up to three simple fields, opened from an Edit button, with
 * the page behind it left as it is. `creates`, the button's word, makes it a form for a new
 * thing, with its button on from the start. The dialog places Cancel and Save itself and closes when the save
 * has landed; the write's own confirmation says it was saved.
 *
 * Give it the dialog's title and whether it is open, and the form's five things (`schema`,
 * `fields`, `values`, `write`, `request`; see `form.tsx`). It needs no busy flag, no refusal, no
 * Save handler and no reset: each opening starts from `values` as they are then.
 *
 * Do not use it for: more than three fields, a field that needs room (choice cards, a list, a
 * preview), or a form with sections (the form page); a form the person came to the page to fill
 * in (the form page, as one section of the page); a one-way action with nothing to fill in (a `Button` whose write asks).
 *
 * - A screen gives: `schema` (the generated request schema, or a `pick` of it: every limit is read
 *   from it, and a hand-written schema is never needed), `fields` (the fields as data, each named
 *   by a key of the schema, made with the builder; the kinds are listed under *The form's field
 *   kinds* below), `values` (what it starts from), `write` and `request`, `title`, `open`,
 *   `onClose`, and one `testId` (the dialog is `-dialog`, Save is `-save`, the message is
 *   `-message`, each field is `-<key>`).
 * - The form's field kinds (`field.<kind>(key, { label, ... })`):
 *   - `text`: one line. `as: "email"` and `as: "code"` set the keyboard; a code also holds capitals as typed.
 *   - `longText`: a description or a message.
 *   - `password`: with show and hide. `confirm` adds the box it is typed into again. That the two
 *     match is the only check the form itself owns; every other check is the API's request schema.
 *   - `number`: a text box read as a number. Bounds are the schema's; `min` and `max` only for a
 *     bound an API read gave.
 *   - `money`: US dollars in the box, cents in the form's value and in what it sends. Bounds are the
 *     schema's, in cents. A screen converts nothing.
 *   - `select`: one of a list, as a drop-down.
 *   - `choice`: one of a few, all on show: segments, or `look: "cards"`. An option may be
 *     refused, with the API's `refusal`, and may carry `sets`, one more key it fills in, for one
 *     list that picks a case of the request and its value (each points profile, then Custom).
 *   - `numbers`: a few whole numbers in one box, separated by commas.
 *   - `lines`: a list of short texts, one a line; a refused entry is named. Not for numbers or people's emails.
 *   - `checks`: any number of a list, a tick each. An option may be `locked` with the API's
 *     reason.
 *   - `yesNo`: one yes or no saved with the form, as a checkbox. Not when it takes effect at once:
 *     that is a `Switch`.
 *   - `emails`: many addresses in one box.
 *   - `timeZone`: a time zone.
 *   - `icon`: one icon out of a set.
 *   - On any kind but the icon: `locked` (the API's reason the value cannot change), `helperText`
 *     as a function of the form's values (words only, never a worked-out fact), and `shownWhen: {
 *     field, is }` (shown only for those values of another field; unsent and unchecked while
 *     hidden). On `select`, `number`, `money` and `choice`: `proposes`, which fills another field
 *     from rows an API read gave until the person sets that field themselves.
 * - A request that is one of several shapes is given as it is generated, a union. The form draws,
 *   checks and sends only the fields of the shape its values are in, and reads "(optional)" and
 *   "is required" from it. The screen gives no `shownWhen` and no rule for that; `values` names
 *   every shape's keys. What was typed for another shape is kept until the form closes, never sent.
 * - A refusal's details: a refusal the API says is about one field the form draws is said under
 *   that field (the form reads `refusedFieldOf`, never a code); a step the refusal offers is the
 *   message's one link when the screen gives `offerTo`, its route for the step.
 * - A screen cannot give: a busy flag or busy words, a refusal or where it shows, its own Save or
 *   Cancel, a reset, a length typed by hand, a field's "required" sentence.
 * - A write whose definition asks is asked here too: once the fields pass their checks the question
 *   opens with what was typed, and confirming saves. Refused, the question goes and the form says
 *   why, with everything typed kept.
 * - What it does: checks on Save and says what is wrong under the field, in the field's name
 *   ("League name is required."), with the keyboard on the first one; trims text and sends an
 *   optional text left empty as null where the schema takes null and as absent where it does not;
 *   two presses in one instant send once; a check that fails on a value with no field says so at
 *   the top of the form; Save is off until something has changed, and Cancel, the X and Escape are
 *   never off; while saving, the button spins and every field, Cancel, the X and Escape are held;
 *   refused, it stays open and says why at the top of the form, which takes the keyboard; leaving
 *   with changes asks "Discard your changes?".
 * - A dialog that only collects what an address needs, and saves nothing, takes `goes` in place
 *   of `write` and `request`: its button says Continue, the schema's checks run first, and closing
 *   it asks nothing. Not for a search or a filter, which are not forms, and not when anything is
 *   written, however small. It needs a router.
 * - A field kind that is missing is raised and added to the builder in `form.tsx` first. It is
 *   never drawn on the screen beside the form.
 */
export function FormDialog<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>(props: FormDialogProps<Schema, TAnswer, TRequest>) {
  // Mounted only while open, so each opening starts from the thing as it is now.
  if (!props.open) return null;
  // Only a dialog that goes needs the router.
  return props.goes === undefined ? <OpenFormDialog {...props} /> : <GoingFormDialog {...props} />;
}

function GoingFormDialog<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>(props: FormDialogProps<Schema, TAnswer, TRequest>) {
  const navigate = useNavigate();
  return (
    <OpenFormDialog
      {...props}
      onGo={(address) => {
        props.onClose();
        void navigate(address);
      }}
    />
  );
}

function OpenFormDialog<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>({ description, onClose, onGo, refusal = null, size = "md", title, ...formOf }: FormDialogProps<Schema, TAnswer, TRequest> & { onGo?: (address: string) => void }) {
  const engine = useFormEngine(formOf, { onGo, onLeft: onClose, onSaved: onClose });
  const reasonId = `${formOf.testId}-save-reason`;
  // A submit from Enter in a field passes the button, so the refusal is asked here too.
  const submit = () => {
    if (refusal === null) engine.submit();
  };
  return (
    <>
      <Modal
        description={description}
        footer={(<>
          {engine.checkButton}
          <DialogActions
            actionLabel={engine.actionLabel ?? displayString('page.shared.buttonSave')}
            actionTestId={`${formOf.testId}-save`}
            cancelLabel={displayString('page.shared.buttonCancel')}
            describedBy={refusal === null ? undefined : reasonId}
            isActionDisabled={refusal === null && !engine.canSave}
            isActionHeld={engine.isHeld || refusal !== null}
            offBecause={refusal !== null || engine.canSave ? undefined : displayString('page.shared.formNothingChanged')}
            isPending={engine.isBusy}
            onAction={submit}
            onCancel={engine.leave}
            submitsForm
          />
        </>)}
        isCloseDisabled={engine.isBusy}
        // The X and Escape leave as Cancel does, asking first when something was changed.
        onOpenChange={(isOpen) => {
          if (!isOpen) engine.leave();
        }}
        onSubmit={submit}
        open
        size={size}
        testId={`${formOf.testId}-dialog`}
        title={title}
      >
        <RefusableFields message={engine.message} reasonId={reasonId} refusal={refusal} staysLive={formOf.submits !== undefined} testId={formOf.testId}>
          {engine.fields}
        </RefusableFields>
      </Modal>
      {engine.questions}
    </>
  );
}
