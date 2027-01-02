import { displayString } from "@poolmaster/contract/display-strings";
import { useId } from "react";
import { Button, type ButtonProps } from "./button";
import { HELD } from "./held-button";
import type { StatedRefusal } from "./refusal";
import { Text } from "./text";

/**
 * The standard buttons that only a frame places (#4236): a form or dialog draws its own Save,
 * Create and Cancel, a read-only dialog its Close, and an error line its Try again. A page never
 * imports these, so `index.ts` does not export them; a page that wants a Save is missing a form.
 * The frame holds them busy and off, which is why they take the internal props a page cannot.
 */
type FrameButtonProps = Pick<ButtonProps, "aria-describedby" | "busy" | "disabled" | "onClick" | "type" | "size" | "placement"> & {
  "data-testid"?: string;
  /** Only where the default word is wrong for the place ("Save changes", "Join league"). */
  label?: string;
};

/**
 * A form or dialog's one action that keeps a change: Save, or the form's own word for a create or
 * a submit. `tone="danger"` when confirming destroys or removes. `held` while another write that
 * waits with the form's is on its way: off without the busy mark, since the work is another piece's.
 */
export function SaveButton({ held = false, label, tone = "default", ...props }: FrameButtonProps & { held?: boolean; tone?: "default" | "danger" }) {
  return <Button {...props} {...(held ? HELD : null)} variant={tone === "danger" ? "danger" : "primary"}>{label ?? displayString('page.shared.buttonSave')}</Button>;
}

/** Leaves a form or dialog without keeping anything. */
export function CancelButton({ label, ...props }: FrameButtonProps) {
  return <Button {...props} variant="secondary">{label ?? displayString('page.shared.buttonCancel')}</Button>;
}

/** Shuts a dialog that only shows something. */
export function CloseButton({ label, ...props }: FrameButtonProps) {
  return <Button {...props} variant="secondary">{label ?? displayString('page.shared.buttonClose')}</Button>;
}

/** Runs a failed read or write again. `inLine` is the quiet text form at the end of an error line. */
export function RetryButton({ inLine = false, label, ...props }: FrameButtonProps & { inLine?: boolean }) {
  return (
    <Button {...props} size={inLine ? "xs" : props.size ?? "sm"} variant={inLine ? "link" : "secondary"}>
      {label ?? displayString('page.shared.buttonRetry')}
    </Button>
  );
}

/**
 * The one button a form may have beside Cancel and its main action: it shows what has been filled
 * in before it is kept ("Preview picks"). It stands apart from them, at the start of the row. Held
 * with the API's reason under it, or while the form saves, which it says to a screen reader: the
 * form's own button shows that in view.
 */
export function CheckButton({ isWaiting, onClick, refusal, ...props }: Pick<FrameButtonProps, "data-testid"> & { isWaiting: boolean; label: string; onClick: () => void; refusal: StatedRefusal | null }) {
  const reasonId = useId();
  const { label, ...rest } = props;
  const isHeld = refusal !== null || isWaiting;
  return (
    <div className="mr-auto flex flex-col items-start gap-1">
      <Button {...rest} {...(isHeld ? HELD : null)} aria-describedby={isHeld ? reasonId : undefined} onClick={isHeld ? undefined : onClick} type="button" variant="secondary">{label}</Button>
      {refusal === null ? null : <Text id={reasonId} tone="muted" variant="caption">{refusal.words}</Text>}
      {refusal === null && isWaiting ? <span className="sr-only" id={reasonId}>{displayString('page.shared.formCheckWaits')}</span> : null}
    </div>
  );
}
