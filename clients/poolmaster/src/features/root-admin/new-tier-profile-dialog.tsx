import { explicitOrderValues, FieldOrderBasisOrder, PlatformTierProfileLastTier, PlatformTierProfileLastTierOrder, TierProfileType } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zPlatformTierProfileWriteRequest } from '@poolmaster/contract/sdk/schemas';
import { FormDialog } from '@/features/shared/ui';
import { createPlatformTierProfileMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { tierProfileReads } from './use-profiles';

const createTierProfileWrite = apiWrite(createPlatformTierProfileMutation, {
  invalidates: () => tierProfileReads(),
  saved: () => ({ title: displayString('page.rootAdmin.profilesTierSaved'), tone: 'success' }),
  refused: { fallback: displayString('page.rootAdmin.profilesTierNotSaved') },
  log: { feature: 'root-admin-profiles', action: 'tier-profile.create' },
});

// The request's equal-groups layout. A seed-line (ranges) profile has no screen (#4256).
const equalGroups = zPlatformTierProfileWriteRequest.options[0];
const source = equalGroups.shape.sources.element;

// The request's one list of sources is asked as one field for each place in it (#4256); the most
// the last tier takes is asked only of a capped one, and the API says when it is missing.
const newTierProfileSchema = equalGroups.omit({ type: true, sources: true }).extend({
  orderBy: source,
  thenBySecond: source.optional(),
  thenByThird: source.optional(),
  thenByFourth: source.optional(),
  lastTierMax: equalGroups.shape.lastTierMax.optional(),
});

const SOURCES = explicitOrderValues(FieldOrderBasisOrder).map((value) => ({ value, label: enumLabel('FieldOrderBasis', value) }));
const LAST_TIERS = explicitOrderValues(PlatformTierProfileLastTierOrder).map((value) => ({ value, label: enumLabel('PlatformTierProfileLastTier', value) }));

/** A new tier profile of equal groups. It opens blank: no starting value is the web's to give. */
export function NewTierProfileDialog({ onClose }: { onClose: () => void }) {
  return (
    <FormDialog
      creates={displayString('page.rootAdmin.profilesCreateTier')}
      fields={(field) => [
        field.text('code', { label: displayString('page.rootAdmin.profilesCode'), as: 'code', helperText: displayString('page.rootAdmin.profilesCodeHelper') }),
        field.text('name', { label: displayString('page.rootAdmin.profilesName') }),
        field.longText('description', { label: displayString('page.rootAdmin.profilesDescription'), helperText: displayString('page.rootAdmin.profilesDescriptionHelper') }),
        field.select('orderBy', { label: displayString('page.rootAdmin.profilesOrderBy'), options: SOURCES, helperText: displayString('page.rootAdmin.profilesOrderByHelper') }),
        field.select('thenBySecond', { label: displayString('page.rootAdmin.profilesThenBy'), options: SOURCES }),
        field.select('thenByThird', { label: displayString('page.rootAdmin.profilesThenBy'), options: SOURCES }),
        field.select('thenByFourth', { label: displayString('page.rootAdmin.profilesThenBy'), options: SOURCES }),
        field.number('tierCount', { label: displayString('page.rootAdmin.profilesTiers') }),
        field.number('tierSize', { label: displayString('page.rootAdmin.profilesPerTier') }),
        field.select('lastTier', { label: displayString('page.rootAdmin.profilesLastTier'), options: LAST_TIERS }),
        field.number('lastTierMax', {
          label: displayString('page.rootAdmin.profilesLastTierMax'),
          shownWhen: { field: 'lastTier', is: [PlatformTierProfileLastTier.CAPPED] },
        }),
      ]}
      onClose={onClose}
      open
      request={({ orderBy, thenBySecond, thenByThird, thenByFourth, lastTierMax, ...layout }) => ({
        body: {
          ...layout,
          type: TierProfileType.EQUAL_GROUPS,
          sources: [orderBy, thenBySecond, thenByThird, thenByFourth].filter((value) => value !== undefined),
          lastTierMax: layout.lastTier === PlatformTierProfileLastTier.CAPPED ? lastTierMax ?? null : null,
        },
      })}
      schema={newTierProfileSchema}
      testId="root-admin-tier-profile"
      title={displayString('page.rootAdmin.profilesNewTier')}
      values={{
        code: '', name: '', description: '', orderBy: '', thenBySecond: '', thenByThird: '', thenByFourth: '',
        tierCount: '', tierSize: '', lastTier: '', lastTierMax: '',
      }}
      write={createTierProfileWrite}
    />
  );
}
