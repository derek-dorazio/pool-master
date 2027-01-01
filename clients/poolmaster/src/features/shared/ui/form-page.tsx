import { displayString } from '@poolmaster/contract/display-strings';
import { useEffect, useRef } from "react";
import { useBlocker, useNavigate, type Blocker } from "react-router";
import type { WriteRequest } from "@/lib/api-writes";
import { useFormEngine, type FormOf, type FormSchema } from "./form";
import { CancelButton, SaveButton } from "./frame-buttons";
import { HelpTip } from "./help-tip";
import { Notice } from "./notice";
import { Page, type PageFacts } from "./page";
import { SectionCard } from "./section-card";
import { StickyActionBar } from "./sticky-action-bar";
import { TileFrame } from "./tile";

type FormPageFrame = {
  title: string;
  /** How the form works, behind a (?) after the title, never a sentence on the page. */
  help?: string;
  /** The form cannot be saved now, and why. The page says so above the fields, which are held, and the button is off. */
  unavailable?: string;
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

export type FormPageProps<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest> = FormPageFrame & FormOf<Schema, TAnswer, TRequest>;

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
 * tab; where the page goes once saved is the screen's `then`.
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
 *   passes the API's reason in words as `unavailable`: its button is off with the reason shown,
 *   and its fields stay live, since "pick every game first" is a pick screen's ordinary state and
 *   the name is typed meanwhile. On any other form `unavailable` is the
 *   sentence for a form that cannot be saved at all (an inactive league): the frame says it above
 *   the fields, holds the fields and turns the button off, so the page draws no notice of its own.
 *   `then` runs after a save, for the page to go where the new or changed thing lives; a form with
 *   no `then` stays on its page. `inSection` makes it one section of a page that has its own
 *   header (sign in, a join page, the entry box on a pick screen): no page header or trail,
 *   `title` is the section's heading, and Cancel is drawn only when `cancelTo` is given. Still one
 *   form per page.
 * - A screen cannot give: a busy flag, a refusal or where it shows, its own Save, Cancel or sticky
 *   bar, a "leave without saving?" question, a reset.
 * - What it does: everything `FormDialog` does, and: on an edit, Save is off until something has
 *   changed; the button is held, off without the busy mark, while another write that waits with
 *   the form's write (`writesThatWait`) is on its way, and a press or Enter then sends nothing; Cancel is never off; leaving with changes by Cancel, a link, or Back asks "Discard
 *   your changes?", and Keep editing stays put; a link pressed while the save is running is held
 *   like every other control; a form that stays on its page after a save starts again from what
 *   was saved, so Save waits for the next change and leaving with it asks; at phone width Save
 *   stays in the `StickyActionBar` while the footer is out of view; a refused save says why at the
 *   top of the form, which takes the keyboard.
 * - Needs: a data router (`createBrowserRouter`), which the app has; a test or story wraps the
 *   page in `DataMemoryRouter` from `@/test/data-memory-router`.
 * - An icon field with `opensWith` shows the chosen icon folded, with Change to open the list.
 */
export function FormPage<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>({
  breadcrumbs,
  cancelTo,
  facts,
  help,
  inSection = false,
  title,
  unavailable,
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
  const { form } = engine;
  const { isBusy } = engine;
  const { isDirty } = form.formState;
  useEffect(() => {
    if (!isDirty && !isBusy) isDone.current = false;
  }, [isDirty, isBusy]);
  // Asked at the moment of leaving, so it sees a change made since the last draw. A link pressed
  // while the save is running is held like every other control.
  const blocker = useBlocker(() => !isDone.current && (isBusy || form.formState.isDirty));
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
  // A form that cannot be saved at all holds its fields, so nothing is typed to lose. One that
  // cannot be submitted yet keeps them live: its reason is the ordinary state of a pick screen
  // until the last pick is in, and the name and tiebreaker are filled in meanwhile.
  const holdsFields = unavailable !== undefined && formOf.submits === undefined;
  const off = unavailable ?? (engine.canSave ? undefined : displayString('page.shared.formNothingChanged'));
  const save = {
    "aria-describedby": off === undefined ? undefined : reasonId,
    busy: engine.isBusy,
    disabled: off !== undefined,
    held: engine.isHeld,
    label: engine.actionLabel,
    type: "submit",
  } as const;
  const body = (
    <>
      {unavailable === undefined ? null : <div className="mb-4"><Notice data-testid={`${formOf.testId}-unavailable`} id={reasonId} tone="warning">{unavailable}</Notice></div>}
      {engine.message}
      <fieldset className="m-0 min-w-0 border-0 p-0" disabled={holdsFields}>{engine.fields}</fieldset>
    </>
  );
  const actions = (
    <div ref={footer}>
      <div className="flex flex-wrap items-center justify-end gap-3">
        {inSection && cancelTo === undefined ? null : <CancelButton disabled={engine.isBusy} onClick={leave} type="button" />}
        <SaveButton data-testid={`${formOf.testId}-save`} {...save} />
      </div>
      {off === undefined || unavailable !== undefined ? null : <span className="sr-only" id={reasonId}>{off}</span>}
      <StickyActionBar testId={`${formOf.testId}-sticky`} watch={footer}>
        <SaveButton data-testid={`${formOf.testId}-save-sticky`} placement={{ width: "full" }} {...save} />
      </StickyActionBar>
    </div>
  );
  const formElement = (
    <form
      // Room under the form for the phone's bar. In a section that room is the page's own, outside the card.
      className={inSection ? "space-y-6" : "space-y-6 pb-20 md:pb-0"}
      data-testid={`${formOf.testId}-form`}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (unavailable === undefined) engine.submit();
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
      {engine.discardQuestion}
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
