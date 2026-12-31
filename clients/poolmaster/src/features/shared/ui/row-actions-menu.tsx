import { Ellipsis } from "lucide-react";
import { useImperativeHandle, useRef, useState, type Ref } from "react";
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
import type { RowAction, RowWrite } from "./row-action";

type RowRunner = { asksFirst: boolean; press: () => void };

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
 */
export function RowActionsMenu({ actions, label, testId }: RowActionsMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [busyRow, setBusyRow] = useState<string | null>(null);
  const runners = useRef(new Map<string, RowRunner>());
  const triggerRef = useRef<HTMLButtonElement>(null);

  if (actions.length === 0) {
    return null;
  }

  return (
    <>
      <DropdownMenu onOpenChange={setIsOpen} open={isOpen}>
        <DropdownMenuTriggerSlot>
          <Button aria-label={label} data-testid={testId} ref={triggerRef} size="iconSm" type="button" variant="ghost">
            <Icon icon={Ellipsis} size={18} />
          </Button>
        </DropdownMenuTriggerSlot>
        <DropdownMenuContent align="end" testId={testId ? `${testId}-menu` : undefined} width="md">
          {actions.map((action) => {
            const text = <DropdownMenuItemText name={action.label} tone={action.tone} />;
            if (action.to !== undefined) {
              return (
                <DropdownMenuItem asChild data-testid={action.testId} key={action.label}>
                  <Link to={action.to}>{text}</Link>
                </DropdownMenuItem>
              );
            }
            const isBusy = busyRow === action.label;
            return (
              <DropdownMenuItem
                aria-busy={isBusy || undefined}
                // Off while a row's write is on its way, and still where the keyboard is.
                aria-disabled={busyRow !== null || undefined}
                data-testid={action.testId}
                key={action.label}
                onSelect={(event) => {
                  if (busyRow !== null) {
                    event.preventDefault();
                    return;
                  }
                  if (action.runs === undefined) {
                    action.onSelect();
                    return;
                  }
                  const runner = runners.current.get(action.label);
                  if (runner === undefined) return;
                  event.preventDefault();
                  if (runner.asksFirst) {
                    // The question takes over from the menu. The keyboard's place goes to the "⋯" first, so that is
                    // where it returns when the question closes: the row it was on is gone by then.
                    setIsOpen(false);
                    triggerRef.current?.focus();
                  } else {
                    // A write that asks nothing keeps the menu open, its row busy, until it lands.
                    setBusyRow(action.label);
                  }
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
          runs={action.runs}
          key={action.label}
          onRunEnd={() => {
            setBusyRow(null);
            setIsOpen(false);
          }}
          ref={(runner) => {
            if (runner === null) runners.current.delete(action.label);
            else runners.current.set(action.label, runner);
          }}
          testId={action.testId}
        />
      )))}
    </>
  );
}

/**
 * One writing row's press, question and refusal. It sits beside the menu, not inside it, since
 * the menu's rows are gone once it closes and the question has to outlive them.
 */
function RowWriteRunner({ onRunEnd, ref, runs, testId }: { onRunEnd: () => void; ref: Ref<RowRunner>; runs: RowWrite; testId: string | undefined }) {
  const { asksFirst, press, question } = runs.useRun({ onRunEnd, testId });
  useImperativeHandle(ref, () => ({ asksFirst, press }));
  return question;
}
