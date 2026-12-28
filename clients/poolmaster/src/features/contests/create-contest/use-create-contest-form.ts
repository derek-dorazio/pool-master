import { readWhenKnown } from '@/lib/api-reads';
import { useQuery } from '@tanstack/react-query';
import { zodResolver } from '@hookform/resolvers/zod';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useSearchParams } from 'react-router';
import { ContestFormat, ContestOpening, ContestType, sportVocabulary } from '@poolmaster/contract';
import { getEventOptions, listContestConfigTemplateChoicesOptions, type ContestConfigTemplateChoiceDto, type ContestConfigTemplateChoiceListResponse, type ContestOfferingDto, type LeagueDto, type SportEventResponse } from '@/lib/api';
import {
  EMPTY_CONTEST_RULES,
  defaultCountedScoresFor,
  parseContestRules,
  tieredRosterSizeFor,
  toContestRulesValues,
  type ContestRulesBounds,
} from '../contest-rules-form';
import {
  EMPTY_SCORING_SETTINGS_VALUES,
  scoringSettingsUiFor,
} from '../contest-scoring-settings';
import { membersWillSeeRules } from '../members-will-see';
import { useContestOfferingsQuery } from '../use-contest-offerings-query';
import { useSquaresGameChoices } from '../use-squares-game-choices';
import {
  type CreatableContestType,
  type CreateContestFormValues,
  createContestFormSchema,
  defaultPresetOf,
  isCreatableContestType,
  pickSetOf,
} from './create-contest-helpers';

/** A format the event offers no open setup of yet, and what its first offering waits for. */
export interface WaitingFormat {
  contestType: CreatableContestType;
  openingReason: ContestOfferingDto['openingReason'];
}

/**
 * Create contest's Set up draft for one event (#3960) and everything read from it: the event, its
 * offerings, the chosen format's presets, the parsed rules and scoring, and the choices that move
 * the draft (format, preset, starting slot). Nothing is chosen until the commissioner picks a
 * format, unless the link names one (`?format=`) or a template (`?template=`, its format), with its
 * starting slot (`?slot=`). A preset is applied when the format's presets arrive, and the name
 * follows the offering until the commissioner types their own. The page draws it and owns the save.
 */
export function useCreateContestForm(league: Pick<LeagueDto, 'id' | 'planEntitlements'> | null, sportEventId: string) {
  const form = useForm<CreateContestFormValues>({
    resolver: zodResolver(createContestFormSchema),
    defaultValues: {
      contestName: '',
      selectedTemplateId: '',
      contestType: ContestType.TIERED,
      sportEventId,
      sportEventRoundMatchGameId: '',
      startingSlotId: '',
      ...EMPTY_CONTEST_RULES,
      ...EMPTY_SCORING_SETTINGS_VALUES,
    },
  });
  const values = form.watch();
  const { selectedTemplateId, contestType, sportEventRoundMatchGameId, startingSlotId } = values;
  const [isNameEdited, setIsNameEdited] = useState(false);
  // Whether a format is chosen: the sections after Format, and Create, wait for one (#3960).
  const [isFormatChosen, setIsFormatChosen] = useState(false);
  // The format whose default preset was applied last: applied when its presets arrive and again on
  // switching back to it; while it stays, Custom stays Custom.
  const defaultPresetAppliedFor = useRef<string | null>(null);

  const setFormValues = useCallback((next: Partial<CreateContestFormValues>) => {
    for (const [field, value] of Object.entries(next) as Array<[keyof CreateContestFormValues, CreateContestFormValues[keyof CreateContestFormValues]]>) {
      form.setValue(field, value, { shouldDirty: true });
    }
  }, [form]);

  // What the link starts on: a format from the event list's picture, a template from an event
  // email, event page or contest types link, and the slot it starts at. Applied once.
  const [searchParams] = useSearchParams();
  const requestedFormat = searchParams.get('format');
  const requestedTemplateId = searchParams.get('template');
  const requestedStartingSlotId = searchParams.get('slot');
  const requestSettled = useRef(false);

  // What the league can make a contest of on the event (#2020, #3960): the API's offerings, each a
  // template plus the Season slots it would cover, whether it opens now and why not, and the event
  // as the page's header shows it, answered for an event not released yet too.
  const offeringsQuery = useContestOfferingsQuery(league?.id, sportEventId);
  const offeredEvent = offeringsQuery.data?.event ?? null;
  const sport = offeredEvent?.sport ?? null;
  const nextSlotName = offeredEvent?.nextSlotName ?? null;
  const creatableOfferings = useMemo(
    () => (offeringsQuery.data?.offerings ?? []).filter((offering) => isCreatableContestType(offering.contestType)),
    [offeringsQuery.data],
  );
  // Only offerings that can open now are offered; the rest say what they wait for.
  const eventOfferings = useMemo(() => creatableOfferings.filter((offering) => offering.opening === ContestOpening.OPEN), [creatableOfferings]);
  // The event's full read (its sport league, slots, tiers, prices and games), which a format's
  // presets and rules need: read only once a format can open on it, so the event is released. An
  // event not released yet is read by the root admin alone (getEvent), and its formats only wait.
  const eventQuery = useQuery({
    ...getEventOptions({ path: { eventId: sportEventId } }),
    select: (answer: SportEventResponse) => answer.event,
    enabled: eventOfferings.length > 0,
    retry: false,
  });
  const selectedEvent = eventQuery.data ?? null;
  // The formats that can open on the event, in the offerings' order.
  const offeredContestTypes = useMemo(
    () => [...new Set(eventOfferings.map((offering) => offering.contestType))].filter(isCreatableContestType),
    [eventOfferings],
  );
  // The formats offered on it with no open setup yet, each with what its first offering waits for.
  const waitingFormats = useMemo((): WaitingFormat[] => {
    const waiting = new Map<CreatableContestType, ContestOfferingDto['openingReason']>();
    for (const offering of creatableOfferings) {
      if (isCreatableContestType(offering.contestType) && !offeredContestTypes.includes(offering.contestType) && !waiting.has(offering.contestType)) {
        waiting.set(offering.contestType, offering.openingReason);
      }
    }
    return [...waiting.entries()].map(([waitingType, openingReason]) => ({ contestType: waitingType, openingReason }));
  }, [creatableOfferings, offeredContestTypes]);
  // The league's contest of each format already running on the event, when the API names one (#3460).
  const runningContestIds = useMemo(() => {
    const running = new Map<ContestType, string>();
    for (const offering of eventOfferings) {
      if (offering.existingContestId !== null && !running.has(offering.contestType)) running.set(offering.contestType, offering.existingContestId);
    }
    return running;
  }, [eventOfferings]);
  const { participant } = sportVocabulary(sport);
  const offeredTemplateIds = useMemo(() => new Set(eventOfferings.map((offering) => offering.templateId)), [eventOfferings]);
  // The chosen setup's offerings on the event: one for each slot it can start at. The one chosen,
  // else the first, is the contest's (#2014).
  const templateOfferings = useMemo(
    () => eventOfferings.filter((offering) => offering.templateId === selectedTemplateId),
    [eventOfferings, selectedTemplateId],
  );
  const selectedOffering = templateOfferings.find((offering) => offering.startingSlotId === startingSlotId) ?? templateOfferings.at(0) ?? null;
  // A squares contest's games: read once a squares contest's event is chosen.
  const squaresGames = useSquaresGameChoices(contestType === ContestType.SQUARES ? selectedEvent : null);
  const isSquaresGameMissing = contestType === ContestType.SQUARES
    && !squaresGames.games.some((choice) => choice.sportEventRoundMatchGameId === sportEventRoundMatchGameId);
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
  const pickSet = selectedEvent === null ? null : pickSetOf(selectedEvent, contestType, selectedOffering?.startingSlotId ?? null);
  const tierCount = pickSet?.tierCount ?? 0;
  // The event's salary cap, which every budget contest on it plays under; null until it is priced.
  const salaryCap = selectedEvent?.pricing?.salaryCap ?? null;
  const isBudgetUnavailable = selectedEvent !== null && salaryCap === null;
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
  const presets = useMemo(() => presetsFor(contestType), [presetsFor, contestType]);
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
  const parsedRules = parseContestRules(values, contestType, rulesBounds, participant);
  const rulesError = parsedRules.error;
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

  // The commissioner's choice of format: the sections after Format show from then on.
  const chooseFormat = useCallback((format: CreatableContestType) => {
    setIsFormatChosen(true);
    selectFormat(format);
  }, [selectFormat]);

  // The slot a contest of the chosen setup starts at, when it can start at more than one.
  const selectStartingSlot = useCallback((next: string) => {
    setFormValues({ startingSlotId: next });
  }, [setFormValues]);

  // A squares contest starts on the API's default Game: the event's final when it is to come.
  const defaultSquaresGameId = squaresGames.defaultGameId;
  useEffect(() => {
    if (defaultSquaresGameId !== null && isSquaresGameMissing) {
      setFormValues({ sportEventRoundMatchGameId: defaultSquaresGameId });
    }
  }, [defaultSquaresGameId, isSquaresGameMissing, setFormValues]);

  // A chosen format starts on its default preset once its presets arrive; while it stays, Custom
  // stays Custom. A preset the commissioner or the link chose stands.
  useEffect(() => {
    if (!isFormatChosen || offeredTemplates === undefined || !presets.length) {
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
  }, [contestType, form, isFormatChosen, offeredTemplates, presets, presetsKey, selectPreset]);

  // What the link starts on is settled once, when the offerings and the event's templates arrive:
  // a template's format and preset, at its slot, else a format the event offers. A template or
  // format the event cannot open now leaves the format unchosen.
  useEffect(() => {
    if (requestSettled.current || offeringsQuery.data === undefined || offeredTemplates === undefined) {
      return;
    }
    requestSettled.current = true;
    const templateOffering = requestedTemplateId === null ? undefined : eventOfferings.find((offering) => offering.templateId === requestedTemplateId);
    const format = templateOffering?.contestType ?? offeredContestTypes.find((offered) => offered === requestedFormat);
    if (format === undefined || !isCreatableContestType(format)) {
      return;
    }
    setIsFormatChosen(true);
    const preset = templateOffering === undefined ? undefined : presetsFor(format).find((template) => template.id === templateOffering.templateId);
    if (preset === undefined) {
      selectFormat(format);
      return;
    }
    defaultPresetAppliedFor.current = `${presetsKey}/${format}`;
    setFormValues({
      contestType: format,
      selectedTemplateId: preset.id,
      ...presetValues(preset),
      ...(requestedStartingSlotId === null ? {} : { startingSlotId: requestedStartingSlotId }),
    });
  }, [eventOfferings, offeredContestTypes, offeredTemplates, offeringsQuery.data, presetValues, presetsFor, presetsKey, requestedFormat, requestedStartingSlotId, requestedTemplateId, selectFormat, setFormValues]);

  // A preset the chosen event does not offer, or none at all, gives way to the format's default
  // among the presets it does (#802): every contest starts from one (#2014).
  useEffect(() => {
    const templateId = form.getValues('selectedTemplateId');
    const offered = presetsFor(form.getValues('contestType'));
    if (offeredTemplates === undefined || offered.some((template) => template.id === templateId)) {
      return;
    }
    const preset = defaultPresetOf(offered);
    if (!templateId && !preset) {
      return;
    }
    setFormValues({ selectedTemplateId: preset?.id ?? '', ...(preset ? presetValues(preset) : {}) });
  }, [form, presetValues, presetsFor, selectedTemplateId, setFormValues, offeredTemplates]);

  // A tiered contest's "Scores that count" starts at the default for the chosen event's tiers. A
  // preset whose picks per tier the form still holds keeps its own count over the formula.
  useEffect(() => {
    if (form.getValues('contestType') !== ContestType.TIERED) {
      return;
    }
    const picksPerTier = form.getValues('picksPerTier');
    const preset = presets.find((template) => template.id === form.getValues('selectedTemplateId'));
    if (preset?.configuration.contestType === ContestType.TIERED
      && String(preset.configuration.picksPerTier) === picksPerTier) {
      return;
    }
    const countedScores = defaultCountedScoresFor(picksPerTier, rulesBounds.tieredRosterChoices);
    if (countedScores !== null) {
      setFormValues({ countedScores });
    }
  }, [form, presets, rulesBounds, setFormValues]);

  // The name follows the chosen offering, as the API suggests it from its slots and format, until
  // the commissioner types their own.
  const suggestedName = selectedOffering?.suggestedName ?? '';
  useEffect(() => {
    if (!isNameEdited && suggestedName && form.getValues('contestName') !== suggestedName) {
      form.setValue('contestName', suggestedName);
    }
  }, [form, isNameEdited, suggestedName]);

  // The sentence members read about the contest: its rules, how picks score, and its entries.
  const memberRules = parsedRules.configuration && setup !== null && parsedScoring?.draft
    ? membersWillSeeRules(parsedRules.configuration, parsedScoring, {
      participant,
      salaryCap,
      // The roster the typed picks per tier make, as the API's choices for the event say.
      tiers: { tierCount, rosterSize: tieredRosterSizeFor(values.picksPerTier, rulesBounds.tieredRosterChoices) },
      byeCountsAsWin: setup.byeCountsAsWin,
    })
    : null;

  return {
    eventOfferings,
    eventQuery,
    form,
    isBudgetUnavailable,
    isFormatChosen,
    isSquaresGameMissing,
    memberRules,
    nextSlotName,
    offeredContestTypes,
    offeredEvent,
    offeringsQuery,
    runningContestIds,
    sport,
    scoringError,
    presets,
    scoringBounds,
    rulesBounds,
    rulesError,
    /** The rules as they stand, or null while they don't read: what the picks preview draws. */
    rulesConfiguration: rulesError === null ? parsedRules.configuration : null,
    salaryCap,
    scoringSettingsUi,
    scoresPicks,
    selectFormat: chooseFormat,
    selectPreset,
    selectStartingSlot,
    selectedEvent,
    selectedOffering,
    setFormValues,
    setIsNameEdited,
    squaresGames,
    selectedTemplate,
    templateOfferings,
    templatesQuery,
    tierCount,
    values,
    waitingFormats,
  };
}
