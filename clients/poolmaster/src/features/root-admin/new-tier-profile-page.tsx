import { explicitOrderValues, FieldOrderBasisOrder, PlatformTierProfileLastTier, PlatformTierProfileLastTierOrder, TierProfileType } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zPlatformTierProfileWriteRequest } from '@poolmaster/contract/sdk/schemas';
import { useNavigate } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { FormPage } from '@/features/shared/ui';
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

/**
 * /manage/sports/profiles/new-tier-profile: a new tier profile of equal groups, a page of its own
 * reached from the list's Create. It opens blank: no starting value is the web's to give.
 */
export function RootAdminNewTierProfilePage() {
  const navigate = useNavigate();
  const profiles = pathTo('manageProfiles');
  return (
    <FormPage
      cancelTo={profiles}
      creates={displayString('page.rootAdmin.profilesCreateTier')}
      fields={(field) => [
        field.text('code', { label: displayString('page.rootAdmin.profilesCode'), as: 'code', helperText: displayString('page.rootAdmin.profilesCodeHelper') }),
        field.text('name', { label: displayString('page.rootAdmin.profilesName') }),
        field.longText('description', { label: displayString('page.rootAdmin.profilesDescription'), helperText: displayString('page.rootAdmin.profilesDescriptionHelper') }),
        field.select('orderBy', { label: displayString('page.rootAdmin.profilesOrderFirst'), options: SOURCES, helperText: displayString('page.rootAdmin.profilesOrderByHelper') }),
        field.select('thenBySecond', { label: displayString('page.rootAdmin.profilesOrderSecond'), options: SOURCES }),
        field.select('thenByThird', { label: displayString('page.rootAdmin.profilesOrderThird'), options: SOURCES }),
        field.select('thenByFourth', { label: displayString('page.rootAdmin.profilesOrderFourth'), options: SOURCES }),
        field.number('tierCount', { label: displayString('page.rootAdmin.profilesTiers') }),
        field.number('tierSize', { label: displayString('page.rootAdmin.profilesPerTier') }),
        field.select('lastTier', { label: displayString('page.rootAdmin.profilesLastTier'), options: LAST_TIERS }),
        field.number('lastTierMax', {
          label: displayString('page.rootAdmin.profilesLastTierMax'),
          helperText: displayString('page.rootAdmin.profilesLastTierMaxHelper'),
          shownWhen: { field: 'lastTier', is: [PlatformTierProfileLastTier.CAPPED] },
        }),
      ]}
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
      then={() => void navigate(profiles)}
      title={displayString('page.rootAdmin.profilesNewTier')}
      values={{
        code: '', name: '', description: '', orderBy: '', thenBySecond: '', thenByThird: '', thenByFourth: '',
        tierCount: '', tierSize: '', lastTier: '', lastTierMax: '',
      }}
      write={createTierProfileWrite}
    />
  );
}
