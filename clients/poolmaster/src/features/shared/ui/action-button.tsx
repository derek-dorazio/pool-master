import { useId, useImperativeHandle, useRef } from "react";
import type { WriteRequest } from "@/lib/api-writes";
import { Button as BaseButton, type ButtonProps as BaseButtonProps } from "./button";
import { placementClassName } from "./button-placement";
import { HELD } from "./held-button";
import { cn } from "./class-names";
import { AskedQuestion } from "./modal-templates";
import type { StatedRefusal } from "./refusal";
import { useButtonFocus } from "./row-focus";
import { useAskedWrite, type ButtonAction } from "./use-asked-write";

export type { ButtonAction };

type ButtonLook = Omit<BaseButtonProps, "busy" | "aria-busy" | "aria-disabled" | "aria-describedby">;

/** A button that only does something on the page: opens a panel, moves a step, shows a dialog. */
type PlainButtonProps = ButtonLook & { action?: undefined };

/** A button that runs a write. It owns the press, so it takes no `onClick`, `type` or `disabled` of its own. */
type WritingButtonProps<TAnswer, TRequest, TShown> = Omit<ButtonLook, "onClick" | "type" | "disabled" | "isLoading" | "asChild"> & {
  action: ButtonAction<TAnswer, TRequest, TShown>;
};

export type ButtonProps<TAnswer = never, TRequest = never, TShown = undefined> = (
  | PlainButtonProps
  | WritingButtonProps<TAnswer, TRequest, TShown>
) & {
  /**
   * Why the button cannot be pressed now, as the API answered it (`refusalOf`): its words stand in
   * a line under the button, which stays in the tab order and says so to a screen reader. Null is a
   * live button. Not with `asChild`: a link drawn as a button would still be followed.
   */
  refusal?: StatedRefusal | null;
} & ({ refusal?: null } | { asChild?: false });

/**
 * The button. Three things a page can say, and nothing about how it looks while it works:
 *
 * - `onClick`: it does something on the page.
 * - `action`: it runs a write. The button then owns everything around the press: it holds itself
 *   busy (a spinner before the same words) so it cannot be pressed twice, is held while another
 *   write that waits with its own is on its way (`writesThatWait`: a Submit never passes a pick
 *   still being saved; the press is ignored, not queued), asks first when the
 *   write's definition says it asks, and says how it went in the app-level message: the write's
 *   confirmation, or the refusal in words, which stays until dismissed. While its question is
 *   open, a refusal shows inside the question.
 * - `refusal`: the API says it cannot be pressed now, and why.
 *
 * Use it for: one action that saves at once (Start entry, Send reminder, New join link), and any
 * action on the page. A one-way action (Withdraw, Inactivate, and Delete or Remove until
 * `DeleteButton` and `RemoveButton` exist) is the same `Button`: the question goes in `asks` on
 * the write's definition, never in a dialog the page draws.
 *
 * Do not use it for: a form's Save or Cancel (the form's frame places those); a link to another
 * page (`LinkButton`); a setting that is on or off (`Switch`); one of several choices
 * (`FilterPicker`); a pick that saves on a press (`PickChoice`).
 *
 * - Props that matter: `variant` (`primary`, `secondary`, `ghost`, `inverse`, `danger`, `icon`,
 *   `link`, `count` for a count that opens what it counts, `choice` with `isSelected` for a picked
 *   option row), `size` (`sm`, `smIconOnPhone`, `md`, `lg`, `icon`, `iconSm`), `layout="row"` for
 *   a button drawn as a line of content (a list row, a card toggle, a pick), and `placement` for
 *   where it sits (`width`, `spaceAbove`, `spaceAfter`, `atRowEnd`, `noShrink`, `inLine`). A button
 *   meant to fill what it stands in says `width: "full"`: held, it otherwise keeps its own width.
 * - Don't: look for `className`: it has none. A new look is a variant here, a new placement a
 *   `placement` field. A button `shared/ui` draws itself (a tile's face) uses `buttonVariants`.
 *   Don't call `useWrite` beside a button, swap its words while it works, or draw its refusal or
 *   its confirm dialog on the page. `isLoading` and `disabled` are in transition and take no new
 *   caller (`rules/architecture-principles.md` §5 row J).
 */
export function Button<TAnswer = never, TRequest extends WriteRequest = never, TShown = undefined>(
  props: ButtonProps<TAnswer, TRequest, TShown>,
) {
  if (props.refusal) return <RefusedButton {...lookOf(props)} refusal={props.refusal} />;
  if (props.action !== undefined) return <WritingButton {...(lookOf(props) as Omit<WritingButtonProps<TAnswer, TRequest, TShown>, "action">)} action={props.action} />;
  return <BaseButton {...lookOf(props)} />;
}

/** The props the drawn button takes: everything but what this file acts on itself. */
function lookOf(props: ButtonLook & { action?: unknown; refusal?: unknown }): ButtonLook {
  const look: ButtonLook & { action?: unknown; refusal?: unknown } = { ...props };
  delete look.action;
  delete look.refusal;
  return look;
}

function RefusedButton({ children, placement, refusal, ...look }: ButtonLook & { refusal: StatedRefusal }) {
  const reasonId = useId();
  // The button and its reason sit where the button alone would: the pair takes the placement.
  return (
    <div className={cn("flex flex-col gap-2", placement?.width === "full" ? "items-stretch" : "items-start", placementClassName(placement))} data-refused="">
      <BaseButton {...look} aria-describedby={reasonId} aria-disabled="true" disabled={false} isLoading={false} onClick={undefined} type="button">
        {children}
      </BaseButton>
      <p className="text-xs [color:var(--button-reason-text)]" id={reasonId}>{refusal.words}</p>
    </div>
  );
}

function WritingButton<TAnswer, TRequest extends WriteRequest, TShown>({
  action,
  children,
  ref,
  ...look
}: WritingButtonProps<TAnswer, TRequest, TShown>) {
  const asked = useAskedWrite(action, { testId: (look as { "data-testid"?: string })["data-testid"] });
  const buttonRef = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref, () => buttonRef.current as HTMLButtonElement);
  useButtonFocus(buttonRef);
  return (
    <>
      {/* Held is off without the busy mark: the work under way is another piece's, which shows its own. */}
      <BaseButton {...look} {...(asked.isHeld ? HELD : null)} busy={asked.isBusy} onClick={asked.press} ref={buttonRef}>
        {children}
      </BaseButton>
      {asked.question === null ? null : <AskedQuestion {...asked.question} />}
    </>
  );
}
