import { displayString } from "@poolmaster/contract/display-strings";
import { Button, type ButtonProps } from "./button";
import { HELD } from "./held-button";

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
