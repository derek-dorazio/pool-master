import { createColumnHelper } from '@tanstack/react-table';
import { type EmailAudience, EmailAudienceOrder, type EmailTemplateStatus, EmailTemplateStatusOrder, explicitOrderValues, LeaguePlanOrder } from '@poolmaster/contract';
import { enumLabel } from '@poolmaster/contract/display-strings';
import { EnumBadge } from '@/features/shared/ui';
import type { SystemEmailDto } from '@/lib/api';
import { EVERY_PLAN, planText, SYSTEM_EMAIL_LABELS } from './system-email-labels';

const PLAN_OPTIONS = [
  { value: EVERY_PLAN, label: planText(null) },
  ...explicitOrderValues(LeaguePlanOrder).map((plan) => ({ value: plan, label: enumLabel('LeaguePlan', plan) })),
];

const columnHelper = createColumnHelper<SystemEmailDto>();

/** The Notifications page's Emails grid (#1872): every column typed and explained behind its (i). */
export const systemEmailColumns = [
  columnHelper.accessor((email) => enumLabel('EmailTemplateKey', email.templateKey), {
    id: 'email',
    header: 'Email',
    meta: { info: 'The system email. ⤢ opens it: preview its latest send, send yourself a copy, or switch it on or off.', type: { kind: 'text' } },
  }),
  columnHelper.accessor((email) => SYSTEM_EMAIL_LABELS[email.templateKey].audience, {
    id: 'audience',
    header: 'Audience',
    meta: { info: 'Who gets it.', type: { kind: 'enum', order: EmailAudienceOrder, label: (audience) => enumLabel('EmailAudience', audience as EmailAudience) } },
    cell: ({ getValue }) => enumLabel('EmailAudience', getValue()),
  }),
  columnHelper.accessor((email) => SYSTEM_EMAIL_LABELS[email.templateKey].when, {
    id: 'when',
    header: 'When',
    meta: { info: 'What sends it.', type: { kind: 'text' } },
  }),
  columnHelper.accessor((email) => email.planStartsAt ?? EVERY_PLAN, {
    id: 'plan',
    header: 'Plan',
    meta: {
      info: 'The lowest league plan that gets it, under the current plan settings; every plan above it gets it too. Every plan: account, membership and root admin email.',
      type: { kind: 'enum', values: PLAN_OPTIONS },
    },
    cell: ({ row }) => planText(row.original.planStartsAt),
  }),
  columnHelper.accessor('status', {
    header: 'Status',
    meta: {
      info: 'On or Off by the email\'s own switch. Always on: an account email or the test email, which only "Send system email" in Email settings stops.',
      type: { kind: 'enum', order: EmailTemplateStatusOrder, label: (status) => enumLabel('EmailTemplateStatus', status as EmailTemplateStatus) },
    },
    cell: ({ getValue }) => <EnumBadge enum="EmailTemplateStatus" value={getValue()} />,
  }),
  columnHelper.accessor('sentLast30Days', {
    header: 'Sent (30 days)',
    meta: { info: 'How many went out in the last 30 days: accepted by the email provider, whether or not they were delivered.', type: { kind: 'number' } },
  }),
];
