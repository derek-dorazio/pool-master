import { useEffect, useState } from 'react';
import type { LeaguePlan } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zExpansionPriceList } from '@poolmaster/contract/sdk/schemas';
import { removeExpansionBandWrite, settingsSave } from '@/features/root-admin/settings-write';
import { settingsGroupRead, useSettingsGroupQuery } from '@/features/root-admin/use-settings-groups';
import {
  actionOf,
  formatMoneyCents,
  formatNumber,
  requestMaxItems,
  SectionCard,
  SectionEmpty,
  SectionRow,
  SectionRows,
  showToast,
  useDisplayPreferences,
} from '@/features/shared/ui';
import type { ExpansionPrice } from '@/lib/api';
import { ExpansionBandDialog } from './expansion-band-dialog';
import { withoutExpansionBand } from './plan-price-rows';

const MAX_BANDS = requestMaxItems(zExpansionPriceList);

/**
 * One plan's expansion bands as a section (#1886): a row a band, with Edit and Remove, and Add
 * band in the title bar while the list holds fewer than the API takes.
 */
export function ExpansionBandsSection({ plan }: { plan: LeaguePlan }) {
  const { locale } = useDisplayPreferences();
  const group = useSettingsGroupQuery('BILLING_CONFIG').data;
  // The size of the band whose form is open, `new` for one not made yet.
  const [open, setOpen] = useState<ExpansionPrice['entriesPerContest'] | 'new' | null>(null);
  // A band that is no longer among the settings has no form: the row it was opened from is gone,
  // by this admin's last save or by someone else's. The form closes, whatever it held or was
  // refused, and the app says why, since a form that shuts without a word reads as a fault.
  const isGone = group !== undefined && typeof open === 'number' && !group.value.expansionPrices[plan].some((band) => band.entriesPerContest === open);
  // Whether the open form has sent a save: one that closes this way after it was refused says the change did not go in.
  const [hasSent, setHasSent] = useState(false);
  // The forms that have closed this way, counted: each one is said once, after the draw that closed it.
  const [closedAsGone, setClosedAsGone] = useState({ times: 0, afterASave: false });
  if (isGone) {
    setOpen(null);
    setHasSent(false);
    setClosedAsGone({ times: closedAsGone.times + 1, afterASave: hasSent });
  }
  useEffect(() => {
    if (closedAsGone.times > 0) showToast({ title: displayString(closedAsGone.afterASave ? 'page.billing.bandChangedNotSaved' : 'page.billing.bandChanged') });
  }, [closedAsGone]);
  const close = () => {
    setOpen(null);
    setHasSent(false);
  };
  const testId = `root-admin-bands-${plan}`;

  return (
    <SectionCard
      help={displayString('page.billing.planPriceColumnsTheSizesA')}
      reads={settingsGroupRead('BILLING_CONFIG')}
      testId={testId}
      title={displayString('page.billing.bandsTitle', { plan: enumLabel('LeaguePlan', plan) })}
      trailing={group && group.value.expansionPrices[plan].length < MAX_BANDS
        ? [actionOf.create({ label: displayString('page.billing.planPriceAddBand'), opens: () => setOpen('new'), testId: `${testId}-add` })]
        : undefined}
    >
      {(loaded) => (
        <>
          {loaded.value.expansionPrices[plan].length === 0 ? <SectionEmpty testId={`${testId}-empty`}>{displayString('page.billing.planPriceNoExpansionsOn')}</SectionEmpty> : (
            <SectionRows>
              {loaded.value.expansionPrices[plan].map((band) => {
                const size = formatNumber(band.entriesPerContest, locale);
                const rowId = `${testId}-${String(band.entriesPerContest)}`;
                return (
                  <SectionRow
                    actions={[
                      actionOf.edit({ opens: () => setOpen(band.entriesPerContest), testId: `${rowId}-edit` }),
                      actionOf.remove({
                        action: {
                          write: removeExpansionBandWrite,
                          request: settingsSave(loaded, withoutExpansionBand(loaded.value, plan, band)),
                          shown: { size },
                        },
                        testId: `${rowId}-remove`,
                      }),
                    ]}
                    key={band.entriesPerContest}
                    name={displayString('page.billing.bandSize', { size })}
                    testId={rowId}
                    value={formatMoneyCents(band.priceCents, locale)}
                  />
                );
              })}
            </SectionRows>
          )}
          {open === null ? null : <ExpansionBandDialog onClose={close} onSend={() => setHasSent(true)} plan={plan} size={open === 'new' ? undefined : open} />}
        </>
      )}
    </SectionCard>
  );
}
