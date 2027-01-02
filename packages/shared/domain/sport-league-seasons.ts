/**
 * A sport league's Seasons (#2003): each one real Season with
 * its name, championship year and date span, set by the migration that adds it and never worked
 * out from a clock. A Season has a phase for each of the league's phase definitions and a slot for
 * each definition of a synced phase (TOURNAMENT slots are added when the first tournament
 * matches); a slot's dates come from its Games once the sync matches them.
 */
import { DAY_MS } from './durations';
import { compareSlotDefinitions } from './sport-league-structure';
import { latestStart, type StartWithPrecision } from './slot-matching';
import { compareByEnumOrder, LeaguePhaseOrder, SlotKind, SlotWindowStatus, SyncSeasonState, type AutoReleaseCheckOutcome, type EventName, type LeaguePhase, type SportEventStatus, type SeasonCompetitionStatus, SeasonScheduleState, type SeasonSlotStatus, type SeriesFormat, type SlotPairing, type SlotWindowRefusal, type StartPrecision } from '@poolmaster/contract';
import type { AdminSlotStatusTarget } from './slot-status';

/** A provider's own id for a Season: how the sync asks that feed for it. */
export interface SportLeagueSeasonProviderMapping {
  id: string;
  /** The league's provider mapping the id belongs to. */
  sportLeagueProviderMappingId: string;
  providerId: string;
  providerName: string;
  /** The provider league of that mapping. */
  providerLeagueId: string;
  providerLeagueCode: string;
  /** The provider's season id as it sends it. */
  providerSeasonId: string;
}

/**
 * A Season slot's date window (#2012): the dates a provider that names no place for its games
 * (college football) has them placed by, set as data and kept apart from the dates its Games give.
 */
export interface SlotWindow {
  startsAt: Date;
  /** Exclusive. */
  endsAt: Date;
  /** TENTATIVE until the sync places a game in it. */
  status: SlotWindowStatus;
}

/** One slot of one Season: a slot definition played that Season, or a labelled test slot. */
export interface SportLeagueSeasonSlot {
  id: string;
  /** The slot definition it plays. */
  slotDefinitionId: string;
  key: string;
  slotKind: SlotKind;
  weekNumber: number | null;
  /** The definition's proper name; null when screens show the word for its kind. */
  name: string | null;
  /** The earliest start and latest end of its Games; null until the sync has matched one. */
  startsAt: Date | null;
  /** How precise `startsAt` is (#3097): DATE for a day only, a missing time; null exactly when it is. */
  startsAtPrecision: StartPrecision | null;
  endsAt: Date | null;
  /**
   * How precise `endsAt` is (#3570): DATE for a day only, read as the end of that day in the sport
   * league's time zone (`seasonSlotEndsBy`); null exactly when `endsAt` is.
   */
  endsAtPrecision: StartPrecision | null;
  /** When entries and picks on the slot close (#3074, `LockTimeService`); null with no Game lock, start or window yet. */
  locksAt: Date | null;
  status: SeasonSlotStatus;
  /** When a root admin last set the status by hand (#2013); null while its Matches set it. */
  statusSetAt: Date | null;
  seriesFormat: SeriesFormat;
  seriesGames: number;
  pairing: SlotPairing;
  /** A test slot, which the sync never reads or writes; QA only. */
  isTestData: boolean;
  /** A test slot's label; null on a synced slot. */
  label: string | null;
  /** Its date window; null when it has none. */
  window: SlotWindow | null;
}

/** A Season slot as its Season lists it: with the event covering it, if any. */
export interface SportLeagueSeasonCompetitionSlot extends SportLeagueSeasonSlot {
  /** The event covering it; null while it is free. */
  sportEventId: string | null;
  /** Whether the league's selected provider places its games by date window (DATE_WINDOW). */
  placedByWindow: boolean;
  /**
   * Whether the league's selected provider places its games by confirmation (REST_OF_PHASE, #2349):
   * a bowl or title-game slot, whose games a root admin confirms from the Season's feed (#2375). Such
   * a slot is never placed by window, so it never needs dates (#2771).
   */
  placedByConfirmedGames: boolean;
  /** How many bracket seats it has this Season (#2053): a root admin sets them from the Structure tab. */
  bracketSeatCount: number;
}

/** One competition of one Season (#2153), with its slots in play order. */
export interface SportLeagueSeasonCompetition {
  id: string;
  /** The competition definition it plays. */
  sportLeagueCompetitionId: string;
  /** The definition's code (REGULAR, CFP); nothing parses it. */
  code: string;
  orderIndex: number;
  /** How far it has got this Season, from its real slots (`seasonCompetitionStatusOf`, #2158). */
  status: SeasonCompetitionStatus;
  /** Who won it; null until it is COMPLETED, and always for a competition with no FINAL slot. */
  championParticipantId: string | null;
  /** The champion's name, as its field row shows it; null with no champion. */
  championName: string | null;
  slots: SportLeagueSeasonCompetitionSlot[];
}

/** One phase of one Season, with its competitions in order. */
export interface SportLeagueSeasonPhase {
  id: string;
  phase: LeaguePhase;
  isSynced: boolean;
  /** How far the phase has got this Season, from its competitions (`seasonPhaseStatusOf`, #2158). */
  status: SeasonCompetitionStatus;
  competitions: SportLeagueSeasonCompetition[];
}

/** One Season of a sport league. */
export interface SportLeagueSeason {
  id: string;
  sportLeagueId: string;
  /** What screens call it: "2025-26", "2026". */
  name: string;
  /** The year it is named for: NFL 2025 for a Super Bowl in February 2026. */
  championshipYear: number;
  startsAt: Date;
  endsAt: Date;
}

/** A Season with its provider ids and its phases, competitions and slots, as the Structure tab lists it. */
export interface SportLeagueSeasonDetail extends SportLeagueSeason {
  /** Whether it is its league's current Season. */
  isCurrent: boolean;
  /** Whether the events sync reads it (`seasonsToSync`): the current Season or a later one. */
  readBySync: boolean;
  /** Whether its schedule is complete (#2644, `SportLeagueSeason.scheduleState`); null while no source has said. */
  scheduleState: SeasonScheduleState | null;
  providerMappings: SportLeagueSeasonProviderMapping[];
  phases: SportLeagueSeasonPhase[];
}

/** What the current-Season rule reads of one Season. */
export interface CurrentSeasonCandidate {
  id: string;
  startsAt: Date;
  endsAt: Date;
  /**
   * Whether any event the sync made is in it (slice 7 moves this to its slots). The repository
   * answers it for Seasons that start after now, the only ones `currentSeasonOf` reads it for
   * (#3752); a Season begun or over answers false.
   */
  hasSyncedEvent: boolean;
}

/**
 * A league's current Season (plan §2, the one rule every reader of "the current season" goes
 * through): the Season whose span holds `now`; between Seasons the next one once it has a synced
 * event (its schedule is published), otherwise the one that ended last; a league whose Seasons
 * all lie ahead takes the first. Null for a league with no Season.
 */
export function currentSeasonOf(seasons: readonly CurrentSeasonCandidate[], now: Date): string | null {
  const byStart = [...seasons].sort((left, right) => left.startsAt.getTime() - right.startsAt.getTime());
  const underWay = byStart.find((season) => season.startsAt <= now && now <= season.endsAt);
  if (underWay) return underWay.id;
  const next = byStart.find((season) => season.startsAt > now);
  if (next?.hasSyncedEvent) return next.id;
  const last = byStart.filter((season) => season.endsAt < now).at(-1);
  return (last ?? next)?.id ?? null;
}

/**
 * Whether a league is in season for its syncs (#2009): IN_SEASON from `leadDays` before one of its
 * Seasons starts until that Season ends, else OFFSEASON. Each sync kind runs on its interval for
 * the state. The lead is the ingestion schedule's `seasonLeadDays` (#2259), so the opening slot's
 * field (odds and spreads) syncs at the in-season interval before the first game, however close to
 * it a Season's `startsAt` lies.
 */
export function syncSeasonStateOf(seasons: ReadonlyArray<Pick<SportLeagueSeason, 'startsAt' | 'endsAt'>>, now: Date, leadDays: number): SyncSeasonState {
  const leadMs = leadDays * DAY_MS;
  return seasons.some((season) => season.startsAt.getTime() - leadMs <= now.getTime() && now <= season.endsAt) ? SyncSeasonState.IN_SEASON : SyncSeasonState.OFFSEASON;
}

/**
 * Whether a league needs its next Season added (#3303): it has a Season still to end, and none of
 * them runs past `leadDays` from `now`, so the Season under way ends within the lead and none comes
 * after it. A league whose every Season has ended needs none: SEASON_MISSING (`isSeasonMissing`)
 * already holds it, and one problem holds one finding. `seasonsNotEnded` are the league's Seasons not ended by `now` (the
 * sync tick's `findSeasonSpans` read). The lead is the platform's one setting,
 * `IngestionScheduleConfig.nextSeasonLeadDays`, the same for every league, fed or pushed.
 */
export function isNextSeasonNeeded(seasonsNotEnded: ReadonlyArray<Pick<SportLeagueSeason, 'endsAt'>>, now: Date, leadDays: number): boolean {
  const leadEnd = now.getTime() + leadDays * DAY_MS;
  return seasonsNotEnded.length > 0 && seasonsNotEnded.every((season) => season.endsAt.getTime() <= leadEnd);
}

/**
 * The Seasons the events sync reads (plan §6): the current Season and every later one, in date
 * order. None when the league has no current Season.
 */
export function seasonsToSync<Season extends Pick<SportLeagueSeason, 'id' | 'startsAt'>>(
  seasons: readonly Season[],
  currentSeasonId: string | null,
): Season[] {
  const current = seasons.find((season) => season.id === currentSeasonId);
  if (current === undefined) return [];
  return [...seasons]
    .filter((season) => season.startsAt >= current.startsAt)
    .sort((left, right) => left.startsAt.getTime() - right.startsAt.getTime());
}

/**
 * The SEASON_MISSING setup check (#2003, #3303): whether a league's sync has no Season left to read
 * from its provider, because the last of its Seasons (in Season order) the provider has an id for has
 * ended by `now`, or none has one. The one computation of the check: the events sync raises and
 * resolves the finding by it, and any answer about a league's setup asks it the same way.
 */
export function isSeasonMissing(seasons: ReadonlyArray<{ providerSeasonId: string | null; endsAt: Date }>, now: Date): boolean {
  const lastMapped = lastProviderMappedSeason(seasons);
  return lastMapped === undefined || lastMapped.endsAt < now;
}

/** The last of a league's Seasons (in Season order) its provider has an id for, or undefined when none has one: the Season `isSeasonMissing` judges. */
export function lastProviderMappedSeason<Season extends { providerSeasonId: string | null }>(seasons: ReadonlyArray<Season>): Season | undefined {
  return seasons.filter((season) => season.providerSeasonId !== null).at(-1);
}

/**
 * Whether a slot its provider places by date window still needs its dates (#2012, #1924): it has
 * no window, or only a tentative one. Read only for a Season the sync reads (`seasonsToSync`): an
 * open or upcoming one.
 */
export function slotNeedsDates(slot: { placedByWindow: boolean; window: SlotWindow | null }): boolean {
  return slot.placedByWindow && (slot.window === null || slot.window.status === SlotWindowStatus.TENTATIVE);
}

/** A Season with at least one slot that needs its dates, and how many of its slots do. */
export interface SeasonNeedingDates {
  sportLeagueSeasonId: string;
  name: string;
  slotsNeedingDates: number;
}

/** The slots of a league's Seasons that still need their dates, counted where the Season list shows them. */
export interface SlotDatesNeeded {
  slotIds: ReadonlySet<string>;
  /** How many slots of each competition need dates, by competition id; one with none is left out. */
  countByCompetition: ReadonlyMap<string, number>;
  /** The Seasons with such a slot (#4402), in the order given. */
  seasons: readonly SeasonNeedingDates[];
}

/** Which slots of `seasons` still need their dates: `slotNeedsDates`, for the Seasons the events sync reads. */
export function slotDatesNeededOf(seasons: readonly SportLeagueSeasonDetail[]): SlotDatesNeeded {
  const slotIds = new Set<string>();
  const countByCompetition = new Map<string, number>();
  const needing: SeasonNeedingDates[] = [];
  for (const season of seasons) {
    if (!season.readBySync) continue;
    let slotsNeedingDates = 0;
    for (const competition of season.phases.flatMap((phase) => phase.competitions)) {
      const slots = competition.slots.filter(slotNeedsDates);
      if (slots.length === 0) continue;
      slots.forEach((slot) => slotIds.add(slot.id));
      countByCompetition.set(competition.id, slots.length);
      slotsNeedingDates += slots.length;
    }
    if (slotsNeedingDates > 0) needing.push({ sportLeagueSeasonId: season.id, name: season.name, slotsNeedingDates });
  }
  return { slotIds, countByCompetition, seasons: needing };
}

const byPhase = compareByEnumOrder(LeaguePhaseOrder);

/** What the play order of a Season's slots reads. */
type SeasonSlotOrderFields = Pick<SportLeagueSeasonSlot, 'startsAt' | 'slotKind' | 'weekNumber' | 'key' | 'isTestData' | 'label'>;

/**
 * Slots in play order within a competition: by kind and week number as their definitions are, a
 * TOURNAMENT slot by its start (the PGA's order changes every year; an undated one comes last, by
 * key), and a test slot after its definition's synced slot, by its start (QA holds one per
 * test-data load, #2855; an unscheduled one last) and then its label. The order within a
 * competition of the one play order (`compareInPlayOrder`).
 */
export function compareSeasonSlots(left: SeasonSlotOrderFields, right: SeasonSlotOrderFields): number {
  const byDate = (left.startsAt?.getTime() ?? Number.MAX_SAFE_INTEGER) - (right.startsAt?.getTime() ?? Number.MAX_SAFE_INTEGER);
  const tournaments = left.slotKind === right.slotKind && left.slotKind === SlotKind.TOURNAMENT ? byDate : 0;
  return tournaments
    || compareSlotDefinitions(left, right)
    || Number(left.isTestData) - Number(right.isTestData)
    || byDate
    || (left.label ?? '').localeCompare(right.label ?? '');
}

/**
 * Each Season's previous one in its sport league (#2975): the Season with the next lower
 * championship year, the model's order of Seasons, never their dates. A league's first Season has
 * none, so it is left out. The one rule for "last year's" Season: last year's edition of an event
 * is its slot definition's Season slot there, and a perpetual trophy's run continues through it.
 */
export function previousSeasonIds(seasons: ReadonlyArray<Pick<SportLeagueSeason, 'id' | 'sportLeagueId' | 'championshipYear'>>): Map<string, string> {
  const previous = new Map<string, string>();
  const lastOf = new Map<string, string>();
  for (const season of [...seasons].sort((left, right) => left.championshipYear - right.championshipYear)) {
    const last = lastOf.get(season.sportLeagueId);
    if (last !== undefined) previous.set(season.id, last);
    lastOf.set(season.sportLeagueId, season.id);
  }
  return previous;
}

/**
 * A league's Seasons in their one order, latest first; each Season's phases in play order, each
 * phase's competitions by their order, and each competition's slots in play order.
 */
export function orderSportLeagueSeasons(seasons: readonly SportLeagueSeasonDetail[]): SportLeagueSeasonDetail[] {
  return [...seasons]
    .sort((left, right) => right.startsAt.getTime() - left.startsAt.getTime())
    .map((season) => ({
      ...season,
      providerMappings: [...season.providerMappings].sort((left, right) => left.providerName.localeCompare(right.providerName)),
      phases: [...season.phases]
        .sort((left, right) => byPhase(left.phase, right.phase))
        .map((phase) => ({
          ...phase,
          competitions: [...phase.competitions]
            .sort((left, right) => left.orderIndex - right.orderIndex)
            .map((competition) => ({ ...competition, slots: [...competition.slots].sort(compareSeasonSlots) })),
        })),
    }));
}

/**
 * Whether an event is a test event (#2004, plan §2): it covers a test slot. A league is synced or
 * off, so every other event is one its sync keeps, and the provider wins over an edit to it.
 */
export function isTestEvent(slots: ReadonlyArray<Pick<SportLeagueSeasonSlot, 'isTestData'>>): boolean {
  return slots.some((slot) => slot.isTestData);
}

/**
 * An event's dates from the Season slots it covers (#2004): the earliest slot start and the latest
 * slot end with its precision (#3570, by `latestStart`), the end null while any slot has none. Null
 * when no slot has a start yet, and for an event with no slots (golf, racing and tennis until slice
 * 12), which keeps the feed's dates. The latest end compares instants as stored, so a timed end late
 * on day D counts as later than a day-only end on D (held at 00:00 UTC of D), though the day-only
 * end is read as the end of D.
 */
export function eventDatesFromSlots(
  slots: ReadonlyArray<Pick<SportLeagueSeasonSlot, 'startsAt' | 'endsAt' | 'endsAtPrecision'>>,
): { startDate: Date; end: StartWithPrecision | null } | null {
  const starts = slots.flatMap((slot) => (slot.startsAt === null ? [] : [slot.startsAt.getTime()]));
  if (starts.length === 0) return null;
  const ends = slots.flatMap((slot) => (slot.endsAt === null || slot.endsAtPrecision === null ? [] : [{ at: slot.endsAt, precision: slot.endsAtPrecision }]));
  const end = ends.length < slots.length ? null : latestStart(ends);
  return { startDate: new Date(Math.min(...starts)), end };
}

/** The event covering one or more of a Season's slots, as its own row gives it (#3409). */
export interface SeasonSlotEvent {
  id: string;
  name: EventName;
  status: SportEventStatus;
  /** Its latest automatic release check's outcome: why a draft is still held, or that it released; null until the first check, and after a release by hand. */
  autoReleaseOutcome: AutoReleaseCheckOutcome | null;
}

/** A covering event with its counts, as the Season list sends it (#3409). */
export interface SeasonSlotEventWithCounts extends SeasonSlotEvent {
  /** Contests run on it, across every league: the event owner's count. */
  contestCount: number;
  /** Its findings that need a root admin's action now: the Findings count's rule, by event. */
  openFindingCount: number;
}

/**
 * A league's Seasons as the Season list sends them (#3409): the Seasons, the event covering each
 * slot with its counts (by event id, so an event across several slots is one entry), and each
 * slot's findings needing action (by slot id, a slot with none left out).
 */
export interface SportLeagueSeasonList {
  seasons: SportLeagueSeasonDetail[];
  events: ReadonlyMap<string, SeasonSlotEventWithCounts>;
  openFindingsBySlot: ReadonlyMap<string, number>;
  /** The status moves a root admin is offered on each slot (`offeredSlotStatusMoves`), by slot id. */
  slotStatusMoves: ReadonlyMap<string, readonly AdminSlotStatusTarget[]>;
  /** Why each slot's date window cannot be set now (`slotWindowRefusalOf`), by slot id; null where it can. */
  windowRefusals: ReadonlyMap<string, SlotWindowRefusal | null>;
  /** Which slots still need their dates, and how many each competition and Season has (`slotDatesNeededOf`). */
  datesNeeded: SlotDatesNeeded;
}

/** The schedule states that say a Season's every event is listed (#2644): COMPLETE alone. */
export const COMPLETE_SEASON_SCHEDULE_STATES: readonly SeasonScheduleState[] = [SeasonScheduleState.COMPLETE];

/**
 * Whether a Season's schedule is stated complete (#2644), the feed's statement or a root admin's
 * fill (`SportLeagueSeason.scheduleState`, written only by `SeasonScheduleStateService`). The one
 * test: an all-slots cup crowns only once it holds, an undated slot no event plays is asked about
 * only once it holds (#3505), and until it holds an event may still be made for such a slot. A
 * query asks it as `scheduleState in COMPLETE_SEASON_SCHEDULE_STATES`.
 */
export function isSeasonScheduleComplete(scheduleState: SeasonScheduleState | null): boolean {
  return scheduleState !== null && COMPLETE_SEASON_SCHEDULE_STATES.includes(scheduleState);
}
