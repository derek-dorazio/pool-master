import { type EmailAudience, EmailAudienceOrder, type EmailTemplateStatus, EmailTemplateStatusOrder, explicitOrderValues, LeaguePlanOrder } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { EnumBadge, type DataGridColumns } from '@/features/shared/ui';
import type { SystemEmailDto } from '@/lib/api';
import { EVERY_PLAN, planText, SYSTEM_EMAIL_LABELS } from './system-email-labels';

const PLAN_OPTIONS = [
  { value: EVERY_PLAN, label: planText(null) },
  ...explicitOrderValues(LeaguePlanOrder).map((plan) => ({ value: plan, label: enumLabel('LeaguePlan', plan) })),
];

/** The Notifications page's list of system emails (#1872): every column typed and explained behind its (i). */
export const SYSTEM_EMAIL_COLUMNS: DataGridColumns<SystemEmailDto> = [
  {
    id: 'email',
    accessorFn: (email) => enumLabel('EmailTemplateKey', email.templateKey),
    header: displayString('page.rootAdmin.emailName'),
    meta: { info: displayString('page.rootAdmin.emailNameInfo'), type: { kind: 'name' } },
  },
  {
    id: 'audience',
    accessorFn: (email) => SYSTEM_EMAIL_LABELS[email.templateKey].audience,
    header: displayString('page.rootAdmin.emailAudience'),
    meta: {
      info: displayString('page.rootAdmin.emailAudienceInfo'),
      type: { kind: 'enum', order: EmailAudienceOrder, label: (audience) => enumLabel('EmailAudience', audience as EmailAudience) },
    },
  },
  {
    id: 'when',
    accessorFn: (email) => SYSTEM_EMAIL_LABELS[email.templateKey].when,
    header: displayString('page.rootAdmin.emailWhen'),
    meta: { info: displayString('page.rootAdmin.emailWhenInfo'), type: { kind: 'text' } },
  },
  {
    id: 'plan',
    accessorFn: (email) => email.planStartsAt ?? EVERY_PLAN,
    header: displayString('page.rootAdmin.emailPlan'),
    meta: { info: displayString('page.rootAdmin.emailPlanInfo'), type: { kind: 'enum', values: PLAN_OPTIONS } },
    cell: ({ row }) => planText(row.original.planStartsAt),
  },
  {
    accessorKey: 'status',
    header: displayString('page.rootAdmin.emailStatus'),
    meta: {
      info: displayString('page.rootAdmin.emailStatusInfo'),
      type: { kind: 'enum', order: EmailTemplateStatusOrder, label: (status) => enumLabel('EmailTemplateStatus', status as EmailTemplateStatus) },
    },
    cell: ({ row }) => <EnumBadge enum="EmailTemplateStatus" value={row.original.status} />,
  },
  {
    accessorKey: 'sentLast30Days',
    header: displayString('page.rootAdmin.emailSent'),
    meta: { info: displayString('page.rootAdmin.emailSentInfo'), type: { kind: 'number' } },
  },
];
