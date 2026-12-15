import { useQuery, type QueryKey } from '@tanstack/react-query';
import type { EmailTemplateKey } from '@poolmaster/shared/domain';
import {
  getSystemEmailLatestSendOptions,
  getSystemEmailLatestSendQueryKey,
  listSystemEmailsOptions,
  listSystemEmailsQueryKey,
  sendSystemEmailLatestSendToMe,
  sendTestEmail,
  type EmailTestResponse,
  type ListSystemEmailsResponse,
  type SystemEmailResendResponse,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';

/** The system email list and every email's latest send: what a send or an email settings save makes stale. */
export function systemEmailReads(): QueryKey[] {
  return [listSystemEmailsQueryKey(), readsOf(getSystemEmailLatestSendQueryKey)];
}

/** Every system email with its sends of the last 30 days (#1870), for the Notifications page. */
export function useSystemEmailsQuery() {
  return useQuery({
    ...listSystemEmailsOptions(),
    select: (answer: ListSystemEmailsResponse) => answer.emails,
    retry: false,
  });
}

/** The newest send of an email that still keeps its content, read when its preview opens. */
export function useSystemEmailLatestSendQuery(templateKey: EmailTemplateKey) {
  return useQuery({
    ...getSystemEmailLatestSendOptions({ path: { templateKey } }),
    retry: false,
  });
}

/** Queues a copy of an email's latest send to the calling admin; a new email each press. */
export function useSendLatestToMe() {
  return useInvalidatingMutation({
    mutationFn: async (templateKey: EmailTemplateKey): Promise<SystemEmailResendResponse> => {
      const response = await sendSystemEmailLatestSendToMe({ path: { templateKey } });
      return response.data;
    },
    // A copy is never counted as a send (#1877); refreshing the list keeps it current all the same.
    invalidates: systemEmailReads(),
  });
}

/** Sends the fixed test email (#910) to `to` through the saved email settings. */
export function useCheckDelivery() {
  return useInvalidatingMutation({
    mutationFn: async (to: string): Promise<EmailTestResponse> => {
      const response = await sendTestEmail({ body: { to } });
      return response.data;
    },
    invalidates: systemEmailReads(),
  });
}
