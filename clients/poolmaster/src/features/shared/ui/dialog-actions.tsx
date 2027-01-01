import { useId } from "react";
import { CancelButton, SaveButton } from "./frame-buttons";

/**
 * A dialog's footer: Cancel, then its one action. While the action runs both are held, and the
 * action shows `pendingLabel` when there is one. With `submitsForm`, the action is the submit
 * button of the form the footer sits in: the form's submit runs it, for a click or for Enter in a
 * field, so the button calls nothing itself.
 */
export function DialogActions({
  actionLabel,
  actionTestId,
  cancelLabel,
  describedBy,
  isActionDisabled = false,
  isActionHeld = false,
  isPending,
  offBecause,
  onAction,
  onCancel,
  pendingLabel,
  submitsForm = false,
  tone = "default",
}: {
  actionLabel: string;
  actionTestId?: string;
  cancelLabel: string;
  /** What says, in view, why the action is refused. A form frame's alone. */
  describedBy?: string;
  isActionDisabled?: boolean;
  /** Another write that waits with the action's is on its way: the action is held, off without the busy mark. A form frame's alone. */
  isActionHeld?: boolean;
  /**
   * Why the action is off, for a screen reader only. A form frame's alone, for "nothing has
   * changed yet": everywhere else an off button states its reason in view (`refusal`).
   */
  offBecause?: string;
  isPending: boolean;
  onAction: () => void;
  onCancel: () => void;
  pendingLabel?: string;
  submitsForm?: boolean;
  tone?: "default" | "danger";
}) {
  const offReasonId = useId();
  return (
    <>
      {offBecause === undefined ? null : <span className="sr-only" id={offReasonId}>{offBecause}</span>}
      <CancelButton disabled={isPending} label={cancelLabel} onClick={onCancel} type="button" />
      <SaveButton
        busy={isPending}
        aria-describedby={offBecause === undefined ? describedBy : offReasonId}
        data-testid={actionTestId}
        disabled={isActionDisabled}
        held={isActionHeld}
        // In transition (#4236): a caller's own busy word. It leaves with its last caller; the spinner is the busy look.
        label={isPending && pendingLabel ? pendingLabel : actionLabel}
        onClick={submitsForm ? undefined : onAction}
        tone={tone}
        type={submitsForm ? "submit" : "button"}
      />
    </>
  );
}
