import type { LeaguePlan } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zExpansionPrice } from '@poolmaster/contract/sdk/schemas';
import { saveExpansionBandWrite, settingsSave } from '@/features/root-admin/settings-write';
import { settingsGroupRead } from '@/features/root-admin/use-settings-groups';
import { FormDialog } from '@/features/shared/ui';
import type { ExpansionPrice } from '@/lib/api';
import { withExpansionBand } from './plan-price-rows';

type ExpansionBandDialogProps = {
  /** The band being changed; none for a new one. */
  band?: ExpansionPrice;
  onClose: () => void;
  plan: LeaguePlan;
};

/**
 * One expansion band of a plan (#1886), new or changed: its size and price, saved as the payments
 * settings with that plan's bands kept in size order. Mounted only while open.
 */
export function ExpansionBandDialog({ band, onClose, plan }: ExpansionBandDialogProps) {
  return (
    <FormDialog
      creates={band ? undefined : displayString('page.billing.planPriceAddBand')}
      fields={(field) => [
        field.number('entriesPerContest', { label: displayString('page.billing.planPriceExpandToEntries') }),
        field.money('priceCents', { label: displayString('page.billing.planPricePrice') }),
      ]}
      onClose={onClose}
      open
      reads={settingsGroupRead('BILLING_CONFIG')}
      request={(next, group) => settingsSave(group, withExpansionBand(group.value, plan, band, next))}
      schema={zExpansionPrice}
      testId="root-admin-expansion-band"
      title={displayString(band ? 'page.billing.bandEditTitle' : 'page.billing.bandAddTitle', { plan: enumLabel('LeaguePlan', plan) })}
      values={() => ({
        entriesPerContest: band?.entriesPerContest ?? ('' as const),
        priceCents: band?.priceCents ?? ('' as const),
      })}
      write={saveExpansionBandWrite}
    />
  );
}
