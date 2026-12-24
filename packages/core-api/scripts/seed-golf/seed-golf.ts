/**
 * Loads a test data file (sport-data-file.ts) into a running PoolMaster through its admin
 * API: the sport leagues, players, events and fields a commissioner would otherwise type.
 *
 * Data goes in through the same root-admin endpoints the Manage screens use, so every rule
 * they apply applies here too and nothing writes the database behind the service's back.
 * Every file is test data (#1850), so it stays out of migrations (reference data only goes
 * there) and loads only into a local or QA site: real events and fields come from the provider
 * sync. A player carrying a provider's feed id is the participant that id is mapped to, or the
 * id is bound to the one the run finds or creates, so the sync and the test data share it.
 *
 * Re-entrant: each run compares the file with the site and fills in what differs. A missing
 * sport league, player, event or field entry is added, and a stored event is found by its name
 * alone. A draft event's venue and location that differ are updated (its dates are its test
 * slots'); a field entry's ranking and seed are set; a player the file drops from a field is
 * marked withdrawn, never removed. A released event is never loaded again: its results go in
 * as its games are played (catchUpTestEvents). A player's existing league ranking is left alone,
 * so a hand edit survives. Running the same file twice reports everything as a skip. A dry run
 * reads the site and reports the same rows without writing.
 *
 * What a run may change is limited by the file's `scope.contents`: a file without SCHEDULE
 * never edits an event, so a file with just next week's fields cannot rewrite the schedule.
 *
 * A test seed (a file with RESULTS) adds the made-up parts: its dates move forward by whole
 * weeks so the first event starts at least a week after the run, and each event that is
 * still a draft gets odds, tiers, prices and stored scores and is released for contests (a
 * week's postponed games are cancelled before its results go in; a race's finishing order goes in after release, as the admin's
 * official result). A
 * draft that an earlier run stopped part-way through is finished the same way.
 *
 * A file with BRACKET in its contents also loads each event's bracket, after its field. A draft's
 * bracket that differs anywhere is loaded whole again, as the admin's Load bracket does.
 *
 * A test slate (isTestSlate) fills the field of one event already on the site, named by the
 * run, with the slate's players in file order; it never creates a sport league or an event.
 * It is re-entrant the same way, unless the run asks to replace the field: then every field
 * row the slate does not list is removed, and one a contest entry has picked is withdrawn
 * instead, because removing it would break that entry.
 */

import { BackgroundJobStatus, BackgroundJobType, describeMatchPlace, findSportRow, isAtPlace, MatchPlaceMap, matchPlaceOf, MatchStatus, ParticipantType, PlayInOutcome, ProviderCode, ProviderSyncKind, ScoringFamily, SlotKind, StartPrecision, type MatchPlace, type Sport, SportEventParticipantStatus, SportEventStatus, type SportLeagueDefinition, sportLeagueDefinitionOf, syncProviderOf } from '@poolmaster/shared/domain';
import { addEventParticipants, createProviderLeague, createTestDataProvider, listActivity, loadProviderDocument, selectSyncProviders, updateProviderSettings, writeSportLeagueProviderIdentityMappings, applyEventGolfRoundScores, applyEventRaceResults, autoAssignEventSlotPrices, autoAssignEventSlotTiers, bindParticipantProviderMapping, enterGameStatus, createEvent, createParticipant, createTestSlot, getEvent, getEventBracket, getSeasonSeedGroups, getSeasonSlotBracketSeats, getSportLeagueStructure, listEventParticipants, listEventPlayerField, listEvents, listParticipants, listPlatformPricingProfiles, listProviders, listSportLeagueConferences, listSportLeaguePositions, listSportLeagueProviderMappings, listSportLeagues, listSportLeagueSeasons, listSportLeagueTestParticipants, listSports, loadEventBracket, proposeEventRoundMatchups, saveGameSideLine, recordEventMatchResult, releaseEvent, removeEventParticipant, setEventParticipantStatus, setEventRoundMatchups, setEventSlotStatus, setSeasonSlotBracketSeats, setSeasonSlotPlayInLinks, setSeasonTeams, updateEvent, updateEventParticipants, writeEventGameBoxScore, writeTestSeriesGame, type AutoAssignSportEventPricesRequest, type Client, type LoadSportEventBracketRequest, type SeasonSlotBracketSeatsDto, type SportEventBracketResponse, type SportEventDto, type SportEventParticipantResponse, type SportLeagueDto, type UpdateSportEventParticipantsRequest, type UpdateSportEventRequest } from '@poolmaster/contract/sdk';
import { eventNameLabel } from '@poolmaster/shared/display-strings';
import { LoadAction, LoadMode, LoadSubject, type LoadRow } from './load-report';
import {
  boxScoreWrites,
  dueResultMatches,
  unpickableRosterPlayers,
  golferRoundScore,
  seedDateOffsetDays,
  selectTestSeedEvents,
  shiftedEventDates,
  testSlotWindow,
  shiftedMatchTimes,
  fileEventOnSite,
  type StoredTestEvent,
  testEventTransitions,
  reusableTestSlot,
  testSlotsToSet,
  testSeedEventNameOf,
  type TestSeedSelection,
} from './seed-golf-data';
import {
  isTestSlate,
  roundKindProblems,
  sidePeriodLines,
  SportDataContent,
  SportDataFileError,
  type SportDataEvent,
  type SportDataFieldEntry,
  type SportDataFile,
  type SportDataLeague,
  type SportDataMatch,
  type SportDataPlayer,
  type SportDataRosterPlayer,
} from './sport-data-file';

export interface LoadSportDataOptions {
  /** A root-admin client. Called before each event, so a long run can sign in again. */
  getClient: () => Promise<Client>;
  now: Date;
  mode: LoadMode;
  log?: (line: string) => void;
  /** A test slate's target: the name of an event already on the site, in the slate's sport league. */
  event?: string;
  /** A test slate only: remove field rows the slate does not list, rather than withdraw them. */
  replaceField?: boolean;
  /** A test seed only: the days to move its dates by, in place of the whole-file offset (#1524). */
  offsetDays?: number;
  /**
   * Whether a test seed's events are released for contests as they load (#1524): unless this is
   * false, when each is still set up whole, but left a draft.
   */
  release?: boolean;
  /**
   * A test seed only (#1720): a game's result goes in once its kickoff is at or before this time,
   * so games still to come stay open for picks and squares. Defaults to `now`.
   */
  resultsThrough?: Date;
}

/**
 * A stored event as the loader matches it: by its shown name (#2314), which a week event builds
 * from its league and week number rather than storing.
 */
type StoredEvent = SportEventDto & { name: string };
type StoredFieldRow = SportEventParticipantResponse['participant'];
type FieldPatch = UpdateSportEventParticipantsRequest['participants'][number];
type StoredMatch = SportEventBracketResponse['matches'][number];
type BracketMatchWrite = LoadSportEventBracketRequest['matches'][number];
/** What a field is written from: a file event's field, or a test slate's players. */
type FieldSource = Pick<SportDataEvent, 'name' | 'field' | 'playInLinks'>;

/** An event that has started, or will not run as scheduled: the loader leaves it alone. */
const EDITABLE_STATUSES: ReadonlySet<StoredEvent['status']> = new Set([SportEventStatus.DRAFT, SportEventStatus.SCHEDULED]);

interface SdkResult<T> {
  data?: T;
  error?: unknown;
  response?: Response;
}

async function must<T>(call: Promise<SdkResult<T>>, what: string): Promise<T> {
  const result = await call;
  if (result.data === undefined || result.error !== undefined) {
    throw new Error(`${what} failed (HTTP ${result.response?.status ?? 'none'}): ${JSON.stringify(result.error)}`);
  }
  return result.data;
}

function found<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`${what} is missing`);
  return value;
}

/** A provider identity as one key: the provider's id and its feed id for the participant. */
/** A feed id's key: a provider numbers its teams and its players apart, so team 22 and player 22 are two participants (#3721). */
function feedKey(providerCode: ProviderCode, participantType: ParticipantType, externalId: string): string {
  return `${providerCode}:${participantType}:${externalId}`;
}

/** A player the loader finds or makes a participant for: a league's team (or golfer), or one of its roster players. */
type LoadedPlayer = SportDataPlayer | SportDataRosterPlayer;

/** What the site already has of a league's players: by name, by feed id, its test participants, and each named provider's row. */
interface PlayersOnSite {
  byName: ReadonlyMap<string, string>;
  byFeedId: Map<string, string>;
  testIds: ReadonlySet<string>;
  providerIds: ReadonlyMap<ProviderCode, string>;
}

/**
 * Reads what the site has of a league's players: its participants by name, its test participants
 * (#2096), and the participant each provider the players name maps each feed id to, keyed by
 * `feedKey`. One read of the providers and one per provider named, none when no player names a
 * feed id. An unknown provider code stops the load.
 */
async function playersOnSite(client: Client, leagueName: string, players: ReadonlyArray<LoadedPlayer>, sportLeagueId: string): Promise<PlayersOnSite> {
  const { participants } = await must(listParticipants({ client, query: { sportLeagueId } }), `List ${leagueName} players`);
  const byName = new Map(participants.map((p) => [p.name.toLowerCase(), p.id]));
  // The league's test participants (#2096), which take no feed id: a re-run finds them by name above.
  const testIds = new Set((await must(
    listSportLeagueTestParticipants({ client, path: { sportLeagueId } }),
    `List ${leagueName} test players`,
  )).participants.map((p) => p.id));
  const codes = new Set(players.flatMap((player) => Object.keys(player.feedIds ?? {}) as ProviderCode[]));
  const providerIds = new Map<ProviderCode, string>();
  const byFeedId = new Map<string, string>();
  if (codes.size > 0) {
    const { providers } = await must(listProviders({ client }), 'List providers');
    // Only the providers the players name, so the feed id read below asks no other.
    for (const { settings } of providers) if (codes.has(settings.code)) providerIds.set(settings.code, settings.id);
    for (const code of codes) found(providerIds.get(code), `${leagueName}: provider ${code}'s Provider row`);
    for (const [providerCode, providerId] of providerIds) {
      const { providerMappings } = await must(listSportLeagueProviderMappings({ client, query: { providerId, sportLeagueId } }), `List ${providerCode} feed ids`);
      for (const mapping of providerMappings) byFeedId.set(feedKey(providerCode, mapping.participantType, mapping.externalId), mapping.participantId);
    }
  }
  return { byName, byFeedId, testIds, providerIds };
}

/** The player's participant on the site: by a feed id, else by name; null for none. Two feed ids on two participants stop the load. */
function existingParticipantId(leagueName: string, player: LoadedPlayer, participantType: ParticipantType, onSite: PlayersOnSite): string | null {
  const feedIds = Object.entries(player.feedIds ?? {}) as Array<[ProviderCode, string]>;
  const mapped = feedIds.flatMap(([providerCode, externalId]) => {
    const participantId = onSite.byFeedId.get(feedKey(providerCode, participantType, externalId));
    return participantId === undefined ? [] : [participantId];
  });
  if (new Set(mapped).size > 1) {
    throw new Error(`${leagueName}: ${player.name}'s feed ids are mapped to ${new Set(mapped).size} different participants; merge them on the site first.`);
  }
  return mapped.at(0) ?? onSite.byName.get(player.name.toLowerCase()) ?? null;
}

/** The participant of each of a league's players and roster players already on the site, by key, for a later run that writes none. */
async function participantIdsOnSite(client: Client, league: SportDataLeague, sportLeagueId: string, playerType: ParticipantType): Promise<Map<string, string | null>> {
  const rosterPlayers = league.rosterPlayers ?? [];
  const onSite = await playersOnSite(client, league.name, [...league.players, ...rosterPlayers], sportLeagueId);
  return new Map([
    ...league.players.map((player): [string, string | null] => [player.key, existingParticipantId(league.name, player, playerType, onSite)]),
    ...rosterPlayers.map((player): [string, string | null] => [player.key, existingParticipantId(league.name, player, ParticipantType.INDIVIDUAL, onSite)]),
  ]);
}

function splitName(name: string): { firstName: string; lastName: string } {
  const space = name.indexOf(' ');
  return space < 0 ? { firstName: name, lastName: name } : { firstName: name.slice(0, space), lastName: name.slice(space + 1) };
}

function names(list: readonly string[]): string {
  return list.length <= 5 ? list.join(', ') : `${list.slice(0, 5).join(', ')} and ${list.length - 5} more`;
}

/** The pricing profile every sport league names unless a root admin moves it (#1844), by its code. */
const STANDARD_PLATFORM_PRICING_PROFILE_CODE = 'STANDARD';

/** The Standard pricing profile: its id, and its values as an event's price assignment sends them. */
async function standardPricing(client: Client): Promise<{ platformPricingProfileId: string; request: AutoAssignSportEventPricesRequest }> {
  const { platformPricingProfiles } = await must(listPlatformPricingProfiles({ client }), 'List pricing profiles');
  const { id, ...values } = found(platformPricingProfiles.find((profile) => profile.code === STANDARD_PLATFORM_PRICING_PROFILE_CODE), 'The Standard pricing profile');
  const { salaryCap, unit, topSharePercent, floorSharePercent, steepness } = values;
  return { platformPricingProfileId: id, request: { platformPricingProfileId: id, salaryCap, unit, topSharePercent, floorSharePercent, steepness } };
}

/** "round 1 match 3, round 2 match 1": matches as a run's detail names them, each by its round and number. */
function matchList(places: readonly MatchPlace[]): string {
  return names(places.map((place) => describeMatchPlace(place)));
}

/**
 * What the file would change on a draft event's bracket, each match found by its round and number:
 * any difference in a match's sides, site, time, link or region, or a match only one side has,
 * means loading the bracket whole again. Results fill the later sides, so only the sides the file
 * names are compared. A released event is never loaded again (#1863), so pairings are never locked here.
 */
function bracketChanges(
  matches: readonly SportDataMatch[],
  participantIds: ReadonlyMap<string, string | null>,
  storedField: readonly StoredFieldRow[],
  storedBracket: readonly StoredMatch[],
): string[] {
  const byPlace = new MatchPlaceMap(storedBracket.map((match) => [match, match] as const));
  const placeById = new Map(storedBracket.map((match) => [match.id, matchPlaceOf(match)]));
  const participantOfRow = new Map(storedField.map((row) => [row.id, row.participantId]));
  const filePlaces = new MatchPlaceMap(matches.map((match) => [match, true] as const));
  const missing = matches.filter((match) => !byPlace.has(match)).map(matchPlaceOf);
  const extra = storedBracket.filter((match) => !filePlaces.has(match)).map(matchPlaceOf);
  const timeMoved = (match: SportDataMatch, stored: StoredMatch): boolean => match.scheduledAt !== undefined
    && (stored.scheduledDate === null || Date.parse(stored.scheduledDate) !== Date.parse(match.scheduledAt));
  const sameSide = (key: string | null, rowId: string | null): boolean => {
    if (key === null) return rowId === null;
    const participantId = participantIds.get(key) ?? null;
    return participantId !== null && rowId !== null && participantOfRow.get(rowId) === participantId;
  };
  const sameLink = (match: SportDataMatch, stored: StoredMatch): boolean => {
    const advancesTo = stored.advancesTo === null ? null : placeById.get(stored.advancesTo.matchId) ?? null;
    const sameNext = advancesTo === null || match.advancesTo === null ? advancesTo === match.advancesTo : isAtPlace(advancesTo, match.advancesTo);
    return sameNext && (stored.advancesTo?.sideNumber ?? null) === (match.advancesTo?.sideNumber ?? null)
      && stored.seedGroupCode === (match.seedGroup ?? null);
  };
  /** The team on a stored match's side. */
  const storedRow = (stored: StoredMatch, sideNumber: number): string | null => stored.sides.find((side) => side.sideNumber === sideNumber)?.sportEventParticipantId ?? null;

  if (storedBracket.length === 0) return [`${matches.length} matches`];
  const changed = matches.filter((match) => {
    const stored = byPlace.get(match);
    if (!stored) return false;
    return match.sides.some((side) => !sameSide(side.player, storedRow(stored, side.sideNumber)))
      || stored.isNeutralSite !== match.isNeutralSite
      || timeMoved(match, stored)
      || !sameLink(match, stored);
  }).map(matchPlaceOf);
  const changes = [
    ...(changed.length > 0 ? [`${matchList(changed)} changed`] : []),
    ...(missing.length > 0 ? [`${matchList(missing)} added`] : []),
    ...(extra.length > 0 ? [`${matchList(extra)} removed`] : []),
  ];
  return changes.length > 0 ? [...changes, 'bracket loaded whole again'] : [];
}

class Loader {
  readonly rows: LoadRow[] = [];
  /** Each sport league's definition on the site, by name: its sport's, with the league's participant type and scoring family. */
  private readonly leagueDefinitions = new Map<string, SportLeagueDefinition>();
  private readonly apply: boolean;
  private readonly contents: ReadonlySet<SportDataContent>;
  private readonly offsetDays: number;
  private readonly log: (line: string) => void;
  /** A test seed's withdrawals come from its made-up scores, so it never reinstates a player. */
  private readonly testSeed: boolean;
  private readonly replaceField: boolean;
  /** A test seed's events are released once set up, unless the run holds them back as drafts. */
  private readonly releaseTestEvents: boolean;
  /** The Standard pricing profile, read once per run when a league is made or an event first priced. */
  private pricing: ReturnType<typeof standardPricing> | null = null;

  private readonly file: SportDataFile;

  constructor(file: SportDataFile, private readonly options: LoadSportDataOptions) {
    this.apply = options.mode === LoadMode.APPLY;
    this.contents = new Set(file.scope.contents);
    this.testSeed = this.contents.has(SportDataContent.RESULTS);
    this.offsetDays = this.testSeed ? (options.offsetDays ?? seedDateOffsetDays(file, options.now)) : 0;
    // A test seed's game times move with its event dates.
    this.file = shiftedMatchTimes(file, this.offsetDays);
    this.log = options.log ?? (() => {});
    this.replaceField = options.replaceField ?? false;
    this.releaseTestEvents = options.release ?? true;
  }

  private get sport(): Sport {
    return this.file.scope.sport;
  }

  /** The league's definition, as ensureLeague read it off the site. */
  private definitionOf(league: SportDataLeague): SportLeagueDefinition {
    return this.leagueDefinitions.get(league.name) ?? sportLeagueDefinitionOf(this.sport, this.file.scope);
  }

  /**
   * A finishing order comes from no feed: an admin enters it. Automatic lifecycle would
   * complete such an event at its end time and settle its contests on no result, so the loader
   * creates it with the lifecycle run by hand (docs/RACE-SETUP-PROCEDURES.md).
   */
  private get resultsEnteredByHand(): boolean {
    return this.file.scope.scoringFamily === ScoringFamily.FINISH_POSITION;
  }

  private report(row: LoadRow): void {
    this.rows.push(row);
    if (row.action !== LoadAction.SKIP) this.log(`${row.sportLeague}: ${row.action} ${row.subject} ${row.name}${row.detail ? ` (${row.detail})` : ''}`);
  }

  async run(): Promise<void> {
    if (this.offsetDays > 0) this.log(`Moving ${this.file.scope.season} test dates forward ${this.offsetDays} days.`);
    await this.checkRoundKinds();
    for (const league of this.file.sportLeagues) await this.loadLeague(league);
  }

  /**
   * Refuses the file before any write when its matches break a rule that hangs on a round's slot
   * kind (#2562): the bracket's shape and the games left level (`roundKindProblems`). Each round's
   * kind is its slot definition's, read once per league from the league's structure; a league or
   * key the site does not have is read as a knockout round, and is refused later as it is today.
   */
  private async checkRoundKinds(): Promise<void> {
    const client = await this.options.getClient();
    const { sportLeagues } = await must(listSportLeagues({ client, query: { sport: this.sport } }), 'List sport leagues');
    const kinds = new Map<string, ReadonlyMap<string, SlotKind>>();
    for (const league of this.file.sportLeagues) {
      const siteLeague = siteLeagueOf(sportLeagues, league);
      if (siteLeague === undefined) continue;
      const { phases } = await must(getSportLeagueStructure({ client, path: { sportLeagueId: siteLeague.id } }), `Read the slot definitions of ${league.name}`);
      kinds.set(league.name, new Map(phases.flatMap((phase) => phase.competitions).flatMap((competition) => competition.slots).map((slot) => [slot.key, slot.slotKind] as const)));
    }
    const problems = roundKindProblems(this.file, (sportLeague, slotKey) => kinds.get(sportLeague)?.get(slotKey));
    if (problems.length > 0) throw new SportDataFileError(problems);
  }

  /** The league's id. The league must be on the site already: a missing one is refused. */
  private async ensureLeague(client: Client, league: SportDataLeague): Promise<SportLeagueDto> {
    const { name } = league;
    const { sportLeagues } = await must(listSportLeagues({ client, query: { sport: this.sport } }), 'List sport leagues');
    const existing = siteLeagueOf(sportLeagues, league);
    if (existing && (existing.participantType !== this.file.scope.participantType || existing.scoringFamily !== this.file.scope.scoringFamily)) {
      // The league on the site is the one home of how it plays (#2001); a file that says otherwise is wrong.
      throw new Error(`${name} on the site plays ${existing.participantType} ${existing.scoringFamily}; the file says ${this.file.scope.participantType} ${this.file.scope.scoringFamily}.`);
    }
    if (existing) {
      this.leagueDefinitions.set(name, sportLeagueDefinitionOf(this.sport, existing));
      this.report({ sportLeague: name, subject: LoadSubject.SPORT_LEAGUE, name, action: LoadAction.SKIP, detail: null });
      return existing;
    }
    // A sport league is added by migration with its phases and slots (the add-sport skill), never by
    // a test data file, so a file naming a league the site lacks is refused, in a dry run too.
    throw new Error(`No ${this.sport} sport league named ${name}: a sport league is added by migration, not by test data.`);
  }

  /**
   * The free test slot a file event is made on (#2004): the current Season's free, not yet started
   * test slot of the named slot definition labelled with the event's key, made with its round's shifted dates (testSlotWindow) when
   * the Season has none (so a load that stopped part way picks its slot up again). Null when the
   * league has no definition of that key.
   */
  private async testSlotFor(client: Client, sportLeagueId: string, event: SportDataEvent, slotKey: string, roundNumber: number | null): Promise<string | null> {
    const { phases } = await must(getSportLeagueStructure({ client, path: { sportLeagueId } }), 'Read the league\'s slot definitions');
    const definition = phases.flatMap((phase) => phase.competitions).flatMap((competition) => competition.slots).find((slot) => slot.key === slotKey);
    if (definition === undefined) return null;
    // A file event's key is unique in its file and short enough for a label. Another event of the
    // same key (a copy under another name) has its own slot, labelled with the next number.
    const { seasons } = await must(listSportLeagueSeasons({ client, path: { sportLeagueId } }), 'Read the league\'s Seasons');
    const labelled = (seasons.find((season) => season.isCurrent)?.phases ?? [])
      .flatMap((phase) => phase.competitions)
      .flatMap((competition) => competition.slots)
      .filter((slot) => slot.isTestData && slot.slotDefinitionId === definition.id && (slot.label === event.key || slot.label?.startsWith(`${event.key} `) === true));
    const free = reusableTestSlot(labelled);
    if (free) return free.id;
    const label = labelled.length === 0 ? event.key : `${event.key} ${String(labelled.length + 1)}`;
    const dates = testSlotWindow(event, roundNumber, this.offsetDays);
    const { slot } = await must(createTestSlot({
      client,
      path: { sportLeagueId },
      body: { slotDefinitionId: definition.id, label, start: { at: dates.startDate, precision: StartPrecision.DATE_TIME }, end: { at: dates.endDate, precision: StartPrecision.DATE_TIME } },
    }), `Add a test slot for ${event.name}`);
    return slot.id;
  }

  /**
   * Each player's participant id (null in a dry run that would create it): the league's participant
   * a provider maps the player's feed id to (#1850), else the league's participant found by exact
   * name, else created in the league at the file's ranking (#1853). A
   * participant belongs to one sport league, so a player is only ever found among the league's
   * own. A player made in a provider-synced league carries its sync provider's feed id, written
   * with it (#2096); one the file gives no such id for is made a test participant, which joins only
   * the test slots' events this load makes, since the league takes no other participant without
   * a feed id. Any other feed id the league has
   * no participant mapped to yet is bound to the player's participant, so the provider's sync fields
   * that participant rather than creating a second. A player already in the league keeps the
   * ranking it has.
   */
  /**
   * The participant of each of the players, by key: found by a feed id, else by name, else made
   * (with the sync provider's feed id, or as a test participant), and every other feed id bound.
   * A league's teams take its own participant type; its roster players (BOX_SCORES) are
   * individuals, whatever the league's type.
   */
  private async ensurePlayers(
    client: Client,
    league: SportDataLeague,
    siteLeague: SportLeagueDto,
    players: ReadonlyArray<LoadedPlayer>,
    participantType: ParticipantType,
  ): Promise<Map<string, string | null>> {
    const sportLeagueId = siteLeague.id;
    // Its players are the roster sync's: they take that provider's ids (#3288).
    const syncProviderCode = syncProviderOf(siteLeague, ProviderSyncKind.ROSTER)?.providerCode ?? null;
    const onSite = await playersOnSite(client, league.name, players, sportLeagueId);
    const { byFeedId, testIds, providerIds } = onSite;

    const ids = new Map<string, string | null>();
    const binds: Array<{ participantId: string | null; player: LoadedPlayer; providerCode: ProviderCode; externalId: string }> = [];
    for (const player of players) {
      const feedIds = Object.entries(player.feedIds ?? {}) as Array<[ProviderCode, string]>;
      let id = existingParticipantId(league.name, player, participantType, onSite);
      // A test participant, made here or by an earlier run, never takes a feed id (#2096).
      let isTestParticipant = id !== null && testIds.has(id);
      if (id === null) {
        this.report({ sportLeague: league.name, subject: LoadSubject.PLAYER, action: LoadAction.ADD, name: player.name, detail: 'ranking' in player ? `ranked ${player.ranking}` : `on ${player.team}` });
        if (this.apply) {
          const feedId = syncProviderCode === null ? undefined : player.feedIds?.[syncProviderCode];
          isTestParticipant = syncProviderCode !== null && feedId === undefined;
          const created = await must(createParticipant({
            client,
            body: {
              sportLeagueId,
              ...('ranking' in player && { ranking: player.ranking }),
              participantType,
              name: player.name,
              ...(player.countryCode !== undefined && { nationality: player.countryCode }),
              ...splitName(player.name),
              // A synced league takes a player with its sync provider's feed id, or as test data.
              ...(feedId !== undefined ? { feedId } : { isTestData: isTestParticipant }),
            },
          }), `Create player ${player.name}`);
          id = created.participant.id;
          // The create mapped the sync provider's feed id with the player.
          if (feedId !== undefined && syncProviderCode !== null) byFeedId.set(feedKey(syncProviderCode, participantType, feedId), id);
        }
      } else {
        this.report({ sportLeague: league.name, subject: LoadSubject.PLAYER, action: LoadAction.SKIP, name: player.name, detail: null });
      }
      for (const [providerCode, externalId] of isTestParticipant ? [] : feedIds) {
        if (!byFeedId.has(feedKey(providerCode, participantType, externalId))) binds.push({ participantId: id, player, providerCode, externalId });
      }
      ids.set(player.key, id);
    }
    for (const { participantId, player, providerCode, externalId } of binds) {
      this.report({ sportLeague: league.name, subject: LoadSubject.PLAYER, action: LoadAction.UPDATE, name: player.name, detail: `${providerCode} feed id ${externalId} bound` });
      if (this.apply) {
        await must(bindParticipantProviderMapping({
          client,
          path: { id: found(participantId ?? undefined, `${player.name}'s id`) },
          body: { providerId: found(providerIds.get(providerCode), `${providerCode}'s Provider row`), externalId },
        }), `Bind ${providerCode} ${externalId} to ${player.name}`);
      }
    }
    return ids;
  }

  private async loadLeague(league: SportDataLeague): Promise<void> {
    const client = await this.options.getClient();
    const siteLeague = await this.ensureLeague(client, league);
    const sportLeagueId = siteLeague.id;
    const participantIds = this.contents.has(SportDataContent.PLAYERS)
      ? await this.ensurePlayers(client, league, siteLeague, league.players, this.definitionOf(league).participantType)
      : new Map<string, string | null>();
    // A box score's players are individuals of a team league (#2031); their keys never repeat a team's.
    if (this.contents.has(SportDataContent.BOX_SCORES) && (league.rosterPlayers ?? []).length > 0) {
      const rosterIds = await this.ensurePlayers(client, league, siteLeague, league.rosterPlayers ?? [], ParticipantType.INDIVIDUAL);
      for (const [key, id] of rosterIds) participantIds.set(key, id);
      // Before any event's field, so its player rows, their ratings and the player tier sets come from it.
      if (league.testDataRoster !== undefined) await this.loadTestDataRoster(client, league, siteLeague, participantIds);
    }

    const stored = await currentSeasonEvents(client, siteLeague);
    const matches = this.matchEvents(league, stored);
    for (const event of league.events) {
      await this.loadEvent(await this.options.getClient(), { league, sportLeagueId, event, stored: matches.get(event) ?? null, participantIds });
    }
  }

  /**
   * The roster and box scores of a league whose site has no roster sync of its own, through the
   * test data provider (#3225): the provider's player stats on, its provider league
   * (`testDataRoster`), the sport league's roster and box score syncs on it, and a ROSTER document
   * of the file's roster players, whose sync the run waits for. A league with its own roster sync
   * (a licensed feed) keeps it, and nothing here changes. Everything goes through the admin API, the
   * same calls a root admin makes for a league with no feed (docs/PROVIDER-DOCUMENT-LOADING.md).
   */
  private async loadTestDataRoster(client: Client, league: SportDataLeague, siteLeague: SportLeagueDto, participantIds: ReadonlyMap<string, string | null>): Promise<void> {
    const setup = found(league.testDataRoster, `${league.name}: the test data roster`);
    const rosterSync = syncProviderOf(siteLeague, ProviderSyncKind.ROSTER);
    const at = { sportLeague: league.name, subject: LoadSubject.ROSTER, name: league.name };
    if (rosterSync !== null && rosterSync.providerCode !== ProviderCode.TEST_DATA) {
      this.report({ ...at, action: LoadAction.SKIP, detail: `its roster syncs from ${rosterSync.providerCode}` });
      return;
    }
    // A roster keeps only players of the league's positions, which only a migration sets: a league
    // with none (a functional run's own copy) takes no roster, and no provider is set up for it.
    const { positions } = await must(listSportLeaguePositions({ client, path: { sportLeagueId: siteLeague.id } }), `Read the positions of ${league.name}`);
    if (positions.length === 0) {
      this.report({ ...at, action: LoadAction.SKIP, detail: 'the league has no playing positions, so it takes no roster' });
      return;
    }
    const players = (league.rosterPlayers ?? []).map((player) => ({ player, participantId: participantIds.get(player.key) ?? undefined, teamId: participantIds.get(player.team) ?? undefined }));
    this.report({ ...at, action: rosterSync === null ? LoadAction.ADD : LoadAction.UPDATE, detail: `${players.length} roster players through the test data provider's ${setup.providerLeagueCode}` });
    if (!this.apply) return;

    const { providerId } = await must(createTestDataProvider({ client }), 'Make the test data provider');
    const provider = found(
      (await must(listProviders({ client }), 'List providers')).providers.map(({ settings }) => settings).find((settings) => settings.id === providerId),
      'The test data provider\'s settings',
    );
    if (!provider.hasPlayerStats) {
      await must(updateProviderSettings({ client, path: { providerId }, body: { hasPlayerStats: true } }), 'Turn on the test data provider\'s player stats');
    }
    const providerLeagueId = provider.leagues.find((each) => each.code === setup.providerLeagueCode)?.id
      ?? (await must(createProviderLeague({
        client,
        path: { providerId },
        body: {
          code: setup.providerLeagueCode,
          name: league.name,
          sport: siteLeague.sport,
          quietAfterMinutes: setup.quietAfterMinutes,
          typicalGameMinutes: setup.typicalGameMinutes,
          statCorrectionHours: setup.statCorrectionHours,
        },
      }), `Make the test data provider's ${setup.providerLeagueCode}`)).league.id;
    if (rosterSync === null) {
      // The events sync first (a league's other syncs need its events provider): that maps the
      // sport league to the provider league, and the identity mappings written next name the
      // positions the roster sync needs, which is then turned on with the box scores sync (a Clutch
      // Card is offered only on a league whose box scores a provider syncs, #3225). No other sync: a
      // test event takes a fact by hand only where no provider feeds it (`takesHandTestData`, #3290
      // P1c), and this loader enters the field, bracket and scores by hand.
      const sportLeagueId = siteLeague.id;
      await must(selectSyncProviders({ client, path: { sportLeagueId }, body: { providerLeagueId, syncKinds: [ProviderSyncKind.EVENTS] } }), `Sync ${league.name}'s events from test data`);
      await must(writeSportLeagueProviderIdentityMappings({ client, path: { sportLeagueId } }), `Write ${league.name}'s test data identity mappings`);
      await must(selectSyncProviders({ client, path: { sportLeagueId }, body: { providerLeagueId, syncKinds: [ProviderSyncKind.ROSTER, ProviderSyncKind.BOX_SCORES] } }), `Sync ${league.name}'s roster and box scores from test data`);
    }

    // The provider names our own keys: each player and team by its participant id, the Season by its id.
    const sportLeagueSeasonId = found(siteLeague.currentSeasonId ?? undefined, `${league.name}: the current Season`);
    // The roster keeps only players of the Season's teams, which no sync fills for test data, so the
    // file's teams go in first, each in its conference, as the run seats them (`seatField`).
    const { conferences } = await must(listSportLeagueConferences({ client, path: { sportLeagueId: siteLeague.id } }), `Read the conferences of ${league.name}`);
    const conferenceIdOf = new Map(conferences.map((conference) => [conference.code, conference.id]));
    await must(setSeasonTeams({
      client,
      path: { sportLeagueSeasonId },
      body: {
        teams: league.players.map((team) => ({
          participantId: found(participantIds.get(team.key) ?? undefined, `${league.name}: the participant of ${team.key}`),
          conferenceId: team.conference === undefined ? null : found(conferenceIdOf.get(team.conference), `${league.name}: the conference ${team.conference}`),
          divisionId: null,
        })),
      },
    }), `Set the Season teams of ${league.name}`);
    // Read back a little before now: the job's time is the server's clock, which may run behind the loader's.
    const since = new Date(Date.now() - CLOCK_SKEW_MARGIN_MS);
    await must(loadProviderDocument({
      client,
      body: {
        kind: ProviderSyncKind.ROSTER,
        shapeVersion: 1,
        providerCode: ProviderCode.TEST_DATA,
        providerLeagueCode: setup.providerLeagueCode,
        providerSeasonId: sportLeagueSeasonId,
        players: players.map(({ player, participantId, teamId }) => ({
          externalId: found(participantId, `${league.name}: the participant of ${player.key}`),
          name: player.name,
          teamExternalId: found(teamId, `${league.name}: the participant of ${player.team}`),
          teamName: found(league.players.find((team) => team.key === player.team), `${league.name}: team ${player.team}`).name,
          positionCode: found(player.position, `${league.name}: ${player.key}'s position`),
        })),
      },
    }), `Load ${league.name}'s test data roster`);
    await awaitRosterSync(client, siteLeague.id, since, league.name);
  }

  /**
   * Each file event's stored event: the one of the same name (any case). A test seed names its
   * own events ("Test- ...", a later copy numbered), so a run finds what an earlier one loaded by
   * name alone and never takes another event for a renamed one (#1863).
   */
  private matchEvents(league: SportDataLeague, stored: readonly StoredEvent[]): Map<SportDataEvent, StoredEvent> {
    const matches = new Map<SportDataEvent, StoredEvent>();
    for (const event of league.events) {
      const byName = stored.find((candidate) => candidate.name.toLowerCase() === event.name.toLowerCase());
      if (byName) matches.set(event, byName);
    }
    return matches;
  }

  /** What the file would change on a stored event, as an update body and a description. */
  private eventChanges(event: SportDataEvent, stored: StoredEvent): { body: UpdateSportEventRequest; changes: string[] } {
    const body: UpdateSportEventRequest = {};
    const changes: string[] = [];
    if (stored.name !== event.name) {
      body.name = event.name;
      changes.push(`name ${stored.name} → ${event.name}`);
    }
    // A test event sits on its test slots and takes its dates from them (#2004), which an edit
    // cannot move, so the file's dates are never compared here (#1863).
    // The run enters a test event's results and moves its slots on itself (catchUpTestEvents), so
    // its results never move it first (#2013).
    if (stored.autoLifecycleEnabled) {
      body.autoLifecycleEnabled = false;
      changes.push('automatic lifecycle → off');
    }
    if (stored.venue !== event.venue) {
      body.venue = event.venue;
      changes.push(`venue ${stored.venue ?? 'none'} → ${event.venue ?? 'none'}`);
    }
    if (stored.location !== event.location) {
      body.location = event.location;
      changes.push(`location ${stored.location ?? 'none'} → ${event.location ?? 'none'}`);
    }
    return { body, changes };
  }

  /**
   * What the file would change on an event's field: players to add (by participant id; null
   * for a player a dry run would create), row patches for ranking, seed and (test data) odds,
   * reinstatements for withdrawn rows the file lists again, and withdrawals for active rows
   * the file no longer lists. When the run replaces the field, every row the file does not
   * list is to be removed instead.
   */
  private fieldChanges(
    league: SportDataLeague,
    event: FieldSource,
    participantIds: ReadonlyMap<string, string | null>,
    storedField: readonly StoredFieldRow[],
    seated = false,
  ): {
    add: Array<{ name: string; participantId: string | null }>;
    patches: Array<{ participantId: string; patch: Omit<FieldPatch, 'sportEventParticipantId'> }>;
    reinstated: StoredFieldRow[];
    withdrawn: StoredFieldRow[];
    removed: StoredFieldRow[];
    changes: string[];
  } {
    const players = new Map(league.players.map((player) => [player.key, player.name]));
    const byParticipant = new Map(storedField.map((row) => [row.participantId, row]));
    const add: Array<{ name: string; participantId: string | null }> = [];
    const patches: Array<{ participantId: string; patch: Omit<FieldPatch, 'sportEventParticipantId'> }> = [];
    const listed = new Set<string>();
    const reinstated: StoredFieldRow[] = [];
    event.field.forEach((entry, index) => {
      const name = players.get(entry.player) ?? entry.player;
      const participantId = found(participantIds.get(entry.player), `${event.name}: the participant id for ${entry.player}`);
      const row = participantId === null ? undefined : byParticipant.get(participantId);
      if (participantId !== null) listed.add(participantId);
      if (!row) add.push({ name, participantId });
      const patch: Omit<FieldPatch, 'sportEventParticipantId'> = {};
      if (entry.ranking !== undefined && row?.ranking !== entry.ranking) patch.ranking = entry.ranking;
      // A seated event's seeds are its Season seats' (10h.2c.5): `seatField` sets them, not the row.
      // A play-in team takes the seed of the seat its game's winner is linked to, so it has none here.
      const seed = entry.seed === undefined ? index + 1 : entry.seed;
      if (!seated && entry.playIn === undefined && row?.seedNumber !== seed) patch.seedNumber = seed;
      if (entry.oddsToWin !== undefined && row?.oddsToWin !== entry.oddsToWin) patch.oddsToWin = entry.oddsToWin;
      // Back in the field after a withdrawal (a re-commitment), through the row's status route.
      if (!this.testSeed && row && row.status === 'WITHDRAWN') reinstated.push(row);
      if (participantId !== null && Object.keys(patch).length > 0) patches.push({ participantId, patch });
    });
    const unlisted = storedField.filter((row) => !listed.has(row.participantId));
    const removed = this.replaceField ? unlisted : [];
    const withdrawn = this.replaceField ? [] : unlisted.filter((row) => row.status === 'ACTIVE');
    const addedIds = new Set(add.map((entry) => entry.participantId));
    const reinstatedIds = new Set(reinstated.map((row) => row.participantId));
    const updated = patches.filter(({ participantId, patch }) => !addedIds.has(participantId) && !reinstatedIds.has(participantId)
      && (patch.ranking !== undefined || patch.seedNumber !== undefined || patch.oddsToWin !== undefined)).length;
    const changes = [
      ...(add.length > 0 ? [`${add.length} added (${names(add.map((entry) => entry.name))})`] : []),
      ...(updated > 0 ? [`${updated} re-ranked or re-seeded`] : []),
      ...(reinstated.length > 0 ? [`${reinstated.length} reinstated (${names(reinstated.map((row) => row.participant.name))})`] : []),
      ...(withdrawn.length > 0 ? [`${withdrawn.length} withdrawn (${names(withdrawn.map((row) => row.participant.name))})`] : []),
      ...(removed.length > 0 ? [`${removed.length} removed (${names(removed.map((row) => row.participant.name))}); any a contest entry has picked are withdrawn instead`] : []),
    ];
    return { add, patches, reinstated, withdrawn, removed, changes };
  }

  private async loadEvent(client: Client, input: {
    league: SportDataLeague;
    sportLeagueId: string;
    event: SportDataEvent;
    stored: StoredEvent | null;
    participantIds: ReadonlyMap<string, string | null>;
  }): Promise<void> {
    const { league, event, participantIds } = input;
    const at = { sportLeague: league.name, name: event.name };
    const loadsSchedule = this.contents.has(SportDataContent.SCHEDULE);
    // An empty field means the file has no field for this event yet (not announced), never that everyone withdrew.
    const loadsField = this.contents.has(SportDataContent.FIELDS) && event.field.length > 0;
    // Likewise an event with no matches has no bracket in the file yet.
    const matches = event.matches ?? [];
    const loadsBracket = this.contents.has(SportDataContent.BRACKET) && matches.length > 0;
    const { stored } = input;

    if (!stored) {
      if (!loadsSchedule) {
        this.report({ ...at, subject: LoadSubject.EVENT, action: LoadAction.CONFLICT, detail: 'not on the site, and this file does not carry the schedule' });
        return;
      }
      // A test event is made on a test slot of one of the league's slot definitions (#2004): an
      // event the league has no slot for could never be synced, so it is not loaded either.
      const slotKeys = event.roundSlotKeys ?? (event.slotKey === undefined ? [] : [event.slotKey]);
      if (slotKeys.length === 0) {
        this.report({ ...at, subject: LoadSubject.EVENT, action: LoadAction.CONFLICT, detail: 'names no slot definition, and the league plays only its own slots' });
        return;
      }
      this.report({
        ...at,
        subject: LoadSubject.EVENT,
        action: LoadAction.ADD,
        detail: `${this.releaseTestEvents ? 'released' : 'a draft'} with odds, tiers, prices and scores`,
      });
      if (loadsField) {
        const plan = this.fieldChanges(league, event, participantIds, []);
        this.report({ ...at, subject: LoadSubject.FIELD, action: LoadAction.ADD, detail: `${plan.add.length} players` });
      }
      if (loadsBracket) this.report({ ...at, subject: LoadSubject.BRACKET, action: LoadAction.ADD, detail: `${matches.length} matches` });
      if (!this.apply) return;
      // One test slot per key: a bracket over several slots plays a round in each (#2006).
      const seasonSlotIds: string[] = [];
      for (const [index, slotKey] of slotKeys.entries()) {
        const seasonSlotId = await this.testSlotFor(client, input.sportLeagueId, event, slotKey, event.roundSlotKeys === undefined ? null : index + 1);
        if (seasonSlotId === null) {
          this.report({ ...at, subject: LoadSubject.EVENT, action: LoadAction.CONFLICT, detail: `the league has no slot definition ${slotKey}` });
          return;
        }
        seasonSlotIds.push(seasonSlotId);
      }
      const created = await must(createEvent({
        client,
        body: {
          seasonSlotIds,
          name: event.name,
          ...(event.venue ? { venue: event.venue } : {}),
          ...(event.location ? { location: event.location } : {}),
          // One slot plays the file's rounds in it; several play one round in each (#2008).
          ...(seasonSlotIds.length === 1 && { rounds: event.rounds }),
          autoLifecycleEnabled: false,
        },
      }), `Create ${event.name}`);
      if (loadsField) await this.writeField(client, created.event.id, league, event, participantIds, []);
      if (loadsBracket) await this.writeBracket(client, created.event.id, event, participantIds, []);
      await this.finishTestEvent(client, created.event, league, event, participantIds);
      return;
    }

    // A released test event is the run's no longer: its results go in as its games are played
    // (catchUpTestEvents), and a run changes only a draft an earlier run left (#1863).
    if (stored.status !== SportEventStatus.DRAFT) {
      this.report({ ...at, subject: LoadSubject.EVENT, action: LoadAction.SKIP, detail: null });
      return;
    }
    const eventPlan = loadsSchedule ? this.eventChanges(event, stored) : { body: {}, changes: [] };
    const storedField = loadsField || loadsBracket
      ? (await must(listEventParticipants({ client, path: { eventId: stored.id } }), `Read the field of ${event.name}`)).participants
      : [];
    const storedBracket = loadsBracket
      ? (await must(getEventBracket({ client, path: { eventId: stored.id } }), `Read the bracket of ${event.name}`)).matches
      : [];
    const fieldPlan = loadsField ? this.fieldChanges(league, event, participantIds, storedField) : null;
    const bracketPlan = loadsBracket ? bracketChanges(matches, participantIds, storedField, storedBracket) : null;

    const eventDetail = [...eventPlan.changes, `finishes the draft: odds, tiers, prices, scores${this.releaseTestEvents ? ', release' : ''}`];
    this.report({ ...at, subject: LoadSubject.EVENT, action: LoadAction.UPDATE, detail: eventDetail.join('; ') });
    if (fieldPlan) {
      this.report({ ...at, subject: LoadSubject.FIELD, action: fieldPlan.changes.length > 0 ? LoadAction.UPDATE : LoadAction.SKIP, detail: fieldPlan.changes.join('; ') || null });
    }
    if (bracketPlan) {
      const action = bracketPlan.length === 0 ? LoadAction.SKIP : storedBracket.length === 0 ? LoadAction.ADD : LoadAction.UPDATE;
      this.report({ ...at, subject: LoadSubject.BRACKET, action, detail: bracketPlan.join('; ') || null });
    }
    if (!this.apply) return;
    if (eventPlan.changes.length > 0) {
      await must(updateEvent({ client, path: { eventId: stored.id }, body: eventPlan.body }), `Update ${event.name}`);
    }
    if (fieldPlan && fieldPlan.changes.length > 0) await this.writeField(client, stored.id, league, event, participantIds, storedField);
    if (event.seedGroupNames !== undefined) await this.nameSeedGroups(client, stored.id, event, event.seedGroupNames);
    if (bracketPlan && bracketPlan.length > 0) await this.writeBracket(client, stored.id, event, participantIds, storedBracket);
    await this.finishTestEvent(client, stored, league, event, participantIds);
  }

  /** The Standard pricing profile, read on first use and kept for the rest of the run. */
  private standardPricing(client: Client): ReturnType<typeof standardPricing> {
    this.pricing ??= standardPricing(client);
    return this.pricing;
  }

  /** The Standard pricing values, which every seeded event is priced with. */
  private async defaultPricing(client: Client): Promise<AutoAssignSportEventPricesRequest> {
    return (await this.standardPricing(client)).request;
  }

  /**
   * Loads the file's bracket whole, each side's player key turned into its field row; a match
   * time the file leaves out keeps the one stored for that match's round and number.
   */
  private async writeBracket(client: Client, eventId: string, event: SportDataEvent, participantIds: ReadonlyMap<string, string | null>, storedBracket: readonly StoredMatch[]): Promise<void> {
    const { participants: rows } = await must(listEventParticipants({ client, path: { eventId } }), `Read the field of ${event.name}`);
    const rowByParticipant = new Map(rows.map((row) => [row.participantId, row.id]));
    const storedTime = new MatchPlaceMap(storedBracket.map((match) => [match, match.scheduledDate] as const));
    const rowOf = (key: string | null): string | null => {
      if (key === null) return null;
      const participantId = found(participantIds.get(key) ?? undefined, `${event.name}: the participant id for ${key}`);
      return found(rowByParticipant.get(participantId), `${event.name}: the field row for ${key}`);
    };
    const body: BracketMatchWrite[] = (event.matches ?? []).map((match) => ({
      matchNumber: match.matchNumber,
      roundNumber: match.roundNumber,
      sides: match.sides.map(({ sideNumber, player, homeAway }) => ({ sideNumber, sportEventParticipantId: rowOf(player), homeAway })),
      isNeutralSite: match.isNeutralSite,
      scheduledDate: match.scheduledAt === undefined ? storedTime.get(match) ?? null : new Date(match.scheduledAt).toISOString(),
      advancesTo: match.advancesTo,
      seedGroupCode: match.seedGroup ?? null,
    }));
    await must(loadEventBracket({ client, path: { eventId }, body: { matches: body } }), `Load the bracket of ${event.name}`);
  }

  /** Writes the field; returns the names of rows it withdrew because a contest entry had picked them. */
  private async writeField(client: Client, eventId: string, league: SportDataLeague, event: FieldSource, participantIds: ReadonlyMap<string, string | null>, storedField: readonly StoredFieldRow[]): Promise<string[]> {
    const path = { eventId };
    const seatSlots = await this.seatedSlots(client, eventId);
    const plan = this.fieldChanges(league, event, participantIds, storedField, seatSlots.length > 0);
    const picked: StoredFieldRow[] = [];
    for (const row of plan.removed) {
      const result = await removeEventParticipant({ throwOnError: false, client, path: { eventId, sportEventParticipantId: row.id } });
      if (result.error?.error.code === 'EVENT_PARTICIPANT_HAS_PICKS') {
        picked.push(row);
      } else if (result.error !== undefined || !result.response?.ok) {
        throw new Error(`Remove ${row.participant.name} from the field of ${event.name} failed (HTTP ${result.response?.status ?? 'none'}): ${JSON.stringify(result.error)}`);
      }
    }
    if (plan.add.length > 0) {
      const ids = plan.add.map((entry) => found(entry.participantId ?? undefined, `${event.name}: the participant id for ${entry.name}`));
      await must(addEventParticipants({ client, path, body: { participantIds: ids } }), `Add players to the field of ${event.name}`);
    }
    const { participants: rows } = await must(listEventParticipants({ client, path }), `Read the field of ${event.name}`);
    const rowByParticipant = new Map(rows.map((row) => [row.participantId, row.id]));
    const participants: FieldPatch[] = plan.patches.map(({ participantId, patch }) => ({
      sportEventParticipantId: found(rowByParticipant.get(participantId), `${event.name}: the field row for ${participantId}`),
      ...patch,
    }));
    if (participants.length > 0) {
      await must(updateEventParticipants({ client, path, body: { note: null, participants } }), `Set the field of ${event.name}`);
    }
    // A row's status has its own route (#3300), as a root admin's Withdraw and Return take it.
    const statuses = [
      ...plan.reinstated.map((row) => ({ row, toStatus: SportEventParticipantStatus.ACTIVE })),
      ...[...plan.withdrawn, ...picked.filter((row) => row.status === 'ACTIVE')].map((row) => ({ row, toStatus: SportEventParticipantStatus.WITHDRAWN })),
    ];
    for (const { row, toStatus } of statuses) {
      await must(setEventParticipantStatus({ client, path: { eventId, sportEventParticipantId: row.id }, body: { toStatus, note: null } }), `Set ${row.participant.name} ${toStatus} in the field of ${event.name}`);
    }
    if (seatSlots.length > 0) await this.seatField(client, eventId, league, event, participantIds, seatSlots);
    return picked.map((row) => row.participant.name);
  }

  /**
   * Names the event's competition's seed groups for its Season from the file (10h.2f), as a root
   * admin keys them in: only a name that differs is written. A name holds whatever the event's
   * status, since a correction is always allowed.
   */
  private async nameSeedGroups(client: Client, eventId: string, event: SportDataEvent, names: Readonly<Record<string, string>>): Promise<void> {
    const { event: stored } = await must(getEvent({ client, path: { eventId } }), `Read event ${eventId}`);
    const slot = found(stored.slots.at(0), `${event.name}: a Season slot to name its seed groups through`);
    const { groups } = await must(getSeasonSeedGroups({ client, path: { seasonSlotId: slot.id } }), `Read the seed groups of ${event.name}`);
    const writes = Object.entries(names).flatMap(([code, name]) => {
      const group = found(groups.find((each) => each.code === code), `${event.name}: seed group ${code}`);
      return group.seasonName === name ? [] : [{ seedGroupId: group.id, name }];
    });
    if (writes.length > 0) await must(setSeasonSlotBracketSeats({ client, path: { seasonSlotId: slot.id }, body: { seedGroupNames: writes } }), `Name the seed groups of ${event.name}`);
  }

  /** The event's Season slots that have bracket seats (10h.2c.5), with their seats; none for an unseated event. */
  private async seatedSlots(client: Client, eventId: string): Promise<SeasonSlotBracketSeatsDto[]> {
    const { event } = await must(getEvent({ client, path: { eventId } }), `Read event ${eventId}`);
    const slots: SeasonSlotBracketSeatsDto[] = [];
    for (const slot of event.slots) {
      const { slot: seats } = await must(getSeasonSlotBracketSeats({ client, path: { seasonSlotId: slot.id } }), `Read the bracket seats of ${event.name}`);
      if (seats.seats.length > 0) slots.push(seats);
    }
    return slots;
  }

  /**
   * Seats a seated draft from its field's seeds (10h.2c.5): a seed lives only on its Season bracket
   * seat, so the file's seeds go there through the Season seat PUT, as a root admin keys them in,
   * once the field's teams are the Season's in their conferences (the Season team PUT; a test
   * league has no team sync to set them). Each entry takes the seat of its seed whose group takes
   * its team's conference (or any team, for a league-wide group); a seed that fits no seat or more
   * than one stops the load. A play-in entry takes the play-in seat of its game and side, and the
   * file's play-in links follow (`linkPlayIns`); an unseeded entry takes the unseeded seat of its
   * slot, match and side (#3695), and an entry on a seat whose group the Season sets (a Euro
   * third-placed team's, #3693) takes that seat by its slot, match and side, with its group, as the
   * test data sender seats one. Seats already right are not written again, a seat
   * the file gives no team is emptied, and a released event's seats are locked.
   */
  private async seatField(client: Client, eventId: string, league: SportDataLeague, event: FieldSource, participantIds: ReadonlyMap<string, string | null>, seatSlots: readonly SeasonSlotBracketSeatsDto[]): Promise<void> {
    if (!seatSlots.every((slot) => slot.editable)) return;
    const { event: stored } = await must(getEvent({ client, path: { eventId } }), `Read ${event.name}`);
    const { conferences } = await must(listSportLeagueConferences({ client, path: { sportLeagueId: stored.sportLeagueId } }), `Read the conferences of ${league.name}`);
    const conferenceIdOf = new Map(conferences.map((conference) => [conference.code, conference.id]));
    const slotKeyOf = new Map(stored.slots.map((slot) => [slot.id, slot.key]));
    // A play-in place is a seat of the PLAY_IN slot: a main round's unseeded seat has the same shape (#3695).
    const playInSlotIds = new Set(stored.slots.filter((slot) => slot.slotKind === SlotKind.PLAY_IN).map((slot) => slot.id));
    const players = new Map(league.players.map((player) => [player.key, player]));
    const entries = event.field.map((entry, index) => {
      const player = found(players.get(entry.player), `${event.name}: the player ${entry.player}`);
      // A team seeded into a named group (a March Madness region), onto a play-in seat with no
      // seed line (the First Four), or onto an unseeded seat (#3695), has no conference to read its seat from.
      const conferenceCode = entry.seedGroup === undefined && entry.playIn === undefined && entry.unseeded === undefined ? found(player.conference, `${event.name}: ${player.name}'s conference, which a seated postseason's teams need`) : player.conference;
      return {
        name: player.name,
        participantId: found(participantIds.get(entry.player) ?? undefined, `${event.name}: the participant id for ${entry.player}`),
        conferenceId: conferenceCode === undefined ? null : found(conferenceIdOf.get(conferenceCode), `${league.name}: the conference ${conferenceCode}`),
        seedGroup: entry.seedGroup ?? null,
        seed: entry.playIn !== undefined || entry.unseeded !== undefined ? null : entry.seed === undefined ? index + 1 : entry.seed,
        playIn: entry.playIn ?? null,
        unseeded: entry.unseeded ?? null,
        groupSetSeat: entry.groupSetSeat ?? null,
      };
    });
    await must(setSeasonTeams({
      client,
      path: { sportLeagueSeasonId: stored.sportLeagueSeasonId },
      body: { teams: entries.map((entry) => ({ participantId: entry.participantId, conferenceId: entry.conferenceId, divisionId: null })) },
    }), `Set the Season teams of ${event.name}`);
    const wanted = new Map<string, string>();
    // The group each seat whose group the Season sets takes with its team (#3693).
    const wantedGroup = new Map<string, string>();
    // A seat a play-in link fills takes its team from the link, never from a seed (the sender's rule too).
    const linkFilled = new Set(seatSlots.flatMap((slot) => slot.playInLinks.flatMap((link) => (link.toSeatId === null ? [] : [link.toSeatId]))));
    for (const entry of entries) {
      const { playIn } = entry;
      if (playIn !== null) {
        const seats = seatSlots.filter((slot) => playInSlotIds.has(slot.seasonSlotId)).flatMap((slot) => slot.seats.filter((seat) => seat.seed === null && seat.matchNumber === playIn.matchNumber && seat.startingSideNumber === playIn.sideNumber));
        if (seats.length !== 1) throw new Error(`${event.name}: ${entry.name}'s play-in match ${String(playIn.matchNumber)} side ${String(playIn.sideNumber)} fits ${String(seats.length)} play-in seats, not one.`);
        wanted.set(seats[0].id, entry.participantId);
        continue;
      }
      const { unseeded } = entry;
      if (unseeded !== null) {
        const seats = seatSlots.filter((slot) => slotKeyOf.get(slot.seasonSlotId) === unseeded.slotKey).flatMap((slot) => slot.seats.filter((seat) => seat.seed === null && seat.seedGroupId === null && seat.matchNumber === unseeded.matchNumber && seat.startingSideNumber === unseeded.sideNumber));
        if (seats.length !== 1) throw new Error(`${event.name}: ${entry.name}'s unseeded place, ${unseeded.slotKey} match ${String(unseeded.matchNumber)} side ${String(unseeded.sideNumber)}, fits ${String(seats.length)} seats, not one.`);
        wanted.set(seats[0].id, entry.participantId);
        continue;
      }
      if (entry.seed === null) continue;
      const { groupSetSeat, seed } = entry;
      if (groupSetSeat !== null) {
        const slots = seatSlots.filter((slot) => slotKeyOf.get(slot.seasonSlotId) === groupSetSeat.slotKey);
        const seats = slots.flatMap((slot) => slot.seats.filter((seat) => seat.groupSetPerSeason && seat.seed === seed && seat.matchNumber === groupSetSeat.matchNumber && seat.startingSideNumber === groupSetSeat.sideNumber));
        if (seats.length !== 1) throw new Error(`${event.name}: ${entry.name}'s seat, ${groupSetSeat.slotKey} match ${String(groupSetSeat.matchNumber)} side ${String(groupSetSeat.sideNumber)}, fits ${String(seats.length)} seats whose group the Season sets, not one.`);
        const group = found(slots.flatMap((slot) => slot.groups).find((each) => each.code === entry.seedGroup), `${event.name}: ${entry.name}'s seed group ${entry.seedGroup ?? ''}`);
        wanted.set(seats[0].id, entry.participantId);
        wantedGroup.set(seats[0].id, group.id);
        continue;
      }
      const fits = seatSlots.flatMap((slot) => slot.seats.filter((seat) => {
        const group = slot.groups.find((each) => each.id === seat.seedGroupId);
        const inGroup = entry.seedGroup === null ? [null, entry.conferenceId].includes(group?.conferenceId ?? null) : group?.code === entry.seedGroup;
        return seat.seed === entry.seed && !seat.groupSetPerSeason && inGroup && !linkFilled.has(seat.id);
      }));
      if (fits.length !== 1) throw new Error(`${event.name}: ${entry.name}'s seed ${String(entry.seed)} fits ${String(fits.length)} bracket seats, not one.`);
      wanted.set(fits[0].id, entry.participantId);
    }
    // A team holds one seat of a competition, so every seat whose team changes is emptied first,
    // then the file's teams take theirs: a team moving to another seat, or another slot's seat, is never seated twice.
    // A seat whose group the Season sets takes its group with its team, and gives it up when emptied.
    type Seat = SeasonSlotBracketSeatsDto['seats'][number];
    const isRight = (seat: Seat) => wanted.get(seat.id) === seat.participantId && (wantedGroup.get(seat.id) ?? seat.seedGroupId) === seat.seedGroupId;
    const writes = (pick: (seat: Seat) => string | null | undefined) => seatSlots.flatMap((slot) => {
      const seats = slot.seats.flatMap((seat) => {
        const participantId = pick(seat);
        if (participantId === undefined) return [];
        return [{ seatId: seat.id, participantId, ...(seat.groupSetPerSeason && { seedGroupId: participantId === null ? null : wantedGroup.get(seat.id) ?? null }) }];
      });
      return seats.length === 0 ? [] : [{ seasonSlotId: slot.seasonSlotId, seats }];
    });
    const emptied = writes((seat) => (seat.participantId !== null && !isRight(seat) ? null : undefined));
    const seated = writes((seat) => {
      const participantId = wanted.get(seat.id);
      return participantId !== undefined && (participantId !== seat.participantId || !isRight(seat)) ? participantId : undefined;
    });
    for (const { seasonSlotId, seats } of [...emptied, ...seated]) {
      await must(setSeasonSlotBracketSeats({ client, path: { seasonSlotId }, body: { seats } }), `Seat ${event.name}`);
    }
    const starts = entries.flatMap((entry) => (entry.playIn === null ? [] : [entry.playIn]));
    if (event.playInLinks !== undefined) await this.linkPlayIns(client, stored.sportLeagueId, event, starts, event.playInLinks, seatSlots);
    else unlinkedPlayIns(event, starts, seatSlots);
  }

  /**
   * Sets where each play-in match's winner goes (10h.2f.2) through the Season play-in links PUT, as
   * a root admin keys them in: the play-in slot is the one whose seats the file's play-in entries
   * start on, and each winner's seat is the main-round seat of its seed in its group, which the
   * seating above has left empty. Links already right are not written again. A seat takes one link
   * in its Season competition, so a free test slot of the same play-in definition (its event gone,
   * kept for the next copy) has its leftover links cleared first. Such a slot can still link into a
   * seat this copy uses because deleting a test copy frees its slots and keeps their rows, seats and
   * links for reuse: the next copy can take the old round-of-64 slot with a fresh play-in slot.
   */
  private async linkPlayIns(client: Client, sportLeagueId: string, event: FieldSource, starts: readonly { matchNumber: number; sideNumber: number }[], links: NonNullable<SportDataEvent['playInLinks']>, seatSlots: readonly SeasonSlotBracketSeatsDto[]): Promise<void> {
    const playInSlots = seatSlots.filter((slot) => slot.seats.some((seat) => seat.seed === null && starts.some((start) => start.matchNumber === seat.matchNumber && start.sideNumber === seat.startingSideNumber)));
    if (playInSlots.length !== 1) throw new Error(`${event.name}: its play-in entries start in ${String(playInSlots.length)} slots, not one.`);
    const [playIn] = playInSlots;
    const wanted = links.map((link) => {
      const seats = seatSlots.filter((slot) => slot !== playIn).flatMap((slot) => slot.seats.filter((seat) => seat.seed === link.toSeed && slot.groups.find((group) => group.id === seat.seedGroupId)?.code === link.toSeedGroup));
      if (seats.length !== 1) throw new Error(`${event.name}: play-in match ${String(link.matchNumber)}'s winner goes to ${link.toSeedGroup} ${String(link.toSeed)}, which fits ${String(seats.length)} main-round seats, not one.`);
      return { matchNumber: link.matchNumber, outcome: PlayInOutcome.WINNER, toSeatId: seats[0].id, toMatchNumber: null, toSideNumber: null };
    });
    const stored = playIn.playInLinks;
    const same = stored.length === wanted.length && wanted.every((link) => stored.some((each) => each.matchNumber === link.matchNumber && each.outcome === link.outcome && each.toSeatId === link.toSeatId));
    if (same) return;
    const { seasons } = await must(listSportLeagueSeasons({ client, path: { sportLeagueId } }), 'Read the league\'s Seasons');
    const slots = (seasons.find((season) => season.isCurrent)?.phases ?? []).flatMap((phase) => phase.competitions).flatMap((competition) => competition.slots);
    const definitionId = found(slots.find((slot) => slot.id === playIn.seasonSlotId), `${event.name}: its play-in Season slot`).slotDefinitionId;
    for (const free of slots.filter((slot) => slot.isTestData && slot.slotDefinitionId === definitionId && slot.sportEventId === null)) {
      await must(setSeasonSlotPlayInLinks({ client, path: { seasonSlotId: free.id }, body: { links: [] } }), `Clear the leftover play-in links of a free test slot of ${event.name}`);
    }
    await must(setSeasonSlotPlayInLinks({ client, path: { seasonSlotId: playIn.seasonSlotId }, body: { links: wanted } }), `Link the play-in winners of ${event.name}`);
  }

  /**
   * Fills the named event's field from the slate's one sport league: its players in file
   * order, each at their ranking. The sport league and the event must already be on the site.
   */
  async runSlate(eventName: string): Promise<void> {
    const league = found(this.file.sportLeagues[0], 'The test slate\'s sport league');
    const client = await this.options.getClient();
    const { sportLeagues } = await must(listSportLeagues({ client, query: { sport: this.sport } }), 'List sport leagues');
    const sportLeague = sportLeagues.find((candidate) => candidate.name.toLowerCase() === league.name.toLowerCase());
    if (!sportLeague) throw new Error(`No ${league.name} sport league on the site; a test slate fills an event that is already there.`);
    const { events } = await must(listEvents({ client, query: { sportLeagueId: sportLeague.id } }), `List ${league.name} events`);
    const named = events.map(storedEventOf).filter((candidate) => candidate.name.toLowerCase() === eventName.trim().toLowerCase());
    const editable = named.filter((candidate) => EDITABLE_STATUSES.has(candidate.status));
    const at = { sportLeague: league.name, name: eventName };
    if (named.length === 0) throw new Error(`No ${league.name} event named ${eventName}.`);
    if (editable.length > 1) {
      throw new Error(`${editable.length} ${league.name} events not yet started are named ${eventName} (${editable.map((event) => event.championshipYear).join(', ')}); rename one so the name picks one event.`);
    }
    if (editable.length === 0) {
      this.report({ ...at, subject: LoadSubject.EVENT, action: LoadAction.CONFLICT, detail: `${named.map((event) => event.status).join(', ')}, so its field is not changed` });
      return;
    }
    const stored = editable[0];

    this.report({ sportLeague: league.name, subject: LoadSubject.SPORT_LEAGUE, action: LoadAction.SKIP, name: league.name, detail: null });
    const participantIds = await this.ensurePlayers(client, league, sportLeague, league.players, this.definitionOf(league).participantType);
    const slate: FieldSource = {
      name: stored.name,
      field: league.players.map((player): SportDataFieldEntry => ({ player: player.key, ranking: player.ranking })),
    };
    const { participants: storedField } = await must(listEventParticipants({ client, path: { eventId: stored.id } }), `Read the field of ${stored.name}`);
    const plan = this.fieldChanges(league, slate, participantIds, storedField);
    this.report({ ...at, name: stored.name, subject: LoadSubject.FIELD, action: plan.changes.length > 0 ? LoadAction.UPDATE : LoadAction.SKIP, detail: plan.changes.join('; ') || null });
    if (!this.apply || plan.changes.length === 0) return;
    const picked = await this.writeField(client, stored.id, league, slate, participantIds, storedField);
    if (picked.length > 0) {
      this.report({ ...at, name: stored.name, subject: LoadSubject.FIELD, action: LoadAction.UPDATE, detail: `${picked.length} withdrawn, not removed, because a contest entry picked them (${names(picked)})` });
    }
  }

  /**
   * The roster players who cannot be picked in this test event (#2031): pick lists follow the
   * league's current roster, as in production, so a player with no roster row, or on a team other
   * than the file's, has no row on their file team. One report row each, so a tester knows why they
   * are missing; one row in all when the event has no player rows, which is a league with no active
   * player-pick template or a Season the roster sync has not filled.
   */
  private async reportUnpickable(client: Client, eventId: string, league: SportDataLeague, event: SportDataEvent, participantIds: ReadonlyMap<string, string | null>): Promise<void> {
    const named = new Set((event.boxScores ?? []).flatMap((box) => box.lines.map((line) => line.player)));
    const rosterPlayers = (league.rosterPlayers ?? []).filter((player) => named.has(player.key));
    const [{ players }, { participants: field }] = await Promise.all([
      must(listEventPlayerField({ client, path: { eventId } }), `Read the player rows of ${event.name}`),
      must(listEventParticipants({ client, path: { eventId } }), `Read the field of ${event.name}`),
    ]);
    if (players.length === 0) {
      this.report({ sportLeague: league.name, subject: LoadSubject.PLAYER, action: LoadAction.CONFLICT, name: event.name, detail: 'no player rows: the league has no active player-pick template, or the roster sync has not filled its Season, so no player is pickable' });
      return;
    }
    const teamRowOf = new Map(field.map((row) => [row.participantId, row.id]));
    for (const player of unpickableRosterPlayers(rosterPlayers, participantIds, teamRowOf, players)) {
      this.report({ sportLeague: league.name, subject: LoadSubject.PLAYER, action: LoadAction.CONFLICT, name: player.name, detail: `not pickable in ${event.name}: ${player.reason}` });
    }
  }

  /**
   * The made-up parts of a test seed: tiers by odds, default prices, stored scores or results,
   * release. An event the run holds back stays a draft with what goes in before release; a bracket
   * event's play-in winners, cancellations and results go in on a later run, after its release.
   */
  private async finishTestEvent(client: Client, stored: Pick<SportEventDto, 'id' | 'playsMatches'>, league: SportDataLeague, event: SportDataEvent, participantIds: ReadonlyMap<string, string | null>): Promise<void> {
    const eventId = stored.id;
    const boxScores = this.contents.has(SportDataContent.BOX_SCORES) && (event.boxScores ?? []).length > 0;
    if (boxScores) await this.reportUnpickable(client, eventId, league, event, participantIds);
    const path = { eventId };
    const release = async (): Promise<void> => {
      if (this.releaseTestEvents) await must(releaseEvent({ client, path }), `Release ${event.name}`);
    };
    // Tiers and prices follow the field's one order (#1807), on the event's tier-set slot (#2044).
    const { event: read } = await must(getEvent({ client, path }), `Read ${event.name}`);
    // The event's own sets, one of which is its tier-set slot.
    const tierSet = read.tierSets.find((set) => set.isTierSetSlot);
    if (tierSet === undefined) throw new Error(`${event.name} has no tier-set slot to tier and price.`);
    const slotPath = { eventId, seasonSlotId: tierSet.seasonSlotId };
    await must(autoAssignEventSlotTiers({ client, path: slotPath, body: {} }), `Assign tiers for ${event.name}`);
    await must(autoAssignEventSlotPrices({ client, path: slotPath, body: await this.defaultPricing(client) }), `Assign prices for ${event.name}`);
    if (stored.playsMatches) {
      if (!this.releaseTestEvents) return;
      await release();
      await cancelPostponedGamesFor(client, eventId, event);
      await enterBracketResultsFor(client, eventId, event, this.options.resultsThrough ?? this.options.now, new Date(shiftedEventDates(event, this.offsetDays).startDate));
      if (boxScores) {
        const written = await enterBoxScoresFor(client, eventId, event, league.rosterPlayers ?? [], participantIds);
        this.report({ sportLeague: league.name, subject: LoadSubject.BOX_SCORE, action: LoadAction.ADD, name: event.name, detail: `${written} of ${(event.boxScores ?? []).length} Games' box scores` });
      }
      return;
    }
    if (this.resultsEnteredByHand) {
      // Results before release, so a run that dies between them leaves a draft the rerun finishes.
      await enterRaceResultsFor(client, eventId, event, participantIds);
      await release();
      return;
    }
    for (let roundNumber = 1; roundNumber <= event.rounds; roundNumber += 1) {
      const rows = event.field.flatMap((entry) => {
        const score = event.roundsPar === null ? null : golferRoundScore(entry, roundNumber, event.roundsPar);
        const participantId = found(participantIds.get(entry.player) ?? undefined, `${event.name}: the participant id for ${entry.player}`);
        return score ? [{ participantId, ...score }] : [];
      });
      if (rows.length > 0) {
        await must(applyEventGolfRoundScores({ client, path: { eventId, roundNumber }, body: { rows } }), `Store round ${roundNumber} of ${event.name}`);
      }
    }
    await release();
  }
}

/** A race test seed's finishing order, entered on the released event as one official result. */
async function enterRaceResultsFor(client: Client, eventId: string, event: SportDataEvent, participantIds: ReadonlyMap<string, string | null>): Promise<void> {
  const rows = event.field.flatMap(({ player, raceResult }) => (raceResult === undefined ? [] : [{
    participantId: found(participantIds.get(player) ?? undefined, `${event.name}: the participant id for ${player}`),
    resultStatus: raceResult.status,
    finishPosition: raceResult.finishPosition,
    startPosition: raceResult.startPosition ?? null,
  }]));
  await must(applyEventRaceResults({ client, path: { eventId }, body: { isOfficial: true, rows } }), `Enter the finishing order of ${event.name}`);
}

/**
 * A test seed's box scores for its decided Games (#2031), each through the test box score route as
 * a root admin enters one. Every line is checked against the site's Games first, so a bad line
 * writes no box score. Rewriting a box score already in changes nothing, so a later run enters the
 * Games decided since. Returns how many Games took their box score.
 */
async function enterBoxScoresFor(client: Client, eventId: string, event: SportDataEvent, rosterPlayers: readonly SportDataRosterPlayer[], participantIds: ReadonlyMap<string, string | null>): Promise<number> {
  const [{ matches }, { participants: field }] = await Promise.all([
    must(getEventBracket({ client, path: { eventId } }), `Read the bracket of ${event.name}`),
    must(listEventParticipants({ client, path: { eventId } }), `Read the field of ${event.name}`),
  ]);
  const participantOfRow = new Map(field.map((row) => [row.id, row.participantId]));
  const games = matches.flatMap((match) => match.games.map((game) => ({
    roundNumber: match.roundNumber,
    matchNumber: match.matchNumber,
    gameNumber: game.gameNumber,
    sportEventRoundMatchGameId: game.id,
    isFinal: game.isFinal,
    sideParticipantIds: match.sides.map((side) => (side.sportEventParticipantId === null ? null : participantOfRow.get(side.sportEventParticipantId) ?? null)),
  })));
  const { writes, problems } = boxScoreWrites(event, rosterPlayers, participantIds, games, matches);
  if (problems.length > 0) throw new Error(`${event.name}'s box scores cannot be loaded:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
  for (const write of writes) {
    await must(writeEventGameBoxScore({ client, path: { eventId, gameId: write.sportEventRoundMatchGameId }, body: write.body }), `Enter the box score of ${describeMatchPlace(write.place)} of ${event.name}`);
  }
  return writes.length;
}

/**
 * A week test seed's postponed games, cancelled on the released event before any result, as an
 * admin cancels a game moved out of its week: it counts for no pick and no standing.
 */
async function cancelPostponedGamesFor(client: Client, eventId: string, event: SportDataEvent): Promise<void> {
  const postponed = (event.matches ?? []).filter((candidate) => candidate.cancelled === true);
  if (postponed.length === 0) return;
  const bracket = (await must(getEventBracket({ client, path: { eventId } }), `Read the games of ${event.name}`)).matches;
  for (const match of postponed) {
    const place = matchPlaceOf(match);
    // A single game's status is its Game 1's, the one Game a week's game has.
    const gameOne = bracket.find((each) => each.roundNumber === place.roundNumber && each.matchNumber === place.matchNumber)?.games.find((game) => game.gameNumber === 1);
    if (gameOne === undefined) throw new Error(`${event.name} has no ${describeMatchPlace(match)} to cancel.`);
    await must(enterGameStatus({ client, path: { eventId, gameId: gameOne.id }, body: { status: 'CANCELLED', note: null } }), `Cancel the postponed ${describeMatchPlace(match)} of ${event.name}`);
  }
}

/**
 * A bracket test seed's results for the games already played (#1720): each match with a result in
 * the file whose kickoff (or, without one, the event's start) is at or before `through` and that
 * the site still has open. A round placed by reseeding (its sides wait on no link) takes the
 * server's proposed pairing first, the rule a real reseed follows, unless the site has placed it
 * already; each match's result then names the side as the match stands. The server reads which
 * rounds reseed from each round's slot pairing (#1926); the file shows such a round as a side with
 * no player that no link fills. Returns how many results went in.
 */
async function enterBracketResultsFor(client: Client, eventId: string, event: SportDataEvent, through: Date, eventStart: Date): Promise<number> {
  const matches = event.matches ?? [];
  if (!matches.some((match) => match.result !== undefined)) return 0;
  const stored = await must(getEventBracket({ client, path: { eventId } }), `Read the bracket of ${event.name}`);
  const dueMatches = dueResultMatches(matches, stored.matches, through, eventStart);
  const due = new MatchPlaceMap(dueMatches.map((place) => [place, true] as const));
  const rounds = [...new Set(matches.map((match) => match.roundNumber))].sort((left, right) => left - right);
  const links = matches.flatMap((match) => (match.advancesTo ? [match.advancesTo] : []));
  const linked = (match: SportDataMatch, sideNumber: number) => links.some((link) => link.sideNumber === sideNumber && isAtPlace(link, match));
  for (const roundNumber of rounds) {
    const round = matches.filter((match) => match.roundNumber === roundNumber);
    const waitsOnReseed = round.some((match) => match.sides.some((side) => side.player === null && !linked(match, side.sideNumber)));
    const results = round.flatMap((match) => (match.result && due.has(match) ? [{ place: matchPlaceOf(match), result: match.result, sideLines: sidePeriodLines(match), games: match.games ?? [] }] : []));
    if (results.length === 0) continue;
    const unplaced = stored.matches.some((match) => match.roundNumber === roundNumber
      && match.sides.some((side) => side.sportEventParticipantId === null));
    if (waitsOnReseed && unplaced) {
      const proposal = await must(proposeEventRoundMatchups({ client, path: { eventId, roundNumber } }), `Propose round ${roundNumber} of ${event.name}`);
      await must(setEventRoundMatchups({ client, path: { eventId, roundNumber }, body: { matches: proposal.matches } }), `Place round ${roundNumber} of ${event.name}`);
    }
    for (const { place, result, sideLines, games } of results) {
      // A series' Games go in before its result (27.2b), each completed as it is entered, as the
      // result route completes a single game when its result goes in.
      for (const { gameNumber, scheduledAt, sides } of games) {
        const body = { scheduledAt: new Date(scheduledAt).toISOString(), status: MatchStatus.COMPLETED, completedAt: new Date().toISOString(), sides };
        await must(writeTestSeriesGame({ client, path: { eventId, ...place, gameNumber }, body }), `Enter Game ${gameNumber} of ${describeMatchPlace(place)} of ${event.name}`);
      }
      // Each side's periods go in as its line of Game 1, as a root admin enters them (#3284).
      const gameOne = stored.matches.find((match) => isAtPlace(place, match))?.games.find((game) => game.gameNumber === 1);
      for (const { sideNumber, periodScores } of sideLines) {
        if (gameOne === undefined) throw new Error(`${describeMatchPlace(place)} of ${event.name} has no Game 1 to enter its period scores on`);
        await must(saveGameSideLine({ client, path: { eventId, gameId: gameOne.id, sideNumber }, body: { periodScores, note: null } }), `Enter side ${sideNumber}'s period scores of ${describeMatchPlace(place)} of ${event.name}`);
      }
      const body = {
        winnerSideNumber: result.winnerSideNumber,
        sides: result.sides.map((side) => ({ ...side, shootoutScore: side.shootoutScore ?? null })),
        ending: result.ending,
      };
      await must(recordEventMatchResult({ client, path: { eventId, ...place }, body }), `Enter the result of ${describeMatchPlace(place)} of ${event.name}`);
    }
  }
  return dueMatches.length;
}

/**
 * Brings the test events a test seed loaded on an earlier run up to date (#1720): enters the
 * results of the games played since, and moves each event on as a real one goes, to In Progress
 * once it starts and to Completed (which settles its contests) once every result is in. Only for
 * a test seed whose file carries results; the event's dates are the site's, not the file's.
 */
export async function catchUpTestEvents(
  file: SportDataFile,
  options: Pick<LoadSportDataOptions, 'getClient' | 'now' | 'mode' | 'log' | 'resultsThrough'>,
): Promise<LoadRow[]> {
  if (!file.scope.contents.includes(SportDataContent.RESULTS)) return [];
  const apply = options.mode === LoadMode.APPLY;
  const through = options.resultsThrough ?? options.now;
  const client = await options.getClient();
  const { sportLeagues } = await must(listSportLeagues({ client, query: { sport: file.scope.sport } }), 'List sport leagues');
  const rows: LoadRow[] = [];
  for (const league of file.sportLeagues) {
    const siteLeague = sportLeagues.find((row) => row.name.toLowerCase() === league.name.toLowerCase());
    if (!siteLeague) continue;
    const events = await currentSeasonEvents(client, siteLeague);
    for (const stored of events) {
      if (stored.status !== SportEventStatus.SCHEDULED && stored.status !== SportEventStatus.IN_PROGRESS) continue;
      const fileName = testSeedEventNameOf(stored.name);
      const fileEvent = fileName === null ? undefined : league.events.find((event) => event.name === fileName);
      if (!fileEvent) continue;
      const eventStart = new Date(stored.startDate);
      const { playsMatches } = stored;
      const details: string[] = [];
      let everyResultIn = true;
      if (playsMatches) {
        const bracket = await must(getEventBracket({ client, path: { eventId: stored.id } }), `Read the bracket of ${stored.name}`);
        const due = dueResultMatches(fileEvent.matches ?? [], bracket.matches, through, eventStart);
        const decided = new MatchPlaceMap([...due, ...bracket.matches.filter((match) => match.status !== MatchStatus.SCHEDULED)].map((match) => [match, true] as const));
        everyResultIn = (fileEvent.matches ?? []).every((match) => match.result === undefined || decided.has(match));
        if (due.length > 0) {
          // The Games go where the site has the event, as the first run's shift put them (#1722).
          if (apply) await enterBracketResultsFor(client, stored.id, { ...fileEventOnSite(fileEvent, eventStart), name: stored.name }, through, eventStart);
          details.push(`${due.length} ${due.length === 1 ? 'result' : 'results'} entered`);
          if (file.scope.contents.includes(SportDataContent.BOX_SCORES) && (fileEvent.boxScores ?? []).length > 0) {
            const written = apply ? await enterBoxScoresFor(client, stored.id, { ...fileEvent, name: stored.name }, league.rosterPlayers ?? [], await participantIdsOnSite(client, league, siteLeague.id, sportLeagueDefinitionOf(file.scope.sport, file.scope).participantType)) : 0;
            if (apply && written > 0) details.push(`${written} box ${written === 1 ? 'score' : 'scores'} entered`);
          }
        }
      }
      let action: LoadAction = LoadAction.UPDATE;
      for (const toStatus of testEventTransitions(stored, { now: options.now, playsMatches, everyResultIn })) {
        const label = toStatus === SportEventStatus.COMPLETED ? 'Completed' : 'In Progress';
        if (apply) {
          // A refused move (a slot that moved on meanwhile) is reported, not fatal: the rest of the run goes on.
          const error = await setTestSlots(client, stored, toStatus);
          if (error !== undefined) {
            action = LoadAction.CONFLICT;
            details.push(`not moved to ${label}: ${refusalMessage(error)}`);
            break;
          }
        }
        details.push(toStatus === SportEventStatus.COMPLETED ? 'moved to Completed, settling its contests' : 'moved to In Progress');
      }
      if (details.length === 0) continue;
      const row: LoadRow = { sportLeague: league.name, subject: LoadSubject.EVENT, action, name: stored.name, detail: details.join('; ') };
      rows.push(row);
      options.log?.(`${league.name} ${stored.name}: ${row.detail}`);
    }
  }
  return rows;
}

/**
 * Refuses an event whose file states no play-in links when a play-in match its entries start in
 * sends its winner nowhere: the file leaves the links to the league's definition (#3695), which
 * every Season copies, so a match with none is a definition the format does not fit.
 */
function unlinkedPlayIns(event: FieldSource, starts: readonly { matchNumber: number }[], seatSlots: readonly SeasonSlotBracketSeatsDto[]): void {
  const links = seatSlots.flatMap((slot) => slot.playInLinks);
  const unlinked = [...new Set(starts.map((start) => start.matchNumber))].filter((matchNumber) => !links.some((link) => link.matchNumber === matchNumber && link.outcome === PlayInOutcome.WINNER));
  if (unlinked.length > 0) throw new Error(`${event.name}: the file states no play-in links, and the league's Season links no winner of play-in match ${unlinked.join(', ')}.`);
}

/** What a refused API call says: the error envelope's message, or the body as JSON when it has none. */
function refusalMessage(error: unknown): string {
  const envelope = typeof error === 'object' && error !== null && 'error' in error ? error.error : null;
  return typeof envelope === 'object' && envelope !== null && 'message' in envelope && typeof envelope.message === 'string'
    ? envelope.message
    : JSON.stringify(error);
}

/** selectTestSeedEvents against the site: reads each sport league's events of the seed's season. */
export async function selectTestSeedEventsOnSite(
  file: SportDataFile,
  getClient: () => Promise<Client>,
  eventsPerLeague: number,
  now: Date,
): Promise<TestSeedSelection> {
  const client = await getClient();
  const { sportLeagues } = await must(listSportLeagues({ client, query: { sport: file.scope.sport } }), 'List sport leagues');
  const stored = new Map<string, StoredTestEvent[]>();
  for (const league of file.sportLeagues) {
    const existing = sportLeagues.find((row) => row.name.toLowerCase() === league.name.toLowerCase());
    if (!existing) continue;
    const events = await currentSeasonEvents(client, existing);
    stored.set(league.name.toLowerCase(), events.map((event) => ({ name: event.name, status: event.status, startDate: event.startDate })));
  }
  return selectTestSeedEvents(file, stored, eventsPerLeague, now);
}

/**
 * A site league's events in its current Season (#2003). Test events are dated forward to now, so
 * they are created in, and read from, the Season under way; a league with no Season is refused,
 * since Seasons are added by migration.
 */
/** Sets the slots `testSlotsToSet` names, as a root admin, read afresh; answers the first refusal, if any. */
async function setTestSlots(client: Client, stored: Pick<SportEventDto, 'id' | 'name'>, toStatus: typeof SportEventStatus.IN_PROGRESS | typeof SportEventStatus.COMPLETED) {
  const { event } = await must(getEvent({ client, path: { eventId: stored.id } }), `Read ${stored.name}`);
  for (const slot of testSlotsToSet(event.slots, toStatus)) {
    const { error } = await setEventSlotStatus({ throwOnError: false, client, path: { eventId: event.id, seasonSlotId: slot.id }, body: { toStatus } });
    if (error !== undefined) return error;
  }
  return undefined;
}

/** An event read from the API with its shown name (#2314). */
function storedEventOf(event: SportEventDto): StoredEvent {
  return { ...event, name: eventNameLabel(event) };
}

async function currentSeasonEvents(client: Client, league: Pick<SportLeagueDto, 'id' | 'name' | 'currentSeasonId'>): Promise<StoredEvent[]> {
  if (league.currentSeasonId === null) {
    throw new Error(`${league.name} has no current Season: a sport league's Seasons are added by migration, not by test data.`);
  }
  const { events } = await must(listEvents({ client, query: { sportLeagueSeasonId: league.currentSeasonId } }), `List ${league.name} events`);
  return events.map(storedEventOf);
}

/** The file league's row on the site: by its stored URL segment where the file names one, else, for an older file, by name. */
function siteLeagueOf(sportLeagues: readonly SportLeagueDto[], league: Pick<SportDataLeague, 'name' | 'urlSegment'>): SportLeagueDto | undefined {
  return league.urlSegment === undefined
    ? sportLeagues.find((row) => row.name.toLowerCase() === league.name.toLowerCase())
    : sportLeagues.find((row) => row.urlSegment === league.urlSegment);
}

/** Loads the file, or in a dry run reports what loading it would do. Returns one row per subject. */
/** How long the run waits for a roster sync it queued, and how often it looks. */
const ROSTER_SYNC_WAIT_MS = 120_000;
const ROSTER_SYNC_POLL_MS = 500;
/** How far the loader reads Activity back from its own clock, for a server whose clock runs behind it. */
const CLOCK_SKEW_MARGIN_MS = 60_000;

/**
 * Waits until the league's roster syncs queued since `since` have run, as Activity shows them, so
 * the field written next gets its players. A failed sync stops the run.
 */
async function awaitRosterSync(client: Client, sportLeagueId: string, since: Date, leagueName: string): Promise<void> {
  const started = Date.now();
  for (;;) {
    const { jobs } = await must(listActivity({ client, query: { sportLeagueId, from: since.toISOString(), view: 'ALL' } }), `Read ${leagueName}'s activity`);
    const syncs = jobs.filter((job) => job.type === BackgroundJobType.SYNC_LEAGUE_ROSTER);
    const failed = syncs.find((job) => job.status === BackgroundJobStatus.FAILED);
    if (failed) throw new Error(`${leagueName}: the test data roster's sync failed (job ${failed.id}).`);
    if (syncs.length > 0 && syncs.every((job) => job.status === BackgroundJobStatus.SUCCEEDED)) return;
    if (Date.now() - started > ROSTER_SYNC_WAIT_MS) throw new Error(`${leagueName}: the test data roster's sync has not run after ${ROSTER_SYNC_WAIT_MS / 1000} s.`);
    await new Promise((resolve) => setTimeout(resolve, ROSTER_SYNC_POLL_MS));
  }
}

export async function loadSportData(file: SportDataFile, options: LoadSportDataOptions): Promise<LoadRow[]> {
  const { sports } = await must(listSports({ client: await options.getClient() }), 'List sports');
  if (!findSportRow(sports, file.scope.sport)) throw new Error(`No ${file.scope.sport} sport row; the reference-data migration has not run.`);
  const loader = new Loader(file, options);
  if (isTestSlate(file)) {
    if (!options.event?.trim()) throw new Error('A test slate fills one event: name it (--event).');
    await loader.runSlate(options.event);
  } else {
    if (options.event !== undefined || options.replaceField) {
      throw new Error('--event and --replace-field go with a test slate; this file carries its own events.');
    }
    await loader.run();
  }
  return loader.rows;
}
