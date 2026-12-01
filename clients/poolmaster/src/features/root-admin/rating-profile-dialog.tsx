import { zodResolver } from '@hookform/resolvers/zod';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { DetailEditModal, FormField, Input, showToast, type Fact } from '@/features/shared/ui';
import type { PlatformRatingProfileDto, PlatformRatingProfileNumberRangesDto } from '@/lib/api';
import { ProfileLeagues } from './profile-leagues';
import { describeRatingWindow, ratingProfileWords } from './rating-profile-format';
import { useUpdatePlatformRatingProfile } from './use-update-rating-profile';
import { wholeNumberIn } from './whole-number-field';

/** The API sends each number's range (§17); that the drop is below the window is the API's to refuse. */
function numbersSchemaOf(ranges: PlatformRatingProfileNumberRangesDto) {
  return z.object({
    gamesCounted: wholeNumberIn(ranges.gamesCounted),
    lowestDropped: wholeNumberIn(ranges.lowestDropped),
    baselineFillPercent: wholeNumberIn(ranges.baselineFillPercent),
  });
}

type NumberValues = z.infer<ReturnType<typeof numbersSchemaOf>>;

function valuesOf(profile: PlatformRatingProfileDto): NumberValues {
  return {
    gamesCounted: String(profile.gamesCounted),
    lowestDropped: String(profile.lowestDropped),
    baselineFillPercent: String(profile.baselineFillPercent),
  };
}

/** One rating profile (#2028): its numbers and the leagues naming it, then Edit for the numbers. */
export function RatingProfileDialog({ profile, ranges, onClose }: {
  profile: PlatformRatingProfileDto;
  ranges: PlatformRatingProfileNumberRangesDto;
  onClose: () => void;
}) {
  const testId = 'root-admin-rating-profile-dialog';
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const current = valuesOf(profile);
  const schema = useMemo(() => numbersSchemaOf(ranges), [ranges]);
  const form = useForm<NumberValues>({ resolver: zodResolver(schema), defaultValues: current, mode: 'onChange' });
  const words = ratingProfileWords(profile);
  const updateMutation = useUpdatePlatformRatingProfile({
    profileId: profile.id,
    onSuccess: () => {
      showToast({ title: `Saved ${words.name}`, tone: 'success' });
      form.reset(form.getValues());
      setMode('view');
    },
  });

  const facts: Fact[] = [
    { id: 'code', label: 'Code', value: profile.code },
    { id: 'description', label: 'Description', value: profile.description },
    { id: 'shown-as', label: 'Shown as', value: words.name },
    { id: 'window', label: 'Window', value: describeRatingWindow(profile), testId: `${testId}-window` },
    { id: 'fill', label: 'Short history', value: `${String(profile.baselineFillPercent)}% of the position baseline`, testId: `${testId}-fill` },
    { id: 'used-by', label: 'Used by', value: profile.sportLeagueCount },
  ];

  const cancelEdit = () => {
    form.reset(current);
    updateMutation.reset();
    setMode('view');
  };

  return (
    <DetailEditModal
      canSave={form.formState.isValid && form.formState.isDirty}
      viewContent={<ProfileLeagues names={(league) => league.platformRatingProfileId === profile.id} testId={`${testId}-leagues`} />}
      error={updateMutation.error}
      errorFallback="We could not save this rating profile."
      facts={facts}
      isPending={updateMutation.isPending}
      mode={mode}
      onCancel={onClose}
      onCancelEdit={cancelEdit}
      onEdit={() => setMode('edit')}
      // Opened from outside, so the one change the dialog reports is a close.
      onOpenChange={onClose}
      onSave={() => void form.handleSubmit((values) => updateMutation.mutate({
        gamesCounted: Number(values.gamesCounted),
        lowestDropped: Number(values.lowestDropped),
        baselineFillPercent: Number(values.baselineFillPercent),
      }))()}
      open
      pendingLabel="Saving..."
      saveLabel="Save rating profile"
      testId={testId}
      title={mode === 'view' ? words.name : `${words.name} · Edit`}
    >
      <div className="grid gap-4">
        <FormField
          error={form.formState.errors.gamesCounted?.message}
          help="How many of the team's latest completed games a rating looks at, across seasons."
          label="Games counted"
        >
          <Input data-testid={`${testId}-games-input`} inputMode="numeric" {...form.register('gamesCounted')} />
        </FormField>
        <FormField
          error={form.formState.errors.lowestDropped?.message}
          help="How many of the lowest games are dropped before averaging. Fewer than the games counted."
          label="Lowest dropped"
        >
          <Input data-testid={`${testId}-dropped-input`} inputMode="numeric" {...form.register('lowestDropped')} />
        </FormField>
        <FormField
          error={form.formState.errors.baselineFillPercent?.message}
          help="When a team has played fewer games than counted, each missing game counts as this share of the position's baseline."
          label="Short history fill, percent"
        >
          <Input data-testid={`${testId}-fill-input`} inputMode="numeric" {...form.register('baselineFillPercent')} />
        </FormField>
      </div>
    </DetailEditModal>
  );
}
