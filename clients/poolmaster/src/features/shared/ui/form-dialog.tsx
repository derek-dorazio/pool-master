import { displayString } from '@poolmaster/contract/display-strings';
import { use, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useNavigate } from "react-router";
import type { z } from "zod";
import type { WriteRequest } from "@/lib/api-writes";
import { DialogActions } from "./dialog-actions";
import { useFormEngine, type FormFieldEntry, type FormOf, type FormSchema, type FormStart } from "./form";
import { RefusableFields } from "./form-refusal";
import { FrameReads, type FrameAnswers } from "./frame-reads";
import { Modal, ModalFooter } from "./modal-templates";
import { ReadStates } from "./read-states";
import { ErrorState, LoadingState } from "./state";
import { failedLineText } from "./state-copy";
import type { StatedRefusal } from "./refusal";
import { useReads, type Reads, type ReadsData } from "./use-reads";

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

/** A dialog whose page already holds what the form offers and starts from. */
type PlainFormDialogProps<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest> = FormDialogFrame & FormOf<Schema, TAnswer, TRequest> & { failed?: never; loading?: never; reads?: never };

/** `Omit` that keeps each side of the form's either-or props. */
type EachWithout<TProps, TKey extends PropertyKey> = TProps extends unknown ? Omit<TProps, TKey> : never;

/** A dialog that reads what the form offers when it opens: what the form takes is then a function of the data. */
type ReadingFormDialogProps<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest, TReads extends Reads> = FormDialogFrame & EachWithout<Extract<FormOf<Schema, TAnswer, TRequest>, { goes?: undefined }>, "fields" | "request" | "values"> & {
  /** One read's generated query options, or several by name. They run only while the dialog is open. */
  reads: TReads;
  fields: (field: Parameters<FormOf<Schema, TAnswer, TRequest>["fields"]>[0], data: ReadsData<TReads>) => readonly FormFieldEntry[];
  /** What the form starts from, as the read states it. It places what the read answered, and decides nothing. */
  values: (data: ReadsData<TReads>) => FormStart<Schema>;
  request: (values: z.output<Schema>, data: ReadsData<TReads>) => TRequest;
  /** What did not load, when the shared sentence is too little. */
  failed?: string;
  /** What is loading, when the shared "Loading..." is too little. */
  loading?: string;
};

type FormDialogProps<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest, TReads extends Reads> =
  | PlainFormDialogProps<Schema, TAnswer, TRequest>
  | ReadingFormDialogProps<Schema, TAnswer, TRequest, TReads>;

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
 *   - `dateTime`: a date and time, typed as the wall clock in the `timeZone` an API read gave (the
 *     league's) and sent as the instant. Two in a row stand side by side on a computer.
 *   - `icon`: one icon out of a set.
 *   - On any kind but the icon: `locked` (the API's reason the value cannot change), `helperText`
 *     as a function of the form's values (words only, never a worked-out fact), and `shownWhen: {
 *     field, is }` (shown only for those values of another field; unsent and unchecked while
 *     hidden). On `select`, `number`, `money` and `choice`: `proposes`, which fills another field
 *     from rows an API read gave until the person sets that field themselves.
 * - `reads`: for a dialog whose choices are not on the page, because most visits never open it,
 *   and for one whose save is checked against the version it read (a settings group): that form
 *   must start from the newest answer and keep it until it closes. Give it the read's generated query options, as `Page` takes them, and `fields`, `values`
 *   and `request` are handed the data. The reads run only while the dialog is open. Until they
 *   answer, the dialog stands open with the loading line, or the failed line with Try again, in the
 *   fields' place; Save is off and leaving asks nothing. The form then starts once from that
 *   answer with the keyboard on its first field, and no later answer touches it: the dialog closes
 *   after a save, so the next opening reads again. Not for anything else the page already holds, nor
 *   for a dialog that only shows a read (`ReadOnlyDetailModal`).
 * - A request that is one of several shapes is given as it is generated, a union. The form draws,
 *   checks and sends only the fields of the shape its values are in, and reads "(optional)" and
 *   "is required" from it. The screen gives no `shownWhen` and no rule for that; `values` names
 *   every shape's keys. What was typed for another shape is kept until the form closes, never sent.
 * - Without `reads`, its values are the page's. Opened while the page around it is reading again,
 *   it stands open with the same loading line, or the failed line with Try again, until the page's
 *   answers are the latest, and starts from those: never from an answer left from before a save.
 *   A screen does nothing for this and cannot turn it off. It covers the reads of the page frame
 *   (`Page`, `PageByRead`) and, for a row's dialog, of its list (`ListPage`, `ListSection`); values
 *   from a read the screen makes any other way are not waited for. A form that `creates` starts
 *   from nothing that was read, so it opens at once.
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
export function FormDialog<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>(props: PlainFormDialogProps<Schema, TAnswer, TRequest>): ReactNode;
export function FormDialog<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest, TReads extends Reads>(props: ReadingFormDialogProps<Schema, TAnswer, TRequest, TReads>): ReactNode;
export function FormDialog<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest, TReads extends Reads>(props: FormDialogProps<Schema, TAnswer, TRequest, TReads>) {
  // Mounted only while open, so each opening starts from the thing as it is now.
  if (!props.open) return null;
  return waitsOnReads(props) ? <ReadingFormDialog {...props} /> : <PlainFormDialog {...props} />;
}

function waitsOnReads<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest, TReads extends Reads>(props: FormDialogProps<Schema, TAnswer, TRequest, TReads>): props is ReadingFormDialogProps<Schema, TAnswer, TRequest, TReads> {
  return props.reads !== undefined;
}

function PlainFormDialog<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>({ description, onClose, refusal = null, size, title, ...formOf }: PlainFormDialogProps<Schema, TAnswer, TRequest>) {
  // Its values are the page's: it opens only once the page's answers are the latest, as a form page does.
  const answers = use(FrameReads);
  // Set by the first draw on the latest answers, so nothing typed is ever lost to a later read.
  // A form for a new thing starts from nothing the page read, so it has nothing to wait for.
  const [hasOpened, setHasOpened] = useState(answers.status === "latest" || formOf.creates !== undefined);
  if (!hasOpened && answers.status === "latest") setHasOpened(true);
  const waitsOn = hasOpened || answers.status === "latest" ? null : answers;
  // The fields arrive after the dialog opened only if it has waited.
  const [hasWaited] = useState(waitsOn !== null);
  return (
    <DialogFrame description={description} onClose={onClose} size={size} testId={formOf.testId} title={title}>
      {(frame) => (waitsOn === null
        ? <FormInDialog {...frame} formOf={formOf} onClose={onClose} refusal={refusal} takesKeyboard={hasWaited} />
        : <WaitingForThePage actionLabel={formOf.creates ?? formOf.submits} answers={waitsOn} onLeave={onClose} testId={formOf.testId} />)}
    </DialogFrame>
  );
}

/** The fields' place while the page behind the dialog reads again: the same line and buttons as a dialog waiting on its own reads. */
function WaitingForThePage({ actionLabel, answers, onLeave, testId }: {
  actionLabel: string | undefined;
  answers: Exclude<FrameAnswers, { status: "latest" }>;
  onLeave: () => void;
  testId: string;
}) {
  const lineId = useId();
  return (
    <>
      {answers.status === "failed"
        ? <ErrorState body={failedLineText(answers.failure)} isRetrying={answers.isRetrying} lineId={lineId} onRetry={answers.retry} size="plain" testId={`${testId}-error`} />
        : <LoadingState lineId={lineId} size="plain" testId={`${testId}-loading`} />}
      <WaitingFooter actionLabel={actionLabel} lineId={lineId} onLeave={onLeave} testId={testId} />
    </>
  );
}

/** Cancel live and the form's button off, under the line that says why. */
function WaitingFooter({ actionLabel, lineId, onLeave, testId }: { actionLabel: string | undefined; lineId: string; onLeave: () => void; testId: string }) {
  return (
    <ModalFooter>
      <DialogActions
        actionLabel={actionLabel ?? displayString('page.shared.buttonSave')}
        actionTestId={`${testId}-save`}
        cancelLabel={displayString('page.shared.buttonCancel')}
        describedBy={lineId}
        isActionDisabled
        isPending={false}
        onAction={() => undefined}
        onCancel={onLeave}
      />
    </ModalFooter>
  );
}

function ReadingFormDialog<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest, TReads extends Reads>({ description, failed, fields, loading, onClose, reads, refusal = null, request, size, title, values, ...formOf }: ReadingFormDialogProps<Schema, TAnswer, TRequest, TReads>) {
  // The first answer since the dialog opened. Nothing reads on once it is here, so nothing typed is ever lost to a later one.
  const [answer, setAnswer] = useState<{ is: ReadsData<TReads> } | null>(null);
  return (
    <DialogFrame description={description} onClose={onClose} size={size} testId={formOf.testId} title={title}>
      {(frame) => (answer === null ? (
        <WaitingForReads actionLabel={formOf.creates ?? formOf.submits} failed={failed} loading={loading} onAnswer={setAnswer} onLeave={onClose} reads={reads} testId={formOf.testId} />
      ) : (
        <FormInDialog
          {...frame}
          formOf={{
            ...formOf,
            fields: (field) => fields(field, answer.is),
            request: (checked: z.output<Schema>) => request(checked, answer.is),
            values: values(answer.is),
          }}
          onClose={onClose}
          refusal={refusal}
          takesKeyboard
        />
      ))}
    </DialogFrame>
  );
}

/** What the dialog's X and Escape ask of the form inside it, once there is one. */
type FormHold = { leave: () => void };
type HeldBy = { hold: Ref<FormHold>; onBusy: (isBusy: boolean) => void };

/**
 * The dialog around the form, or around the wait for it: one dialog through both, so it opens once
 * and hands the keyboard back once.
 */
function DialogFrame({ children, description, onClose, size = "md", testId, title }: Pick<FormDialogFrame, "description" | "onClose" | "size" | "title"> & {
  children: (heldBy: HeldBy) => ReactNode;
  testId: string;
}) {
  const hold = useRef<FormHold>(null);
  const [isBusy, setIsBusy] = useState(false);
  return (
    <Modal
      description={description}
      isCloseDisabled={isBusy}
      // The X and Escape leave as Cancel does, asking first when something was changed.
      onOpenChange={(isOpen) => {
        if (isOpen) return;
        if (hold.current === null) onClose();
        else hold.current.leave();
      }}
      open
      size={size}
      testId={`${testId}-dialog`}
      title={title}
    >
      {children({ hold, onBusy: setIsBusy })}
    </Modal>
  );
}

/** The fields' place until the reads answer, with Cancel live and the form's button off. */
function WaitingForReads<TReads extends Reads>({ actionLabel, failed, loading, onAnswer, onLeave, reads, testId }: {
  actionLabel: string | undefined;
  failed?: string;
  loading?: string;
  onAnswer: (answer: { is: ReadsData<TReads> }) => void;
  onLeave: () => void;
  reads: TReads;
  testId: string;
}) {
  const state = useReads(reads, { waitsForLatest: true });
  const lineId = useId();
  // Before the screen is painted, so no empty dialog shows between the line and the fields.
  useLayoutEffect(() => {
    if (state.status === "ready") onAnswer({ is: state.data });
  });
  return (
    <>
      <ReadStates failed={failed} lineId={lineId} loading={loading} size="plain" state={state} testId={testId}>{() => null}</ReadStates>
      <WaitingFooter actionLabel={actionLabel} lineId={lineId} onLeave={onLeave} testId={testId} />
    </>
  );
}

type FormInDialogProps<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest> = HeldBy & {
  formOf: FormOf<Schema, TAnswer, TRequest>;
  onClose: () => void;
  refusal: StatedRefusal | null;
  /** The fields arrived after the dialog opened, so the first one takes the keyboard. */
  takesKeyboard?: boolean;
};

function FormInDialog<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>(props: FormInDialogProps<Schema, TAnswer, TRequest>) {
  // Only a dialog that goes needs the router.
  return props.formOf.goes === undefined ? <OpenForm {...props} /> : <GoingForm {...props} />;
}

function GoingForm<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>(props: FormInDialogProps<Schema, TAnswer, TRequest>) {
  const navigate = useNavigate();
  return (
    <OpenForm
      {...props}
      onGo={(address) => {
        props.onClose();
        void navigate(address);
      }}
    />
  );
}

function OpenForm<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>({ formOf, hold, onBusy, onClose, onGo, refusal, takesKeyboard = false }: FormInDialogProps<Schema, TAnswer, TRequest> & { onGo?: (address: string) => void }) {
  const engine = useFormEngine(formOf, { onGo, onLeft: onClose, onSaved: onClose });
  const reasonId = `${formOf.testId}-save-reason`;
  const { isBusy } = engine;
  useImperativeHandle(hold, () => ({ leave: engine.leave }));
  useLayoutEffect(() => onBusy(isBusy), [isBusy, onBusy]);
  // Once, as the form arrives.
  const arrive = useRef(takesKeyboard ? engine.focusFirstField : null);
  useEffect(() => {
    arrive.current?.();
    arrive.current = null;
  }, []);
  // A submit from Enter in a field passes the button, so the refusal is asked here too.
  const submit = () => {
    if (refusal === null) engine.submit();
  };
  return (
    <>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <RefusableFields message={engine.message} reasonId={reasonId} refusal={refusal} staysLive={formOf.submits !== undefined} testId={formOf.testId}>
          {engine.fields}
        </RefusableFields>
        <ModalFooter>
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
        </ModalFooter>
      </form>
      {engine.questions}
    </>
  );
}
