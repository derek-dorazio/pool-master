import { useId, useState, type ReactNode } from "react";
import { useWrite, type ApiWrite, type WriteOutcome, type WriteRequest } from "@/lib/api-writes";
import { Button as BaseButton, type ButtonProps as BaseButtonProps } from "./button";
import { cn } from "./class-names";
import { ConfirmDialog } from "./modal-templates";
import { Notice } from "./notice";

/**
 * What a press sends: the write's definition, and the request built from what the person sees.
 * `shown` is what the write's confirmation words need and neither the request nor the answer
 * carries; the definition's type says whether there is any. `then` is where the screen goes once
 * the API has saved it (open the new entry's page); it gets the answer and nothing else.
 */
export type ButtonAction<TAnswer, TRequest, TShown> = {
  write: ApiWrite<TAnswer, TRequest, TShown>;
  request: TRequest;
  then?: (answer: TAnswer) => void;
} & (undefined extends TShown ? { shown?: undefined } : { shown: TShown });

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
   * Why the button cannot be pressed now, in a sentence the person reads under it ("Entries
   * closed at 1:00 PM"). The button stays in the tab order and says so to a screen reader. The
   * words are a display string the page picks from a fact the API sent; where the API states the
   * refusal itself, they come from a table keyed by that refusal, never an `if` in the page.
   */
  unavailable?: string;
};

/**
 * The button. Three things a page can say, and nothing about how it looks while it works:
 *
 * - `onClick`: it does something on the page.
 * - `action`: it runs a write. The button then owns everything around the press: it holds itself
 *   busy (a spinner before the same words) so it cannot be pressed twice, asks first when the
 *   write's definition says it asks, shows the write's confirmation, and shows a refusal in words
 *   under itself, or inside the question while that is open.
 * - `unavailable`: it cannot be pressed now, and says why.
 *
 * Use it for: one action that saves at once (Start entry, Send reminder, New join link), and any
 * action on the page. Do not use it for: a form's Save or Cancel (the form's frame places
 * those); a link to another page
 * (`LinkButton`); a setting that is on or off (`Switch`); one of several choices (`ChoiceChips`).
 */
export function Button<TAnswer = never, TRequest extends WriteRequest = never, TShown = undefined>(
  props: ButtonProps<TAnswer, TRequest, TShown>,
) {
  if (props.unavailable !== undefined) return <UnavailableButton {...lookOf(props)} reason={props.unavailable} />;
  if (props.action !== undefined) return <WritingButton {...(lookOf(props) as Omit<WritingButtonProps<TAnswer, TRequest, TShown>, "action">)} action={props.action} />;
  return <BaseButton {...lookOf(props)} />;
}

/** The props the drawn button takes: everything but what this file acts on itself. */
function lookOf(props: ButtonLook & { action?: unknown; unavailable?: string }): ButtonLook {
  const look: ButtonLook & { action?: unknown; unavailable?: string } = { ...props };
  delete look.action;
  delete look.unavailable;
  return look;
}

function underButton(placement: ButtonLook["placement"]) {
  return cn("flex flex-col gap-2", placement?.width === "full" ? "items-stretch" : "items-start");
}

function UnavailableButton({ children, reason, ...look }: ButtonLook & { reason: string }) {
  const reasonId = useId();
  return (
    <div className={underButton(look.placement)}>
      <BaseButton {...look} aria-describedby={reasonId} aria-disabled="true" disabled={false} isLoading={false} onClick={undefined} type="button">
        {children}
      </BaseButton>
      <p className="text-xs text-muted-foreground" id={reasonId}>{reason}</p>
    </div>
  );
}

function WritingButton<TAnswer, TRequest extends WriteRequest, TShown>({
  action,
  children,
  ...look
}: WritingButtonProps<TAnswer, TRequest, TShown>) {
  const write = useWrite(action.write);
  const [isAsking, setIsAsking] = useState(false);
  const testId = (look as { "data-testid"?: string })["data-testid"];
  const shown = action.shown as TShown;
  const asks = action.write.asks;

  const run = async () => {
    // `run` takes `shown` only for a definition that types one; the action's own type has already held the caller to that.
    const send: (request: TRequest, shown: TShown) => Promise<WriteOutcome<TAnswer>> = write.run;
    const outcome = await send(action.request, shown);
    if (!outcome.saved) return;
    setIsAsking(false);
    action.then?.(outcome.answer);
  };
  const press = () => {
    if (asks === undefined) {
      void run();
      return;
    }
    write.reset();
    setIsAsking(true);
  };
  const stopAsking = () => {
    if (!write.isPending) setIsAsking(false);
  };

  const button = (
    <BaseButton {...look} busy={write.isPending && !isAsking} onClick={press}>
      {children}
    </BaseButton>
  );
  const question: ReactNode = asks === undefined ? null : (
    <ConfirmDialog
      confirmLabel={asks.confirmLabel}
      confirmTestId={testId ? `${testId}-confirm` : undefined}
      description={asks.consequence?.(action.request, shown)}
      error={write.refusal}
      isPending={write.isPending}
      onCancel={stopAsking}
      onConfirm={() => void run()}
      onOpenChange={stopAsking}
      open={isAsking}
      testId={testId ? `${testId}-dialog` : undefined}
      title={asks.title(action.request, shown)}
      tone={asks.tone}
    />
  );
  // While the question is open the refusal shows inside it; with no question it shows under the button.
  const refusal = asks === undefined ? write.refusal : null;
  if (refusal === null) return <>{button}{question}</>;
  return (
    <div className={underButton(look.placement)}>
      {button}
      <Notice data-testid={testId ? `${testId}-error` : undefined} role="alert" tone="danger">
        {refusal}
      </Notice>
    </div>
  );
}
