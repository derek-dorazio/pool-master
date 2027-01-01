import { useState } from 'react';
import { useLocation } from 'react-router';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { unsubscribeFromEmailMutation, type UnsubscribeFromEmailResponse } from '@/lib/api';
import { apiStep, useWrite } from '@/lib/api-writes';
import { extractErrorMessage, hasErrorCode } from '@/lib/errors';
import { Button, LinkButton, Notice, StatusPage } from '@/features/shared/ui';
import { ownEmailPreferenceReads } from './email-preferences';

// A step: the page itself turns into the answer, so there is no toast.
const unsubscribeStep = apiStep(unsubscribeFromEmailMutation, {
  invalidates: () => ownEmailPreferenceReads(),
  log: { feature: 'email-unsubscribe-page', action: 'email.unsubscribe' },
});

function readToken(search: string): string | null {
  const token = new URLSearchParams(search).get('token');
  return token?.trim() ? token : null;
}

/**
 * Where an email's "Stop these emails" link lands (#844 slice 5). It works signed out, since the
 * token is its whole authority, and asks before it turns anything off: a link scanner that opens
 * the page unsubscribes nobody.
 */
export function EmailUnsubscribePage() {
  const location = useLocation();
  const [token] = useState(() => readToken(location.search));
  const unsubscribe = useWrite(unsubscribeStep);
  const [stopped, setStopped] = useState<UnsubscribeFromEmailResponse | null>(null);
  const stop = async (unsubscribeToken: string) => {
    const outcome = await unsubscribe.run({ query: { token: unsubscribeToken } });
    if (outcome.saved) setStopped(outcome.answer);
  };

  if (!token || hasErrorCode(unsubscribe.error, 'EMAIL_UNSUBSCRIBE_LINK_INVALID')) {
    return (
      <StatusPage
        action={<LinkButton to={pathTo('myAccountEmails')} variant="secondary">{displayString('page.account.emailUnsubscribeEmailNotifications')}</LinkButton>}
        body={displayString('page.account.emailUnsubscribeSignInTo')}
        kind="notFound"
        testId="email-unsubscribe-invalid"
        title={displayString('page.account.emailUnsubscribeThisLinkDoesn')}
      />
    );
  }

  if (stopped !== null) {
    const label = enumLabel('OptionalEmailCategory', stopped.category);
    return (
      <StatusPage
        action={<LinkButton to={pathTo('myAccountEmails')} variant="secondary">{displayString('page.account.emailUnsubscribeEmailNotifications')}</LinkButton>}
        body={displayString('page.account.unsubscribeNoMore', { category: label.toLowerCase() })}
        kind="done"
        testId="email-unsubscribe-done"
        title={displayString('page.account.emailUnsubscribeYouReUnsubscribed')}
      />
    );
  }

  return (
    <StatusPage
      action={(
        <Button
          data-testid="email-unsubscribe-confirm"
          disabled={unsubscribe.isPending}
          onClick={() => void stop(token)}
          type="button"
        >
          {displayString('page.account.emailUnsubscribeStopTheseEmails')}
        </Button>
      )}
      body={displayString('page.account.emailUnsubscribeThisKindOf')}
      kind="confirm"
      testId="email-unsubscribe-confirm-page"
      title={displayString('page.account.emailUnsubscribeStopTheseEmails2')}
    >
      {unsubscribe.error === null ? null : (
        <Notice tone="danger">{extractErrorMessage(unsubscribe.error, { fallback: displayString('page.account.emailUnsubscribeWeCouldNot') })}</Notice>
      )}
    </StatusPage>
  );
}
