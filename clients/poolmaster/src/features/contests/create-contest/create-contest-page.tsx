import { formText } from '@/features/shared/ui/form-text';
import { eventNameLabel, displayString } from '@poolmaster/contract/display-strings';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { CreateContestRequest } from '@/lib/api';
import { ContestType, sportVocabulary } from '@poolmaster/contract';
import { createContestMutation } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { extractErrorMessage, hasErrorCode } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { buildLeagueAdminContestCreatePath, buildLeagueAdminContestPath, buildLeagueAdminContestsPath } from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { describeCountsToward } from '@/features/championships/championship-year';
import { ErrorState, FormPage, LoadingState, formatDateDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { formatEventStartsIn } from '../contest-readiness';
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

const createContestWrite = apiWrite(createContestMutation, {
  invalidates: (answer, request) => [
    ...leagueContestReads(request.path.id),
    // Start asks the league's offerings whether it already has the contest (#2693).
    ...contestOfferingReads(request.path.id),
    ...createContestMenuReads(request.path.id),
    ...contestReads(answer.contest.id),
    ...managedContestReads(answer.contest.id),
  ],
  saved: (answer) => ({ title: displayString('page.contests.createToast', { contest: answer.contest.name }), tone: 'success' }),
  log: { feature: 'create-contest-page', action: 'contest.create' },
});

/** The contest a submitted form makes, or the first thing wrong with it. */
type CreateContestParse = { body: CreateContestRequest; error: null } | { body: null; error: string };
const refused = (error: string): CreateContestParse => ({ body: null, error });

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

  // The contest a submitted form makes, read from the event, setup and offering on screen when the
  // commissioner pressed Create, never from a later render's (#3533).
  const contestOf = (submitted: CreateContestFormValues): CreateContestParse => {
    const event = selectedEvent;
    if (event === null || event.id !== submitted.sportEventId) {
      return refused(displayString('page.contests.createChooseReadyEvent'));
    }
    const template = draft.templatesQuery.data?.find((candidate) => candidate.id === submitted.selectedTemplateId);
    const offering = draft.selectedOffering;
    if (template === undefined || offering === null) {
      return refused(displayString('page.contests.createChooseSetup'));
    }
    const parsed = parseContestRules(
      submitted,
      submitted.contestType,
      // The bounds the form checked the rules against: the chosen setup's limits and the tiers
      // the contest picks from (a Clutch Card's are its starting slot's player set).
      draft.rulesBounds,
      sportVocabulary(draft.sport).participant,
    );
    if (parsed.error !== null) return refused(parsed.error);
    const scoring = scoringSettingsUiFor(template.configuration.scoring).parse(submitted, template.configuration.scoring);
    if (scoring.error !== null) return refused(scoring.error);
    // A preset is an optional starting point; the configuration the form holds is always sent
    // and, with a preset, replaces the preset's (#245).
    const body: CreateContestRequest = {
      name: formText().parse(submitted.contestName),
      // The offering's event; the slots the contest covers are the offering's own (startingSlotId below).
      sportEventIds: [event.id],
      contestType: submitted.contestType,
      ...(submitted.contestType === ContestType.SQUARES ? { sportEventRoundMatchGameId: submitted.sportEventRoundMatchGameId } : {}),
      templateId: template.id,
      // The offering's own start (#2020): the slots the API offered are the ones it covers.
      startingSlotId: offering.startingSlotId,
      // A definition that takes settings sends them; one that takes none leaves the template's
      // to apply.
      configuration: scoring.scoring ? { ...parsed.configuration, scoring: scoring.scoring } : parsed.configuration,
    };
    return { body, error: null };
  };

  const create = useWrite(createContestWrite);
  const [formRefusal, setFormRefusal] = useState<string | null>(null);

  if (!league) {
    return null;
  }

  if (templatesQuery.isError || eventQuery.isError || offeringsQuery.isError) {
    return (
      <ErrorState
        body={displayString(eventQuery.isError || offeringsQuery.isError ? 'page.contests.createSetupLoadFailed' : 'page.contests.createLoadFailed')}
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

  const createNow = async (submitted: CreateContestFormValues) => {
    const contest = contestOf(submitted);
    setFormRefusal(contest.error);
    if (contest.error !== null) return;
    const outcome = await create.run({ path: { id: league.id }, body: contest.body });
    if (!outcome.saved) return;
    // A new contest is not open yet (#117): the commissioner lands on its page, where they can
    // still edit or delete it and open it to the league when it is ready.
    void navigate(buildLeagueAdminContestPath(leagueCode, outcome.answer.contest.id));
  };

  const { errors } = form.formState;
  // A refusal of the scoring settings is shown on them; any other, on the page.
  const scoringRefused = scoringRefusal(create.error);
  // A plan with no room for the event's sports league this year sells the upgrade instead (#3960).
  const planRefused = hasErrorCode(create.error, 'PLAN_SPORTS_LEAGUE_LIMIT_REACHED');
  const errorMessage = errors.contestName?.message
    ?? errors.sportEventId?.message
    ?? formRefusal
    ?? (create.error !== null && scoringRefused === null && !planRefused
      ? extractErrorMessage(create.error, {
        context: 'contestSetup',
        fallback: displayString('page.contests.createFailed'),
      })
      : null);
  // A rule or scoring changed by hand edits the chosen setup's rules: every contest is made from a
  // template (#2014), which decides the slots it covers, so the setup stays chosen.
  const changeRules = (next: Partial<CreateContestFormValues>) => draft.setFormValues(next);

  return (
    <FormPage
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
      isPending={create.isPending}
      // The event's presets are still loading: a contest sent now would skip its default preset.
      isSubmitDisabled={!isFormatChosen
        || draft.selectedOffering === null
        || templatesQuery.isPending
        || draft.isSquaresGameMissing
        || draft.rulesError !== null
        || draft.scoringError !== null
        || (values.contestType === ContestType.BUDGET_PICK && draft.isBudgetUnavailable)}
      onSubmit={(submitEvent) => {
        create.reset();
        setFormRefusal(null);
        void form.handleSubmit(createNow)(submitEvent);
      }}
      pendingLabel={displayString('page.contests.createCreating')}
      meta={[
        displayString('page.contests.createListStarts', { date: formatDateDisplay(event.startDate, displayPreferences), startsIn: event.hasStarted ? underWayLabel(draft.nextSlotName) : formatEventStartsIn(event.startDate) }),
        describeCountsToward(event.championshipYear),
      ].join(' · ')}
      preview={(
        <>
          {planRefused ? <PlanRefusalNotice league={league} /> : null}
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
        scoringError={draft.scoringError}
        scoringRefusal={scoringRefused}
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
    </FormPage>
  );
}

/** An event under way, and its next slot still to start when the API names one: "Under way · Super Bowl next". */
function underWayLabel(nextSlotName: string | null) {
  return nextSlotName ? displayString('word.underWayNext', { slot: nextSlotName }) : displayString('word.underWay');
}
