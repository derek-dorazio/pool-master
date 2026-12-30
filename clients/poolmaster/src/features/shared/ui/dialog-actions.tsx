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
  isActionDisabled = false,
  isPending,
  onAction,
  onCancel,
  pendingLabel,
  submitsForm = false,
  tone = "default",
}: {
  actionLabel: string;
  actionTestId?: string;
  cancelLabel: string;
  isActionDisabled?: boolean;
  isPending: boolean;
  onAction: () => void;
  onCancel: () => void;
  pendingLabel?: string;
  submitsForm?: boolean;
  tone?: "default" | "danger";
}) {
  return (
    <>
      <CancelButton disabled={isPending} label={cancelLabel} onClick={onCancel} type="button" />
      <SaveButton
        busy={isPending}
        data-testid={actionTestId}
        disabled={isActionDisabled}
        // In transition (#4236): a caller's own busy word. It leaves with its last caller; the spinner is the busy look.
        label={isPending && pendingLabel ? pendingLabel : actionLabel}
        onClick={submitsForm ? undefined : onAction}
        tone={tone}
        type={submitsForm ? "submit" : "button"}
      />
    </>
  );
}
