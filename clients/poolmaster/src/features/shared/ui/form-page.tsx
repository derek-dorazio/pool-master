import { displayString } from '@poolmaster/contract/display-strings';
import { use, useEffect, useRef, useState } from "react";
import { useBlocker, useNavigate, type Blocker, type To } from "react-router";
import type { WriteRequest } from "@/lib/api-writes";
import { LinkButton } from "./button";
import { cn, TOP_EDGE_WHEN_REFUSED } from "./class-names";
import { useFormEngine, type FormPageOf, type FormSchema, type FormStart } from "./form";
import { RefusableFields, RefusalReason } from "./form-refusal";
import { FrameReads, type FrameAnswers } from "./frame-reads";
import { CancelButton, SaveButton } from "./frame-buttons";
import { HelpTip } from "./help-tip";
import { Page, type PageFacts } from "./page";
import type { StatedRefusal } from "./refusal";
import { SectionCard } from "./section-card";
import { LoadingState } from "./state";
import { StickyActionBar } from "./sticky-action-bar";
import { Text } from "./text";
import { TileFrame } from "./tile";

type FormPageFrame = {
  title: string;
  /** How the form works, behind a (?) after the title, never a sentence on the page. */
  help?: string;
  /** Why the API says the form cannot be saved now. The page says so above the fields, which are held, and the button is off. */
  refusal?: StatedRefusal | null;
  /**
   * The one other way on for a person this form is not for, as a quiet link at the start of the
   * button row: "I already have an account". Words and where it goes, never a second action.
   */
  otherWay?: { label: string; to: To; state?: unknown };
} & (
  | {
      inSection?: false;
      /** The trail up to this page, on the header's first line. */
      breadcrumbs?: PageFacts["breadcrumbs"];
      /** The line under the title: the facts the form acts on, never how it works. */
      facts?: PageFacts["facts"];
      /** Where Cancel goes, and where the person lands if they discard their changes. */
      cancelTo: string;
    }
  | {
      /**
       * The form is one section of a page that has a header of its own: `title` is the section's
       * heading, and there is no page header or trail. A page holds one form, so one of these at most.
       */
      inSection: true;
      breadcrumbs?: never;
      facts?: never;
      /** Where Cancel goes. Left out, the section has no Cancel: the person leaves by the page's own navigation, and is still asked. */
      cancelTo?: string;
    }
);

export type FormPageProps<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest> = FormPageFrame & FormPageOf<Schema, TAnswer, TRequest> & OnceSaved<Schema, TAnswer>;

/**
 * What the page does once saved: it goes where `then` says, or stays and shows what was saved. A
 * form that edits says which, always. One that creates may say neither, where its page
 * puts something else in its place once the new thing is there.
 */
export type OnceSaved<Schema extends FormSchema, TAnswer> =
  | { then: (answer: TAnswer) => void; savedValues?: undefined }
  | {
      then?: undefined;
      /** The form's `values` again, from the write's answer: the API may have tidied what was typed. */
      savedValues: (answer: TAnswer) => FormStart<Schema>;
    }
  | { creates: string; then?: undefined; savedValues?: undefined };

/**
 * The form as a page: a `Page` whose body is the fields in one card and one row with Cancel and the
 * one button that keeps the change. For a form the person came to the page to fill in. On a phone,
 * while that row is out of view, a bar at the bottom of the screen keeps the button in reach.
 *
 * Give it the page's title and where Cancel goes, and the form's five things (`schema`, `fields`,
 * `values`, `write`, `request`; see `form.tsx`). `creates`, the button's word, makes it a form for a
 * new thing, with its button on from the start; `submits` does the same for a form that hands in
 * what the person has made (the Name and submit card of a pick screen). It needs no busy flag, no refusal and no submit
 * handler. Leaving with changes asks first, by Cancel, a link, the browser's Back or closing the
 * tab. Once saved, the page goes where the screen's `then` says, or stays and starts again from
 * `savedValues`, the values as the API answered them.
 *
 * A long form stands in titled parts: `field.section({ title, help, step }, [fields])` among the
 * `fields`, numbered where the form is filled in order. `check` adds the one button that shows
 * what has been filled in before it is kept ("Preview picks").
 *
 * `inSection` makes it one section of a page that has its own header (sign in, a join page, the
 * entry box on a pick screen): the title is the section's heading and Cancel is drawn only when
 * `cancelTo` is given. Everything else is the same form.
 *
 * Mount it with a `key` of the thing it edits, so it starts again for another thing. It must be
 * under the app's router, which is where it learns that the person is leaving.
 *
 * Do not use it for: a quick edit or create started from a list or a button, where leaving the
 * page would lose the person's place (`FormDialog`); a second form on a page that has one (a tab
 * or a page of its own); one switch (`Switch` saves its own flip); an action with nothing to fill
 * in (a `Button` given its write).
 *
 * - A screen gives: the form's five things as for `FormDialog` (`schema`, `fields`, `values`,
 *   `write`, `request`), `title`, `cancelTo` (where Cancel and a finished discard go),
 *   `breadcrumbs`, `facts` and `help` for the header, and one `testId` (the page is `-page`, the
 *   form in it `-form`, Save is `-save`, the message is `-message`, each field is `-<key>`). A
 *   create form gives `creates`, its button's word ("Create team"): the button is on from the
 *   start. A form that submits gives `submits` instead ("Submit"), never both; its fields travel
 *   in the submit's one request. Once the thing is submitted the page passes the write that saves
 *   the fields and no `submits`, so the button is Save and waits for a change: the page chooses by
 *   the API's status, and the form knows nothing of entries. A form that cannot be submitted yet
 *   passes the API's reason as `refusal`: its button is off with the reason shown at the top and again
 *   beside the button, in the phone's bar and in the row (a short form, `inSection` with no `field.section`,
 *   does not repeat it in the row; a form with sections does),
 *   and its fields stay live, since "pick every game first" is a pick screen's ordinary state and
 *   the name is typed meanwhile. On any other form `refusal` is for
 *   a form that cannot be saved at all (an inactive league): the frame says it above
 *   the fields, holds the fields and turns the button off, so the page draws no notice of its own.
 *   `then` runs after a save, for the page to go where the new or changed thing lives. A form that
 *   stays on its page gives `savedValues` instead: its `values`, from the write's answer. A
 *   form that edits gives one of the two, by type. `inSection` makes it one section of a page that has its own
 *   header (sign in, a join page, the entry box on a pick screen): no page header or trail,
 *   `title` is the section's heading, and Cancel is drawn only when `cancelTo` is given. Still one
 *   form per page.
 *   `otherWay` is one quiet link beside the buttons, for someone the form is not for (sign in, from
 *   a form that makes an account). It is a link like any other: with changes it asks first.
 * - A screen cannot give: a busy flag, a refusal or where it shows, its own Save, Cancel or sticky
 *   bar, a "leave without saving?" question, a reset.
 * - What it does: everything `FormDialog` does, and: on an edit, Save is off until something has
 *   changed; the button is held, off without the busy mark, while another write that waits with
 *   the form's write (`writesThatWait`) is on its way, and a press or Enter then sends nothing; Cancel is never off; leaving with changes by Cancel, a link, or Back asks "Discard
 *   your changes?", and Keep editing stays put; a link pressed while the save is running is held
 *   like every other control; a form that stays on its page after a save starts again from what
 *   the API answered, so Save waits for the next change and leaving with it asks; at phone width Save
 *   stays in the `StickyActionBar` while the footer is out of view; a refused save says why at the
 *   top of the form, which takes the keyboard.
 * - Under a page that reads (`Page` or `PageByRead` given `reads`): the form starts from its
 *   `values` once, so it waits until those reads have answered again before it opens. An answer
 *   left in the cache from before a save is never what the form starts from: the title stays up
 *   with the loading line where the fields will be, or what did not load under the page's own
 *   notice and its Try again. Once open,
 *   no later answer touches what is being typed. The page does nothing for this and cannot turn it off.
 *   It covers the reads of the page frames around the form and nothing else: starting values from
 *   a read made any other way (a query hook of the page's own) are not waited for, and review
 *   refuses them. That read goes in the page's `reads`.
 * - Needs: a data router (`createBrowserRouter`), which the app has; a test or story wraps the
 *   page in `DataMemoryRouter` from `@/test/data-memory-router`.
 * - An icon field with `opensWith` shows the chosen icon folded, with Change to open the list.
 */
export function FormPage<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>(props: FormPageProps<Schema, TAnswer, TRequest>) {
  const answers = use(FrameReads);
  // Set by the first draw on the latest answers. Nothing is waited for after it, so nothing typed is ever lost to a later read.
  const [hasOpened, setHasOpened] = useState(answers.status === "latest");
  if (!hasOpened && answers.status === "latest") setHasOpened(true);
  if (!hasOpened && answers.status !== "latest") return <WaitingForLatest answers={answers} form={props} />;
  return <OpenFormPage {...props} />;
}

/**
 * The form's place while its page's reads answer again: the title stays up, with the loading line
 * where the fields will be, or what did not load.
 */
function WaitingForLatest<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>({ answers, form }: {
  answers: Exclude<FrameAnswers, { status: "latest" }>;
  form: FormPageProps<Schema, TAnswer, TRequest>;
}) {
  // Failed, the page's own notice above holds the one Try again; here it is said, quietly, what is missing.
  const line = answers.status === "failed"
    ? <Text data-testid={`${form.testId}-latest-error`} tone="muted">{displayString('page.shared.formLatestNotLoaded')}</Text>
    : <LoadingState size="plain" testId={`${form.testId}-latest-loading`} />;
  if (form.inSection) return <SectionCard help={form.help} padded testId={`${form.testId}-section`} title={form.title}>{line}</SectionCard>;
  return (
    <Page header={{ breadcrumbs: form.breadcrumbs, facts: form.facts, title: form.title }} testId={`${form.testId}-page`}>
      <TileFrame className="p-5" padding="none">{line}</TileFrame>
    </Page>
  );
}

function OpenFormPage<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>({
  breadcrumbs,
  cancelTo,
  facts,
  help,
  inSection = false,
  otherWay,
  refusal = null,
  savedValues,
  title,
  ...formOf
}: FormPageProps<Schema, TAnswer, TRequest>) {
  const navigate = useNavigate();
  const footer = useRef<HTMLDivElement>(null);
  // Set when the form is done with its changes (saved, or discarded), so the move that follows asks
  // nothing. Cleared once the form is clean again, so a form that stays is guarded for the next change.
  const isDone = useRef(false);
  const stopped = useRef<Blocker | null>(null);
  const hold = useRef<() => void>(() => undefined);
  const engine = useFormEngine(formOf, {
    savedValues,
    onSaved: () => {
      isDone.current = true;
      // A form that stays: Save goes off now nothing has changed, so the keyboard would lose its
      // place. It goes to the top of the form, where a refusal would have put it.
      if (formOf.then === undefined) hold.current();
    },
    onLeft: () => {
      isDone.current = true;
      // Discarded on the way out by a link or Back: carry on there. By Cancel: go where Cancel goes.
      if (stopped.current?.state === "blocked") stopped.current.proceed();
      else if (cancelTo !== undefined) void navigate(cancelTo);
    },
    onStayed: () => {
      if (stopped.current?.state === "blocked") stopped.current.reset();
    },
  });
  const { isBusy, isChanged } = engine;
  useEffect(() => {
    if (!isChanged && !isBusy) isDone.current = false;
  }, [isChanged, isBusy]);
  // Every change draws the form again, so this knows of the last one. A link pressed while the save is running is held like every other control.
  const blocker = useBlocker(() => !isDone.current && (isBusy || isChanged));
  useEffect(() => {
    stopped.current = blocker;
  }, [blocker]);
  const { leave } = engine;
  const ask = useRef(leave);
  useEffect(() => {
    ask.current = leave;
    hold.current = engine.holdKeyboard;
  });
  const isBlocked = blocker.state === "blocked";
  // A link or Back with changes: stopped by the router, then asked once, as Cancel asks.
  // Stopped while saving, there is nothing to ask yet: the move is let go, and the person presses again.
  useEffect(() => {
    if (!isBlocked) return;
    if (isBusy) {
      if (stopped.current?.state === "blocked") stopped.current.reset();
    }
    else ask.current();
  }, [isBlocked, isBusy]);

  const reasonId = `${formOf.testId}-save-reason`;
  const offBecause = refusal !== null || engine.canSave ? undefined : displayString('page.shared.formNothingChanged');
  const save = {
    "aria-describedby": refusal === null && offBecause === undefined ? undefined : reasonId,
    busy: engine.isBusy,
    disabled: offBecause !== undefined,
    // Refused, it stays where the keyboard can reach it and hear why.
    held: engine.isHeld || refusal !== null,
    label: engine.actionLabel,
    type: "submit",
  } as const;
  const body = (
    <RefusableFields message={engine.message} reasonId={reasonId} refusal={refusal} staysLive={formOf.submits !== undefined} testId={formOf.testId}>
      {engine.fields}
    </RefusableFields>
  );
  const actions = (
    <div ref={footer}>
      <div className={cn("flex flex-wrap items-center justify-end gap-3", TOP_EDGE_WHEN_REFUSED)}>
        {otherWay === undefined ? null : (
          <span className="mr-auto">
            <LinkButton data-testid={`${formOf.testId}-other-way`} state={otherWay.state} to={otherWay.to} variant="link">{otherWay.label}</LinkButton>
          </span>
        )}
        {/* A short form (one section of a page, with no titled parts) does not repeat it; a form with sections does. */}
        {inSection && !engine.hasParts ? null : <RefusalReason place="button" refusal={refusal} testId={`${formOf.testId}-save-refused`} />}
        {engine.checkButton}
        {inSection && cancelTo === undefined ? null : <CancelButton disabled={engine.isBusy} onClick={leave} type="button" />}
        <SaveButton data-testid={`${formOf.testId}-save`} {...save} />
      </div>
      {offBecause === undefined ? null : <span className="sr-only" id={reasonId}>{offBecause}</span>}
      <StickyActionBar testId={`${formOf.testId}-sticky`} watch={footer}>
        <div className="space-y-2">
          <RefusalReason place="button" refusal={refusal} testId={`${formOf.testId}-save-sticky-refused`} />
          <SaveButton data-testid={`${formOf.testId}-save-sticky`} placement={{ width: "full" }} {...save} />
        </div>
      </StickyActionBar>
    </div>
  );
  const formElement = (
    <form
      // Room under the form for the phone's bar, and for the lines the bar gains when it says why the form is refused.
      // In a section the bar's own room is the page's, outside the card; the lines' is the form's all the same.
      className={cn("space-y-6 md:pb-0", inSection ? refusal !== null && "pb-16" : refusal === null ? "pb-20" : "pb-36")}
      data-testid={`${formOf.testId}-form`}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (refusal === null) engine.submit();
      }}
    >
      {inSection ? (
        <SectionCard help={help} padded testId={`${formOf.testId}-section`} title={title}>
          <div className="space-y-5">
            <div>{body}</div>
            {actions}
          </div>
        </SectionCard>
      ) : (
        <>
          <TileFrame className="p-5" padding="none">{body}</TileFrame>
          {actions}
        </>
      )}
      {engine.questions}
    </form>
  );
  if (inSection) return formElement;
  const titleAside = help === undefined ? null : (
    <HelpTip label={displayString('page.shared.formHowThisForm')} testId={`${formOf.testId}-help`}>
      {help}
    </HelpTip>
  );
  return <Page header={{ breadcrumbs, facts, title, titleAside }} testId={`${formOf.testId}-page`}>{formElement}</Page>;
}
