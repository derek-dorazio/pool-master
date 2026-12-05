import { displayString } from '@poolmaster/shared/display-strings';
import { undoEmailChange } from "@/lib/api";
import { extractErrorMessage, hasErrorCode, throwApiError } from "@/lib/errors";
import { getLogger } from "@/lib/logger";
import { useInvalidatingMutation } from "@/lib/mutation-hooks";
import { Button, LinkButton, Notice, StatusPage } from "@/features/shared/ui";
import { useAuth } from "./auth-context";
import { FORGOT_PASSWORD_PATH } from "./auth-paths";
import { useLinkToken } from "./use-link-token";

/**
 * Puts back an account's old email address from the link in the "your email address was changed"
 * email (#903 A5). The link only opens this page; the button does the undo, so a mail scanner
 * opening the link changes nothing. The undo signs out every session, including this browser's,
 * and replaces the password with one nobody knows, so the page then sends the person to set a new
 * password, which now reaches their address.
 */
export function UndoEmailChangePage() {
  const logger = getLogger().child({ feature: "undo-email-change-page" });
  const auth = useAuth();
  const token = useLinkToken();

  const undoMutation = useInvalidatingMutation({
    mutationFn: async (linkToken: string) => {
      const response = await undoEmailChange({ body: { token: linkToken } });
      if (!response.data) {
        throwApiError(response.error, "Email change undo response is missing data.");
      }
      return response.data;
    },
    onSuccess: async () => {
      // The undo signed out every session; end this browser's too, so its cached user and
      // cookies match.
      if (auth.user) {
        await auth.clearSession();
      }
    },
    onError: (error) => {
      logger.warn({ action: "auth.emailChangeUndo.failed", err: error }, "Email change undo failed");
    },
    // The session cache is cleared above; nothing else cached is shown signed out.
    invalidates: [],
  });

  if (!token || hasErrorCode(undoMutation.error, "EMAIL_CHANGE_UNDO_LINK_INVALID")) {
    return (
      <StatusPage
        body={displayString('page.auth.undoEmailChangeLinksToPut')}
        bodyTestId="undo-email-change-link-invalid"
        kind="expired"
        testId="undo-email-change-dead-link"
        title={displayString('page.auth.resetPasswordThisLinkHas')}
      />
    );
  }

  if (undoMutation.isSuccess) {
    return (
      <StatusPage
        action={(
          <LinkButton data-testid="undo-email-change-reset-password" to={FORGOT_PASSWORD_PATH}>
            {displayString('page.auth.undoEmailChangeSetANew')}
          </LinkButton>
        )}
        body={displayString('page.auth.undoEmailChangeEveryoneIsSigned')}
        bodyTestId="undo-email-change-done"
        kind="done"
        testId="undo-email-change-done-page"
        title={displayString('page.auth.undoEmailChangeYourEmailAddress')}
      />
    );
  }

  return (
    <StatusPage
      action={(
        <Button
          data-testid="undo-email-change-submit"
          disabled={undoMutation.isPending}
          onClick={() => undoMutation.mutate(token)}
        >
          {undoMutation.isPending ? displayString('page.auth.undoEmailChangePuttingItBack') : displayString('page.auth.undoEmailChangePutMyAddress')}
        </Button>
      )}
      body={displayString('page.auth.undoEmailChangeEveryoneIsSigned2')}
      kind="confirm"
      testId="undo-email-change-confirm"
      title={displayString('page.auth.undoEmailChangePutYourEmail')}
    >
      {undoMutation.isError ? (
        <Notice data-testid="undo-email-change-error" tone="danger">
          {extractErrorMessage(undoMutation.error)}
        </Notice>
      ) : null}
    </StatusPage>
  );
}
