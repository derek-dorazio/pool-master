import { useState } from 'react';
import { z } from 'zod';
import type { LeaguePlan } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zExpansionPrice } from '@poolmaster/contract/sdk/schemas';
import { saveExpansionBandWrite, settingsSave } from '@/features/root-admin/settings-write';
import { FormDialog } from '@/features/shared/ui';
import type { ExpansionPrice } from '@/lib/api';
import type { BillingSettingsGroup } from './billing-settings-group';
import { dollarsOf, toCents, toDollars } from './dollars';
import { withExpansionBand } from './plan-price-rows';

const bandSchema = z.object({
  entriesPerContest: zExpansionPrice.shape.entriesPerContest,
  price: dollarsOf(zExpansionPrice.shape.priceCents),
});

type ExpansionBandDialogProps = {
  /** The band being changed; none for a new one. */
  band?: ExpansionPrice;
  group: BillingSettingsGroup;
  onClose: () => void;
  plan: LeaguePlan;
};

/**
 * One expansion band of a plan (#1886), new or changed: its size and price, saved as the payments
 * settings with that plan's bands kept in size order. Mounted only while open.
 */
export function ExpansionBandDialog({ band, group, onClose, plan }: ExpansionBandDialogProps) {
  // The version the form opened with, which its save is checked against.
  const [opened] = useState(group);

  return (
    <FormDialog
      creates={band ? undefined : displayString('page.billing.planPriceAddBand')}
      fields={(field) => [
        field.number('entriesPerContest', { label: displayString('page.billing.planPriceExpandToEntries') }),
        field.number('price', { label: displayString('page.billing.planPricePrice') }),
      ]}
      onClose={onClose}
      open
      request={({ entriesPerContest, price }) => settingsSave(
        opened,
        withExpansionBand(opened.value, plan, band, { entriesPerContest, priceCents: toCents(price) }),
      )}
      schema={bandSchema}
      testId="root-admin-expansion-band"
      title={displayString(band ? 'page.billing.bandEditTitle' : 'page.billing.bandAddTitle', { plan: enumLabel('LeaguePlan', plan) })}
      values={{
        entriesPerContest: band?.entriesPerContest ?? '',
        price: band ? toDollars(band.priceCents) : '',
      }}
      write={saveExpansionBandWrite}
    />
  );
}
