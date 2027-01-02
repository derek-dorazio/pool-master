import { readWhenKnown } from '@/lib/api-reads';
import { useQuery } from '@tanstack/react-query';
import { zodResolver } from '@hookform/resolvers/zod';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useSearchParams } from 'react-router';
import { ContestFormat, sportVocabulary, type ContestType } from '@poolmaster/contract';
import { getEventOptions, listContestConfigTemplateChoicesOptions, type ContestConfigTemplateChoiceDto, type ContestConfigTemplateChoiceListResponse, type CreateContestSetUpTypeDto, type LeagueDto, type SportEventResponse } from '@/lib/api';
import { tieredRosterSizeFor } from '../contest-rules/by-tier-rules';
import { EMPTY_CONTEST_RULES, type ContestRulesBounds } from '../contest-rules/rules-module';
import { parseContestRules, toContestRulesValues } from '../contest-rules-form';
import { contestRulesOf } from '../contest-type-table';
import {
  EMPTY_SCORING_SETTINGS_VALUES,
  scoringSettingsUiFor,
} from '../contest-scoring-settings';
import { membersWillSeeRules } from '../members-will-see';
import { useChosenCard } from '@/features/shared/ui';
import { useCreateContestSetUpQuery } from '../use-contest-offerings-query';
import { useChosenGameChoices } from '../use-chosen-game-choices';
import {
  type CreatableContestType,
  type CreateContestFormValues,
  createContestFormSchema,
  defaultPresetOf,
  pickSetOf,
} from './create-contest-helpers';

/** Where the address keeps the slot a contest starts at: the cards set it, and an event email's link names it. */
export const STARTING_SLOT_PARAM = 'slot';

/** A format no contest can be set up of on the event yet, and what the API says it waits for. */
export interface WaitingFormat {
  contestType: CreatableContestType;
  setUpRefusal: NonNullable<CreateContestSetUpTypeDto['setUpRefusal']>;
}

/**
 * Create contest's Set up draft for one event (#3960) and everything read from it: the event, what
 * it offers, the chosen format's presets, the parsed rules and scoring, and the choices that move
 * the draft (format, preset). Nothing is chosen until the commissioner picks a
 * format, unless the link names one (`?format=`) or a template (`?template=`, its format). Where
 * it starts is kept in the address (`?slot=`), which its cards change. A preset is applied when the format's presets arrive, and the name
 * follows the chosen game, else the chosen start, until the commissioner types their own. The page draws it and owns the save.
 */
export function useCreateContestForm(league: Pick<LeagueDto, 'id' | 'planEntitlements'> | null, sportEventId: string) {
  const form = useForm<CreateContestFormValues>({
    resolver: zodResolver(createContestFormSchema),
    defaultValues: {
      contestName: '',
      selectedTemplateId: '',
      contestType: null,
      sportEventId,
      sportEventRoundMatchGameId: '',
      ...EMPTY_CONTEST_RULES,
      ...EMPTY_SCORING_SETTINGS_VALUES,
    },
  });
  const values = form.watch();
  const { selectedTemplateId, contestType, sportEventRoundMatchGameId } = values;
  const [isNameEdited, setIsNameEdited] = useState(false);
  // The format whose default preset was applied last: applied when its presets arrive and again on
  // switching back to it; while it stays, Custom stays Custom.
  const defaultPresetAppliedFor = useRef<string | null>(null);

  const setFormValues = useCallback((next: Partial<CreateContestFormValues>) => {
    for (const [field, value] of Object.entries(next) as Array<[keyof CreateContestFormValues, CreateContestFormValues[keyof CreateContestFormValues]]>) {
      form.setValue(field, value, { shouldDirty: true });
    }
  }, [form]);

  // What the link starts on: a format from the event list's picture, a template from an event
  // email, event page or contest types link. Applied once.
  const [searchParams] = useSearchParams();
  const requestedFormat = searchParams.get('format');
  const requestedTemplateId = searchParams.get('template');
  const requestSettled = useRef(false);

  // What the league can set a contest up as on the event (#4569), and the event as the page's
  // header shows it, answered for an event not released yet too. The API puts the formats in order
  // and says which wait, and why.
  const setUpQuery = useCreateContestSetUpQuery(league?.id, sportEventId);
  const offeredEvent = setUpQuery.data?.event ?? null;
  const sport = offeredEvent?.sport ?? null;
  const nextSlotName = offeredEvent?.nextSlotName ?? null;
  const setUpTypes = useMemo(() => setUpQuery.data?.contestTypes ?? [], [setUpQuery.data]);
  const offeredContestTypes = useMemo(() => setUpTypes.filter((type) => type.setUpRefusal === null).map((type) => type.contestType), [setUpTypes]);
  const waitingFormats = useMemo(
    () => setUpTypes.flatMap(({ contestType: waitingType, setUpRefusal }): WaitingFormat[] => (setUpRefusal === null ? [] : [{ contestType: waitingType, setUpRefusal }])),
    [setUpTypes],
  );
  // The league's contest already running each format on the event, as the API names it (#3460).
  const runningContestIds = useMemo(
    () => new Map<ContestType, string>(setUpTypes.flatMap((type) => (type.existingContestId === null ? [] : [[type.contestType, type.existingContestId] as const]))),
    [setUpTypes],
  );
  // The event's full read (its sport league, slots, tiers, prices and games), which a format's
  // presets and rules need: read only once a format can open on it, so the event is released. An
  // event not released yet is read by the root admin alone (getEvent), and its formats only wait.
  const eventQuery = useQuery({
    ...getEventOptions({ path: { eventId: sportEventId } }),
    select: (answer: SportEventResponse) => answer.event,
    enabled: offeredContestTypes.length > 0,
    retry: false,
  });
  const selectedEvent = eventQuery.data ?? null;
  const { participant } = sportVocabulary(sport);
  const setUpPresets = useMemo(() => setUpTypes.flatMap((type) => type.presets.map((preset) => ({ ...preset, contestType: type.contestType }))), [setUpTypes]);
  const offeredTemplateIds = useMemo(() => new Set(setUpPresets.map((preset) => preset.templateId)), [setUpPresets]);
  // Where a contest of the chosen setup can start. The one the address names, else the first, is the contest's (#2014).
  const templateStarts = useMemo(
    () => setUpPresets.find((preset) => preset.templateId === selectedTemplateId)?.starts ?? [],
    [setUpPresets, selectedTemplateId],
  );
  const startingSlotId = useChosenCard(STARTING_SLOT_PARAM, templateStarts.map((start) => ({ value: start.startingSlotId })));
  const selectedStart = templateStarts.find((start) => start.startingSlotId === startingSlotId) ?? null;
  // Whether the contest is made on one game, and why its picks cannot be previewed, are the API's answers on its type (#4378).
  const selectedType = selectedStart === null ? null : setUpTypes.find((type) => type.contestType === contestType) ?? null;
  const needsGame = selectedType?.needsGame ?? false;
  const squaresGames = useChosenGameChoices(needsGame && league !== null && selectedEvent !== null ? { leagueId: league.id, sportEventId: selectedEvent.id, templateId: selectedTemplateId } : null);
  // A game the league already has the preset on is not one to send (#4655).
  const isSquaresGameMissing = needsGame
    && !squaresGames.games.some((choice) => choice.sportEventRoundMatchGameId === sportEventRoundMatchGameId && choice.existingContestId === null);
  // The chosen event's sport league: only its own presets are offered, so the presets wait for an
  // event.
  const sportLeagueId = selectedEvent?.sportLeagueId;
  // The templates offered on the event are those covering one of its slot definitions (#2010): a
  // week's on a week of games, a knockout's on a knockout. An event with no slot is offered none.
  const slotDefinitionIds = selectedEvent?.slotDefinitionIds;
  // Which presets the default was applied for: the event's sport league and slot definitions.
  const presetsKey = JSON.stringify([sport, sportLeagueId ?? null, slotDefinitionIds ?? null]);

  const templatesQuery = useQuery({
    // Create contest's choices are always active ones (#2984). An event with no slot is offered
    // none, so it reads nothing.
    ...readWhenKnown(listContestConfigTemplateChoicesOptions, league?.id && sportLeagueId && slotDefinitionIds?.length ? { query: { sportLeagueId, slotDefinitionIds } } : null),
    select: (answer: ContestConfigTemplateChoiceListResponse) => answer.templates,
    retry: false,
  });
  // The event's templates once known: none for an event with no slot, else the API's answer.
  const hasLeague = Boolean(league?.id);
  const hasSlots = (slotDefinitionIds?.length ?? 0) > 0;
  const offeredTemplates = useMemo((): ContestConfigTemplateChoiceDto[] | undefined => {
    if (!hasLeague || selectedEvent === null) return undefined;
    return hasSlots ? templatesQuery.data : [];
  }, [hasLeague, hasSlots, selectedEvent, templatesQuery.data]);
  // The tiers the contest picks from: a Clutch Card's are its starting slot's player set (#2054).
  const pickSet = selectedEvent === null || contestType === null ? null : pickSetOf(selectedEvent, contestType, selectedStart?.startingSlotId ?? null);
  const tierCount = pickSet?.tierCount ?? 0;
  // The event's salary cap, which every budget contest on it plays under; null until it is priced.
  const salaryCap = selectedEvent?.salaryCap ?? null;
  // Each format's presets: the templates whose rules are that format's, with an offering on the
  // event that can open now.
  const presetsFor = useCallback(
    (format: CreatableContestType) => (offeredTemplates ?? []).flatMap((template) => {
      const { configuration } = template;
      return template.contestType === format && configuration.contestType === format && offeredTemplateIds.has(template.id)
        ? [{ ...template, configuration }]
        : [];
    }),
    [offeredTemplateIds, offeredTemplates],
  );
  const presets = useMemo(() => (contestType === null ? [] : presetsFor(contestType)), [presetsFor, contestType]);
  // Whether the contest type scores an entry's picks: the API's format on its templates (#2192).
  // A type with no presets for the event reads as not scoring picks; every offered type has templates today.
  const scoresPicks = presets.some((preset) => preset.contestFormat === ContestFormat.PREDICTION);
  const selectedTemplate = offeredTemplates?.find((template) => template.id === selectedTemplateId) ?? null;
  // The API's bounds on the rules (#2107): the chosen setup's limits and the event's tiers' choices.
  const tieredRosterChoices = pickSet?.tieredRosterChoices;
  const rulesBounds: ContestRulesBounds = useMemo(
    () => ({ limits: selectedTemplate?.rulesLimits ?? null, fixedEntryLimit: selectedTemplate?.fixedEntryLimit ?? null, tieredRosterChoices: tieredRosterChoices ?? [] }),
    [selectedTemplate, tieredRosterChoices],
  );
  // Nothing to read until a format is chosen.
  const parsedRules = contestType === null ? null : parseContestRules(values, contestType, rulesBounds, participant);
  const rulesError = parsedRules?.error ?? null;
  // The chosen setup's scoring settings (#2018): its definition is the contest's, and a pick'em's
  // pick basis is its template's (#2378).
  // A setup is the contest's only while it is of the contest type the form holds: changing the
  // type (a requested template starting the page) keeps the old setup's id for a render, and its
  // scoring is another type's.
  const setup = selectedTemplate?.contestType === contestType ? selectedTemplate : null;
  const scoringSettingsUi = scoringSettingsUiFor(setup?.configuration.scoring ?? null);
  // Before a setup is chosen there is no scoring to parse: the form shows no settings and no preview.
  const parsedScoring = setup === null ? null : scoringSettingsUi.parse(values, setup.configuration.scoring);
  const scoringError = parsedScoring?.error ?? null;

  // The range of each scoring setting, as the API checks it (#2018).
  const scoringBounds = selectedTemplate?.scoringBounds ?? null;

  // A preset's rules, and its scoring definition and settings: the template's definition is the
  // contest's (#2018), and its settings start the form.
  const presetValues = useCallback((preset: Pick<(typeof presets)[number], 'configuration'>) => {
    const current = form.getValues();
    const rules = toContestRulesValues(preset.configuration, current);
    const { scoring } = preset.configuration;
    return {
      ...rules,
      ...scoringSettingsUiFor(scoring).toValues(scoring, {
        placePoints: current.placePoints,
        didNotFinishPoints: current.didNotFinishPoints,
        pointsPerWin: current.pointsPerWin,
        roundMultiplier: current.roundMultiplier,
        upsetBonusPerSeed: current.upsetBonusPerSeed,
      }),
    };
  }, [form]);

  const selectPreset = useCallback((templateId: string) => {
    const template = presets.find((candidate) => candidate.id === templateId);
    if (!template) {
      setFormValues({ selectedTemplateId: '' });
      return;
    }
    setFormValues({ selectedTemplateId: template.id, ...presetValues(template) });
  }, [presetValues, presets, setFormValues]);

  // A new format starts from its default preset, or from what the fields hold when it has none.
  const selectFormat = useCallback((format: CreatableContestType) => {
    const preset = defaultPresetOf(presetsFor(format));
    setFormValues({
      contestType: format,
      selectedTemplateId: preset?.id ?? '',
      ...(preset ? presetValues(preset) : {}),
    });
  }, [presetValues, presetsFor, setFormValues]);

  // A squares contest starts on the API's default Game, the first the league has not used (#4655).
  const defaultSquaresGameId = squaresGames.defaultGameId;
  useEffect(() => {
    if (defaultSquaresGameId !== null && isSquaresGameMissing) {
      setFormValues({ sportEventRoundMatchGameId: defaultSquaresGameId });
    }
  }, [defaultSquaresGameId, isSquaresGameMissing, setFormValues]);

  // A chosen format starts on its default preset once its presets arrive; while it stays, Custom
  // stays Custom. A preset the commissioner or the link chose stands.
  useEffect(() => {
    if (contestType === null || offeredTemplates === undefined || !presets.length) {
      return;
    }
    const appliedFor = `${presetsKey}/${contestType}`;
    if (defaultPresetAppliedFor.current === appliedFor) {
      return;
    }
    defaultPresetAppliedFor.current = appliedFor;
    if (presets.some((preset) => preset.id === form.getValues('selectedTemplateId'))) {
      return;
    }
    const defaultPreset = defaultPresetOf(presets);
    if (defaultPreset) {
      selectPreset(defaultPreset.id);
    }
  }, [contestType, form, offeredTemplates, presets, presetsKey, selectPreset]);

  // What the link starts on is settled once, when what the event offers and its templates arrive:
  // a template's format and preset, else a format the event offers. A template or
  // format the event cannot open now leaves the format unchosen.
  useEffect(() => {
    if (requestSettled.current || setUpQuery.data === undefined || offeredTemplates === undefined) {
      return;
    }
    requestSettled.current = true;
    const requestedPreset = requestedTemplateId === null ? undefined : setUpPresets.find((preset) => preset.templateId === requestedTemplateId);
    const format = requestedPreset?.contestType ?? offeredContestTypes.find((offered) => offered === requestedFormat);
    if (format === undefined) {
      return;
    }
    const preset = requestedPreset === undefined ? undefined : presetsFor(format).find((template) => template.id === requestedPreset.templateId);
    if (preset === undefined) {
      selectFormat(format);
      return;
    }
    defaultPresetAppliedFor.current = `${presetsKey}/${format}`;
    setFormValues({
      contestType: format,
      selectedTemplateId: preset.id,
      ...presetValues(preset),
    });
  }, [offeredContestTypes, offeredTemplates, presetValues, presetsFor, presetsKey, requestedFormat, requestedTemplateId, selectFormat, setFormValues, setUpPresets, setUpQuery.data]);

  // A preset the chosen event does not offer, or none at all, gives way to the format's default
  // among the presets it does (#802): every contest starts from one (#2014).
  useEffect(() => {
    const templateId = form.getValues('selectedTemplateId');
    const format = form.getValues('contestType');
    if (format === null || offeredTemplates === undefined) {
      return;
    }
    const offered = presetsFor(format);
    if (offered.some((template) => template.id === templateId)) {
      return;
    }
    const preset = defaultPresetOf(offered);
    if (!templateId && !preset) {
      return;
    }
    setFormValues({ selectedTemplateId: preset?.id ?? '', ...(preset ? presetValues(preset) : {}) });
  }, [form, presetValues, presetsFor, selectedTemplateId, setFormValues, offeredTemplates]);

  // A rule that follows the event rather than the commissioner (a tiered contest's "Scores that
  // count" starts at the default for the chosen event's tiers) is set when the event's bounds or
  // the preset's rules arrive, as the contest type's rules module says.
  useEffect(() => {
    const format = form.getValues('contestType');
    if (format === null) {
      return;
    }
    const preset = presets.find((template) => template.id === form.getValues('selectedTemplateId'));
    const next = contestRulesOf(format).followEvent?.(form.getValues(), preset?.configuration ?? null, rulesBounds) ?? null;
    if (next !== null) {
      setFormValues(next);
    }
  }, [form, presets, rulesBounds, setFormValues]);

  // The name follows the chosen game, else the chosen start, as the API suggests it for each, until
  // the commissioner types their own.
  const chosenGame = squaresGames.games.find((choice) => choice.sportEventRoundMatchGameId === sportEventRoundMatchGameId);
  const suggestedName = (chosenGame ?? selectedStart)?.suggestedName ?? '';
  useEffect(() => {
    if (!isNameEdited && suggestedName && form.getValues('contestName') !== suggestedName) {
      form.setValue('contestName', suggestedName);
    }
  }, [form, isNameEdited, suggestedName]);

  // The sentence members read about the contest: its rules, how picks score, and its entries.
  const memberRules = parsedRules?.configuration && setup !== null && parsedScoring?.draft
    ? membersWillSeeRules(parsedRules.configuration, parsedScoring, {
      participant,
      salaryCap,
      // The roster the typed picks per tier make, as the API's choices for the event say.
      tiers: { tierCount, rosterSize: tieredRosterSizeFor(values.picksPerTier, rulesBounds.tieredRosterChoices) },
      byeCountsAsWin: setup.byeCountsAsWin,
    })
    : null;

  return {
    eventQuery,
    form,
    isSquaresGameMissing,
    memberRules,
    needsGame,
    nextSlotName,
    previewRefusal: selectedType?.previewRefusal ?? null,
    offeredContestTypes,
    offeredEvent,
    runningContestIds,
    sport,
    scoringError,
    presets,
    scoringBounds,
    rulesBounds,
    rulesError,
    /** The rules as they stand, or null while they don't read: what the picks preview draws. */
    rulesConfiguration: parsedRules?.configuration ?? null,
    salaryCap,
    scoringSettingsUi,
    scoresPicks,
    selectFormat,
    selectPreset,
    selectedEvent,
    selectedStart,
    setFormValues,
    setIsNameEdited,
    setUpQuery,
    squaresGames,
    selectedTemplate,
    templateStarts,
    templatesQuery,
    tierCount,
    values,
    waitingFormats,
  };
}
