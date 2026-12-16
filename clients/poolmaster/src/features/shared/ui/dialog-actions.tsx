import { Button } from "./button";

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
      <Button disabled={isPending} onClick={onCancel} type="button" variant="secondary">
        {cancelLabel}
      </Button>
      <Button
        data-testid={actionTestId}
        disabled={isActionDisabled}
        isLoading={isPending}
        onClick={submitsForm ? undefined : onAction}
        type={submitsForm ? "submit" : "button"}
        variant={tone === "danger" ? "danger" : "primary"}
      >
        {isPending && pendingLabel ? pendingLabel : actionLabel}
      </Button>
    </>
  );
}
