import { useQuery } from '@tanstack/react-query';
import { zodResolver } from '@hookform/resolvers/zod';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useSearchParams } from 'react-router';
import { ContestFormat, ContestOpening, PlanCap, ContestType, type Sport, sportVocabulary } from '@poolmaster/contract';
import { listContestConfigTemplatesOptions, type ContestConfigTemplateDto, type ContestConfigTemplateListResponse, type LeagueDto, type SportEventDto } from '@/lib/api';
import { useAuth } from '@/features/auth/auth-context';
import { useSportContestTypesQuery, useSportLeaguesQuery } from '@/features/contest-types/use-sport-leagues-query';
import { useSportLeaguesUsed } from '@/features/plans/use-sport-leagues-used';
import { useLeagueFavoriteSportLeaguesQuery } from '@/features/leagues/use-league-favorite-sport-leagues-query';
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
import { sportEventsQueryOptions } from '../sport-events-query';
import { useActiveContestTemplatesQuery } from '../use-active-contest-templates-query';
import { useContestOfferingsQuery } from '../use-contest-offerings-query';
import { useSquaresGameChoices } from '../use-squares-game-choices';
import {
  type CreatableContestType,
  type CreateContestFormValues,
  createContestFormSchema,
  defaultPresetOf,
  isCreatableContestType,
  leagueStartingFormatOf,
  pickSetOf,
} from './create-contest-helpers';

/**
 * Create contest's draft and everything read from it: the events on offer and the plan's locks,
 * the chosen event's presets, the parsed rules and scoring, and the choices that move the draft
 * (sport, event, format, preset). A preset is applied when its sport league's presets arrive, a
 * template asked for in the address is applied once, and the name follows the event and rules
 * until the commissioner types their own. The page draws it and owns the save.
 */
export function useCreateContestForm(league: Pick<LeagueDto, 'id' | 'planEntitlements'> | null) {
  const auth = useAuth();
  const form = useForm<CreateContestFormValues>({
    resolver: zodResolver(createContestFormSchema),
    defaultValues: {
      contestName: '',
      selectedTemplateId: '',
      contestType: ContestType.TIERED,
      sport: null,
      sportEventId: '',
      sportEventRoundMatchGameId: '',
      startingSlotId: '',
      ...EMPTY_CONTEST_RULES,
      ...EMPTY_SCORING_SETTINGS_VALUES,
    },
  });
  const values = form.watch();
  const { selectedTemplateId, contestType, sport: chosenSport, sportEventId, sportEventRoundMatchGameId, startingSlotId } = values;
  const [isNameEdited, setIsNameEdited] = useState(false);
  // The sport, sport league and slot definitions whose default preset was applied last: their
  // default is applied when their presets arrive and again on switching back to them; while they
  // stay, Custom stays Custom.
  const defaultPresetAppliedFor = useRef<string | null>(null);
  // The sport, sport league and slot definitions the commissioner chose a format for: a league's
  // starting format arriving after that choice never replaces it (#3228).
  const formatChosenFor = useRef<string | null>(null);

  const setFormValues = useCallback((next: Partial<CreateContestFormValues>) => {
    for (const [field, value] of Object.entries(next) as Array<[keyof CreateContestFormValues, CreateContestFormValues[keyof CreateContestFormValues]]>) {
      form.setValue(field, value, { shouldDirty: true });
    }
  }, [form]);

  // A contest type chosen on the league's contest types page (#803) arrives as `?template=<id>`:
  // the page starts on that template, on the soonest event it is offered on, once. After that the
  // commissioner's own choices stand.
  const [searchParams] = useSearchParams();
  const requestedTemplateId = searchParams.get('template');
  const requestedTemplateQuery = useActiveContestTemplatesQuery({ enabled: auth.isAuthenticated && requestedTemplateId !== null });
  // poolmaster-allow-list-lookup: the active contest templates, reference data the picker lists anyway
  const requestedTemplate = requestedTemplateQuery.data?.find((template) => template.id === requestedTemplateId
    && isCreatableContestType(template.contestType)) ?? null;
  const requestedTemplateProgress = useRef<'sport' | 'event' | 'settled'>('sport');
  // A contest type chosen in one sport league's section names it, `?sportLeague=<id>` (#1716): the
  // template starts on that league's soonest event.
  const requestedSportLeagueId = searchParams.get('sportLeague');
  // An event page's start (#1008) also names the edition, `?event=<id>`: chosen once, with the
  // template. A commissioner email about one slot set (#2020) also names the slot the setup starts
  // at, `?slot=<id>`, so the Super Bowl starts on the Super Bowl rather than the playoffs' first round.
  const requestedEventId = searchParams.get('event');
  const requestedStartingSlotId = searchParams.get('slot');
  const requestedEventChosen = useRef(false);

  // The sports a contest can be made in, in the API's display order, as the API says (#2169). A
  // sport whose every league is switched off (#1812) is not offered; its events are not either.
  const sportLeaguesQuery = useSportLeaguesQuery();
  const sportsQuery = useSportContestTypesQuery();
  // What the league can make a contest of (#2020): the API's offerings, each a template plus the
  // Season slots it would cover, and the order its pickers list sports and events in (#2722).
  const offeringsQuery = useContestOfferingsQuery(league?.id);
  // The chips: the offered sports, in the order the API lists them for the league, its favorites' sports first (#2722).
  const offeredSports = useMemo(() => {
    const offered = new Set((sportsQuery.data ?? []).filter((entry) => entry.isOffered).map((entry) => entry.sport));
    return (offeringsQuery.data?.sports ?? []).filter((entry) => offered.has(entry));
  }, [sportsQuery.data, offeringsQuery.data]);
  // The league's preferred sport (#2709), the sport of its first favorite as the API says; never
  // a restriction, only where the form opens.
  const favoritesQuery = useLeagueFavoriteSportLeaguesQuery(league?.id ?? '');
  const preferredSport = favoritesQuery.data?.preferredSport ?? null;
  // The chosen sport, else the preferred one while it is on offer, else the first on offer; null while none is.
  const sport = chosenSport ?? (preferredSport !== null && offeredSports.includes(preferredSport) ? preferredSport : null) ?? offeredSports.at(0) ?? null;
  const eventsQuery = useQuery(sportEventsQueryOptions(sport, auth.isAuthenticated));
  // Only the offerings on the chosen sport's events that can open now are offered.
  const openOfferings = useMemo(() => {
    const sportEventIds = new Set((eventsQuery.data ?? []).map((event) => event.id));
    return (offeringsQuery.data?.offerings ?? []).filter((offering) => offering.opening === ContestOpening.OPEN
      && sportEventIds.has(offering.sportEventId) && isCreatableContestType(offering.contestType));
  }, [eventsQuery.data, offeringsQuery.data]);
  // Each event's formats that can open on it, in the offerings' order: what its card offers.
  const eventFormats = useMemo(() => {
    const formats = new Map<string, CreatableContestType[]>();
    for (const offering of openOfferings) {
      const eventFormatList = formats.get(offering.sportEventId) ?? [];
      if (isCreatableContestType(offering.contestType) && !eventFormatList.includes(offering.contestType)) {
        eventFormatList.push(offering.contestType);
      }
      formats.set(offering.sportEventId, eventFormatList);
    }
    return formats;
  }, [openOfferings]);
  // Each event's next slot still to start, by name, as the API names it: what its card says is next.
  const nextSlotNames = useMemo(
    () => new Map((offeringsQuery.data?.events ?? []).map((event) => [event.sportEventId, event.nextSlotName])),
    [offeringsQuery.data],
  );
  // A template is one sport league's, so its sport is that league's (#2010).
  // poolmaster-allow-list-lookup: the sport leagues, reference data the sport picker lists anyway
  const requestedTemplateSport = sportLeaguesQuery.data?.find((sportLeague) => sportLeague.id === requestedTemplate?.sportLeagueId)?.sport ?? null;

  // The events with an offering that can open now, in the offerings' event order: the league's
  // favorite sport leagues' first (#2722), as the API lists them.
  const contestEvents = useMemo(() => {
    const eventsById = new Map((eventsQuery.data ?? []).map((event) => [event.id, event]));
    return (offeringsQuery.data?.events ?? []).flatMap((offered) => {
      const event = eventsById.get(offered.sportEventId);
      return event !== undefined && eventFormats.has(event.id) ? [event] : [];
    });
  }, [eventsQuery.data, offeringsQuery.data, eventFormats]);
  // The plan's sports leagues a year (#947): the API says which offered sports leagues a new
  // contest in each championship year would put over the cap, and those events are locked.
  const sportLeagueCap = league?.planEntitlements.caps[PlanCap.SPORTS_LEAGUES_PER_YEAR] ?? null;
  const offerings = useMemo(() => {
    const byYear = new Map<number, Set<string>>();
    for (const event of contestEvents) {
      byYear.set(event.championshipYear, (byYear.get(event.championshipYear) ?? new Set()).add(event.sportLeagueId));
    }
    return [...byYear.entries()].sort(([left], [right]) => left - right)
      .map(([championshipYear, sportLeagueIds]) => ({ championshipYear, sportLeagueIds: [...sportLeagueIds].sort() }));
  }, [contestEvents]);
  const sportLeaguesUsed = useSportLeaguesUsed(league?.id, offerings, sportLeagueCap !== null);
  const lockedEventIds = useMemo(() => contestEvents.flatMap((event) => (
    sportLeaguesUsed.get(event.championshipYear)?.overCapSportLeagueIds.includes(event.sportLeagueId) ? [event.id] : []
  )), [contestEvents, sportLeaguesUsed]);
  const selectableEvents = useMemo(
    () => contestEvents.filter((event) => !lockedEventIds.includes(event.id)),
    [contestEvents, lockedEventIds],
  );
  const selectedEvent = selectableEvents.find((event) => event.id === sportEventId) ?? null;
  const { participant } = sportVocabulary(sport);
  // The events with an offering of a requested template that can open now, in the requested sport
  // league when the link names one.
  const requestedEvents = useMemo(() => {
    if (!requestedTemplate) return [];
    const eventIds = new Set(openOfferings.flatMap((offering) => (offering.templateId === requestedTemplate.id
      && (requestedSportLeagueId === null || offering.sportLeagueId === requestedSportLeagueId) ? [offering.sportEventId] : [])));
    return contestEvents.filter((event) => eventIds.has(event.id));
  }, [contestEvents, openOfferings, requestedSportLeagueId, requestedTemplate]);
  // The chosen event's offerings that can open now, and the formats among them (#2020): only this
  // event's league's, never another league of the sport's.
  const eventOfferings = useMemo(
    () => openOfferings.filter((offering) => offering.sportEventId === sportEventId),
    [openOfferings, sportEventId],
  );
  const offeredContestTypes = useMemo(() => eventFormats.get(sportEventId) ?? [], [eventFormats, sportEventId]);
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
    ...listContestConfigTemplatesOptions({ query: { sportLeagueId, slotDefinitionIds } }),
    select: (answer: ContestConfigTemplateListResponse) => answer.templates,
    enabled: Boolean(league?.id) && selectedEvent !== null && (slotDefinitionIds?.length ?? 0) > 0,
    retry: false,
  });
  // The event's templates once known: none for an event with no slot, else the API's answer.
  const hasLeague = Boolean(league?.id);
  const hasSlots = (slotDefinitionIds?.length ?? 0) > 0;
  const offeredTemplates = useMemo((): ContestConfigTemplateDto[] | undefined => {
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

  // The commissioner's own choice of format, which stands over the league's starting format.
  const chooseFormat = useCallback((format: CreatableContestType) => {
    formatChosenFor.current = presetsKey;
    selectFormat(format);
  }, [presetsKey, selectFormat]);

  // A new sport starts over: its own events, then the format and preset its event starts on.
  const selectSport = useCallback((next: Sport) => {
    setFormValues({ sport: next, sportEventId: '', selectedTemplateId: '', startingSlotId: '' });
  }, [setFormValues]);

  // The slot a contest of the chosen setup starts at, when it can start at more than one.
  const selectStartingSlot = useCallback((next: string) => {
    setFormValues({ startingSlotId: next });
  }, [setFormValues]);

  const chooseEvent = useCallback((event: SportEventDto) => {
    setFormValues({ sportEventId: event.id });
  }, [setFormValues]);

  // A squares contest starts on the API's default Game: the event's final when it is to come.
  const defaultSquaresGameId = squaresGames.defaultGameId;
  useEffect(() => {
    if (defaultSquaresGameId !== null && isSquaresGameMissing) {
      setFormValues({ sportEventRoundMatchGameId: defaultSquaresGameId });
    }
  }, [defaultSquaresGameId, isSquaresGameMissing, setFormValues]);

  // A requested template starts the page on its sport and format, so its events are listed. Its
  // sport is its league's, so the start waits for the sport leagues too.
  useEffect(() => {
    if (!requestedTemplate || requestedTemplateSport === null || requestedTemplateProgress.current !== 'sport' || !isCreatableContestType(requestedTemplate.contestType)) {
      return;
    }
    requestedTemplateProgress.current = 'event';
    if (form.getValues('sport') !== requestedTemplateSport) {
      selectSport(requestedTemplateSport);
    }
    setFormValues({ contestType: requestedTemplate.contestType });
  }, [form, requestedTemplate, requestedTemplateSport, selectSport, setFormValues]);

  // The soonest contest-ready event is chosen to start with, else a knockout under way. Until a
  // requested template is settled, the soonest event that can start it, when it has one.
  useEffect(() => {
    const pendingEvents = requestedTemplateProgress.current === 'event' ? requestedEvents : [];
    const current = selectableEvents.find((event) => event.id === sportEventId);
    const requestedEvent = requestedEventChosen.current
      ? undefined
      : pendingEvents.find((event) => event.id === requestedEventId && selectableEvents.includes(event));
    if (requestedEvent) {
      requestedEventChosen.current = true;
      if (current !== requestedEvent) {
        chooseEvent(requestedEvent);
      }
      if (requestedStartingSlotId !== null) {
        setFormValues({ startingSlotId: requestedStartingSlotId });
      }
      return;
    }
    if (current && (!pendingEvents.length || pendingEvents.includes(current))) {
      return;
    }
    const choices = pendingEvents.length ? pendingEvents.filter((event) => selectableEvents.includes(event)) : selectableEvents;
    const soonest = choices.find((event) => event.contestEligible) ?? choices.at(0);
    if (soonest) {
      chooseEvent(soonest);
    }
  }, [chooseEvent, requestedEventId, requestedEvents, requestedStartingSlotId, selectableEvents, setFormValues, sportEventId]);

  // A newly chosen sport, sport league or event's slot definitions start on their default preset;
  // while they stay, Custom stays Custom. A sport league starts on the format its defaults sort first
  // (the Formula 1 default is a budget contest, #625; an NFL week a pick'em, #802), unless the
  // event has no prices for it yet, or the event cannot take it (a knockout under way takes only a
  // second-chance bracket or squares). The league's templates are its offer (#2020), so a default
  // among them is a format it offers.
  useEffect(() => {
    if (defaultPresetAppliedFor.current === presetsKey || offeredTemplates === undefined) {
      return;
    }
    const startingFormat = leagueStartingFormatOf(
      offeredTemplates,
      (format) => !(format === ContestType.BUDGET_PICK && isBudgetUnavailable) && offeredContestTypes.includes(format),
    );
    if (startingFormat && startingFormat !== form.getValues('contestType') && formatChosenFor.current !== presetsKey) {
      defaultPresetAppliedFor.current = presetsKey;
      selectFormat(startingFormat);
      return;
    }
    if (!presets.length) {
      return;
    }
    defaultPresetAppliedFor.current = presetsKey;
    const defaultPreset = defaultPresetOf(presets);
    if (defaultPreset) {
      selectPreset(defaultPreset.id);
    }
  }, [form, isBudgetUnavailable, offeredContestTypes, presets, presetsKey, selectFormat, selectPreset, offeredTemplates]);

  // A requested template is settled once, when the templates of the event it starts on arrive: it
  // is applied over the league's default the effect above may have started on. With no event that
  // can start it, such as a second chance before its tournament, the page keeps that default.
  useEffect(() => {
    if (!requestedTemplate || requestedTemplateProgress.current !== 'event' || offeredTemplates === undefined
      || sport !== requestedTemplateSport || eventsQuery.data === undefined || selectedEvent === null
      || (requestedEvents.length > 0 && !requestedEvents.includes(selectedEvent))
      || !isCreatableContestType(requestedTemplate.contestType)) {
      return;
    }
    requestedTemplateProgress.current = 'settled';
    const preset = presetsFor(requestedTemplate.contestType).find((template) => template.id === requestedTemplate.id);
    if (!preset) {
      return;
    }
    defaultPresetAppliedFor.current = presetsKey;
    setFormValues({
      contestType: requestedTemplate.contestType,
      selectedTemplateId: preset.id,
      ...presetValues(preset),
    });
  }, [eventsQuery.data, presetValues, presetsFor, presetsKey, requestedEvents, requestedTemplate, requestedTemplateSport, selectedEvent, setFormValues, sport, offeredTemplates]);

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
    chooseEvent,
    contestEvents,
    eventFormats,
    eventsQuery,
    form,
    isBudgetUnavailable,
    isSquaresGameMissing,
    lockedEventIds,
    memberRules,
    nextSlotNames,
    offeredContestTypes,
    offeringsQuery,
    offeredSports,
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
    selectSport,
    selectStartingSlot,
    selectableEvents,
    selectedEvent,
    selectedOffering,
    setFormValues,
    setIsNameEdited,
    sportLeagueCap,
    sportLeaguesUsed,
    squaresGames,
    selectedTemplate,
    templateOfferings,
    templatesQuery,
    tierCount,
    values,
  };
}
