/**
 * What the root admin's League page, its structure, Seasons, participants, positions and conferences,
 * and an event's own page (#1865, #1889) are computed from. The league, its definitions and its
 * Seasons are the sport catalog's, the events and their fields the events', the players' names,
 * feed ids and rosters the participants', the providers, their codes and the sync runs the provider
 * data's, and the tier profile, setups and event pages their owners'. This joins them, each page in a
 * fixed number of reads however many runs, events, participants and slots there are.
 */
import type {
  ChampionshipSeasonReader,
  ContestSetupRepository,
  PlatformTierProfileRepository,
  ProviderDefinitionMappingRepository,
  ProviderSettingsRepository,
  ProviderSyncRunRepository,
  SeasonRosterRow,
  SeasonSlotStartFacts,
  SlotPlayReader,
  SportEventPageFacts,
  SportEventParticipantRepository,
  SportEventPlayerFieldRow,
  SportEventRepository,
  SportLeagueEventFacts,
  SportLeagueEventReader,
  SportLeaguePageEvent,
  SportLeaguePageEventRow,
  SportLeaguePageLeague,
  SportLeaguePageLeagueRow,
  SportLeaguePageParticipant,
  SportLeaguePageRosterRow,
  SportLeagueParticipantProviderMappingRepository,
  SportLeagueParticipantRepository,
  SportLeagueRepository,
  SportLeagueRosterRepository,
  SportLeagueSeasonRepository,
  SportLeagueStructureReader,
  SportLeagueSyncFacts,
} from '@poolmaster/shared/db';
import {
  buildEventPagePath,
  eventTakesSync,
  isTestEvent,
  ProviderSyncKind,
  seasonsToSync,
  syncProviderOf,
  type EventKindSyncProvider,
  type MappedProviderLeague,
  type SeasonSlotEvent,
  type SeasonSlotStartTiming,
  type SportLeagueConference,
  type SportLeaguePhaseDefinition,
  type SportLeaguePosition,
  type SportLeaguePositionProviderCode,
  type SportLeagueSeasonDetail,
} from '@poolmaster/shared/domain';
import type { EventPageReader } from '../event-pages/event-page-reader';

export interface SportLeaguePageReaderDeps {
  sportLeagues: Pick<SportLeagueRepository, 'findPageLeague' | 'findCurrentSeason'>;
  structure: SportLeagueStructureReader;
  seasons: Pick<SportLeagueSeasonRepository, 'findSlotStartFacts' | 'findSlotNames' | 'findTeamsOfSeason'>;
  events: SportLeagueEventReader;
  field: Pick<SportEventParticipantRepository, 'findBySportEvent'>;
  sportEvents: Pick<SportEventRepository, 'countParticipants'>;
  slotPlays: Pick<SlotPlayReader, 'findEventIdsOnSlots'>;
  participants: Pick<SportLeagueParticipantRepository, 'findForLeaguePage' | 'findNamesInOrder'>;
  participantMappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findShownIdsOfLeague' | 'findShownIds'>;
  rosters: Pick<SportLeagueRosterRepository, 'findRowsOfSeason' | 'findPositionIds'>;
  providers: Pick<ProviderSettingsRepository, 'findSyncsCardLeagues' | 'findMappedLeagues'>;
  definitionMappings: Pick<ProviderDefinitionMappingRepository, 'findSlotValuesOfLeague' | 'findPositionCodesOfLeague' | 'findConferenceCodesOfLeague' | 'findLeaguesNamingPositions' | 'findEventsPlacements'>;
  syncRuns: Pick<ProviderSyncRunRepository, 'findLatestOfLeague' | 'findLatestOfEvents'>;
  tierProfiles: Pick<PlatformTierProfileRepository, 'findSources'>;
  templates: Pick<ContestSetupRepository, 'hasSetupPickingPlayers'>;
  eventPages: Pick<EventPageReader, 'findActiveOfEvents'>;
  years: Pick<ChampionshipSeasonReader, 'findFrozen'>;
}

/** What `SportLeaguePageReader` answers: the type its callers and their tests name. */
export type SportLeaguePageReads = Pick<SportLeaguePageReader, keyof SportLeaguePageReader>;

/** The row an id names, read with the ids that ask for it: a foreign key holds each, so a missing one is a fault. */
function rowOf<Row>(rows: ReadonlyMap<string, Row>, id: string, what: string): Row {
  const row = rows.get(id);
  if (row === undefined) throw new Error(`${what} ${id} was not among those read`);
  return row;
}

/** A Season slot's timing as the start rules read it. */
function toTiming({ status, isTestData, start }: SeasonSlotStartFacts): SeasonSlotStartTiming {
  return { status, isTestData, startsAt: start?.at ?? null, startsAtPrecision: start?.precision ?? null };
}

/** One event of `league` as its pages read it: a test event by its slots, its syncs the league's that reach it (`eventTakesSync`). */
function toPageEvent({ seasonSlotIds, namedAtOurKeys, sportLeagueId: _sportLeagueId, ...event }: SportLeaguePageEventRow, league: SportLeaguePageLeague, timings: ReadonlyMap<string, SeasonSlotStartTiming>): SportLeaguePageEvent {
  const slots = seasonSlotIds.map((id) => rowOf(timings, id, 'Season slot'));
  const isTestData = isTestEvent(slots);
  const kindSyncProviders = Object.values(ProviderSyncKind).flatMap((syncKind): EventKindSyncProvider[] => {
    const mapping = syncProviderOf(league, syncKind);
    return mapping === null || !eventTakesSync(mapping.syncProvider, { isTestData, namedAtOurKeys }) ? [] : [{ syncKind, providerCode: mapping.providerCode, syncStart: mapping.providerSyncStart }];
  });
  return { ...event, isTestData, slots, kindSyncProviders };
}

/** Each code as a page shows it, with the provider league it is from (#2001, #2052), by that league's code and then its own. */
function shownCodes(codes: ReadonlyArray<{ providerCode: string; sportLeagueProviderMappingId: string }>, leagueOf: ReadonlyMap<string, MappedProviderLeague>): SportLeaguePositionProviderCode[] {
  return codes
    .map(({ providerCode, sportLeagueProviderMappingId }) => {
      const at = rowOf(leagueOf, sportLeagueProviderMappingId, 'Provider mapping');
      return { providerCode, provider: at.providerCode, providerLeagueCode: at.providerLeagueCode, providerLeagueName: at.providerLeagueName };
    })
    .sort((left, right) => left.providerLeagueCode.localeCompare(right.providerLeagueCode) || left.providerCode.localeCompare(right.providerCode));
}

/** These rows by the id `keyOf` reads. */
function groupedBy<Row>(rows: readonly Row[], keyOf: (row: Row) => string): ReadonlyMap<string, readonly Row[]> {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const group = groups.get(keyOf(row));
    if (group === undefined) groups.set(keyOf(row), [row]);
    else group.push(row);
  }
  return groups;
}

export class SportLeaguePageReader {
  constructor(private readonly deps: SportLeaguePageReaderDeps) {}

  /**
   * What a league's Syncs card is computed from; null for no such league.
   * Called by: `SportLeaguePageService`. Don't use for: every league's overview (`SportLeagueOverviewReader`).
   */
  async readSyncFacts(sportLeagueId: string): Promise<SportLeagueSyncFacts | null> {
    const row = await this.deps.sportLeagues.findPageLeague(sportLeagueId);
    if (row === null) return null;
    const rosterMappingIds = row.syncs.filter(({ syncKind }) => syncKind === ProviderSyncKind.ROSTER).map(({ mapping }) => mapping.id);
    const [league, latestRuns, namingPositions, readsBoxScores] = await Promise.all([
      this.withProviders(row),
      this.deps.syncRuns.findLatestOfLeague(sportLeagueId),
      this.deps.definitionMappings.findLeaguesNamingPositions(rosterMappingIds),
      this.deps.templates.hasSetupPickingPlayers(sportLeagueId),
    ]);
    return { league, latestRuns, syncsRoster: namingPositions.has(sportLeagueId), readsBoxScores };
  }

  /** What a league's Events grid is computed from; null for no such league. Called by: `SportLeaguePageService`. Don't use for: one event (`readEventPageFacts`). */
  async readEventFacts(sportLeagueId: string): Promise<SportLeagueEventFacts | null> {
    const row = await this.deps.sportLeagues.findPageLeague(sportLeagueId);
    if (row === null) return null;
    const [league, events] = await Promise.all([this.withProviders(row), this.deps.events.findEventsOfLeague(sportLeagueId)]);
    const eventIds = events.map((event) => event.id);
    const [timings, fieldSizes, latestRunsByEvent] = await Promise.all([
      this.timingsOf(events),
      this.deps.sportEvents.countParticipants(eventIds),
      this.deps.syncRuns.findLatestOfEvents(eventIds),
    ]);
    return { league, events: events.map((event) => toPageEvent(event, league, timings)), fieldSizes: new Map([...fieldSizes].filter(([, size]) => size > 0)), latestRunsByEvent };
  }

  /** The league's phase and slot definitions with every provider's values for them (#2002), in no order; null for no such league. Called by: `SportLeaguePageService`. */
  async readStructure(sportLeagueId: string): Promise<SportLeaguePhaseDefinition[] | null> {
    const [phases, values, leagueOf] = await Promise.all([
      this.deps.structure.findStructure(sportLeagueId),
      this.deps.definitionMappings.findSlotValuesOfLeague(sportLeagueId),
      this.providerLeaguesByMapping(sportLeagueId),
    ]);
    if (phases === null) return null;
    const valuesOf = groupedBy(values, (value) => value.slotDefinitionId);
    return phases.map((phase) => ({
      ...phase,
      competitions: phase.competitions.map((competition) => ({
        ...competition,
        slots: competition.slots.map((slot) => ({
          ...slot,
          providerMappings: (valuesOf.get(slot.id) ?? []).map(({ id, matchType, providerValue, providerSeasonPlace, sportLeagueProviderMappingId }) => {
            const at = rowOf(leagueOf, sportLeagueProviderMappingId, 'Provider mapping');
            return { id, matchType, providerValue, providerSeasonPlace, providerId: at.providerRowId, providerName: at.providerName, providerLeagueCode: at.providerLeagueCode, providerLeagueName: at.providerLeagueName };
          }),
        })),
      })),
    }));
  }

  /**
   * The league's Seasons with their provider ids, phases and slots (#2003), in no order; null for no such league.
   * Called by: `SportLeaguePageService`, `SportLeagueSetupChecksService`.
   * Don't use for: one Season or its slots (`SportLeagueSeasonRepository`).
   */
  async readSeasons(sportLeagueId: string): Promise<SportLeagueSeasonDetail[] | null> {
    const league = await this.deps.structure.findSeasons(sportLeagueId);
    if (league === null) return null;
    const { seasons, currentSeasonId } = league;
    const competitions = seasons.flatMap((season) => season.phases.flatMap((phase) => phase.competitions));
    const slots = competitions.flatMap((competition) => competition.slots);
    const [eventIdOf, placementOf, champions, providerLeagues] = await Promise.all([
      this.deps.slotPlays.findEventIdsOnSlots(slots.map((slot) => slot.id)),
      // A slot's games are placed by the mapping the events sync reads (#3288).
      this.deps.definitionMappings.findEventsPlacements(slots.map((slot) => slot.slotDefinitionId)),
      this.namesOf(competitions.flatMap(({ championParticipantId }) => championParticipantId ?? [])),
      this.deps.providers.findMappedLeagues(seasons.flatMap((season) => season.providerIds.map((at) => at.providerLeagueId))),
    ]);
    const readBySync = new Set(seasonsToSync(seasons, currentSeasonId).map((season) => season.id));
    return seasons.map(({ providerIds, phases, ...season }) => ({
      ...season,
      isCurrent: season.id === currentSeasonId,
      readBySync: readBySync.has(season.id),
      providerMappings: providerIds.map(({ providerLeagueId, ...at }) => {
        const providerLeague = rowOf(providerLeagues, providerLeagueId, 'Provider league');
        return { ...at, providerId: providerLeague.providerRowId, providerName: providerLeague.providerName, providerLeagueId, providerLeagueCode: providerLeague.providerLeagueCode };
      }),
      phases: phases.map((phase) => ({
        ...phase,
        competitions: phase.competitions.map((competition) => ({
          ...competition,
          championName: competition.championParticipantId === null ? null : rowOf(champions, competition.championParticipantId, 'Participant'),
          slots: competition.slots.map((slot) => ({
            ...slot,
            sportEventId: eventIdOf.get(slot.id) ?? null,
            placedByWindow: placementOf.get(slot.slotDefinitionId)?.byWindow ?? false,
            placedByConfirmedGames: placementOf.get(slot.slotDefinitionId)?.byConfirmedGames ?? false,
          })),
        })),
      })),
    }));
  }

  /** The events covering Season slots, by id (#3409): each one asked about that exists, with its shown name. Called by: `SportLeaguePageService`. */
  async readSlotEvents(sportEventIds: readonly string[]): Promise<SeasonSlotEvent[]> {
    return this.deps.events.findSlotEvents(sportEventIds);
  }

  /** Which of these Seasons are in a championship year that takes no change any more (#4017), by id. Called by: `SportLeaguePageService`. Don't use for: one place, before a write to it (`requireYearOpen`). */
  async readYearClosedSeasonIds(sportLeagueSeasonIds: readonly string[]): Promise<ReadonlySet<string>> {
    return (await this.deps.years.findFrozen({ seasonSlotIds: [], sportLeagueSeasonIds })).sportLeagueSeasonIds;
  }

  /** The league's participants, by name, each with its shown feed id and a player's row on the current Season's roster (#2025); null for no such league. Called by: `SportLeaguePageService`. */
  async readParticipants(sportLeagueId: string): Promise<SportLeaguePageParticipant[] | null> {
    const league = await this.deps.sportLeagues.findCurrentSeason(sportLeagueId);
    if (league === null) return null;
    const [participants, shownIds, rosters] = await Promise.all([
      this.deps.participants.findForLeaguePage(sportLeagueId),
      this.deps.participantMappings.findShownIdsOfLeague(sportLeagueId),
      league.currentSeasonId === null ? [] : this.deps.rosters.findRowsOfSeason(league.currentSeasonId),
    ]);
    const rosterOf = league.currentSeasonId === null || rosters.length === 0
      ? new Map<string, SportLeaguePageRosterRow>()
      : await this.rosterRows({ sportLeagueId, sportLeagueSeasonId: league.currentSeasonId }, rosters, new Map(participants.map(({ id, name }) => [id, name])));
    return participants.map((participant) => ({ participant, mapping: shownIds.get(participant.id) ?? null, roster: rosterOf.get(participant.id) ?? null }));
  }

  /** The league's positions with every provider's codes for them, by display order (#2001); null for no such league. Called by: `SportLeaguePageService`. */
  async readPositions(sportLeagueId: string): Promise<SportLeaguePosition[] | null> {
    const [positions, codes, leagueOf] = await Promise.all([
      this.deps.structure.findPositions(sportLeagueId),
      this.deps.definitionMappings.findPositionCodesOfLeague(sportLeagueId),
      this.providerLeaguesByMapping(sportLeagueId),
    ]);
    if (positions === null) return null;
    const codesOf = groupedBy(codes, (code) => code.positionId);
    return positions.map((position) => ({ ...position, providerCodes: shownCodes(codesOf.get(position.id) ?? [], leagueOf) }));
  }

  /** The league's conferences with their divisions and every provider's codes, by display order (#2052); null for no such league. Called by: `SportLeaguePageService`. */
  async readConferences(sportLeagueId: string): Promise<SportLeagueConference[] | null> {
    const [conferences, codes, leagueOf] = await Promise.all([
      this.deps.structure.findConferences(sportLeagueId),
      this.deps.definitionMappings.findConferenceCodesOfLeague(sportLeagueId),
      this.providerLeaguesByMapping(sportLeagueId),
    ]);
    if (conferences === null) return null;
    const conferenceCodes = groupedBy(codes.conferences, (code) => code.conferenceId);
    const divisionCodes = groupedBy(codes.divisions, (code) => code.divisionId);
    return conferences.map((conference) => ({
      ...conference,
      providerCodes: shownCodes(conferenceCodes.get(conference.id) ?? [], leagueOf),
      divisions: conference.divisions.map((division) => ({ ...division, providerCodes: shownCodes(divisionCodes.get(division.id) ?? [], leagueOf) })),
    }));
  }

  /**
   * One event's player rows (#2025), by team name then player name, each with its tier in the named
   * slot's player set (#2054); null for no such event. Called by: `SportLeaguePageService`.
   */
  async readEventPlayerField(sportEventId: string, seasonSlotId?: string): Promise<SportEventPlayerFieldRow[] | null> {
    const event = await this.deps.events.findEventSeason(sportEventId);
    if (event === null) return null;
    const [rows, tierNumberOf] = await Promise.all([
      this.deps.events.findPlayerRows(sportEventId),
      seasonSlotId === undefined ? new Map<string, number | null>() : this.deps.events.findPlayerTierNumbers(sportEventId, seasonSlotId),
    ]);
    if (rows.length === 0) return [];
    const [names, positionIdOf, codeOf] = await Promise.all([
      this.namesOf(rows.flatMap((row) => [row.participantId, row.teamId])),
      this.deps.rosters.findPositionIds(event.sportLeagueSeasonId, rows.map((row) => row.participantId)),
      this.positionCodes(event.sportLeagueId),
    ]);
    return rows.map(({ teamId, ...row }) => {
      const positionId = positionIdOf.get(row.participantId);
      return {
        ...row,
        name: rowOf(names, row.participantId, 'Participant'),
        teamName: rowOf(names, teamId, 'Participant'),
        positionCode: positionId === undefined ? null : rowOf(codeOf, positionId, 'Position'),
        tierNumber: tierNumberOf.get(row.sportEventParticipantId) ?? null,
      };
    }).sort((a, b) => a.teamName.localeCompare(b.teamName) || a.name.localeCompare(b.name) || a.sportEventParticipantId.localeCompare(b.sportEventParticipantId));
  }

  /** What one event's page header, sync rows and field are computed from (#1889); null for no such event. Called by: `SportLeaguePageService`. Don't use for: a league's events (`readEventFacts`). */
  async readEventPageFacts(sportEventId: string): Promise<SportEventPageFacts | null> {
    const event = await this.deps.events.findEvent(sportEventId);
    if (event === null) return null;
    const [row, field, runs, pages, timings] = await Promise.all([
      this.deps.sportLeagues.findPageLeague(event.sportLeagueId),
      this.deps.field.findBySportEvent(sportEventId),
      this.deps.syncRuns.findLatestOfEvents([sportEventId]),
      // A page names a slot definition (#2010, #2050): the event's page shows one of its slots.
      this.deps.eventPages.findActiveOfEvents([sportEventId]),
      this.timingsOf([event]),
    ]);
    // Every event names a sport league (a foreign key), so it is there.
    if (row === null) return null;
    const participantIds = field.map((each) => each.participantId);
    const [league, tierSources, names, shownIds] = await Promise.all([
      this.withProviders(row),
      this.deps.tierProfiles.findSources(row.platformTierProfileId),
      this.namesOf(participantIds),
      this.deps.participantMappings.findShownIds(event.sportLeagueId, participantIds),
    ]);
    if (tierSources === null) throw new Error(`Tier profile ${row.platformTierProfileId} was not found`);
    const page = pages.at(0);
    return {
      league,
      tierSources,
      event: toPageEvent(event, league, timings),
      latestRuns: runs.get(sportEventId) ?? [],
      field: field.map((each) => ({
        id: each.id,
        status: each.status,
        oddsToWin: each.oddsToWin ?? null,
        seedNumber: each.seedNumber ?? null,
        ranking: each.ranking ?? null,
        name: rowOf(names, each.participantId, 'Participant'),
        mapping: shownIds.get(each.participantId) ?? null,
      })).sort((left, right) => left.id.localeCompare(right.id)),
      eventPagePath: page === undefined ? null : buildEventPagePath(page),
    };
  }

  /** The league's row with the provider each of its syncs reads. */
  private async withProviders({ syncs, id, sport, isActive, timeZone, autoReleaseDaysBeforeStart }: SportLeaguePageLeagueRow): Promise<SportLeaguePageLeague> {
    const providerLeagues = await this.deps.providers.findSyncsCardLeagues(syncs.map(({ mapping }) => mapping.providerLeagueId));
    return {
      id, sport, isActive, timeZone, autoReleaseDaysBeforeStart,
      syncProviders: syncs.map(({ syncKind, mapping }) => ({ syncKind, mapping: { id: mapping.id, ...rowOf(providerLeagues, mapping.providerLeagueId, 'Provider league') } })),
    };
  }

  /** The start timing of every slot these events play, by the slot's id. */
  private async timingsOf(events: readonly SportLeaguePageEventRow[]): Promise<ReadonlyMap<string, SeasonSlotStartTiming>> {
    const facts = await this.deps.seasons.findSlotStartFacts(events.flatMap((event) => event.seasonSlotIds));
    return new Map(facts.map((slot) => [slot.seasonSlotId, toTiming(slot)]));
  }

  /** The provider league each of the league's provider mappings names, by the mapping's id. */
  private async providerLeaguesByMapping(sportLeagueId: string): Promise<ReadonlyMap<string, MappedProviderLeague>> {
    const mappings = await this.deps.structure.findMappings(sportLeagueId);
    const leagues = await this.deps.providers.findMappedLeagues(mappings.map((mapping) => mapping.providerLeagueId));
    return new Map(mappings.map((mapping) => [mapping.id, rowOf(leagues, mapping.providerLeagueId, 'Provider league')]));
  }

  private async namesOf(participantIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    return new Map((await this.deps.participants.findNamesInOrder([...new Set(participantIds)])).map(({ id, name }) => [id, name]));
  }

  private async positionCodes(sportLeagueId: string): Promise<ReadonlyMap<string, string>> {
    return new Map((await this.deps.structure.findPositions(sportLeagueId) ?? []).map(({ id, code }) => [id, code]));
  }

  /** Each player's roster row as the Participants page shows it: their team, their position and the slot their rating is as of (#2028), by the player's id. */
  private async rosterRows({ sportLeagueId, sportLeagueSeasonId }: { sportLeagueId: string; sportLeagueSeasonId: string }, rosters: readonly SeasonRosterRow[], names: ReadonlyMap<string, string>): Promise<Map<string, SportLeaguePageRosterRow>> {
    const [teamOf, codeOf, slotOf] = await Promise.all([
      this.deps.seasons.findTeamsOfSeason(sportLeagueSeasonId),
      this.positionCodes(sportLeagueId),
      this.deps.seasons.findSlotNames(rosters.flatMap((row) => row.ratingAsOfSeasonSlotId ?? [])),
    ]);
    return new Map(rosters.map((row) => {
      const teamId = rowOf(teamOf, row.seasonTeamId, 'Season team');
      return [row.participantId, {
        teamId,
        teamName: rowOf(names, teamId, 'Participant'),
        positionCode: rowOf(codeOf, row.positionId, 'Position'),
        lastSeenAt: row.lastSeenAt,
        rating: row.rating,
        ratingAsOf: row.ratingAsOfSeasonSlotId === null ? null : { seasonSlotId: row.ratingAsOfSeasonSlotId, ...rowOf(slotOf, row.ratingAsOfSeasonSlotId, 'Season slot') },
      }] as const;
    }));
  }
}
