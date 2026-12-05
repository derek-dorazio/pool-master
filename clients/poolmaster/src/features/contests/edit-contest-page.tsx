import { eventNameLabel, displayString } from '@poolmaster/shared/display-strings';
import { ContestFormat, ContestStatus, type ContestScoringRequest, formatContestTypeName, sportVocabulary } from '@poolmaster/shared/domain';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Navigate, useNavigate, useParams } from 'react-router';
import { z } from 'zod';
import {
  updateContest,
  updateContestConfiguration,
  type ContestDto,
  type ContestManagementDetailDto,
  type SportEventDto,
} from '@/lib/api';
import type { ContestConfigurationRequest } from '@poolmaster/shared/dto';
import { ApiError, extractErrorMessage, throwApiError } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { buildLeagueAdminContestPath } from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import {
  formatDateDisplay,
  FormField,
  FormPage,
  FormSection,
  Input,
  LoadingState,
  Text,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { eventOfFirstSlot } from './contest-events';
import { ContestRulesFields } from './contest-rules-fields';
import {
  CONTEST_RULES_FORM_SHAPE,
  parseContestRules,
  toContestRulesValues,
  type ContestRulesBounds,
  type ContestRulesValues,
} from './contest-rules-form';
import { sportEventQueryOptions } from './use-contest-schedule';
import { useContestQuery } from './use-contest-query';
import { useManagedContestQuery } from './use-managed-contest-query';
import { MemberPreview } from './member-preview';
import { PickPreviewAction } from './pick-preview-dialog';
import { membersWillSeeRules } from './members-will-see';
import {
  EMPTY_SCORING_SETTINGS_VALUES,
  SCORING_SETTINGS_FORM_SHAPE,
  scoringSettingsUiFor,
  type ScoringSettingsValues,
} from './contest-scoring-settings';

const editContestFormSchema = z.object({
  ...CONTEST_RULES_FORM_SHAPE,
  ...SCORING_SETTINGS_FORM_SHAPE,
  contestName: z.string().trim().min(1, { error: () => displayString('page.contests.editNameRequired') }),
});

type EditContestFormValues = z.infer<typeof editContestFormSchema>;

/** The rules and scoring settings Edit contest sends, or the first thing wrong with them. */
type EditContestParse =
  | { configuration: ContestConfigurationRequest; error: null; scoring: ContestScoringRequest | null }
  | { configuration: null; error: string; scoring: null };

function FixedValue({ children, label }: { children: string; label: string }) {
  return (
    <div className="space-y-2">
      <Text as="div" variant="strong">{label}</Text>
      <div className="flex items-center justify-between gap-2 rounded-xl bg-muted/40 px-3 py-2.5">
        <Text size="sm">{children}</Text>
        <Text className="inline-flex items-center gap-1.5" variant="caption">
          <Lock aria-hidden size={13} />
          {displayString('page.contests.editFixed')}
        </Text>
      </div>
    </div>
  );
}

/**
 * The edit form for one contest that is not open yet. Mount it with `key={contest.id}` so the
 * draft is built once and a background refetch never overwrites what is being typed
 * (rules/react-ui-rules.md §5).
 */
function EditContestForm({
  configuration,
  contest,
  event,
  leagueCode,
  leagueId,
  managedContest,
}: {
  configuration: ContestManagementDetailDto['configuration'];
  contest: ContestDto;
  event: SportEventDto;
  leagueCode: string;
  leagueId: string;
  managedContest: ContestManagementDetailDto;
}) {
  const displayPreferences = useDisplayPreferences();
  const logger = getLogger().child({ feature: 'edit-contest-page' });
  const navigate = useNavigate();
  const contestPath = buildLeagueAdminContestPath(leagueCode, contest.id);
  // Every event of a tiered contest has the same number of tiers; the server checks it.
  const firstEvent = managedContest.sportEvents.at(0);
  const tierCount = firstEvent?.effectiveTiers.length ?? 0;
  // The API's bounds on the rules (#2107): the contest's limits and its first event's tiers' choices.
  const bounds: ContestRulesBounds = { limits: managedContest.rulesLimits, tieredRosterChoices: firstEvent?.tieredRosterChoices ?? [] };
  const { participant } = sportVocabulary(event);
  const { contestType } = configuration;
  // The cap the API reads from the contest's first covered slot (#2050); null for any other contest.
  const { salaryCap } = managedContest;
  // The contest's scoring settings (#2018, #2452): its definition is fixed, its settings change
  // within the API's bounds, and a pick'em's pick basis stays its setup's (#2378).
  const scoringSettingsUi = scoringSettingsUiFor(managedContest.scoring);
  const { Fields: ScoringFields } = scoringSettingsUi;
  const [rulesError, setRulesError] = useState<string | null>(null);
  const form = useForm<EditContestFormValues>({
    resolver: zodResolver(editContestFormSchema),
    defaultValues: {
      contestName: contest.name,
      ...toContestRulesValues(configuration),
      ...scoringSettingsUi.toValues(managedContest.scoring, EMPTY_SCORING_SETTINGS_VALUES),
    },
  });
  const values = form.watch();
  // The rules and the scoring settings as one result: the first thing wrong with either, or the
  // configuration to send, with the scoring settings when the definition takes any.
  const parseRules = (submitted: EditContestFormValues): EditContestParse => {
    const rules = parseContestRules(submitted, contestType, bounds, participant);
    const scoring = scoringSettingsUi.parse(submitted);
    if (rules.error !== null) {
      return { configuration: null, error: rules.error, scoring: null };
    }
    if (scoring.error !== null) {
      return { configuration: null, error: scoring.error, scoring: null };
    }
    return {
      configuration: scoring.scoring ? { ...rules.configuration, scoring: scoring.scoring } : rules.configuration,
      error: null,
      scoring: scoring.scoring,
    };
  };

  const saveMutation = useInvalidatingMutation({
    mutationFn: async (submitted: EditContestFormValues) => {
      const parsed = parseRules(submitted);
      if (parsed.error !== null) {
        throw new Error(parsed.error);
      }
      // The rules go first: they are what the server validates, so a refusal lands before
      // anything is written. The rename after it can only be refused for a contest that is no
      // longer a draft, which the rules write has just checked.
      const configurationResponse = await updateContestConfiguration({
        path: { id: leagueId, contestId: contest.id },
        body: parsed.configuration,
      });
      if (!configurationResponse.data?.contest) {
        throwApiError(configurationResponse.error, 'Contest update response is missing data.');
      }
      const nameResponse = await updateContest({
        path: { contestId: contest.id },
        body: { name: submitted.contestName.trim() },
      });
      if (nameResponse.error) {
        throwApiError(nameResponse.error);
      }
    },
    onSuccess: () => {
      logger.info({ action: 'contest.save.succeeded', data: { leagueCode, contestId: contest.id } }, 'Saved contest');
      void navigate(contestPath);
    },
    invalidates: [
      QueryKeys.contests.list({ leagueId }),
      QueryKeys.contests.detail(contest.id),
      QueryKeys.managedContests.all,
    ],
    onError: (error) => {
      const payload = { action: 'contest.save.failed', data: { leagueCode, contestId: contest.id }, err: error };
      if (error instanceof ApiError) {
        logger.warn(payload, 'Contest update was rejected');
      } else {
        logger.error(payload, 'Contest update failed unexpectedly');
      }
    },
  });

  const parsedPreview = parseRules(values);
  const previewRules = parsedPreview.configuration
    ? membersWillSeeRules(parsedPreview.configuration, parsedPreview.scoring, { participant, salaryCap, setupScoring: managedContest.scoring, tierCount })
    : null;

  const errorMessage = rulesError
    ?? form.formState.errors.contestName?.message
    ?? (saveMutation.isError
      ? extractErrorMessage(saveMutation.error, {
        context: 'contestSetup',
        fallback: displayString('page.contests.editSaveFailed'),
      })
      : null);

  return (
    <FormPage
      cancelTo={contestPath}
      errorMessage={errorMessage}
      extraAction={(
        <PickPreviewAction
          configuration={parsedPreview.configuration}
          contestName={values.contestName}
          event={event}
          leagueId={leagueId}
          participant={participant}
          rulesError={parsedPreview.error}
          contestType={contestType}
          scoring={managedContest.scoring}
          tiebreaker={managedContest.tiebreaker}
          tierCount={tierCount}
        />
      )}
      isPending={saveMutation.isPending}
      onSubmit={(submitEvent) => {
        setRulesError(null);
        void form.handleSubmit((submitted) => {
          const parsed = parseRules(submitted);
          if (parsed.error !== null) {
            setRulesError(parsed.error);
            return;
          }
          saveMutation.mutate(submitted);
        })(submitEvent);
      }}
      pendingLabel={displayString('page.contests.editSaving')}
      preview={previewRules === null ? null : (
        <MemberPreview eventName={eventNameLabel(event)} name={values.contestName} rules={previewRules} contestType={contestType} />
      )}
      submitLabel={displayString('page.contests.editSave')}
      submitTestId="edit-contest-save"
      testId="edit-contest-page"
      title={displayString('page.contests.editTitle')}
    >
      <FormSection testId="edit-contest-name" title={displayString('page.contests.editName')}>
        <FormField label={displayString('page.contests.editContestName')}>
          <Input
            data-testid="contest-name"
            type="text"
            {...form.register('contestName')}
          />
        </FormField>
      </FormSection>
      <FormSection
        help={displayString('page.contests.editEventHelp')}
        testId="edit-contest-event"
        title={displayString('page.contests.editEventAndFormat')}
      >
        <div className="grid gap-4 md:grid-cols-2">
          <FixedValue label={contest.sportEvents.length > 1 ? displayString('page.contests.editFirstEvent') : displayString('page.contests.editEvent')}>
            {displayString('page.contests.editEventWhen', { event: eventNameLabel(event), date: formatDateDisplay(event.startDate, displayPreferences) })}
          </FixedValue>
          <FixedValue label={displayString('page.contests.editFormat')}>{formatContestTypeName(contest.contestType)}</FixedValue>
        </div>
      </FormSection>
      <FormSection testId="edit-contest-rules" title={displayString('page.contests.editRules')}>
        <ContestRulesFields
          bounds={bounds}
          onChange={(next: Partial<ContestRulesValues>) => {
            for (const [field, value] of Object.entries(next) as Array<[keyof ContestRulesValues, string | boolean]>) {
              form.setValue(field, value, { shouldDirty: true });
            }
          }}
          participant={participant}
          salaryCap={salaryCap}
          contestType={contestType}
          tierCount={tierCount}
          values={values}
        />
        {ScoringFields ? (
          <ScoringFields
            bounds={managedContest.scoringBounds}
            onChange={(next: Partial<ScoringSettingsValues>) => {
              for (const [field, value] of Object.entries(next) as Array<[keyof ScoringSettingsValues, string]>) {
                form.setValue(field, value, { shouldDirty: true });
              }
            }}
            scoresPicks={contest.contestFormat === ContestFormat.PREDICTION}
            values={values}
            vocabulary={sportVocabulary(event)}
          />
        ) : null}
      </FormSection>
    </FormPage>
  );
}

/**
 * Commissioner tools › Contests › one contest › Edit: name and rules, saved together. Only a
 * contest that is not open yet can change; once open, this page goes back to the contest page,
 * which says the settings are locked.
 */
export function EditContestPage() {
  const { leagueCode = '', contestId = '' } = useParams<{ leagueCode: string; contestId: string }>();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { league } = useLeagueContext(leagueCode);
  const contestQuery = useContestQuery(contestId);
  const managedContestQuery = useManagedContestQuery(league?.id, contestId);
  const contest = contestQuery.data ?? null;
  const eventQuery = useQuery(sportEventQueryOptions((contest ? eventOfFirstSlot(contest)?.sportEventId : undefined) ?? ''));
  const contestPath = buildLeagueAdminContestPath(leagueCode, contestId);

  if (!league) {
    return null;
  }
  if (contestQuery.isLoading || managedContestQuery.isLoading || eventQuery.isLoading) {
    return <LoadingState body={displayString('page.contests.editLoading')} testId="edit-contest-loading" />;
  }

  const managedContest = managedContestQuery.data;
  const event = eventQuery.data;
  // A missing contest, one already open, or a read that failed goes back to the contest page,
  // which says why.
  if (!contest || contest.leagueId !== league.id || !managedContest || !event || contest.status !== ContestStatus.DRAFT || !league.isActive) {
    return <Navigate replace to={contestPath} />;
  }
  return (
    <EditContestForm
      configuration={managedContest.configuration}
      contest={contest}
      event={event}
      key={contest.id}
      leagueCode={leagueCode}
      leagueId={league.id}
      managedContest={managedContest}
    />
  );
}
