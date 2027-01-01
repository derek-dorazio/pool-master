import { Ellipsis } from "lucide-react";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type MouseEvent, type Ref } from "react";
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
import { keepFocusInList, ROW_ACTIONS_MARK } from "./focus-after-row";
import { ActionData, type ActionInMenu, type ActionRun } from "./action-data";

type RowActionsMenuProps = {
  /** Made with `actionOf`. */
  actions: readonly ActionData[];
  /** The button's accessible name, naming the row, e.g. "Actions for Masters Pool". */
  label: string;
  testId?: string;
};

/**
 * The "⋯" at the end of a list row (rules/ux-rules.md §12): the row itself opens the item, and
 * this menu holds the quick actions. A row with no quick actions shows no button.
 *
 * Use it for: two or more quick actions on a list's row, or one that should not sit in the row.
 * Its rows are the actions a slot takes, made with `actionOf`: one that saves (`runs`, `remove`,
 * `delete`) asks, runs and reports as a `Button` given the same write would; one that opens a
 * form or another page is `edit`, `opens` or `goes`. A row that cannot be chosen now stays in
 * the menu and says why. When a row goes while the keyboard is on its "⋯" (an invite cancelled),
 * the keyboard moves to the next row's.
 *
 * Do not use it for: a page's own actions (the page header's `actions`), or a press that runs a
 * write or opens a question the page draws: that is `runs`, `remove` or `delete`.
 *
 * - Props that matter: `actions`, and `label` naming the row ("Actions for Masters Pool").
 */
export function RowActionsMenu({ actions, label, testId }: RowActionsMenuProps) {
  const [closes, setCloses] = useState(0);
  // Where each writing row's write stands, by the row's place in the list: told by its runner, which holds the run.
  const [standing, setStanding] = useState<Record<number, { isBusy: boolean; isHeld: boolean } | undefined>>({});
  const runners = useRef(new Map<number, ActionRun>());
  const triggerRef = useRef<HTMLButtonElement>(null);
  // A question opened from here owes the keyboard's place back to the "⋯" until the "⋯" has it again.
  const isOwedFocus = useRef(false);
  // Runs as the row leaves the list, while its "⋯" is still in the page.
  useLayoutEffect(() => () => keepFocusInList(triggerRef.current, isOwedFocus.current), []);

  if (actions.length === 0) {
    return null;
  }

  const rows = actions.map((action) => ActionData.drawnOf(action));
  // While a row's own write is on its way every row is off: what the others would act on is changing.
  const isAnyBusy = rows.some((_, index) => standing[index]?.isBusy === true);

  return (
    <>
      <DropdownMenu closes={closes}>
        <DropdownMenuTriggerSlot>
          <Button aria-label={label} data-testid={testId} onFocus={() => { isOwedFocus.current = false; }} ref={triggerRef} size="iconSm" {...{ [ROW_ACTIONS_MARK]: "" }} type="button" variant="ghost">
            <Icon icon={Ellipsis} size={18} />
          </Button>
        </DropdownMenuTriggerSlot>
        <DropdownMenuContent align="end" testId={testId ? `${testId}-menu` : undefined} width="md">
          {rows.map((row, index) => {
            const { menu } = row;
            // A row that cannot be chosen now says why on its second line, and stays where the keyboard can reach it.
            const text = <DropdownMenuItemText detail={row.refusal?.words} detailWraps name={row.label} tone={row.refusal === null ? row.tone : "default"} isMuted={row.refusal !== null} />;
            const isBusy = standing[index]?.isBusy === true;
            // Held: another piece's run of the same write (the same action on another row) is on its way.
            const isOff = row.refusal !== null || isAnyBusy || standing[index]?.isHeld === true;
            const key = `${index}-${row.label}`;
            if ("to" in menu && row.refusal === null) {
              return (
                <DropdownMenuItem aria-disabled={isOff || undefined} asChild data-testid={row.testId} key={key} onSelect={(event) => { if (isOff) event.preventDefault(); }}>
                  <Link onClick={(event: MouseEvent) => { if (isOff) event.preventDefault(); }} state={menu.state} to={menu.to}>{text}</Link>
                </DropdownMenuItem>
              );
            }
            return (
              <DropdownMenuItem
                aria-busy={isBusy || undefined}
                // Off, and still where the keyboard is.
                aria-disabled={isOff || undefined}
                data-testid={row.testId}
                key={key}
                onSelect={(event) => {
                  if (isOff || "to" in menu) {
                    event.preventDefault();
                    return;
                  }
                  if ("onSelect" in menu) {
                    // What the row opens (a dialog of the page's) remembers where the keyboard was, to hand it
                    // back when it closes. This row is gone by then, so the keyboard goes to the "⋯" first.
                    triggerRef.current?.focus();
                    menu.onSelect();
                    return;
                  }
                  const runner = runners.current.get(index);
                  event.preventDefault();
                  // The row may not have been drawn off yet for a run that started this instant.
                  if (runner === undefined || !runner.canPress()) return;
                  if (runner.asksFirst) {
                    // The question takes over from the menu. The keyboard's place goes to the "⋯" first, so that is
                    // where it returns when the question closes: the row it was on is gone by then.
                    setCloses((count) => count + 1);
                    triggerRef.current?.focus();
                    isOwedFocus.current = true;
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
      {rows.map((row, index) => ("useRun" in row.menu && row.refusal === null ? (
        <ActionRunner
          key={`${index}-${row.label}`}
          onGone={() => setStanding((all) => {
            // A row that is gone, replaced or no longer able to run holds nothing: its run's last word must not keep the others off.
            if (all[index] === undefined) return all;
            const rest = { ...all };
            delete rest[index];
            return rest;
          })}
          onRunEnd={() => setCloses((count) => count + 1)}
          onStanding={(isBusy, isHeld) => setStanding((all) => {
            const stands = all[index];
            return stands !== undefined && stands.isBusy === isBusy && stands.isHeld === isHeld ? all : { ...all, [index]: { isBusy, isHeld } };
          })}
          ref={(runner) => {
            if (runner === null) runners.current.delete(index);
            else runners.current.set(index, runner);
          }}
          useRun={row.menu.useRun}
        />
      ) : null))}
    </>
  );
}

type ActionRunnerProps = {
  /** Told when the runner leaves: its row was replaced, taken away or is refused now. */
  onGone: () => void;
  onRunEnd: () => void;
  /** Told whenever the row's write starts or stops being busy or held. */
  onStanding: (isBusy: boolean, isHeld: boolean) => void;
  ref: Ref<ActionRun>;
  useRun: Extract<ActionInMenu, { useRun: unknown }>["useRun"];
};

/**
 * One writing row's press, question and refusal. It sits beside the menu, not inside it, since
 * the menu's rows are gone once it closes and the question has to outlive them. The run is the
 * action's own (`useAskedWrite`, as a `Button`'s is), so the row's busy and held come from it.
 */
function ActionRunner({ onGone, onRunEnd, onStanding, ref, useRun }: ActionRunnerProps) {
  const { question, ...run } = useRun({ onRunEnd });
  const { isBusy, isHeld } = run;
  useImperativeHandle(ref, () => run);
  const tell = useRef(onStanding);
  const gone = useRef(onGone);
  useEffect(() => {
    tell.current = onStanding;
    gone.current = onGone;
  });
  useEffect(() => () => gone.current(), []);
  useEffect(() => {
    tell.current(isBusy, isHeld);
  }, [isBusy, isHeld]);
  return question;
}
