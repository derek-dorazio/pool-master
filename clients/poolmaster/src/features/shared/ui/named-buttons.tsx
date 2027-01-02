import { displayString } from "@poolmaster/contract/display-strings";
import type { LinkProps } from "react-router";
import type { ApiWriteThatAsks, WriteRequest } from "@/lib/api-writes";
import { Button, type ButtonAction } from "./action-button";
import { LinkButton, type ButtonPlacement } from "./button";
import type { StatedRefusal } from "./refusal";

/**
 * The named buttons a page places itself and that open or go somewhere (#4236, #4301): Edit,
 * Back and Create. Each fixes its look and its default word, so a page reads
 * `<EditButton to={…} />` rather than a button with a variant, a label and a handler, and every
 * Edit in the app looks the same. None takes a `variant`.
 *
 * None of the three saves anything: the press opens the place where the work is done, and the
 * form or dialog found there owns the save. So each takes where it goes and nothing else:
 * `to` for a page, or `onClick` for a dialog the page opens.
 *
 * Save, Cancel, Close and Try again belong to the form, dialog and error frames, which place
 * them (`frame-buttons.tsx`); a page cannot import those.
 */
type Opens =
  /** Another page. `state` is the router's, for a page that needs to know where it was opened from. */
  | { to: LinkProps["to"]; state?: unknown; onClick?: undefined; "aria-expanded"?: undefined }
  /** Something on this page: a dialog it opens, a step it shows. `aria-expanded` where that is a part of the page, and says whether it is open. */
  | { onClick: () => void; to?: undefined; state?: undefined; "aria-expanded"?: boolean };

export type NamedButtonProps = Opens & {
  /** The words, where the default one alone does not say enough for the place: "Edit picks", "Create contest", "Back to the league". Keep the button's own word first. */
  label?: string;
  /** The name a screen reader says, where several of the same button sit in one list ("Edit picks for Big Dawgs 2"). */
  "aria-label"?: string;
  /** Why the API says it cannot be pressed now, shown in a line under it (`Button`). It then goes nowhere, link or not. */
  refusal?: StatedRefusal | null;
  /** `sm` in a section's or a row's corner; the default size elsewhere. */
  size?: "sm" | "md";
  placement?: ButtonPlacement;
  "data-testid"?: string;
};

type Named = NamedButtonProps & { variant: "primary" | "secondary"; word: string };

/** One drawing for all three, so a link and a press cannot drift apart in look or in what a `refusal` does. */
function NamedButton({ "aria-expanded": isExpanded, label, onClick, refusal, state, to, word, ...look }: Named) {
  const words = label ?? word;
  if (refusal) return <Button {...look} refusal={refusal}>{words}</Button>;
  if (to !== undefined) return <LinkButton {...look} state={state} to={to}>{words}</LinkButton>;
  return <Button {...look} aria-expanded={isExpanded} onClick={onClick}>{words}</Button>;
}

/**
 * Opens the editing of what is shown beside it: the form page or dialog where it is changed.
 *
 * Use it for: the one way into editing a thing the page shows (a team's name and icon, an
 * entry's picks, a contest's rules).
 *
 * Do not use it for: the save itself (the form's frame places Save); a press that changes
 * something at once (`Button` with its `action`); a setting that is on or off (`Switch`); a
 * link to a page that only shows more (`LinkButton`).
 */
export function EditButton(props: NamedButtonProps) {
  return <NamedButton {...props} variant="secondary" word={displayString('page.shared.buttonEdit')} />;
}

/**
 * Takes the person back to a place the page names when the page in front of them has nothing
 * to do: a thing that was not found, a flow's earlier step. `label` names the place ("Back to
 * the league").
 *
 * Use it for: the way out of a page that could not show what was asked for, and one step back
 * inside a flow that has steps.
 *
 * Do not use it for: leaving a form or dialog without saving (the frame's Cancel); the way up
 * from an ordinary page (`Breadcrumbs`, or the tools band's own link); any other link
 * (`LinkButton`).
 */
export function BackButton(props: NamedButtonProps) {
  return <NamedButton {...props} variant="secondary" word={displayString('page.shared.buttonBack')} />;
}

/**
 * Opens the making of a new thing: the form page or dialog where it is filled in. It is the
 * page's main action, so a page has at most one in view. `label` names the thing ("Create
 * contest").
 *
 * Use it for: the way into creating something from a list or an empty state (a contest, a
 * league).
 *
 * Do not use it for: the button that sends the filled-in form (the form's frame places that);
 * a press that makes the thing at once with nothing to fill in (`Button` with its `action`,
 * such as New join link); adding a row inside a form.
 */
export function CreateButton(props: NamedButtonProps) {
  return <NamedButton {...props} variant="primary" word={displayString('page.shared.buttonCreate')} />;
}

export type DeleteButtonProps<TAnswer, TRequest, TShown> = Pick<NamedButtonProps, "aria-label" | "data-testid" | "label" | "placement" | "refusal" | "size"> & {
  /** The delete, as `Button` takes a write, and only one whose definition asks first: the type refuses any other. */
  action: ButtonAction<TAnswer, TRequest, TShown> & { write: ApiWriteThatAsks<TAnswer, TRequest, TShown> };
};

/**
 * Destroys the thing for good: a league, a contest, a team. It always asks first, with the
 * question its write's definition carries (`asks`: a sentence or the consequence the API reads,
 * and a typed name where a whole league or account goes), and a refusal shows inside that
 * question. The button owns the press as `Button` does with an `action`.
 *
 * Use it for: the one delete of the thing a page is about, in the page's danger section.
 *
 * Do not use it for: a delete on a list's row (`actionOf.delete` in the row's `RowActionsMenu`, which
 * asks the same question); taking something out of a list while it still exists, or ending
 * something that can be started again (a `danger` `Button` with an asking write, until a page
 * needs `RemoveButton`); the remove icon of a row in a form, which is not saved until the form is.
 */
export function DeleteButton<TAnswer, TRequest extends WriteRequest, TShown = undefined>({ action, label, refusal, ...look }: DeleteButtonProps<TAnswer, TRequest, TShown>) {
  const words = label ?? displayString('page.shared.buttonDelete');
  if (refusal) return <Button {...look} refusal={refusal} variant="danger">{words}</Button>;
  // `DeleteButtonProps` has held the action to an asking write; `Button` takes the same action.
  const asking: ButtonAction<TAnswer, TRequest, TShown> = action;
  return <Button {...look} action={asking} variant="danger">{words}</Button>;
}
