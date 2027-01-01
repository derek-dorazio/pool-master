import { eventNameLabel, displayString } from '@poolmaster/contract/display-strings';
import { useEffect } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { CreateContestRequest } from '@/lib/api';
import { ContestType, sportVocabulary } from '@poolmaster/contract';
import { createContest } from '@/lib/api';
import { refusalOfferOf } from '@poolmaster/contract/error-details';
import { ApiError, extractErrorMessage, hasErrorCode, refusalOf } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { asOfRead } from '@/lib/timed-read';
import { buildLeagueAdminContestCreatePath, buildLeagueAdminContestPath, buildLeagueAdminContestsPath } from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { describeCountsToward } from '@/features/championships/championship-year';
import { ErrorState, HandWiredFormPage, LoadingState, TimeUntil, formatDateDisplay, useDisplayPreferences, formText } from '@/features/shared/ui';
import { SquaresGamePicker } from '../squares-game-picker';
import { parseContestRules } from '../contest-rules-form';
import { scoringRefusal, scoringSettingsUiFor } from '../contest-scoring-settings';
import { MemberPreview } from '../member-preview';
import { PickPreviewAction } from '../pick-preview-dialog';
import { createContestMenuReads } from './use-create-contest-menu-query';
import type { CreateContestFormValues } from './create-contest-helpers';
import { CreateContestFormatSection } from './create-contest-format-section';
import { CreateContestNameSection } from './create-contest-name-section';
import { CreateContestRulesSection } from './create-contest-rules-section';
import { PlanRefusalNotice } from './plan-refusal-notice';
import { useCreateContestForm } from './use-create-contest-form';
import { leagueContestReads } from '../use-league-contests-query';
import { contestReads } from '../use-contest-query';
import { managedContestReads } from '../use-managed-contest-query';
import { contestOfferingReads } from '../use-contest-offerings-query';

/**
 * A pressed submit: the event it was for, and its request, built when the mutation runs so a
 * refusal of it (no setup, rules out of bounds) shows as the create's error.
 */
interface CreateContestSubmission {
  sportEventId: string;
  request: () => { leagueId: string; body: CreateContestRequest };
}

/**
 * Commissioner tools › Contests › Create contest › an event's Set up (#3960): the page event
 * emails, event pages and the event list open, at `contests/new/:sportEventId`. Three numbered
 * sections: the format first, with a preset to start from and what it covers; then the rules;
 * then a name suggested from the offering until the commissioner types their own, and under them
 * what members will see. The sections after Format, and Create and Preview, wait for a format.
 * Create lands on the new contest's page, where it can still change until it is opened. A plan
 * with no room for another sports league this year turns the refusal into an upgrade prompt. The
 * draft lives in `useCreateContestForm`; this page loads it, lays out its sections and saves it.
 */
export function CreateContestPage() {
  const logger = getLogger().child({ feature: 'create-contest-page' });
  const { leagueCode = '', sportEventId = '' } = useParams<{ leagueCode: string; sportEventId: string }>();
  const navigate = useNavigate();
  const displayPreferences = useDisplayPreferences();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { league } = useLeagueContext(leagueCode);
  const draft = useCreateContestForm(league ?? null, sportEventId);
  const {
    eventQuery,
    form,
    isFormatChosen,
    offeringsQuery,
    selectedEvent,
    templatesQuery,
    values,
  } = draft;

  useEffect(() => {
    if (offeringsQuery.isError || eventQuery.isError) {
      logger.warn(
        { action: 'contestCreate.setup.failed', data: { leagueCode, sportEventId }, err: offeringsQuery.error ?? eventQuery.error },
        'Contest set up page failed to load its event or offerings',
      );
    }
  }, [eventQuery.error, eventQuery.isError, leagueCode, logger, offeringsQuery.error, offeringsQuery.isError, sportEventId]);

  // The request a submitted form makes, read from this render's league, event, setup and offering.
  // It is built by the submit of the render the commissioner pressed in and handed to the mutation:
  // the mutation's own options are refreshed only after that render's effects run, so a press that
  // lands first would read the render before it, with a setup not yet chosen (#3533).
  const contestRequestOf = (submitted: CreateContestFormValues): { leagueId: string; body: CreateContestRequest } => {
    if (!league?.id) {
      throw new Error(displayString('page.contests.createLeagueLoading'));
    }
    const event = selectedEvent;
    if (event === null || event.id !== submitted.sportEventId) {
      throw new Error(displayString('page.contests.createChooseReadyEvent'));
    }
    if (!submitted.selectedTemplateId) {
      throw new Error(displayString('page.contests.createChooseSetup'));
    }
    const template = draft.templatesQuery.data?.find((candidate) => candidate.id === submitted.selectedTemplateId);
    const offering = draft.selectedOffering;
    if (template === undefined || offering === null) {
      throw new Error(displayString('page.contests.createChooseSetup'));
    }
    const parsed = parseContestRules(
      submitted,
      submitted.contestType,
      // The bounds the form checked the rules against: the chosen setup's limits and the tiers
      // the contest picks from (a Clutch Card's are its starting slot's player set).
      draft.rulesBounds,
      sportVocabulary(draft.sport).participant,
    );
    if (parsed.error !== null) {
      throw new Error(parsed.error);
    }
    const scoring = scoringSettingsUiFor(template.configuration.scoring).parse(submitted, template.configuration.scoring);
    if (scoring.error !== null) {
      throw new Error(scoring.error);
    }
    // A preset is an optional starting point; the configuration the form holds is always sent
    // and, with a preset, replaces the preset's (#245).
    const body: CreateContestRequest = {
      name: formText().parse(submitted.contestName),
      // The offering's event; the slots the contest covers are the offering's own (startingSlotId below).
      sportEventIds: [event.id],
      contestType: submitted.contestType,
      ...(submitted.contestType === ContestType.SQUARES ? { sportEventRoundMatchGameId: submitted.sportEventRoundMatchGameId } : {}),
      templateId: submitted.selectedTemplateId,
      // The offering's own start (#2020): the slots the API offered are the ones it covers.
      startingSlotId: offering.startingSlotId,
      // A definition that takes settings sends them; one that takes none leaves the template's
      // to apply.
      configuration: scoring.scoring ? { ...parsed.configuration, scoring: scoring.scoring } : parsed.configuration,
    };
    return { leagueId: league.id, body };
  };

  const createMutation = useInvalidatingMutation({
    mutationFn: async (submission: CreateContestSubmission) => {
      const { leagueId, body } = submission.request();
      const response = await createContest({ path: { id: leagueId }, body });
      return response.data.contest.id;
    },
    onMutate: (submission) => {
      logger.debug(
        { action: 'contest.create.started', data: { leagueCode, sportEventId: submission.sportEventId } },
        'Starting contest create flow',
      );
    },
    onSuccess: (savedContestId: string) => {
      logger.info(
        { action: 'contest.create.succeeded', data: { leagueCode, contestId: savedContestId, sportEventId } },
        'Created contest successfully',
      );
      // A new contest is not open yet (#117): the commissioner lands on its page, where they can
      // still edit or delete it and open it to the league when it is ready.
      void navigate(buildLeagueAdminContestPath(leagueCode, savedContestId));
    },
    invalidates: (savedContestId) => [
      ...(league ? [...leagueContestReads(league.id), ...contestOfferingReads(league.id), ...createContestMenuReads(league.id)] : []),
      ...contestReads(savedContestId),
      ...managedContestReads(savedContestId),
      // Start asks the league's offerings whether it already has the contest (#2693): its offerings above.
    ],
    onError: (error) => {
      const payload = { action: 'contest.create.failed', data: { leagueCode, sportEventId }, err: error };
      // ApiError wraps every SDK rejection, so it is checked explicitly to tell an expected API
      // rejection from a genuine unexpected exception.
      if (error instanceof ApiError) {
        logger.warn(payload, 'Contest create was rejected');
      } else {
        logger.error(payload, 'Contest create failed unexpectedly');
      }
    },
  });

  if (!league) {
    return null;
  }

  // A later read of the offerings that fails leaves the form being filled in as it is.
  if (templatesQuery.isError || eventQuery.isError || offeringsQuery.isLoadingError) {
    return (
      <ErrorState
        body={displayString(eventQuery.isError || offeringsQuery.isLoadingError ? 'page.contests.createSetupLoadFailed' : 'page.contests.createLoadFailed')}
        onRetry={() => void Promise.all([eventQuery.refetch(), offeringsQuery.refetch(), templatesQuery.refetch()])}
        testId="create-contest-page-error"
      />
    );
  }
  // The header is the offerings answer's event; a format that can open needs the event's full read
  // too (its presets, tiers and prices), so the page waits for it when one can.
  const event = draft.offeredEvent;
  if (event === null || (draft.eventOfferings.length > 0 && selectedEvent === null)) {
    return <LoadingState body={displayString('page.contests.createLoadingEvents')} rows={4} testId="create-contest-page-loading" />;
  }

  const { errors } = form.formState;
  // A refusal of the scoring settings is shown on them; any other, on the page.
  const scoringRefused = createMutation.isError ? scoringRefusal(createMutation.error) : null;
  // A plan with no room for the event's sports league this year sells the upgrade instead (#3960).
  const planRefused = createMutation.isError && hasErrorCode(createMutation.error, 'PLAN_SPORTS_LEAGUE_LIMIT_REACHED');
  const errorMessage = errors.contestName?.message
    ?? errors.sportEventId?.message
    ?? (createMutation.isError && scoringRefused === null && !planRefused
      ? extractErrorMessage(createMutation.error, {
        context: 'contestSetup',
        fallback: displayString('page.contests.createFailed'),
      })
      : null);
  // A rule or scoring changed by hand edits the chosen setup's rules: every contest is made from a
  // template (#2014), which decides the slots it covers, so the setup stays chosen.
  const changeRules = (next: Partial<CreateContestFormValues>) => draft.setFormValues(next);

  return (
    <HandWiredFormPage
      breadcrumbs={[
        { href: buildLeagueAdminContestsPath(league.leagueCode), label: displayString('page.contests.contestsTitle') },
        { href: buildLeagueAdminContestCreatePath(league.leagueCode), label: displayString('page.contests.createSubmit') },
        { label: eventNameLabel(event) },
      ]}
      cancelTo={buildLeagueAdminContestCreatePath(league.leagueCode)}
      help={displayString('page.contests.createHiddenHelp')}
      errorMessage={errorMessage}
      extraAction={isFormatChosen && selectedEvent !== null ? (
        <PickPreviewAction
          configuration={draft.rulesConfiguration}
          contestName={values.contestName}
          event={selectedEvent}
          leagueId={league.id}
          participant={sportVocabulary(draft.sport).participant}
          rulesError={draft.rulesError}
          contestType={values.contestType}
          scoring={draft.selectedTemplate?.configuration.scoring ?? null}
          tiebreaker={draft.selectedTemplate?.tiebreaker ?? null}
          tierCount={draft.tierCount}
        />
      ) : null}
      isPending={createMutation.isPending}
      // The event's presets are still loading: a contest sent now would skip its default preset.
      isSubmitDisabled={!isFormatChosen
        || draft.selectedOffering === null
        || templatesQuery.isPending
        || draft.isSquaresGameMissing
        || draft.rulesError !== null
        || draft.scoringError !== null
        || (values.contestType === ContestType.BUDGET_PICK && draft.isBudgetUnavailable)}
      onSubmit={(submitEvent) => {
        createMutation.reset();
        void form.handleSubmit((submitted) => {
          createMutation.mutate({ sportEventId: submitted.sportEventId, request: () => contestRequestOf(submitted) });
        })(submitEvent);
      }}
      pendingLabel={displayString('page.contests.createCreating')}
      meta={(
        <>
          {formatDateDisplay(event.startDate, displayPreferences)}
          {event.hasStarted
            ? <> · {underWayLabel(draft.nextSlotName)}</>
            : <TimeUntil around={(time) => <> · {time}</>} asOf={asOfRead(offeringsQuery)} form="days" until={event.startDate} />}
          {' · '}
          {describeCountsToward(event.championshipYear)}
        </>
      )}
      preview={(
        <>
          {planRefused ? <PlanRefusalNotice league={league} offer={refusalOfferOf(refusalOf(createMutation.error))} /> : null}
          {isFormatChosen && draft.memberRules !== null ? (
            <MemberPreview eventName={eventNameLabel(event)} name={values.contestName} rules={draft.memberRules} contestType={values.contestType} />
          ) : null}
        </>
      )}
      submitLabel={displayString('page.contests.createSubmit')}
      submitTestId="create-contest-submit"
      testId="create-contest-page"
      title={eventNameLabel(event)}
    >
      <CreateContestFormatSection
        extra={values.contestType === ContestType.SQUARES && selectedEvent !== null ? (
          <SquaresGamePicker
            choices={draft.squaresGames}
            event={selectedEvent}
            onChange={(next) => draft.setFormValues({ sportEventRoundMatchGameId: next })}
            value={values.sportEventRoundMatchGameId}
          />
        ) : null}
        isBudgetUnavailable={draft.isBudgetUnavailable}
        isFormatChosen={isFormatChosen}
        leagueCode={league.leagueCode}
        leagueId={league.id}
        runningContestIds={draft.runningContestIds}
        waitingFormats={draft.waitingFormats}
        onSelectFormat={draft.selectFormat}
        onSelectPreset={draft.selectPreset}
        onSelectStartingSlot={draft.selectStartingSlot}
        selectedOffering={draft.selectedOffering}
        templateOfferings={draft.templateOfferings}
        presets={draft.presets}
        selectedTemplateId={values.selectedTemplateId}
        contestType={values.contestType}
        offeredContestTypes={draft.offeredContestTypes}
        sport={draft.sport}
      />
      {isFormatChosen ? (
      <>
      <CreateContestRulesSection
        bounds={draft.rulesBounds}
        isLoadingPresets={templatesQuery.isPending}
        onChange={changeRules}
        rulesError={draft.rulesError}
        salaryCap={draft.salaryCap}
        ScoringFields={draft.scoringSettingsUi.Fields}
        scoringBounds={draft.scoringBounds}
        scoringError={draft.scoringError ?? scoringRefused}
        scoresPicks={draft.scoresPicks}
        sport={draft.sport}
        tierCount={draft.tierCount}
        values={values}
      />
      <CreateContestNameSection
        onChange={(name) => {
          draft.setIsNameEdited(true);
          form.setValue('contestName', name, { shouldDirty: true });
        }}
        value={values.contestName}
      />
      </>
      ) : null}
    </HandWiredFormPage>
  );
}

/** An event under way, and its next slot still to start when the API names one: "Under way · Super Bowl next". */
function underWayLabel(nextSlotName: string | null) {
  return nextSlotName ? displayString('word.underWayNext', { slot: nextSlotName }) : displayString('word.underWay');
}
