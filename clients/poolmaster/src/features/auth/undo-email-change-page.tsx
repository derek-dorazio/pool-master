import { displayString } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { actionOf, EmailedLinkPage, StatusPage } from '@/features/shared/ui';
import { undoEmailChangeMutation } from '@/lib/api';
import { apiStep } from '@/lib/api-writes';
import { useAuth } from './auth-context';
import { FORGOT_PASSWORD_PATH } from './auth-paths';
import { useLinkToken } from './use-link-token';

// A step: the page itself turns into the answer, so there is no toast. The session cache is
// cleared by the page; nothing else cached is shown signed out.
const undoEmailChangeStep = apiStep(undoEmailChangeMutation, {
  invalidates: () => [],
  log: { feature: 'undo-email-change-page', action: 'auth.emailChangeUndo' },
});

/**
 * Puts back an account's old email address from the link in the "your email address was changed"
 * email (#903 A5). The link only opens this page; the button does the undo, so a mail scanner
 * opening the link changes nothing. The undo signs out every session, including this browser's,
 * and replaces the password with one nobody knows, so the page then sends the person to set a new
 * password, which now reaches their address.
 */
export function UndoEmailChangePage() {
  const auth = useAuth();
  const token = useLinkToken();
  const [isDone, setIsDone] = useState(false);

  if (isDone) {
    return (
      <StatusPage
        action={actionOf.goes({
          label: displayString('page.auth.undoEmailChangeSetANew'),
          testId: 'undo-email-change-reset-password',
          to: FORGOT_PASSWORD_PATH,
        })}
        body={displayString('page.auth.undoEmailChangeEveryoneIsSigned')}
        bodyTestId="undo-email-change-done"
        kind="done"
        takesKeyboard
        testId="undo-email-change-done-page"
        title={displayString('page.auth.undoEmailChangeYourEmailAddress')}
      />
    );
  }

  const endSession = () => {
    setIsDone(true);
    // The undo signed out every session; end this browser's too, so its cached user and cookies match.
    if (auth.user) void auth.clearSession();
  };

  return (
    <EmailedLinkPage
      deadLink={{
        body: displayString('page.auth.undoEmailChangeLinksToPut'),
        bodyTestId: 'undo-email-change-link-invalid',
        kind: 'expired',
        testId: 'undo-email-change-dead-link',
        title: displayString('page.auth.resetPasswordThisLinkHas'),
      }}
      token={token}
    >
      {(linkToken) => (
        <StatusPage
          action={actionOf.runs({
            label: displayString('page.auth.undoEmailChangePutMyAddress'),
            testId: 'undo-email-change-submit',
            action: { write: undoEmailChangeStep, request: { body: { token: linkToken } }, then: endSession },
          })}
          body={displayString('page.auth.undoEmailChangeEveryoneIsSigned2')}
          kind="confirm"
          testId="undo-email-change-confirm"
          title={displayString('page.auth.undoEmailChangePutYourEmail')}
        />
      )}
    </EmailedLinkPage>
  );
}
