import { displayString } from '@poolmaster/contract/display-strings';
import { useEffect, useRef, type ReactNode } from "react";
import { useBlocker, useNavigate, type Blocker } from "react-router";
import type { WriteRequest } from "@/lib/api-writes";
import { useFormEngine, type FormOf, type FormSchema } from "./form";
import { CancelButton, SaveButton } from "./frame-buttons";
import { HelpTip } from "./help-tip";
import { PageHeader, type PageHeaderProps } from "./page-header";
import { StickyActionBar } from "./sticky-action-bar";
import { Tile } from "./tile";

type FormPageFrame = {
  title: string;
  /** The trail up to this page, on the header's first line (`PageHeader`'s). */
  breadcrumbs?: PageHeaderProps['breadcrumbs'];
  /** One fact line under the title: the facts the form acts on, never how it works. */
  meta?: ReactNode;
  /** How the form works, behind a (?) after the title, never a sentence on the page. */
  help?: string;
  /** Where Cancel goes, and where the person lands if they discard their changes. */
  cancelTo: string;
  /** The button's word on a form that creates ("Create team"). A form that edits says Save. */
  createLabel?: string;
  /** The form cannot be saved now, and why. The button is off and says so. */
  unavailable?: string;
};

export type FormPageProps<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest> = FormPageFrame & FormOf<Schema, TAnswer, TRequest>;

/**
 * The form as a page: the page's header, the fields in one card, and one row with Cancel and the
 * one button that keeps the change. For a form the person came to the page to fill in. On a phone,
 * while that row is out of view, a bar at the bottom of the screen keeps the button in reach.
 *
 * Give it the page's title and where Cancel goes, and the form's five things (`schema`, `fields`,
 * `values`, `write`, `request`; see `form.tsx`). `creates` with `createLabel` makes it a form for a
 * new thing, with its button on from the start. It needs no busy flag, no refusal and no submit
 * handler. Leaving with changes asks first, by Cancel, a link, the browser's Back or closing the
 * tab; where the page goes once saved is the screen's `then`.
 *
 * Mount it with a `key` of the thing it edits, so it starts again for another thing. It must be
 * under the app's router, which is where it learns that the person is leaving.
 *
 * Do not use it for: a quick edit or create started from a list or a button, where leaving the
 * page would lose the person's place (`FormDialog`); a second form on a page that has one (a tab
 * or a page of its own); one switch (`Switch` saves its own flip); an action with nothing to fill
 * in (a `Button` given its write).
 */
export function FormPage<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>({
  breadcrumbs,
  cancelTo,
  createLabel,
  help,
  meta,
  title,
  unavailable,
  ...formOf
}: FormPageProps<Schema, TAnswer, TRequest>) {
  const navigate = useNavigate();
  const footer = useRef<HTMLDivElement>(null);
  // Set when the form is done with its changes (saved, or discarded), so leaving then asks nothing.
  const isDone = useRef(false);
  const stopped = useRef<Blocker | null>(null);
  const engine = useFormEngine(formOf, {
    onSaved: () => {
      isDone.current = true;
    },
    onLeft: () => {
      isDone.current = true;
      // Discarded on the way out by a link or Back: carry on there. By Cancel: go where Cancel goes.
      if (stopped.current?.state === "blocked") stopped.current.proceed();
      else void navigate(cancelTo);
    },
    onStayed: () => {
      if (stopped.current?.state === "blocked") stopped.current.reset();
    },
  });
  const { form } = engine;
  // Asked at the moment of leaving, so it sees a change made since the last draw.
  const blocker = useBlocker(() => form.formState.isDirty && !isDone.current);
  useEffect(() => {
    stopped.current = blocker;
  }, [blocker]);
  const { leave } = engine;
  const ask = useRef(leave);
  useEffect(() => {
    ask.current = leave;
  });
  const isBlocked = blocker.state === "blocked";
  // A link or Back with changes: stopped by the router, then asked once, as Cancel asks.
  useEffect(() => {
    if (isBlocked) ask.current();
  }, [isBlocked]);

  const reasonId = `${formOf.testId}-save-reason`;
  const off = unavailable ?? (engine.canSave ? undefined : displayString('page.shared.formNothingChanged'));
  const save = {
    "aria-describedby": off === undefined ? undefined : reasonId,
    busy: engine.isBusy,
    disabled: off !== undefined,
    label: createLabel,
    type: "submit",
  } as const;
  return (
    <form
      className="space-y-5 pb-20 md:pb-0"
      data-testid={`${formOf.testId}-page`}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (unavailable === undefined) engine.submit();
      }}
    >
      <PageHeader
        breadcrumbs={breadcrumbs}
        meta={meta}
        title={title}
        titleAside={help === undefined ? null : (
          <HelpTip className="-my-2" label={displayString('page.shared.formHowThisForm')} testId={`${formOf.testId}-help`}>
            {help}
          </HelpTip>
        )}
      />
      <Tile className="p-5" padding="none">
        {engine.message}
        {engine.fields}
      </Tile>
      <div ref={footer}>
        <div className="flex flex-wrap items-center justify-end gap-3">
          <CancelButton disabled={engine.isBusy} onClick={leave} type="button" />
          <SaveButton data-testid={`${formOf.testId}-save`} {...save} />
        </div>
        {off === undefined ? null : <span className="sr-only" id={reasonId}>{off}</span>}
        <StickyActionBar testId={`${formOf.testId}-sticky`} watch={footer}>
          <SaveButton data-testid={`${formOf.testId}-save-sticky`} placement={{ width: "full" }} {...save} />
        </StickyActionBar>
      </div>
      {engine.discardQuestion}
    </form>
  );
}
