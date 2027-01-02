import { displayString, type ErrorContext } from '@poolmaster/contract/display-strings';
import type { FactByKind } from '@/features/shared/ui';
import {
  updateSettingsGroupMutation,
  type Options,
  type SettingsGroup,
  type UpdateSettingsGroupData,
  type UpdateSettingsGroupResponse,
} from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { settingsReads } from './use-settings-groups';

/**
 * A save of one whole settings group, against the version `group` is: when someone else saved
 * since, the API refuses it (SETTINGS_CONFLICT). TypeScript cannot tie a generic group's key to
 * its value across the union of groups, so this is the one place the pair is asserted to match.
 */
export function settingsSave<G extends SettingsGroup>(group: G, value: G['value']) {
  const body = { key: group.key, value, expectedUpdatedAt: group.updatedAt } as UpdateSettingsGroupData['body'];
  return { path: { key: group.key }, body };
}

/**
 * What every write of a settings group does. Refused, the settings are read again, so the list
 * behind a form shows what is saved now; the form keeps the version it opened with, so pressing
 * Save again cannot overwrite what someone else saved. `contexts` word the refusals this screen
 * can get.
 */
function settingsWriteOf(action: string, contexts: ErrorContext[]) {
  return {
    invalidates: () => settingsReads(),
    rereadsWhenRefused: () => settingsReads(),
    refused: { context: ['settings', ...contexts] as ErrorContext[], fallback: displayString('page.rootAdmin.settingsNotSaved') },
    log: { feature: 'root-admin-settings', action },
  };
}

const settingsWrite = (action: string, contexts: ErrorContext[] = []) => apiWrite(updateSettingsGroupMutation, settingsWriteOf(action, contexts));

export const savePlanCapWrite = settingsWrite('plan-cap.save', ['planCaps']);
export const savePlanFeatureWrite = settingsWrite('plan-feature.save');
export const saveEmailSettingsWrite = settingsWrite('email-settings.save');
export const saveEmailStatusWrite = settingsWrite('email-status.save');
export const savePaymentsWrite = settingsWrite('payments.save');
export const savePlanPriceWrite = settingsWrite('plan-price.save');
export const saveExpansionBandWrite = settingsWrite('expansion-band.save', ['expansionBands']);
/** The same save without a band, asked first because it takes the band away. */
export const removeExpansionBandWrite = apiWrite<UpdateSettingsGroupResponse, Options<UpdateSettingsGroupData>, { size: string }>(updateSettingsGroupMutation, {
  ...settingsWriteOf('expansion-band.remove', ['expansionBands']),
  asks: {
    title: (_request, { size }) => displayString('page.billing.bandRemoveTitle', { size }),
    sentence: () => displayString('page.billing.bandRemoveSentence'),
    confirmLabel: displayString('page.shared.buttonRemove'),
    tone: 'danger',
  },
});

/** Who last saved a settings group and when, as a page header's fact. */
export function lastSavedFact({ updatedAt, updatedBy }: SettingsGroup): FactByKind {
  return updatedAt === null
    ? { kind: 'text', text: displayString('page.rootAdmin.settingsNeverChanged') }
    : {
        kind: 'labelledDate',
        label: displayString('page.rootAdmin.settingsLastChangedBy', { name: updatedBy?.name ?? displayString('page.rootAdmin.settingsUnknownAdmin') }),
        value: updatedAt,
      };
}
