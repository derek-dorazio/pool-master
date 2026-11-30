import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { Navigate, useNavigate, useParams } from 'react-router';
import { z } from 'zod';
import { CupPointsScale, PlanFeature } from '@poolmaster/shared/domain';
import { enumLabel } from '@poolmaster/shared/display-strings';
import { updateLeagueCupSettings, type LeagueDto } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { formPageSave } from '@/lib/form-page-save';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { syncLeagueCaches } from '@/features/leagues/league-cache';
import { buildLeagueAdminPath } from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { hasPlanFeature } from '@/features/plans/plan-features';
import { PlanLockedNotice } from '@/features/plans/plan-locked-notice';
import { useChampionshipCalendarQuery } from './use-championship-query';
import { Checkbox, ChoiceCard, ChoiceCardText, FormField, FormPage, FormSection, Input, Notice, Text, formatNumberList } from '@/features/shared/ui';
import {
  CUP_POINTS_SCALES,
  CUP_POINTS_SCALE_COPY,
  POINTS_PREVIEW_FIELD,
  parseCustomPoints,
  type CustomPointsLimits,
  previewPoints,
} from './cup-settings-view';

/** The form's checks, with the custom table's bounds the league's read sent. */
function championshipSettingsFormSchema(limits: CustomPointsLimits) {
  return z.object({
    cupName: z.string().trim().min(1, 'Championship name is required').max(100, 'Championship name must be 100 characters or fewer'),
    cupPointsScale: z.enum(CupPointsScale),
    customPoints: z.string(),
    hallOfLameVisible: z.boolean(),
  }).superRefine((values, context) => {
    if (values.cupPointsScale !== CupPointsScale.CUSTOM) {
      return;
    }
    const parsed = parseCustomPoints(values.customPoints, limits);
    if (parsed.error !== null) {
      context.addIssue({ code: 'custom', message: parsed.error, path: ['customPoints'] });
    }
  });
}

type ChampionshipSettingsFormValues = z.infer<ReturnType<typeof championshipSettingsFormSchema>>;

/**
 * Edit championships: the league championship's name, the points table every cup scores on, and
 * whether the record book shows its Hall of Lame. On a plan without championship settings, the
 * locked note instead; without the record book, no Hall of Lame switch (#948).
 */
export function EditChampionshipSettingsPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { league, viewer } = useLeagueContext(leagueCode);

  // The guard above this page has already loaded the league context.
  if (!league) {
    return null;
  }
  // An inactive league is read-only; its settings page says why Edit is unavailable.
  if (!league.isActive) {
    return <Navigate replace to={buildLeagueAdminPath(league.leagueCode)} />;
  }
  if (!hasPlanFeature(league, PlanFeature.CUP_SETTINGS)) {
    return <PlanLockedNotice feature={PlanFeature.CUP_SETTINGS} isCommissioner={viewer.isCommissioner} leagueCode={league.leagueCode} />;
  }

  // Keyed by the league so a background refetch never overwrites the draft
  // (rules/react-ui-rules.md §5 Server Data Form-State Hazard).
  return <ChampionshipSettingsForm key={league.id} league={league} />;
}

/** The first places' points on the table being chosen, so the commissioner sees what it pays. */
function PointsPreview({ scale, customPoints, limits }: { scale: CupPointsScale; customPoints: string; limits: CustomPointsLimits }) {
  const custom = scale === CupPointsScale.CUSTOM ? parseCustomPoints(customPoints, limits) : null;
  if (custom?.error) {
    return <Text as="p" data-testid="championship-points-preview-empty" variant="meta">Enter the custom points to see what each place earns.</Text>;
  }
  const rows = previewPoints({ scale, customPoints: custom?.points ?? [] });
  return (
    <div className="space-y-2" data-testid="championship-points-preview">
      <ol className="grid grid-cols-5 gap-2 text-center text-sm">
        {rows.map((row) => (
          <li className="rounded-xl bg-muted/40 px-2 py-2" data-testid={`championship-points-preview-${row.place}`} key={row.place}>
            <Text className="block" variant="caption">{row.place}</Text>
            <Text size="inherit" variant="value" weight="semibold">{row.points}</Text>
          </li>
        ))}
      </ol>
    </div>
  );
}

function ChampionshipSettingsForm({ league }: { league: LeagueDto }) {
  // The year shown in front of the name is the league's current championship year (#2021).
  const currentYear = useChampionshipCalendarQuery(league.id).data?.currentYear ?? null;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const settingsPath = buildLeagueAdminPath(league.leagueCode);
  const form = useForm<ChampionshipSettingsFormValues>({
    resolver: zodResolver(championshipSettingsFormSchema(league)),
    defaultValues: {
      cupName: league.cupName,
      cupPointsScale: league.cupPointsScale,
      customPoints: formatNumberList(league.cupCustomPoints),
      hallOfLameVisible: league.hallOfLameVisible,
    },
  });
  const scale = form.watch('cupPointsScale');
  const customPoints = form.watch('customPoints');
  const cupName = form.watch('cupName').trim();
  const hallOfLameVisible = form.watch('hallOfLameVisible');

  const saveMutation = useInvalidatingMutation({
    mutationFn: async (values: ChampionshipSettingsFormValues) => {
      const isCustom = values.cupPointsScale === CupPointsScale.CUSTOM;
      const response = await updateLeagueCupSettings({
        path: { id: league.id },
        body: {
          cupName: values.cupName,
          cupPointsScale: values.cupPointsScale,
          // The resolver has checked the custom points; every other table sends none.
          cupCustomPoints: isCustom ? parseCustomPoints(values.customPoints, league).points ?? [] : [],
          hallOfLameVisible: values.hallOfLameVisible,
        },
      });
      if (!response.data?.league) {
        throwApiError(response.error, 'Championship settings response is missing data.');
      }
      return response.data.league;
    },
    onSuccess: (updated) => {
      syncLeagueCaches(queryClient, updated);
      void navigate(settingsPath);
    },
    // Open cups score on the table as it stands, and the championship is named by the cup name.
    invalidates: [QueryKeys.cups.all, QueryKeys.championship.all],
  });

  return (
    <FormPage
      cancelTo={settingsPath}
      {...formPageSave(form, saveMutation, 'We could not save the championship settings.')}
      pendingLabel="Saving..."
      submitLabel="Save settings"
      submitTestId="edit-championships-save"
      testId="edit-championships-page"
      title="Edit championships"
    >
      <FormSection
        help={`The championship every contest counts toward. Members see it with the year in front${cupName && currentYear !== null ? `: ${currentYear} ${cupName}` : ''}.`}
        testId="edit-championships-name-section"
        title="Name"
      >
        <FormField error={form.formState.errors.cupName?.message} id="edit-championships-name" label="Championship name">
          <Input
            data-testid="edit-championships-name"
            disabled={saveMutation.isPending}
            id="edit-championships-name"
            type="text"
            {...form.register('cupName')}
          />
        </FormField>
      </FormSection>

      <FormSection
        help={`What each finishing place earns in the championship and in every sports league cup. ${scale === CupPointsScale.FIELD_BEATEN ? `The preview is a contest of ${POINTS_PREVIEW_FIELD} entries. ` : ''}Bonus contests earn x1.5 and double contests x2. Squads tied on a place share its points.`}
        testId="edit-championships-points-section"
        title="Points table"
      >
        <div aria-label="Points table" className="grid gap-2" role="radiogroup">
          {CUP_POINTS_SCALES.map((option) => (
            <ChoiceCard
              isDisabled={saveMutation.isPending}
              isSelected={option === scale}
              key={option}
              onSelect={() => form.setValue('cupPointsScale', option, { shouldDirty: true })}
              testId={`edit-championships-scale-${option}`}
            >
              <ChoiceCardText description={CUP_POINTS_SCALE_COPY[option].description} label={enumLabel('CupPointsScale', option)} />
            </ChoiceCard>
          ))}
        </div>

        {scale === CupPointsScale.CUSTOM ? (
          <FormField
            error={form.formState.errors.customPoints?.message}
            id="edit-championships-custom-points"
            label="Custom points"
          >
            <Input
              data-testid="edit-championships-custom-points"
              disabled={saveMutation.isPending}
              id="edit-championships-custom-points"
              inputMode="numeric"
              placeholder="10, 6, 4, 3, 2, 1"
              type="text"
              {...form.register('customPoints')}
            />
          </FormField>
        ) : null}

        <div className="space-y-2">
          <Text as="div" variant="strong">What each place earns</Text>
          <PointsPreview customPoints={customPoints} limits={league} scale={scale} />
        </div>

        <Notice data-testid="championship-points-change-note">
          A new table rescores open cups at once, every contest in them included. The championship and
          crowned cups keep the points their contests earned when they went final, so after a change an
          open cup and this year&apos;s championship can show different totals for the same contests.
        </Notice>
      </FormSection>

      {hasPlanFeature(league, PlanFeature.RECORD_BOOK) ? (
        <FormSection
          help="The record book's lighter side: most 2nd places, most 4th places, most last places and the longest run without a win. Turn it off to hide it for everyone in the league."
          testId="edit-championships-record-book-section"
          title="Record book"
        >
          <label className="flex items-center gap-3">
            <Checkbox
              checked={hallOfLameVisible}
              data-testid="edit-championships-hall-of-lame"
              disabled={saveMutation.isPending}
              onChange={(event) => form.setValue('hallOfLameVisible', event.target.checked, { shouldDirty: true })}
            />
            <Text variant="strong">Show the Hall of Lame</Text>
          </label>
        </FormSection>
      ) : null}
    </FormPage>
  );
}
