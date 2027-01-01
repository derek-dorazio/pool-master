/**
 * Matching a provider's games to Season slots (league model slice 8, #2005; plan §6, §9c). The
 * provider's adapter reduces each game to the place it puts the game in (`ProviderPlace`): a season
 * type and the vendor's own week or round in it (postseason round 3), or a vendor id (a tournament
 * id); the sport league's slot provider mappings say which slot a place is. This is the one
 * matcher: the events sync reads a Season's slots once and matches every provider event's places
 * here. SEASON_PLACE and PROVIDER_CODE mappings, and the Season slots a tournament was linked to by
 * its name (NAME_PATTERN, slice 12, #2011), match by place; a game whose feed names no place for it,
 * or only a week of a feed naming no season type that no mapping names (BALLDONTLIE's college
 * football, #2165), is placed only explicitly (#2349), never by its date: in the slot a root admin
 * confirmed it on (a phase's bowls, a conference title weekend), or in the DATE_WINDOW slot whose
 * window holds it when its teams are seated there (#2012).
 */

import { EventGrouping, ProviderSeasonType, SeasonSlotStatus, SlotProviderMatchType, type MatchFormat, StartPrecision, type SlotKind } from '@poolmaster/contract';
import type { CalendarWeek } from './calendar-weeks';
import type { SlotWindow } from './sport-league-seasons';
import { DAY_MS } from './durations';
import { dayOnlyDay } from './lock-time';
import { seasonSlotDueAt } from './sport-event-status';

/**
 * Where a provider puts a game (#2442), typed and compared whole, never written as text: the season
 * type and the vendor's own week or round in it (SEASON_PLACE; a null place for a season type whose
 * games name none, a play-in), or a vendor id (PROVIDER_CODE: a golf tournament's id).
 */
export type ProviderPlace =
  | { matchType: typeof SlotProviderMatchType.SEASON_PLACE; seasonType: ProviderSeasonType; place: number | null }
  | { matchType: typeof SlotProviderMatchType.PROVIDER_CODE; code: string };

/** A season type and the vendor's week or round in it, without the match type: a SEASON_PLACE row's or finding's columns (#2442). */
export interface ProviderSeasonPlace {
  seasonType: ProviderSeasonType;
  place: number | null;
}

/** A SEASON_PLACE place: the season type, and the vendor's week or round in it where it names one. */
export function seasonPlace(seasonType: ProviderSeasonType, place: number | null = null): ProviderPlace {
  return { matchType: SlotProviderMatchType.SEASON_PLACE, seasonType, place };
}

/** A PROVIDER_CODE place: the vendor's own id for it. */
export function vendorPlace(code: string): ProviderPlace {
  return { matchType: SlotProviderMatchType.PROVIDER_CODE, code };
}

/** Whether two places are the same, compared field by field. */
export function samePlace(one: ProviderPlace, other: ProviderPlace): boolean {
  if (one.matchType === SlotProviderMatchType.SEASON_PLACE) {
    return other.matchType === SlotProviderMatchType.SEASON_PLACE && one.seasonType === other.seasonType && one.place === other.place;
  }
  return other.matchType === SlotProviderMatchType.PROVIDER_CODE && one.code === other.code;
}

/**
 * One place a provider event's games are in, with its games' earliest and latest start. A null
 * place is one game whose feed names no place for it: it is placed only explicitly.
 */
export interface ProviderSlotPlay {
  place: ProviderPlace | null;
  startsAt: Date;
  /** How precisely the feed states `startsAt` (#3097): DATE when its earliest game is a day only. */
  startsAtPrecision: StartPrecision;
  endsAt: Date;
  /** How precisely the feed states `endsAt` (#3570): DATE when it is a last day only (a tournament's `end_date`). */
  endsAtPrecision: StartPrecision;
  /**
   * A game with no place: the provider's feed ids of the teams playing it. A window takes its dates
   * from it, and is confirmed by it, only when every one is on the event's field (#2012).
   */
  teams?: readonly string[];
  /**
   * The provider's ids for the play's games, where its feed names them: the sync records which
   * slot each game is placed in, so an event playing a slot gets that slot's games (#2154).
   */
  gameIds?: readonly string[];
}

/** A Season slot as the events sync reads it: what it is matched by, who covers it, and who plays it. */
export interface SyncSeasonSlot {
  seasonSlotId: string;
  /** The slot definition the Season slot plays. */
  slotDefinitionId: string;
  /** Its definition's key. */
  key: string;
  /** Its definition's kind: a WEEK slot's event of an EVENT_PER_SLOT competition stores no name (#2314). */
  slotKind: SlotKind;
  /** Its definition's proper name (Rose Bowl), which names the event made for it alone; null for none. */
  slotName: string | null;
  /**
   * The place the league's selected provider mapping names the slot's definition by (a SEASON_PLACE
   * or PROVIDER_CODE mapping); null when that provider has no such mapping for it (a tournament
   * matched by name, a slot placed by its window).
   */
  providerPlace: ProviderPlace | null;
  /**
   * The provider's code for the tournament the Season slot was linked to by its name (#2011): it
   * matches by this code from then on, whatever the tournament is called. Null until linked.
   */
  linkedCode: string | null;
  /** Whether one of the league's active contest templates lists the slot's definition. */
  coveredByTemplate: boolean;
  /** The event that plays it; null while it is free. */
  sportEventId: string | null;
  startsAt: Date | null;
  /** How precise `startsAt` is (#3097); null exactly when it is. */
  startsAtPrecision: StartPrecision | null;
  endsAt: Date | null;
  /** How precise `endsAt` is (#3570); null exactly when it is. */
  endsAtPrecision: StartPrecision | null;
  /**
   * Whether its event has placed a Game with a kickoff in it (#2689): its dates then follow those
   * Games (`SeasonSlotDatesService`), the one source, and the sync's plays date only a slot with none.
   */
  datedByGames: boolean;
  /** The Season competition the slot is in: an event's slots are all of one (#2153). */
  seasonCompetitionId: string;
  /** Whether its competition's slots make one event or one each (#2182). */
  eventGrouping: EventGrouping;
  /**
   * Whether it is a test slot (#2004), which a names-our-keys document reaches by its own id alone
   * (#3290): its event's slots are the ones that one provider event names (`providerEventGroupOf`).
   */
  testSlot: boolean;
  /** Its competition's own proper name, which names the event the sync makes for it; null for none (#2154). */
  competitionName: string | null;
  /**
   * Its competition's own grouping (#3747), which decides who names the event the sync makes for it
   * (`eventNameSourceOf`). The same as `eventGrouping` for a synced slot; a test slot groups as a slot
   * of its own, yet its event is named as its competition's events are.
   */
  competitionGrouping: EventGrouping;
  /**
   * Whether the league's selected provider mapping places the slot by its Season window
   * (DATE_WINDOW, `placesByWindow`'s rule). A REST_OF_PHASE slot is placed by confirmed games,
   * never by window (#2771).
   */
  placedByWindow: boolean;
  /**
   * Whether that mapping is REST_OF_PHASE (#2154): the slot holds the games a root admin confirmed
   * on it (#2349), whoever plays them, and is never placed by window.
   */
  restOfPhase: boolean;
  /** The Season slot's date window, when it is placed by one and the Season has dates for it; null for a slot not placed by window. */
  window: SlotWindow | null;
  /**
   * The slot's week by the one global calendar-week rule (#2142, `calendarWeek`), when the league's
   * selected provider mapping matches its definition by CALENDAR_WEEK and its competition's first
   * game has been read; null otherwise. Computed on each read, never stored.
   */
  calendarWeek: CalendarWeek | null;
  /**
   * Where the slot's competition names a conference (#2052): the provider's feed ids of the teams
   * that hold that conference in the Season, from their Season conference rows. Only a game whose
   * teams are all among them is placed in the slot. Null for a competition with no conference,
   * which takes any game.
   */
  conferenceTeams: ReadonlySet<string> | null;
  /**
   * The provider's ids of the games a root admin confirmed on the slot (#2349): a game with no place
   * is the slot's when one of its ids is here, wherever the feed dates it. Empty for none.
   */
  confirmedGameIds: ReadonlySet<string>;
  /** Where the Season slot stands (#2013): a COMPLETED slot keeps its dates (#2351). */
  status: SeasonSlotStatus;
  /**
   * Whether its definition's games are two sides meeting or a whole field ranked (#2043): a
   * head-to-head event in one slot plays there the rounds its feed states, else one (#2355, #3653).
   */
  matchFormat: MatchFormat;
}

/** A provider event's plays, each matched to its Season slot or left unmatched. */
export interface ProviderSlotMatches<Slot extends SyncSeasonSlot> {
  /**
   * Each slot its plays reach, with the plays that are its own (`games`). `fromGames` says whether
   * it has any: always for a place or a confirmed game; for a DATE_WINDOW slot, only when a game
   * between teams on its field is in its window. The play is
   * then its games, from the first to the last. A DATE_WINDOW slot holding only other games (a
   * bowl between two unseeded schools, or any game before the seeds are placed) still places the
   * event on the slot, so its seeds can be placed, but its play is the window itself: it takes no
   * dates and confirms no window.
   */
  matched: Array<{ slot: Slot; play: ProviderSlotPlay; fromGames: boolean; games: ProviderSlotPlay[] }>;
  /** The plays whose place no mapping includes: not synced, and raised as a finding. */
  unmatched: PlacedSlotPlay[];
  /** The games with no place no slot confirms or seats: not synced, and raised as a finding. */
  unplaced: ProviderSlotPlay[];
  /**
   * Confirmed games whose teams a DATE_WINDOW slot holding them has since seated (#2349): kept on
   * the slot they were confirmed on, never moved, and raised as a finding.
   */
  conflicted: ProviderSlotPlay[];
}

/** A match of a Season slot and the feed ids of the two teams holding it (#2182). */
export interface SlotMatchHolder {
  seasonSlotId: string;
  teamFeedIds: readonly [string, string];
}

/**
 * Places each game whose feed names no place for it, or only the postseason with no round (#3214),
 * by the bracket (#2182): a game between two teams is the match's whose two sides they are, and takes the place of that match's slot. The
 * feed's series playoffs name no round, so their games are placed here, never by counting rounds.
 * The games placed in one slot become its one play, from the first game's start to the last's.
 * A game no match holds yet (a later round's before its winners are advanced), or that two slots'
 * matches would both hold, keeps no place and goes on to be placed by date or left unplaced.
 */
export function placePlaysByBracket(
  plays: readonly ProviderSlotPlay[],
  holders: readonly SlotMatchHolder[],
  slots: readonly SyncSeasonSlot[],
): ProviderSlotPlay[] {
  if (holders.length === 0) return [...plays];
  const placeOf = new Map(slots.flatMap((slot) => (slot.providerPlace === null ? [] : [[slot.seasonSlotId, slot.providerPlace] as const])));
  const holds = (holder: SlotMatchHolder, teams: readonly string[]) =>
    teams.length === 2 && holder.teamFeedIds.every((team) => teams.includes(team)) && teams.every((team) => holder.teamFeedIds.includes(team));
  const left: ProviderSlotPlay[] = [];
  /** The games placed here, by the slot they are placed in: one play a slot, from its first game to its last. */
  const bySlot = new Map<string, { place: ProviderPlace; games: ProviderSlotPlay[] }>();
  for (const play of plays) {
    const teams = play.teams;
    const slotIds = (play.place !== null && !isRoundlessPostseason(play.place)) || teams === undefined
      ? new Set<string>()
      : new Set(holders.flatMap((holder) => (holds(holder, teams) && placeOf.has(holder.seasonSlotId) ? [holder.seasonSlotId] : [])));
    const [slotId, ...otherSlotIds] = slotIds;
    const place = slotId === undefined ? undefined : placeOf.get(slotId);
    if (slotId === undefined || otherSlotIds.length > 0 || place === undefined) left.push(play);
    else bySlot.set(slotId, { place, games: [...(bySlot.get(slotId)?.games ?? []), play] });
  }
  const coded = [...bySlot.values()].map(({ place, games }) => {
    const gameIds = games.flatMap((game) => game.gameIds ?? []);
    // The slot's play is its games' span; their teams were only how it was found.
    const start = earliestStart(games.map((game) => ({ at: game.startsAt, precision: game.startsAtPrecision })));
    const end = latestStart(games.map((game) => ({ at: game.endsAt, precision: game.endsAtPrecision })));
    return {
      place,
      startsAt: start.at,
      startsAtPrecision: start.precision,
      endsAt: end.at,
      endsAtPrecision: end.precision,
      ...(gameIds.length > 0 && { gameIds }),
    };
  });
  return [...left, ...coded].sort((one, other) => one.startsAt.getTime() - other.startsAt.getTime());
}

/**
 * A date window's end is a stated, exclusive instant (`SlotWindow.endsAt`, set by migration or a root
 * admin), never a day (#3570): a slot placed by its window ends at that instant.
 */
const WINDOW_END_PRECISION = StartPrecision.DATE_TIME;

/**
 * Matches each play to the Season slot whose SEASON_PLACE or PROVIDER_CODE mapping names its
 * place, or that a tournament of that vendor id was linked to by name. A place names at most one
 * slot (the mappings' unique keys), so a match is never ambiguous.
 *
 * A game with no place is placed only explicitly, never by its date (#2349). A game a root admin
 * confirmed on a slot (`confirmedGameIds`) is that slot's, wherever the feed dates it; a confirmed
 * game a DATE_WINDOW slot has since seated stays where it was confirmed and is `conflicted`. Any
 * other game goes to the DATE_WINDOW slot whose window holds its start (`from` inclusive, `to`
 * exclusive; those windows do not overlap) only when its teams are all on the slot's field
 * (`fieldOf`: the feed ids of the field its event has, empty before its seeds are placed). A window
 * holding only other games still places its event on the slot, so its seeds can be placed, and
 * those games are `unplaced`. A REST_OF_PHASE slot's window places nothing: it only proposes games
 * to a root admin. A slot's own games are one play, from the earliest start to the latest.
 *
 * A slot whose competition names a conference (#2052) takes only a game whose teams all hold that
 * conference in the Season (`conferenceTeams`): a confirmed game, or a placed play that names its
 * teams, with another conference's team is unplaced. A placed play that names no teams (a
 * week of games) is its place's to place.
 * A game with no place whose start only windows of conference competitions hold, neither of whose
 * teams holds any of their conferences (another conference's tournament), is left out: neither
 * placed nor unplaced (#2155).
 *
 * A regular-season game (#2142) goes to the CALENDAR_WEEK slot whose week holds its start, after
 * every placement above: a game with no place that no window holds, or one the feed marks as the
 * regular season without a week of its own (`seasonPlace(REGULAR_SEASON)`) that no mapping names.
 * A game the feed marks as the postseason (#3214) is never dated into a week, even before its
 * bracket is seated: one no match holds yet is unplaced, and is placed on a later sync.
 * DATE_WINDOW slots always win, and no game whose start any date window holds is dated into a week,
 * whatever its conference or seat, so a tournament game is never in a week even when a late opener
 * pushes the last week into a tournament's days. Such a game is reported, unplaced or unmatched.
 */
export function matchProviderSlots<Slot extends SyncSeasonSlot>(
  plays: readonly ProviderSlotPlay[],
  slots: readonly Slot[],
  fieldOf: (slot: Slot) => ReadonlySet<string> = () => new Set(),
): ProviderSlotMatches<Slot> {
  const slotAt = (place: ProviderPlace) => slots.find((slot) => (slot.providerPlace !== null && samePlace(slot.providerPlace, place))
    || (slot.linkedCode !== null && samePlace(vendorPlace(slot.linkedCode), place)));
  const byDate = slots.flatMap((slot) => (slot.window === null || slot.restOfPhase ? [] : [{ slot, window: slot.window }]));
  // A day any date window holds is never a week's, whatever its conference: a week that reaches
  // into a tournament's days (a late opener) still never takes its games, seated or not.
  const inWeek = (play: ProviderSlotPlay) => (byDate.some(({ window }) => play.startsAt >= window.startsAt && play.startsAt < window.endsAt) ? undefined : slots.find((slot) => slot.calendarWeek !== null
    && play.startsAt >= slot.calendarWeek.startsAt && play.startsAt < slot.calendarWeek.endsAt && inConference(slot, play.teams ?? [])));
  const holding = (play: ProviderSlotPlay) => ({ slot, window }: { slot: Slot; window: SlotWindow }) =>
    play.startsAt >= window.startsAt && play.startsAt < window.endsAt && inConference(slot, play.teams ?? []);
  const confirmedOn = (play: ProviderSlotPlay) => slots.find((slot) => (play.gameIds ?? []).some((gameId) => slot.confirmedGameIds.has(gameId)));
  const matches: ProviderSlotMatches<Slot> = { matched: [], unmatched: [], unplaced: [], conflicted: [] };
  /** Each slot a game with no place reaches, with the games that are its own. */
  const byWindow = new Map<Slot, { window: SlotWindow | null; games: ProviderSlotPlay[] }>();
  const placeIn = (found: { slot: Slot; window: SlotWindow | null }, own: ProviderSlotPlay | null) => {
    const placed = byWindow.get(found.slot) ?? { window: found.window, games: [] };
    if (own !== null) placed.games.push(own);
    byWindow.set(found.slot, placed);
  };
  /**
   * A game at its slot's mapped place: the slot's one match holds every such game, its play from the
   * first to the last at that place. A feed that lists each game at its week (#2165) sends a week of
   * several games; the slot still has one event.
   */
  const matchAtPlace = (slot: Slot, play: ProviderSlotPlay) => {
    const held = matches.matched.find((each) => each.slot === slot);
    if (held === undefined) {
      matches.matched.push({ slot, play, fromGames: true, games: [play] });
      return;
    }
    held.games.push(play);
    const span = spanOf(held.games);
    if (span !== null) held.play = { ...span, place: play.place };
  };
  for (const play of plays) {
    const slot = play.place === null ? undefined : slotAt(play.place);
    // A feed week no mapping names, from a feed that names no season type (#2165), is placed below as
    // a game with no place is: its week 15 may be a title game, its week 17 a playoff round. So is a
    // postseason game with no round no mapping names (#3214), but never into a week.
    if (play.place !== null && !(slot === undefined && (isWholeSeasonWeek(play.place) || isRoundlessPostseason(play.place)))) {
      const week = slot === undefined && isWeeklessRegularSeason(play.place) ? inWeek(play) : undefined;
      if (week !== undefined) placeIn({ slot: week, window: null }, play);
      else if (slot === undefined) matches.unmatched.push({ ...play, place: play.place });
      else if (play.teams !== undefined && !inConference(slot, play.teams)) matches.unplaced.push(play);
      else matchAtPlace(slot, play);
      continue;
    }
    const dated = byDate.find(holding(play));
    const onField = dated !== undefined && play.teams !== undefined && play.teams.length > 0 && play.teams.every((team) => fieldOf(dated.slot).has(team));
    const confirmed = confirmedOn(play);
    if (confirmed !== undefined) {
      // A root admin's placement stands: a seat that would take it too is reported, never obeyed.
      if (!inConference(confirmed, play.teams ?? [])) matches.unplaced.push(play);
      else placeIn({ slot: confirmed, window: confirmed.window }, play);
      if (dated !== undefined && dated.slot !== confirmed) {
        // The window still places its event on its slot, as one holding only other games does.
        placeIn(dated, null);
        if (onField) matches.conflicted.push(play);
      }
      continue;
    }
    if (dated !== undefined && onField) {
      placeIn(dated, play);
      continue;
    }
    // A game of conferences no competition here plays (another conference's tournament in the same
    // days): not this league's to place, so it is left out rather than reported unplaced (#2155).
    if (dated === undefined && ofNoConferenceHere(play, byDate)) continue;
    const week = dated === undefined && !isRoundlessPostseason(play.place) ? inWeek(play) : undefined;
    if (week !== undefined) {
      placeIn({ slot: week, window: null }, play);
      continue;
    }
    // A window holding only other teams' games still places its event on the slot, so its seeds can be placed.
    if (dated !== undefined) placeIn(dated, null);
    matches.unplaced.push(play);
  }
  for (const [slot, { window, games }] of byWindow) {
    const span = spanOf(games);
    if (span !== null) matches.matched.push({ slot, play: span, fromGames: true, games });
    // A window with none of its own games: the window states only its days, so its start is a day
    // (DATE), and the slot's start time is missing until a game of its own is placed (#3097).
    else if (window !== null) matches.matched.push({ slot, play: { place: null, startsAt: window.startsAt, startsAtPrecision: StartPrecision.DATE, endsAt: window.endsAt, endsAtPrecision: WINDOW_END_PRECISION }, fromGames: false, games });
  }
  return matches;
}

/**
 * Whether a place is a week of a feed that names no season type (#2165): when no mapping names it,
 * the game is placed as one with no place is, since the feed cannot say whether it is the regular
 * season or the postseason. A place with a season type no mapping names stays unmatched.
 */
export function isWholeSeasonWeek(place: ProviderPlace): boolean {
  return place.matchType === SlotProviderMatchType.SEASON_PLACE && place.seasonType === ProviderSeasonType.WHOLE_SEASON;
}

/**
 * Whether a place is the feed's postseason with no round of its own (#3214): a series league's game,
 * which its bracket places by the match its two teams hold. When no mapping names it, it is placed as
 * a game with no place is, except that it is never dated into a week: the postseason may start in the
 * last regular-season week (the NHL and WNBA 2025 playoffs did), and the feed's mark says which it is.
 */
export function isRoundlessPostseason(place: ProviderPlace | null): boolean {
  return place !== null && place.matchType === SlotProviderMatchType.SEASON_PLACE && place.seasonType === ProviderSeasonType.POSTSEASON && place.place === null;
}

/** Whether a place is the feed's regular season with no week or round of its own: a daily-schedule league's game. */
function isWeeklessRegularSeason(place: ProviderPlace): boolean {
  return place.matchType === SlotProviderMatchType.SEASON_PLACE && place.seasonType === ProviderSeasonType.REGULAR_SEASON && place.place === null;
}

/**
 * Whether a game with named teams falls only in windows of competitions that each name a conference
 * neither of its teams holds this Season: some window holds its start, and none takes either team.
 */
function ofNoConferenceHere(play: ProviderSlotPlay, byDate: ReadonlyArray<{ slot: SyncSeasonSlot; window: SlotWindow }>): boolean {
  const teams = play.teams ?? [];
  if (teams.length === 0) return false;
  const onDate = byDate.filter(({ window }) => play.startsAt >= window.startsAt && play.startsAt < window.endsAt);
  return onDate.length > 0 && onDate.every(({ slot }) => slot.conferenceTeams !== null && !teams.some((team) => slot.conferenceTeams?.has(team) === true));
}

/** Whether the slot takes a game between these teams: any game, unless its competition names a conference. */
function inConference(slot: SyncSeasonSlot, teams: readonly string[]): boolean {
  const { conferenceTeams } = slot;
  return conferenceTeams === null || (teams.length > 0 && teams.every((team) => conferenceTeams.has(team)));
}

/** Games as one play, from the earliest start to the latest; null for none. */
function spanOf(games: readonly ProviderSlotPlay[]): ProviderSlotPlay | null {
  if (games.length === 0) return null;
  const start = earliestStart(games.map((game) => ({ at: game.startsAt, precision: game.startsAtPrecision })));
  const end = latestStart(games.map((game) => ({ at: game.endsAt, precision: game.endsAtPrecision })));
  return { place: null, startsAt: start.at, startsAtPrecision: start.precision, endsAt: end.at, endsAtPrecision: end.precision };
}

/**
 * The earliest of some starts (#3097), with its precision: a day only when the earliest is (stored
 * at 00:00 UTC, so a game played any time that day may start first). On a tie a time of day wins.
 */
export function earliestStart(starts: readonly StartWithPrecision[]): StartWithPrecision {
  const [first, ...rest] = starts;
  if (first === undefined) throw new Error('earliestStart needs a start');
  return rest.reduce((earliest, start) => {
    const before = start.at.getTime() - earliest.at.getTime();
    return before < 0 || (before === 0 && start.precision === StartPrecision.DATE_TIME) ? start : earliest;
  }, first);
}

/**
 * The latest of several starts or ends with their precisions (#3570), as a slot's end takes its
 * Games' latest: by stored instant, a timed one winning a tie, as `earliestStart` does. A day-only
 * one is compared by its stored day; it is read as a time only through `seasonSlotEndsBy`.
 */
export function latestStart(starts: readonly StartWithPrecision[]): StartWithPrecision {
  const [first, ...rest] = starts;
  if (first === undefined) throw new Error('latestStart needs at least one start');
  return rest.reduce((latest, start) => {
    const after = start.at.getTime() - latest.at.getTime();
    return after > 0 || (after === 0 && start.precision === StartPrecision.DATE_TIME) ? start : latest;
  }, first);
}

/** What a slot's games do to its dates (`slotDatesChange`). */
export type SlotDatesChange =
  /** The slot takes the play's span. */
  | { kind: 'MOVE'; startsAt: Date; startsAtPrecision: StartPrecision; endsAt: Date; endsAtPrecision: StartPrecision }
  /** A COMPLETED slot keeps its dates although a game of its falls outside them: a root admin's finding. */
  | { kind: 'CHANGED_AFTER_COMPLETED' };

/**
 * Whether an end is no later than another (#3570): by their stored days when either is a day only (a
 * day names its whole day, which no zone-free reader can turn into a time), else by instant.
 */
function endsWithin(end: StartWithPrecision, bound: StartWithPrecision): boolean {
  if (end.precision === StartPrecision.DATE || bound.precision === StartPrecision.DATE) return storedDay(end.at) <= storedDay(bound.at);
  return end.at <= bound.at;
}

/** The calendar day a stored instant falls on in UTC: the day a day-only value names. */
function storedDay(at: Date): number {
  return Math.floor(at.getTime() / DAY_MS);
}

/**
 * A slot's dates from its games (#2003, #2005): the play's earliest and latest start, or null when
 * the slot already has them. A COMPLETED slot is final (#2013, #2351): it keeps its dates, and a
 * game the feed still places in it outside them is reported rather than moving it. Otherwise the
 * start is the feed's, honestly, both ways, even once it has passed: the slot's lock, not its start,
 * closes its picks, and a passed lock never moves (#3078).
 */
export function slotDatesChange(slot: Pick<SyncSeasonSlot, 'startsAt' | 'startsAtPrecision' | 'endsAt' | 'endsAtPrecision' | 'status'>, play: Pick<ProviderSlotPlay, 'startsAt' | 'startsAtPrecision' | 'endsAt' | 'endsAtPrecision'>): SlotDatesChange | null {
  if (slot.status === SeasonSlotStatus.COMPLETED) {
    // A COMPLETED slot always has dates, its games' once played; one without any has every game
    // outside it, and is reported on every sync until a root admin looks at it.
    const inside = slot.startsAt !== null && slot.endsAt !== null && play.startsAt >= slot.startsAt
      && endsWithin({ at: play.endsAt, precision: play.endsAtPrecision }, { at: slot.endsAt, precision: slot.endsAtPrecision ?? StartPrecision.DATE_TIME });
    return inside ? null : { kind: 'CHANGED_AFTER_COMPLETED' };
  }
  const same = slot.startsAt?.getTime() === play.startsAt.getTime() && slot.startsAtPrecision === play.startsAtPrecision
    && slot.endsAt?.getTime() === play.endsAt.getTime() && slot.endsAtPrecision === play.endsAtPrecision;
  return same ? null : { kind: 'MOVE', startsAt: play.startsAt, startsAtPrecision: play.startsAtPrecision, endsAt: play.endsAt, endsAtPrecision: play.endsAtPrecision };
}

/**
 * A play's end kept no earlier than a timed start it takes (#2781, #3570): a one-day play whose start
 * is now a time ends at that time, a timed end; any later end stands as it came.
 */
function endNotBefore(play: Pick<ProviderSlotPlay, 'endsAt' | 'endsAtPrecision'>, startsAt: Date): Pick<ProviderSlotPlay, 'endsAt' | 'endsAtPrecision'> {
  return play.endsAt < startsAt ? { endsAt: startsAt, endsAtPrecision: StartPrecision.DATE_TIME } : { endsAt: play.endsAt, endsAtPrecision: play.endsAtPrecision };
}

/**
 * A provider's play for a slot, keeping the slot's timed start against a day-only play on the same
 * date (#2781): the events sync asks its provider for timed starts only until a slot is due
 * (`timedStartCodes`), so a feed that told the time sends only the day again after. A feed dates an
 * event by its venue's calendar, not the league's, so the date is read in any zone
 * (`dayOnlyDay(...).anywhere`): an event in Japan for a league on US Eastern tees off on the
 * fed Thursday though it is Wednesday in the league's zone. A day-only play whose date cannot hold
 * the timed start in any zone is a move and stands, so the slot is missing its time again; a move of
 * one day whose new date's far-east morning still holds the tee time is read as no move, since the
 * feed's day cannot tell the two apart. The
 * sync's plays alone: a slot's Games date it as they are.
 */
export function playKeepingTimedStart<Play extends Pick<ProviderSlotPlay, 'startsAt' | 'startsAtPrecision' | 'endsAt' | 'endsAtPrecision'>>(
  slot: Pick<SyncSeasonSlot, 'startsAt' | 'startsAtPrecision'>,
  play: Play,
  timeZone: string,
): Play {
  if (slot.startsAt === null || slot.startsAtPrecision !== StartPrecision.DATE_TIME || play.startsAtPrecision !== StartPrecision.DATE) return play;
  const { anywhere } = dayOnlyDay(play.startsAt, timeZone);
  const sameDate = slot.startsAt.getTime() >= anywhere.begins.getTime() && slot.startsAt.getTime() < anywhere.ends.getTime();
  return sameDate ? { ...play, startsAt: slot.startsAt, startsAtPrecision: StartPrecision.DATE_TIME, ...endNotBefore(play, slot.startsAt) } : play;
}

/**
 * A provider's play for a slot whose start a root admin filled (#3498): the fill's start stands,
 * a time of day, while the feed sends none or a day only (`decideAutoWrite` keeps it), and the
 * play's end is kept no earlier than it, as a timed start's is (`playKeepingTimedStart`).
 */
export function playKeepingFilledStart<Play extends Pick<ProviderSlotPlay, 'startsAt' | 'startsAtPrecision' | 'endsAt' | 'endsAtPrecision'>>(play: Play, filled: Date): Play {
  return { ...play, startsAt: filled, startsAtPrecision: StartPrecision.DATE_TIME, ...endNotBefore(play, filled) };
}

/** A Season slot's start as a provider times it (#2781): the earliest moment its play begins, for the code it names the slot by. */
export interface ProviderTimedStart {
  code: string;
  startsAt: Date;
}

/** The code a provider names a Season slot by: the tournament it was linked to by name, or its PROVIDER_CODE mapping's; null for none. */
function slotProviderCode(slot: Pick<SyncSeasonSlot, 'linkedCode' | 'providerPlace'>): string | null {
  if (slot.linkedCode !== null) return slot.linkedCode;
  return slot.providerPlace?.matchType === SlotProviderMatchType.PROVIDER_CODE ? slot.providerPlace.code : null;
}

/**
 * The codes of the slots the events sync asks its provider to time (#2781): those in the field
 * window, the next slots to come due (the field sync's "close enough to read its field"), while
 * they are not yet due by the one rule (`seasonSlotDueAt` in the league's `timeZone`). A slot
 * already due, or past the next, is never asked for, so a provider is read for a timed start only
 * until play is expected, and asked again each sync, since a first tee time can still move.
 */
export function timedStartCodes(
  slots: ReadonlyArray<Pick<SyncSeasonSlot, 'status' | 'startsAt' | 'startsAtPrecision' | 'linkedCode' | 'providerPlace'>>,
  timeZone: string,
  now: Date,
): string[] {
  const waiting = slots.flatMap((slot) => {
    if (slot.status !== SeasonSlotStatus.SCHEDULED) return [];
    const dueAt = seasonSlotDueAt(slot, timeZone);
    return dueAt === null || dueAt.getTime() <= now.getTime() ? [] : [{ slot, dueAt: dueAt.getTime() }];
  });
  if (waiting.length === 0) return [];
  const next = Math.min(...waiting.map(({ dueAt }) => dueAt));
  const codes = waiting.flatMap(({ slot, dueAt }) => {
    const code = dueAt === next ? slotProviderCode(slot) : null;
    return code === null ? [] : [code];
  });
  return [...new Set(codes)];
}

/**
 * A play with the timed start its provider sent for its code (#2781): a day-only play whose place
 * names a code with a timed start takes that start, as DATE_TIME, and an end no earlier than it.
 * Any other play is as it came.
 */
export function withTimedStart<Play extends ProviderSlotPlay>(play: Play, timedStarts: ReadonlyMap<string, Date>): Play {
  if (play.startsAtPrecision !== StartPrecision.DATE || play.place?.matchType !== SlotProviderMatchType.PROVIDER_CODE) return play;
  const startsAt = timedStarts.get(play.place.code);
  if (startsAt === undefined) return play;
  // A one-day play's end is its day as fed, which a tee time that day falls after.
  return { ...play, startsAt, startsAtPrecision: StartPrecision.DATE_TIME, ...endNotBefore(play, startsAt) };
}

/**
 * A Game's kickoff as stored (#2689): Game 1's is its match's, which the game slate keeps current
 * (`SportEventRoundMatch.scheduledDate`); a later game of a series keeps its own. Null when unknown.
 */
export function gameKickoffOf(game: { gameNumber: number; scheduledDate: Date | null }, match: { scheduledDate: Date | null }): Date | null {
  return game.gameNumber === 1 ? match.scheduledDate : game.scheduledDate;
}

/** A stored start with how precise the feed sent it (#3068). */
export interface StartWithPrecision {
  at: Date;
  precision: StartPrecision;
}

/**
 * A Game's kickoff with its precision (#3068), read where `gameKickoffOf` is: Game 1's is its
 * match's, a later game of a series keeps its own. Null when unknown. A DATE kickoff is a day the
 * feed has not set the time of: it is missing its time, and never late.
 */
export function gameKickoffWithPrecisionOf(
  game: { gameNumber: number; scheduledDate: Date | null; scheduledDatePrecision: StartPrecision | null },
  match: { scheduledDate: Date | null; scheduledDatePrecision: StartPrecision | null },
): StartWithPrecision | null {
  const owner = game.gameNumber === 1 ? match : game;
  if (owner.scheduledDate === null || owner.scheduledDatePrecision === null) return null;
  return { at: owner.scheduledDate, precision: owner.scheduledDatePrecision };
}

/**
 * A slot's dates from its placed Games (#2689): the earliest and the latest kickoff, as the events
 * sync dates a slot from its plays (`slotDatesChange`). Null when no Game has a kickoff yet. The
 * season repository's `DATED_GAME_WHERE` restates "has a kickoff" in Prisma for the events sync,
 * so a change to `gameKickoffOf` changes it too.
 */
export function slotDatesFromKickoffs(kickoffs: readonly (StartWithPrecision | null)[]): { startsAt: Date; startsAtPrecision: StartPrecision; endsAt: Date; endsAtPrecision: StartPrecision } | null {
  const starts = kickoffs.filter((kickoff): kickoff is StartWithPrecision => kickoff !== null);
  if (starts.length === 0) return null;
  const start = earliestStart(starts);
  const end = latestStart(starts);
  return { startsAt: start.at, startsAtPrecision: start.precision, endsAt: end.at, endsAtPrecision: end.precision };
}

/**
 * The plays dated outside their Season's span (#2012): a game before the Season starts or after
 * it ends. Each is still written; the sync raises one WARNING for it, since a span that misses a
 * game is a Season row to fix, not a game to drop.
 */
export function playsOutsideSeason<Play extends ProviderSlotPlay>(
  plays: readonly Play[],
  season: { startsAt: Date; endsAt: Date },
): Play[] {
  return plays.filter((play) => play.startsAt < season.startsAt || play.endsAt > season.endsAt);
}

/**
 * A tournament name as NAME_PATTERN mappings hold it (#2011, plan §6 item 2): lower case, with any
 * year and anything from "presented by" on removed, and its spaces collapsed. "The 2027 Memorial
 * Tournament presented by Workday" and "the Memorial Tournament" are the same name.
 */
function normalizeSlotName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\bpresented by\b.*$/u, '')
    .replace(/\b(?:19|20)\d{2}\b/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** A NAME_PATTERN mapping: the slot definition a normalized tournament name places a tournament on. */
export interface SlotNamePattern {
  slotDefinitionId: string;
  pattern: string;
}

/** A provider event whose plays no mapping placed, by its name and its first play. */
export interface UnplacedProviderEvent {
  name: string;
  /** A play its feed names a vendor id for: a game with none is placed by date window, never by name. */
  play: VendorCodedSlotPlay;
}

/** A play whose feed names its place. */
export type PlacedSlotPlay = ProviderSlotPlay & { place: ProviderPlace };

/** A play whose feed names its place by a vendor id (a tournament's): the only kind a name can link. */
export type VendorCodedSlotPlay = ProviderSlotPlay & { place: Extract<ProviderPlace, { matchType: typeof SlotProviderMatchType.PROVIDER_CODE }> };

/** Where a tournament's name placed it, or why it placed it nowhere. */
type SlotNamePlacement =
  /** One pattern matched and the Season already has that definition's slot, still unlinked: link it. */
  | { outcome: 'LINK'; seasonSlotId: string; play: VendorCodedSlotPlay; name: string }
  /** One pattern matched and the Season has no slot of that definition yet: add it, linked. */
  | { outcome: 'CREATE'; slotDefinitionId: string; play: VendorCodedSlotPlay; name: string; normalizedName: string }
  /** No pattern matched: nothing is created, and a finding offers "link to existing". */
  | { outcome: 'UNMATCHED'; normalizedName: string; name: string }
  /**
   * More than one definition's pattern matched, or the one it matched is already linked to another
   * tournament this Season: nothing is linked, and an ERROR finding is raised.
   */
  | { outcome: 'AMBIGUOUS'; normalizedName: string; name: string };

/**
 * Places each tournament no mapping placed by its normalized name (#2011): the one matcher for
 * NAME_PATTERN mappings, for leagues whose provider mapping has any. Name matching happens only
 * here, for a tournament the feed gives no better key for, and once linked it matches by its vendor id
 * (`matchProviderSlots`). Two tournaments of one slate whose names match one definition: the first
 * is placed and the second is ambiguous, since a Season slot takes one tournament.
 */
export function placeSlotsByName(
  events: readonly UnplacedProviderEvent[],
  slots: readonly SyncSeasonSlot[],
  patterns: readonly SlotNamePattern[],
): SlotNamePlacement[] {
  const definitionsByPattern = new Map<string, Set<string>>();
  for (const { pattern, slotDefinitionId } of patterns) {
    definitionsByPattern.set(pattern, (definitionsByPattern.get(pattern) ?? new Set()).add(slotDefinitionId));
  }
  const slotByDefinition = new Map(slots.map((slot) => [slot.slotDefinitionId, slot]));
  const claimed = new Set(slots.flatMap((slot) => (slot.linkedCode === null ? [] : [slot.slotDefinitionId])));
  return events.map(({ name, play }): SlotNamePlacement => {
    const normalizedName = normalizeSlotName(name);
    const definitions = [...(definitionsByPattern.get(normalizedName) ?? [])];
    const [slotDefinitionId, ...otherDefinitions] = definitions;
    if (slotDefinitionId === undefined) return { outcome: 'UNMATCHED', normalizedName, name };
    if (otherDefinitions.length > 0 || claimed.has(slotDefinitionId)) return { outcome: 'AMBIGUOUS', normalizedName, name };
    claimed.add(slotDefinitionId);
    const slot = slotByDefinition.get(slotDefinitionId);
    return slot === undefined
      ? { outcome: 'CREATE', slotDefinitionId, play, name, normalizedName }
      : { outcome: 'LINK', seasonSlotId: slot.seasonSlotId, play, name };
  });
}

/**
 * The Season slots that make one event together (#2182), by an id they share: the slot's Season
 * competition when its slots make one event, or the slot itself when each is an event of its own.
 * A test slot is an event group of its own here; one provider event's test slots are grouped by
 * `providerEventGroupOf`.
 */
export function eventGroupOf(slot: Pick<SyncSeasonSlot, 'eventGrouping' | 'seasonCompetitionId' | 'seasonSlotId'>): string {
  return slot.eventGrouping === EventGrouping.EVENT_PER_SLOT ? slot.seasonSlotId : slot.seasonCompetitionId;
}

/**
 * The event groups of the slots one provider event matched (#3290): `eventGroupOf`, except that
 * every test slot it matched is one group, the event its document states by those slots' ids, keyed
 * by the first of them by id. A synced slot keeps its own group, so no test slot joins a synced event.
 */
export function providerEventGroupOf(matched: ReadonlyArray<Pick<SyncSeasonSlot, 'eventGrouping' | 'seasonCompetitionId' | 'seasonSlotId' | 'testSlot'>>): (slot: Pick<SyncSeasonSlot, 'eventGrouping' | 'seasonCompetitionId' | 'seasonSlotId' | 'testSlot'>) => string {
  const testGroup = matched.filter((slot) => slot.testSlot).map((slot) => slot.seasonSlotId).sort()[0];
  return (slot) => (slot.testSlot && testGroup !== undefined ? testGroup : eventGroupOf(slot));
}

/** The most games one Season slot holds, and so the most one confirmation of its games names (#2349). */
export const SLOT_GAMES_MAX = 200;

/**
 * The match types under which a Season slot is placed by confirmed games, never by its window
 * (#2349, #2375): a bowl or a conference title game. The Season read (`placedByConfirmedGames`),
 * the sync's slot list (`restOfPhase`), the slot games read (`confirmable`) and the event field load
 * (its placed games, #2771) all ask it.
 */
export const CONFIRMED_GAMES_MATCH_TYPES: readonly SlotProviderMatchType[] = [SlotProviderMatchType.REST_OF_PHASE];

/** Whether a slot definition's provider mapping of this match type places the slot by confirmed games. */
export function placesByConfirmedGames(matchType: SlotProviderMatchType): boolean {
  return CONFIRMED_GAMES_MATCH_TYPES.includes(matchType);
}

/**
 * The match types under which a Season slot's games are placed by its date window (#2012): the
 * window is what a root admin sets on it (#2149). The Season read (`placedByWindow`), the sync's
 * slot list (`placedByWindow`, which SLOT_DATES_NEEDED reads, #2771), the feed scope and the window
 * write ask it.
 */
export const WINDOW_PLACED_MATCH_TYPES: readonly SlotProviderMatchType[] = [SlotProviderMatchType.DATE_WINDOW];

/** Whether a slot definition's provider mapping of this match type places the slot by its date window. */
export function placesByWindow(matchType: SlotProviderMatchType): boolean {
  return WINDOW_PLACED_MATCH_TYPES.includes(matchType);
}

/** The match types whose rows name a place. */
export const PLACE_MATCH_TYPES: readonly SlotProviderMatchType[] = [SlotProviderMatchType.SEASON_PLACE, SlotProviderMatchType.PROVIDER_CODE];
