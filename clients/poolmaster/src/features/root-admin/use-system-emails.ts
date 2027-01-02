import { useQuery, type QueryKey } from '@tanstack/react-query';
import type { EmailTemplateKey } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import {
  getSystemEmailLatestSendOptions,
  getSystemEmailLatestSendQueryKey,
  listSystemEmailsOptions,
  listSystemEmailsQueryKey,
  sendSystemEmailLatestSendToMeMutation,
  sendTestEmailMutation,
  type ListSystemEmailsResponse,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite } from '@/lib/api-writes';
import { emailSendResultToast } from './email-send-result';

/** The system email list and every email's latest send: what a send or an email settings save makes stale. */
export function systemEmailReads(): QueryKey[] {
  return [listSystemEmailsQueryKey(), readsOf(getSystemEmailLatestSendQueryKey)];
}

/** Every system email with its sends of the last 30 days (#1870), for the Notifications page. */
export const systemEmails = {
  ...listSystemEmailsOptions(),
  select: ({ emails }: ListSystemEmailsResponse) => emails,
  retry: false,
};

/** The list behind an email's dialog, which reads the row it was opened for. */
export function useSystemEmailsQuery() {
  return useQuery(systemEmails);
}

/** The newest send of an email that still keeps its content, read when its preview opens. */
export function useSystemEmailLatestSendQuery(templateKey: EmailTemplateKey) {
  return useQuery({
    ...getSystemEmailLatestSendOptions({ path: { templateKey } }),
    retry: false,
  });
}

/** Queues a copy of an email's latest send to the calling admin; a new email each press. */
export const sendLatestToMeWrite = apiWrite(sendSystemEmailLatestSendToMeMutation, {
  // A copy is never counted as a send (#1877); refreshing the list keeps it current all the same.
  invalidates: () => systemEmailReads(),
  saved: (answer) => emailSendResultToast(displayString('page.rootAdmin.emailSendToMe'), answer),
  refused: { fallback: displayString('page.rootAdmin.emailSendToMeFailed') },
  log: { feature: 'root-admin-notifications', action: 'system-email.sendToMe' },
});

/** Sends the fixed test email (#910) through the saved email settings. */
export const checkDeliveryWrite = apiWrite(sendTestEmailMutation, {
  invalidates: () => systemEmailReads(),
  saved: (answer) => emailSendResultToast(displayString('page.rootAdmin.emailCheckDelivery'), answer),
  refused: { fallback: displayString('page.rootAdmin.emailCheckDeliveryFailed') },
  log: { feature: 'root-admin-notifications', action: 'delivery.check' },
});
