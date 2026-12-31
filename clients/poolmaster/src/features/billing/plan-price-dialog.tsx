import { displayString } from '@poolmaster/contract/display-strings';
import { zodResolver } from '@hookform/resolvers/zod';
import { X } from 'lucide-react';
import { useFieldArray } from 'react-hook-form';
import {
  Button,
  DetailEditModal,
  Eyebrow,
  FormField,
  Input,
  SimpleTable,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Text,
  formatMoneyCents,
  formatNumber,
  showToast,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { SettingsSaveError } from '@/features/root-admin/settings-save-error';
import { useSettingsGroupDialog } from '@/features/root-admin/use-settings-group-dialog';
import { useSettingsGroupForm } from '@/features/root-admin/use-settings-group-form';
import {
  MAX_EXPANSION_BANDS,
  planPriceFormSchema,
  describeEntriesIncluded,
  planPriceForm,
  withPlanPrices,
  type PlanPriceForm,
  type PlanPriceRow,
} from './plan-price-rows';
import type { BillingSettingsGroup } from './billing-settings-group';

/**
 * One plan's prices (#1886): its subscription and its expansion bands, with Close and Edit; Edit
 * changes the yearly and monthly prices and every band (add, remove, size, price), then Save sends
 * the whole payments settings with only this plan changed, against the version it read, and comes
 * back to the view (rules/ux-rules.md §12 item 14); when someone else saved first it offers to load
 * theirs. Entries included is the Plans page's, so it only reads here.
 */
export function PlanPriceDialog({
  group,
  onClose,
  row,
}: {
  group: BillingSettingsGroup;
  onClose: () => void;
  row: PlanPriceRow;
}) {
  const { locale } = useDisplayPreferences();
  const testId = 'root-admin-plan-price-dialog';
  const toForm = (value: BillingSettingsGroup['value']) => planPriceForm(value, row.plan);
  const settings = useSettingsGroupForm<BillingSettingsGroup, PlanPriceForm>({
    group,
    resolver: zodResolver(planPriceFormSchema(locale)),
    toForm,
    toValue: (values) => withPlanPrices(group.value, row.plan, values),
  });
  const { conflicted, form, loadLatest, saveMutation } = settings;
  const { mode, modalProps } = useSettingsGroupDialog({
    group,
    onClose,
    onSaved: () => showToast({ title: displayString('page.billing.priceDialogSaved', { label: row.label }), tone: 'success' }),
    settings,
    testId,
    toForm,
  });
  const bands = useFieldArray({ control: form.control, name: 'bands' });
  const errors = form.formState.errors;

  return (
    <DetailEditModal
      editLabel={displayString('page.billing.priceDialogChangePrice')}
      {...modalProps}
      facts={[
        { id: 'yearly', label: displayString('page.billing.planPriceColumnsYearly'), value: formatMoneyCents(row.yearlyCents, locale), testId: `${testId}-yearly` },
        { id: 'monthly', label: displayString('page.billing.planPriceColumnsMonthly'), value: formatMoneyCents(row.monthlyCents, locale), testId: `${testId}-monthly` },
        {
          id: 'entries-included',
          label: displayString('page.billing.planPriceColumnsEntriesIncluded'),
          value: describeEntriesIncluded(row.entriesIncluded, locale),
          detail: displayString('page.billing.planPriceSetInPlans'),
          testId: `${testId}-entries-included`,
        },
      ]}
      factsTitle={displayString('page.billing.planPriceSubscription')}
      title={mode === 'view' ? row.label : displayString('page.billing.priceDialogEditTitle', { label: row.label })}
      viewContent={(
        <div className="grid gap-2">
          <Eyebrow tone="muted">{displayString('page.billing.planPriceExpansionBands')}</Eyebrow>
          {row.bands.length === 0 ? (
            <Text data-testid={`${testId}-no-bands`} tone="muted">{displayString('page.billing.planPriceNoExpansionsOn')}</Text>
          ) : (
            <SimpleTable data-testid={`${testId}-bands`} density="compact">
              <TableHead>
                <TableRow>
                  <TableHeaderCell numeric>{displayString('page.billing.planPriceExpandToEntries')}</TableHeaderCell>
                  <TableHeaderCell numeric>{displayString('page.billing.planPricePrice2')}</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {row.bands.map((band) => (
                  <TableRow data-testid={`${testId}-band-${String(band.entriesPerContest)}`} key={band.entriesPerContest}>
                    <TableCell numeric>{formatNumber(band.entriesPerContest, locale)}</TableCell>
                    <TableCell numeric>{formatMoneyCents(band.priceCents, locale)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </SimpleTable>
          )}
        </div>
      )}
    >
      <div className="grid gap-5">
        <div className="grid gap-3">
          <Eyebrow tone="muted">{displayString('page.billing.planPriceSubscription')}</Eyebrow>
          <div className="flex flex-wrap gap-3">
            <div className="w-40">
              <FormField error={errors.yearly?.message} label={displayString('page.billing.planPriceYearly')}>
                <Input data-testid={`${testId}-yearly-input`} step="0.01" type="number" {...form.register('yearly', { valueAsNumber: true })} />
              </FormField>
            </div>
            <div className="w-40">
              <FormField error={errors.monthly?.message} label={displayString('page.billing.planPriceMonthly')}>
                <Input data-testid={`${testId}-monthly-input`} step="0.01" type="number" {...form.register('monthly', { valueAsNumber: true })} />
              </FormField>
            </div>
          </div>
          <Text data-testid={`${testId}-entries-included-edit`} tone="muted">
            {displayString('page.billing.priceDialogEntriesIncluded', { entries: describeEntriesIncluded(row.entriesIncluded, locale) })}
          </Text>
        </div>
        <div className="grid gap-3">
          <Eyebrow tone="muted">{displayString('page.billing.planPriceExpansionBands')}</Eyebrow>
          {bands.fields.length === 0 ? <Text tone="muted">{displayString('page.billing.planPriceNoExpansionsOn')}</Text> : null}
          {bands.fields.map((band, index) => (
            <div className="flex flex-wrap items-end gap-3" data-testid={`${testId}-band-row-${String(index)}`} key={band.id}>
              <div className="w-40">
                <FormField error={errors.bands?.[index]?.entriesPerContest?.message} label={displayString('page.billing.planPriceExpandToEntries')}>
                  <Input
                    data-testid={`${testId}-band-entries-${String(index)}`}
                    step="1"
                    type="number"
                    {...form.register(`bands.${index}.entriesPerContest`, { valueAsNumber: true })}
                  />
                </FormField>
              </div>
              <div className="w-40">
                <FormField error={errors.bands?.[index]?.dollars?.message} label={displayString('page.billing.planPricePrice')}>
                  <Input
                    data-testid={`${testId}-band-price-${String(index)}`}
                    step="0.01"
                    type="number"
                    {...form.register(`bands.${index}.dollars`, { valueAsNumber: true })}
                  />
                </FormField>
              </div>
              <Button
                aria-label={displayString('page.billing.priceDialogRemoveBand', { number: String(index + 1) })}
                data-testid={`${testId}-band-remove-${String(index)}`}
                onClick={() => bands.remove(index)}
                size="xs"
                type="button"
                variant="icon"
              >
                <X aria-hidden size={14} />
              </Button>
            </div>
          ))}
          {bands.fields.length < MAX_EXPANSION_BANDS ? (
            <div>
              <Button
                data-testid={`${testId}-band-add`}
                onClick={() => bands.append({ entriesPerContest: Number.NaN, dollars: Number.NaN })}
                size="sm"
                type="button"
                variant="secondary"
              >
                {displayString('page.billing.planPriceAddBand')}
              </Button>
            </div>
          ) : null}
        </div>
        <SettingsSaveError
          conflicted={conflicted}
          error={saveMutation.error}
          fallback={displayString('page.billing.priceDialogSaveFailed', { label: row.label })}
          loadLabel={displayString('page.billing.planPriceLoadTheLatest')}
          onLoadLatest={loadLatest}
          testId={`${testId}-error`}
        />
      </div>
    </DetailEditModal>
  );
}
