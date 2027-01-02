import type { LeaguePlan } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zExpansionPrice } from '@poolmaster/contract/sdk/schemas';
import { saveExpansionBandWrite, settingsSave } from '@/features/root-admin/settings-write';
import { settingsGroupRead } from '@/features/root-admin/use-settings-groups';
import { FormDialog } from '@/features/shared/ui';
import type { ExpansionPrice } from '@/lib/api';
import type { BillingSettingsGroup } from './billing-settings-group';
import { withExpansionBand } from './plan-price-rows';

type ExpansionBandDialogProps = {
  /** The size of the band being changed, which names it among its plan's; none for a new one. */
  size?: ExpansionPrice['entriesPerContest'];
  onClose: () => void;
  /** Told each time the form sends its save, so the section can say a change did not go in if the band is gone when the answer comes. */
  onSend: () => void;
  plan: LeaguePlan;
};

/**
 * One expansion band of a plan (#1886), new or changed: its size and price, saved as the payments
 * settings with that plan's bands kept in size order. Mounted only while open. A band being
 * changed is the one of that size in the settings the form reads as it opens, so its values and
 * the version its save is checked against are one answer's; the section closes the form when no
 * band of that size is left.
 */
export function ExpansionBandDialog({ onClose, onSend, plan, size }: ExpansionBandDialogProps) {
  const bandIn = (group: BillingSettingsGroup) => group.value.expansionPrices[plan].find((each) => each.entriesPerContest === size);
  return (
    <FormDialog
      creates={size !== undefined ? undefined : displayString('page.billing.planPriceAddBand')}
      fields={(field) => [
        field.number('entriesPerContest', { label: displayString('page.billing.planPriceExpandToEntries') }),
        field.money('priceCents', { label: displayString('page.billing.planPricePrice') }),
      ]}
      onClose={onClose}
      open
      reads={settingsGroupRead('BILLING_CONFIG')}
      request={(next, group) => {
        onSend();
        return settingsSave(group, withExpansionBand(group.value, plan, bandIn(group), next));
      }}
      schema={zExpansionPrice}
      testId="root-admin-expansion-band"
      title={displayString(size !== undefined ? 'page.billing.bandEditTitle' : 'page.billing.bandAddTitle', { plan: enumLabel('LeaguePlan', plan) })}
      values={(group) => ({
        entriesPerContest: bandIn(group)?.entriesPerContest ?? ('' as const),
        priceCents: bandIn(group)?.priceCents ?? ('' as const),
      })}
      write={saveExpansionBandWrite}
    />
  );
}
