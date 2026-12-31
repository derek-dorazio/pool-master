import { Ellipsis } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState, type MouseEvent, type Ref } from "react";
import { Link } from "react-router";
import { BusySpinner, Button } from "./button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuItemText,
  DropdownMenuTriggerSlot,
} from "./dropdown-menu";
import { Icon } from "./icon";
import type { RowAction, RowRun, RowWrite } from "./row-action";

/** A writing row's press, and where its write stands, as its runner hands them to the menu. */
type RowRunner = Omit<RowRun, "question">;

type RowActionsMenuProps = {
  actions: RowAction[];
  /** The button's accessible name, naming the row, e.g. "Actions for Masters Pool". */
  label: string;
  testId?: string;
};

/**
 * The "⋯" at the end of a list row (rules/ux-rules.md §12): the row itself opens the item, and
 * this menu holds the quick actions. A row with no quick actions shows no button.
 *
 * Use it for: two or more quick actions on a list's row, or one that should not sit in the row.
 * An action that saves is a `writingRow`, which asks, runs and reports as a `Button` given the
 * same write would. An action that opens a form or another page is `onSelect` or `to`.
 *
 * Do not use it for: a page's own actions (buttons in the page header), or a row's `onSelect`
 * that runs a write or opens a question the page draws: that is a `writingRow`.
 *
 * - Props that matter: `actions` (`tone="danger"` for one that removes or ends something, which
 *   confirms before it acts), `label` naming the row ("Actions for Masters Pool").
 */
export function RowActionsMenu({ actions, label, testId }: RowActionsMenuProps) {
  const [closes, setCloses] = useState(0);
  // Where each writing row's write stands, by the row's label: told by its runner, which holds the run.
  const [standing, setStanding] = useState<Record<string, { isBusy: boolean; isHeld: boolean } | undefined>>({});
  const runners = useRef(new Map<string, RowRunner>());
  const triggerRef = useRef<HTMLButtonElement>(null);

  if (actions.length === 0) {
    return null;
  }

  // While a row's own write is on its way every row is off: what the others would act on is changing.
  const isAnyBusy = actions.some((action) => standing[action.label]?.isBusy === true);

  return (
    <>
      <DropdownMenu closes={closes}>
        <DropdownMenuTriggerSlot>
          <Button aria-label={label} data-testid={testId} ref={triggerRef} size="iconSm" type="button" variant="ghost">
            <Icon icon={Ellipsis} size={18} />
          </Button>
        </DropdownMenuTriggerSlot>
        <DropdownMenuContent align="end" testId={testId ? `${testId}-menu` : undefined} width="md">
          {actions.map((action) => {
            const text = <DropdownMenuItemText name={action.label} tone={action.tone} />;
            const isBusy = standing[action.label]?.isBusy === true;
            // Held: another piece's run of the same write (the same action on another row) is on its way.
            const isOff = isAnyBusy || standing[action.label]?.isHeld === true;
            if (action.to !== undefined) {
              return (
                <DropdownMenuItem aria-disabled={isOff || undefined} asChild data-testid={action.testId} key={action.label} onSelect={(event) => { if (isOff) event.preventDefault(); }}>
                  <Link onClick={(event: MouseEvent) => { if (isOff) event.preventDefault(); }} to={action.to}>{text}</Link>
                </DropdownMenuItem>
              );
            }
            return (
              <DropdownMenuItem
                aria-busy={isBusy || undefined}
                // Off, and still where the keyboard is.
                aria-disabled={isOff || undefined}
                data-testid={action.testId}
                key={action.label}
                onSelect={(event) => {
                  if (isOff) {
                    event.preventDefault();
                    return;
                  }
                  if (action.runs === undefined) {
                    action.onSelect();
                    return;
                  }
                  const runner = runners.current.get(action.label);
                  event.preventDefault();
                  // The row may not have been drawn off yet for a run that started this instant.
                  if (runner === undefined || !runner.canPress()) return;
                  if (runner.asksFirst) {
                    // The question takes over from the menu. The keyboard's place goes to the "⋯" first, so that is
                    // where it returns when the question closes: the row it was on is gone by then.
                    setCloses((count) => count + 1);
                    triggerRef.current?.focus();
                  }
                  // A write that asks nothing keeps the menu open, its row busy from its run, until it lands.
                  runner.press();
                }}
              >
                {isBusy ? <BusySpinner testId="row-action-busy-spinner" /> : null}
                {text}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      {actions.map((action) => (action.runs === undefined ? null : (
        <RowWriteRunner
          key={action.label}
          onRunEnd={() => setCloses((count) => count + 1)}
          onStanding={(isBusy, isHeld) => setStanding((rows) => (
            rows[action.label]?.isBusy === isBusy && rows[action.label]?.isHeld === isHeld ? rows : { ...rows, [action.label]: { isBusy, isHeld } }
          ))}
          ref={(runner) => {
            if (runner === null) runners.current.delete(action.label);
            else runners.current.set(action.label, runner);
          }}
          runs={action.runs}
          testId={action.testId}
        />
      )))}
    </>
  );
}

type RowWriteRunnerProps = {
  onRunEnd: () => void;
  /** Told whenever the row's write starts or stops being busy or held. */
  onStanding: (isBusy: boolean, isHeld: boolean) => void;
  ref: Ref<RowRunner>;
  runs: RowWrite;
  testId: string | undefined;
};

/**
 * One writing row's press, question and refusal. It sits beside the menu, not inside it, since
 * the menu's rows are gone once it closes and the question has to outlive them. The run is the
 * hook's, so the row's busy and held come from it, as a `Button`'s do.
 */
function RowWriteRunner({ onRunEnd, onStanding, ref, runs, testId }: RowWriteRunnerProps) {
  const { question, ...run } = runs.useRun({ onRunEnd, testId });
  const { isBusy, isHeld } = run;
  useImperativeHandle(ref, () => run);
  const tell = useRef(onStanding);
  useEffect(() => {
    tell.current = onStanding;
  });
  useEffect(() => {
    tell.current(isBusy, isHeld);
  }, [isBusy, isHeld]);
  return question;
}
