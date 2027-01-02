import { displayString } from "@poolmaster/contract/display-strings";
import type { LinkProps } from "react-router";
import type { ApiAction } from "@/lib/api-action";
import type { ApiWriteThatAsks, WriteRequest } from "@/lib/api-writes";
import { Button, type ButtonAction } from "./action-button";
import { ActionData, type ActionInMenu, type DrawnAction } from "./action-data";
import { LinkButton } from "./button";
import { AskedQuestion } from "./modal-templates";
import { BackButton, CreateButton, DeleteButton, EditButton } from "./named-buttons";
import type { StatedRefusal } from "./refusal";
import { useAskedWrite } from "./use-asked-write";

type Line = {
  testId?: string;
  /**
   * Which of the API's stated actions on a contest this is ("withdraw"), for the browser spec that
   * compares a screen with what the API allows. Give it whenever the API says whether the action
   * may be taken now; leave it off plain navigation.
   */
  apiAction?: ApiAction;
  /** Why the API says it cannot be pressed now, read beside it (`Button`'s `refusal`). */
  refusal?: StatedRefusal | null;
};

/** Where an action that opens something goes: a page, or something the page itself opens. */
type Place =
  /** Another page. `state` is the router's, for a page that needs to know where it was opened from. */
  | { to: LinkProps["to"]; state?: unknown; opens?: undefined; isOpen?: undefined }
  /**
   * A dialog or panel this page opens. It only opens: it never writes and never navigates.
   * `isOpen` is for a part of the page that opens in place, such as a tile: the button then says
   * whether it is open (`aria-expanded`). Left out for a dialog.
   */
  | { opens: () => void; isOpen?: boolean; to?: undefined; state?: undefined };

type AskingAction<TAnswer, TRequest, TShown> = ButtonAction<TAnswer, TRequest, TShown> & { write: ApiWriteThatAsks<TAnswer, TRequest, TShown> };

function placeInMenu(place: Place): ActionInMenu {
  return place.to !== undefined ? { to: place.to, state: place.state } : { onSelect: place.opens };
}

/** `Place` as the named buttons take it. */
function placeProps(place: Place) {
  return place.to !== undefined ? { to: place.to, state: place.state } : { onClick: place.opens, "aria-expanded": place.isOpen };
}

/** An action that runs a write: its button, and its run for the menu that holds it folded. */
function writing<TAnswer, TRequest extends WriteRequest, TShown>(
  line: Line & { label: string },
  action: ButtonAction<TAnswer, TRequest, TShown>,
  tone: "default" | "danger",
  button: DrawnAction["button"],
): ActionData {
  return new ActionData({
    label: line.label,
    testId: line.testId,
    apiAction: line.apiAction,
    tone,
    refusal: line.refusal ?? null,
    button,
    menu: {
      // The run is `useAskedWrite`'s, as a `Button`'s is, so a folded action and its button cannot drift.
      useRun: function useActionRun({ onRunEnd }) {
        const { question, ...run } = useAskedWrite(action, { onRunEnd, testId: line.testId });
        return { ...run, question: question === null ? null : <AskedQuestion<TRequest, TShown> {...question} /> };
      },
    },
  });
}

/**
 * The builders of an action as data. Each names the standard button it is; none takes a
 * variant, a size, a class or a node. They are plain functions: they call no hook, so a list of
 * actions can be built in a condition or a `map`. The piece that draws the action runs its
 * write.
 *
 * `label` on `edit`, `remove` and `delete` is for a different noun only ("Edit rules", "Remove
 * owner"), never a different verb.
 */
export const actionOf = {
  /** Opens the editing of what is shown beside it (`EditButton`). */
  edit(given: Line & Place & { label?: string }): ActionData {
    const label = given.label ?? displayString('page.shared.buttonEdit');
    return new ActionData({
      label,
      testId: given.testId,
      apiAction: given.apiAction,
      tone: "default",
      refusal: given.refusal ?? null,
      button: ({ size }) => <EditButton {...placeProps(given)} data-action={given.apiAction} data-testid={given.testId} label={given.label} size={size} refusal={given.refusal} />,
      menu: placeInMenu(given),
    });
  },

  /**
   * Opens the making of a new thing (`CreateButton`). `label` names the thing: "Create contest".
   * `spokenName` is what a screen reader says where the words on the button are not enough, as
   * when several tiles in one grid each say "+ Create": "Create a Survivor contest". Folded into
   * a "⋯" menu, the row says it in place of `label`.
   */
  create(given: Line & Place & { label: string; spokenName?: string }): ActionData {
    return new ActionData({
      label: given.spokenName ?? given.label,
      words: given.spokenName === undefined ? undefined : given.label,
      isOpen: given.isOpen,
      testId: given.testId,
      apiAction: given.apiAction,
      tone: "default",
      refusal: given.refusal ?? null,
      button: ({ size }) => <CreateButton {...placeProps(given)} aria-label={given.spokenName} data-action={given.apiAction} data-testid={given.testId} label={given.label} size={size} refusal={given.refusal} />,
      menu: placeInMenu(given),
    });
  },

  /** The way out of a page with nothing to do, or one step back in a flow (`BackButton`). `label` names the place. */
  back(given: Line & { label: string; to: LinkProps["to"]; state?: unknown }): ActionData {
    return new ActionData({
      label: given.label,
      testId: given.testId,
      apiAction: given.apiAction,
      tone: "default",
      refusal: given.refusal ?? null,
      button: ({ size }) => <BackButton data-action={given.apiAction} data-testid={given.testId} label={given.label} size={size} state={given.state} to={given.to} refusal={given.refusal} />,
      menu: { to: given.to, state: given.state },
    });
  },

  /** A page that shows more: "View contest", "See plans". Drawn as the secondary link button. */
  goes(given: Line & { label: string; to: LinkProps["to"]; state?: unknown }): ActionData {
    return new ActionData({
      label: given.label,
      testId: given.testId,
      apiAction: given.apiAction,
      tone: "default",
      refusal: given.refusal ?? null,
      button: ({ size }) => given.refusal
        ? <Button data-action={given.apiAction} data-testid={given.testId} size={size} refusal={given.refusal} variant="secondary">{given.label}</Button>
        : <LinkButton data-action={given.apiAction} data-testid={given.testId} size={size} state={given.state} to={given.to} variant="secondary">{given.label}</LinkButton>,
      menu: { to: given.to, state: given.state },
    });
  },

  /**
   * A dialog or panel the page opens that is neither an edit nor a create. The one builder that
   * takes a press: the handler only opens something the page holds. A write is `runs`, a page is
   * `goes`. One stated exception: a press that copies what the row shows to the clipboard (Copy
   * link), which opens nothing and writes nothing.
   *
   * `tone: "danger"` is in transition (`rules/architecture-principles.md` §5 row J): a page
   * that still draws its own question for a remove or a delete. It takes no new caller; the
   * page's move to `remove` or `delete` with a write that asks takes it away.
   */
  opens(given: Line & { label: string; opens: () => void; tone?: "danger" }): ActionData {
    const variant = given.tone === "danger" ? "danger" : "secondary";
    return new ActionData({
      label: given.label,
      testId: given.testId,
      apiAction: given.apiAction,
      tone: given.tone ?? "default",
      refusal: given.refusal ?? null,
      button: ({ size }) => given.refusal
        ? <Button data-action={given.apiAction} data-testid={given.testId} size={size} refusal={given.refusal} variant={variant}>{given.label}</Button>
        : <Button data-action={given.apiAction} data-testid={given.testId} onClick={given.opens} size={size} variant={variant}>{given.label}</Button>,
      menu: { onSelect: given.opens },
    });
  },

  /** Runs a write on the press: the `action` a `Button` takes, and the piece owns the press as the button does. */
  runs<TAnswer, TRequest extends WriteRequest, TShown = undefined>(
    given: Line & { label: string; action: ButtonAction<TAnswer, TRequest, TShown> },
  ): ActionData {
    return writing(given, given.action, "default", ({ isMain, size }) => given.refusal
      ? <Button data-action={given.apiAction} data-testid={given.testId} size={size} refusal={given.refusal} variant={isMain ? "primary" : "secondary"}>{given.label}</Button>
      : <Button action={given.action} data-action={given.apiAction} data-testid={given.testId} size={size} variant={isMain ? "primary" : "secondary"}>{given.label}</Button>);
  },

  /** Takes something out of a list while it still exists, or ends something that can be started again. Only a write that asks, by type. */
  remove<TAnswer, TRequest extends WriteRequest, TShown = undefined>(
    given: Line & { label?: string; action: AskingAction<TAnswer, TRequest, TShown> },
  ): ActionData {
    const label = given.label ?? displayString('page.shared.buttonRemove');
    // The builder's type has held the action to an asking write; `Button` takes the same action.
    const asking: ButtonAction<TAnswer, TRequest, TShown> = given.action;
    return writing({ ...given, label }, asking, "danger", ({ size }) => given.refusal
      ? <Button data-action={given.apiAction} data-testid={given.testId} size={size} refusal={given.refusal} variant="danger">{label}</Button>
      : <Button action={asking} data-action={given.apiAction} data-testid={given.testId} size={size} variant="danger">{label}</Button>);
  },

  /** Destroys the thing for good (`DeleteButton`). Only a write that asks, by type. */
  delete<TAnswer, TRequest extends WriteRequest, TShown = undefined>(
    given: Line & { label?: string; action: AskingAction<TAnswer, TRequest, TShown> },
  ): ActionData {
    const label = given.label ?? displayString('page.shared.buttonDelete');
    const asking: ButtonAction<TAnswer, TRequest, TShown> = given.action;
    return writing({ ...given, label }, asking, "danger", ({ size }) => (
      <DeleteButton action={given.action} data-action={given.apiAction} data-testid={given.testId} label={given.label} size={size} refusal={given.refusal} />
    ));
  },
};
