import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { DateDisplay, QueryState, ReadOnlyDetailModal } from '@/features/shared/ui';
import type { SystemEmailDto } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { useSystemEmailLatestSendQuery } from './use-system-emails';

/**
 * An email's latest send as it went (#1872): its subject, who it went to (masked) and its HTML at
 * email width in a sandboxed frame, which runs no script and reaches nothing of the page. The
 * server has already made the links that act for the recipient dead. Only Close. An email with no
 * send kept says so, and reads nothing.
 *
 * An approved in-page exception (#4233): the frame keeps its own sizing classes, because no shared
 * piece shows an email and one screen is its only user. A second screen that previews an email
 * makes it a shared piece instead.
 */
export function SystemEmailPreviewDialog({ email, onClose }: { email: SystemEmailDto; onClose: () => void }) {
  const title = displayString('page.rootAdmin.emailPreviewTitle', { name: enumLabel('EmailTemplateKey', email.templateKey) });
  return email.previewSentAt === null
    ? (
      <ReadOnlyDetailModal
        description={displayString(email.lastSentAt === null ? 'page.rootAdmin.emailNotSentYet' : 'page.rootAdmin.emailNoneKept')}
        onCancel={onClose}
        onOpenChange={onClose}
        open
        size="sm"
        testId="root-admin-system-email-preview"
        title={title}
      />
    )
    : <LatestSend email={email} onClose={onClose} title={title} />;
}

function LatestSend({ email, onClose, title }: { email: SystemEmailDto; onClose: () => void; title: string }) {
  const latestQuery = useSystemEmailLatestSendQuery(email.templateKey);
  const latest = latestQuery.data;

  return (
    <ReadOnlyDetailModal
      detailContent={(
        <QueryState
          error={extractErrorMessage(latestQuery.error, { fallback: displayString('page.rootAdmin.emailPreviewFailed') })}
          loading={displayString('page.rootAdmin.emailPreviewLoading')}
          query={latestQuery}
          testId="root-admin-system-email-preview-state"
        >
          {(sent) => (
            <iframe
              className="mx-auto block h-[70vh] w-full max-w-[640px] rounded-lg border border-border bg-white"
              data-testid="root-admin-system-email-preview-frame"
              sandbox=""
              srcDoc={sent.htmlBody}
              title={title}
            />
          )}
        </QueryState>
      )}
      details={latest
        ? [
          { id: 'subject', label: displayString('page.rootAdmin.emailSubject'), value: <span data-testid="root-admin-system-email-preview-subject">{latest.subject}</span> },
          { id: 'to', label: displayString('page.rootAdmin.emailTo'), value: <span data-testid="root-admin-system-email-preview-recipient">{latest.recipient}</span> },
          { id: 'sent', label: displayString('page.rootAdmin.emailSentOn'), value: <DateDisplay value={latest.sentAt} /> },
        ]
        : undefined}
      onCancel={onClose}
      // Opened from outside, so the one change the dialog reports is a close.
      onOpenChange={onClose}
      open
      size="xl"
      testId="root-admin-system-email-preview"
      title={title}
    />
  );
}
