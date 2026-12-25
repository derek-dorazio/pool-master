/**
 * Prisma adapter for the root admin's League page (#1865): one sport league's syncs, events,
 * participants and structure, each in a fixed number of grouped reads however many runs, events,
 * participants and slots it has.
 */
import { testSlotName } from '@poolmaster/shared/display-strings';
import type { Prisma } from '@prisma/client';
import { readSeatSeeds, seededBySeat } from './seat-seeds';
import { FIELD_ROWS } from './field-rows';
import { CONFIRMED_GAMES_MATCH_TYPES, placesByConfirmedGames, placesByWindow, WINDOW_PLACED_MATCH_TYPES } from './slot-placement';
import type {
  SportEventPageFacts,
  SportEventPlayerFieldRow,
  SportLeagueDrafts,
  SportLeagueEventFacts,
  SportLeaguePageEvent,
  SportLeaguePageLeague,
  SportLeaguePageMapping,
  SportLeaguePageParticipant,
  SportLeaguePageReader,
  SportLeaguePageRun,
  SportLeagueSyncFacts,
} from '@poolmaster/shared/db';
import type {
  ProviderCode,
  SportLeagueConference,
  SportLeaguePhaseDefinition,
  SportLeaguePosition,
  SportLeaguePositionProviderCode,
  SportLeagueSeasonCompetitionSlot,
  SportLeagueSeasonDetail,
  SeasonSlotEvent,
  SportLeagueSlotDefinition, EventName, SportLeagueSyncProvider, Sport
} from '@poolmaster/shared/domain';
import { buildEventPagePath, ProviderSyncKind, ProviderSyncRunStatus, ProviderSyncStart, seasonsToSync, SportEventStatus, TierSetKind } from '@poolmaster/shared/domain';
import { BOX_SCORES_SYNC_RUNS_WHERE, ROSTER_SYNC_RUNS_WHERE } from './prisma-sync-kinds-run';
import { eventKindSyncProvidersOf, kindMappingIdOf, kindSyncSelect, NAMED_AT_OUR_KEYS_COUNT, SELECTED_MAPPING_SELECT, SYNC_PROVIDER_SELECT, toSelectedProviderMapping } from './prisma-sync-provider';
import { SEASON_SLOT_SELECT, toSeasonSlot } from './season-slot-select';
import { eventNameIn, eventNamesOf } from './event-names';
import type { RepositoryClient } from '../core/repository-client';

const RUN_SELECT = { id: true, kind: true, status: true, createdAt: true, startedAt: true, outcomeCode: true, errorMessage: true, changedCount: true } as const;
const SLOT_SELECT = {
  id: true, sportLeagueCompetitionId: true, key: true, slotKind: true, weekNumber: true, name: true, awardsTrophy: true, squaresEligible: true, isNeutralSite: true,
  seriesFormat: true, seriesGames: true, pairing: true, matchFormat: true, canEndTied: true, periodUnit: true, periodCount: true,
  providerMappings: {
    select: {
      id: true, matchType: true, providerValue: true, providerSeasonType: true, providerPlace: true,
      sportLeagueProviderMapping: {
        select: { providerLeague: { select: { code: true, name: true, provider: { select: { id: true, name: true } } } } },
      },
    },
  },
} as const;
const EVENT_SELECT = {
  id: true, name: true, sportLeagueSeasonId: true, startDate: true, endDate: true, status: true, releasedAt: true,
  autoReleaseCheckedAt: true, autoReleaseOutcome: true, autoReleaseFailedChecks: true,
  // Its slots' timing: a draft's planned release is its next slot to start less the window
  // (#2049), and a test event is one on a test slot (#2004).
  slots: { select: { seasonSlot: { select: { startsAt: true, startsAtPrecision: true, status: true, isTestData: true } } } },
  // Its league's syncs and whether our keys name it: whether a test slot's start is fed (#3706).
  // Each count is a lateral subquery on the event, so every read of it joins (`NAMED_AT_OUR_KEYS_COUNT`).
  sportLeagueSeason: { select: { sportLeagueId: true, sportLeague: { select: SYNC_PROVIDER_SELECT } } },
  _count: NAMED_AT_OUR_KEYS_COUNT,
} as const;

export class PrismaSportLeaguePageReader implements SportLeaguePageReader {
  constructor(private readonly prisma: RepositoryClient) {}

  async readSyncFacts(sportLeagueId: string): Promise<SportLeagueSyncFacts | null> {
    const league = await this.league(sportLeagueId);
    if (league === null) return null;
    const [latest, positionCode, playerPickTemplate] = await Promise.all([
      this.prisma.providerSyncRun.groupBy({
        by: ['kind'],
        where: { sportLeagueId },
        _max: { createdAt: true },
      }),
      this.prisma.sportLeaguePositionProviderMapping.findFirst({ where: { sportLeagueId, ...ROSTER_SYNC_RUNS_WHERE }, select: { id: true } }),
      this.prisma.contestConfigTemplate.findFirst({ where: { sportLeagueId, ...BOX_SCORES_SYNC_RUNS_WHERE }, select: { id: true } }),
    ]);
    const keys = latest.flatMap((group) => (group._max.createdAt === null
      ? []
      : [{ sportLeagueId, kind: group.kind, createdAt: group._max.createdAt }]));
    const rows = keys.length === 0 ? [] : await this.prisma.providerSyncRun.findMany({
      where: { OR: keys },
      select: RUN_SELECT,
      orderBy: { id: 'asc' },
    });
    return { league, latestRuns: oneRunPerKind(rows.map(toRun)), syncsRoster: positionCode !== null, readsBoxScores: playerPickTemplate !== null };
  }

  async readEventFacts(sportLeagueId: string): Promise<SportLeagueEventFacts | null> {
    const league = await this.league(sportLeagueId);
    if (league === null) return null;
    const events = await this.prisma.sportEvent.findMany({
      where: { sportLeagueSeason: { sportLeagueId } },
      select: EVENT_SELECT,
      relationLoadStrategy: 'join',
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    });
    const eventIds = events.map((event) => event.id);
    const [fieldGroups, latestRunGroups] = eventIds.length === 0 ? [[], []] : await Promise.all([
      this.prisma.sportEventParticipant.groupBy({ by: ['sportEventId'], where: { sportEventId: { in: eventIds }, ...FIELD_ROWS }, _count: { _all: true } }),
      this.prisma.providerSyncRun.groupBy({ by: ['sportEventId', 'kind'], where: { sportEventId: { in: eventIds } }, _max: { createdAt: true } }),
    ]);
    const keys = latestRunGroups.flatMap((group) => (group.sportEventId === null || group._max.createdAt === null
      ? []
      : [{ sportEventId: group.sportEventId, kind: group.kind, createdAt: group._max.createdAt }]));
    const runRows = keys.length === 0 ? [] : await this.prisma.providerSyncRun.findMany({
      where: { OR: keys },
      select: { ...RUN_SELECT, sportEventId: true },
      orderBy: { id: 'asc' },
    });
    const runsByEvent = new Map<string, SportLeaguePageRun[]>();
    for (const row of runRows) {
      if (row.sportEventId === null) continue;
      const eventRuns = runsByEvent.get(row.sportEventId);
      if (eventRuns === undefined) runsByEvent.set(row.sportEventId, [toRun(row)]);
      else eventRuns.push(toRun(row));
    }
    const names = await eventNamesOf(this.prisma, events);
    return {
      league,
      events: events.map((event) => toPageEvent(event, names)),
      fieldSizes: new Map(fieldGroups.map((group) => [group.sportEventId, group._count._all])),
      latestRunsByEvent: new Map([...runsByEvent].map(([sportEventId, runs]) => [sportEventId, oneRunPerKind(runs)])),
    };
  }

  async readStructure(sportLeagueId: string): Promise<SportLeaguePhaseDefinition[] | null> {
    const [league, phases, competitions, slots] = await Promise.all([
      this.prisma.sportLeague.findUnique({ where: { id: sportLeagueId }, select: { id: true } }),
      this.prisma.sportLeaguePhase.findMany({ where: { sportLeagueId }, select: { id: true, phase: true, isSynced: true } }),
      this.prisma.sportLeagueCompetition.findMany({ where: { sportLeagueId }, select: { id: true, sportLeaguePhaseId: true, code: true, orderIndex: true, conferenceId: true, eventGrouping: true, fieldSource: true } }),
      this.prisma.sportLeagueCompetitionSlot.findMany({ where: { sportLeagueId }, select: SLOT_SELECT }),
    ]);
    if (league === null) return null;
    const slotsByCompetition = new Map<string, SportLeagueSlotDefinition[]>();
    for (const { sportLeagueCompetitionId, providerMappings, ...slot } of slots) {
      const list = slotsByCompetition.get(sportLeagueCompetitionId) ?? [];
      list.push({
        ...slot,
        providerMappings: providerMappings.map(({ sportLeagueProviderMapping: { providerLeague }, providerSeasonType, providerPlace, ...mapping }) => ({
          ...mapping,
          // A SEASON_PLACE mapping's typed season type and place (#2442).
          providerSeasonPlace: providerSeasonType === null ? null : { seasonType: providerSeasonType, place: providerPlace },
          providerId: providerLeague.provider.id,
          providerName: providerLeague.provider.name,
          providerLeagueCode: providerLeague.code,
          providerLeagueName: providerLeague.name,
        })),
      });
      slotsByCompetition.set(sportLeagueCompetitionId, list);
    }
    return phases.map((phase) => ({
      ...phase,
      competitions: competitions
        .filter((competition) => competition.sportLeaguePhaseId === phase.id)
        .map(({ sportLeaguePhaseId: _phaseId, ...competition }) => ({ ...competition, slots: slotsByCompetition.get(competition.id) ?? [] })),
    }));
  }

  async readSlotEvents(sportEventIds: readonly string[]): Promise<SeasonSlotEvent[]> {
    if (sportEventIds.length === 0) return [];
    const events = await this.prisma.sportEvent.findMany({
      where: { id: { in: [...sportEventIds] } },
      select: { id: true, name: true, status: true, autoReleaseOutcome: true },
      orderBy: { id: 'asc' },
    });
    const names = await eventNamesOf(this.prisma, events);
    return events.map((event) => ({ id: event.id, name: eventNameIn(names, event.id), status: event.status, autoReleaseOutcome: event.autoReleaseOutcome }));
  }

  async readSeasons(sportLeagueId: string): Promise<SportLeagueSeasonDetail[] | null> {
    const [league, seasons, phases, competitions, slots] = await Promise.all([
      this.prisma.sportLeague.findUnique({ where: { id: sportLeagueId }, select: { currentSeasonId: true, syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { id: true }) } }),
      this.prisma.sportLeagueSeason.findMany({
        where: { sportLeagueId },
        select: {
          id: true, sportLeagueId: true, name: true, championshipYear: true, startsAt: true, endsAt: true, scheduleState: true,
          providerMappings: {
            select: {
              id: true, sportLeagueProviderMappingId: true, providerSeasonId: true,
              sportLeagueProviderMapping: { select: { providerLeague: { select: { id: true, code: true, provider: { select: { id: true, name: true } } } } } },
            },
          },
        },
      }),
      this.prisma.sportLeagueSeasonPhase.findMany({
        where: { sportLeagueId },
        select: { id: true, sportLeagueSeasonId: true, sportLeaguePhaseId: true, status: true, phase: { select: { phase: true, isSynced: true } } },
      }),
      this.prisma.sportLeagueSeasonCompetition.findMany({
        where: { sportLeagueId },
        select: {
          id: true, sportLeagueSeasonId: true, sportLeagueCompetitionId: true, status: true, championParticipantId: true,
          champion: { select: { name: true } },
          competition: { select: { sportLeaguePhaseId: true, code: true, orderIndex: true } },
        },
      }),
      this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
        where: { sportLeagueId },
        select: {
          ...SEASON_SLOT_SELECT,
          sportLeagueSeasonCompetitionId: true,
          eventSlot: { select: { sportEventId: true } },
          definition: {
            select: {
              ...SEASON_SLOT_SELECT.definition.select,
              // The provider mappings that place the slot's games by date window (#2012) or by confirmation (#2349).
              providerMappings: {
                where: { matchType: { in: [...WINDOW_PLACED_MATCH_TYPES, ...CONFIRMED_GAMES_MATCH_TYPES] } },
                select: { sportLeagueProviderMappingId: true, matchType: true },
              },
            },
          },
        },
      }),
    ]);
    if (league === null) return null;
    // A slot's games are placed by the mapping the events sync reads (#3288).
    const eventsMappingId = kindMappingIdOf(league.syncProviders);
    // The slots' bracket seats (#2053), counted in one grouped read by the slots' own ids.
    const seatGroups = slots.length === 0 ? [] : await this.prisma.sportLeagueSeasonCompetitionSlotBracketSeat.groupBy({
      by: ['sportLeagueSeasonCompetitionSlotId'],
      where: { sportLeagueSeasonCompetitionSlotId: { in: slots.map((slot) => slot.id) } },
      _count: { _all: true },
    });
    const seatCountOf = new Map(seatGroups.map((group) => [group.sportLeagueSeasonCompetitionSlotId, group._count._all]));
    const slotsByCompetition = new Map<string, SportLeagueSeasonCompetitionSlot[]>();
    for (const { sportLeagueSeasonCompetitionId, eventSlot, definition: { providerMappings, ...definition }, ...slot } of slots) {
      const list = slotsByCompetition.get(sportLeagueSeasonCompetitionId) ?? [];
      const selected = providerMappings.filter((mapping) => mapping.sportLeagueProviderMappingId === eventsMappingId);
      list.push({
        ...toSeasonSlot({ ...slot, definition }),
        sportEventId: eventSlot?.sportEventId ?? null,
        bracketSeatCount: seatCountOf.get(slot.id) ?? 0,
        placedByWindow: selected.some((mapping) => placesByWindow(mapping.matchType)),
        placedByConfirmedGames: selected.some((mapping) => placesByConfirmedGames(mapping.matchType)),
      });
      slotsByCompetition.set(sportLeagueSeasonCompetitionId, list);
    }
    const readBySync = new Set(seasonsToSync(seasons, league.currentSeasonId).map((season) => season.id));
    return seasons.map(({ providerMappings, ...season }) => ({
      ...season,
      isCurrent: season.id === league.currentSeasonId,
      readBySync: readBySync.has(season.id),
      providerMappings: providerMappings.map(({ sportLeagueProviderMapping: { providerLeague }, ...mapping }) => ({
        ...mapping,
        providerId: providerLeague.provider.id,
        providerName: providerLeague.provider.name,
        providerLeagueId: providerLeague.id,
        providerLeagueCode: providerLeague.code,
      })),
      phases: phases
        .filter((phase) => phase.sportLeagueSeasonId === season.id)
        .map((phase) => ({
          id: phase.id,
          ...phase.phase,
          status: phase.status,
          competitions: competitions
            .filter((competition) => competition.sportLeagueSeasonId === season.id && competition.competition.sportLeaguePhaseId === phase.sportLeaguePhaseId)
            .map(({ competition: { code, orderIndex }, ...competition }) => ({
              id: competition.id,
              sportLeagueCompetitionId: competition.sportLeagueCompetitionId,
              code,
              orderIndex,
              status: competition.status,
              championParticipantId: competition.championParticipantId,
              championName: competition.champion?.name ?? null,
              slots: slotsByCompetition.get(competition.id) ?? [],
            })),
        })),
    }));
  }

  async readUpcomingDrafts(sport: Sport): Promise<SportLeagueDrafts[]> {
    const leagues = await this.prisma.sportLeague.findMany({ where: { sport: { sport }, isActive: true }, select: LEAGUE_SELECT, orderBy: { id: 'asc' } });
    if (leagues.length === 0) return [];
    const events = await this.prisma.sportEvent.findMany({
      where: { status: SportEventStatus.DRAFT, sportLeagueSeason: { sportLeagueId: { in: leagues.map((league) => league.id) } } },
      select: EVENT_SELECT,
      relationLoadStrategy: 'join',
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    });
    const names = await eventNamesOf(this.prisma, events);
    return leagues.map((league) => ({
      league: toPageLeague(league),
      events: events.filter((event) => event.sportLeagueSeason.sportLeagueId === league.id).map((event) => toPageEvent(event, names)),
    }));
  }

  async readParticipants(sportLeagueId: string): Promise<SportLeaguePageParticipant[] | null> {
    const [league, participants, mappings, rosterRows] = await Promise.all([
      this.prisma.sportLeague.findUnique({ where: { id: sportLeagueId }, select: { id: true } }),
      this.prisma.participant.findMany({
        // The league's roster: a test participant is on none (#2096).
        where: { sportLeagueId, isTestData: false },
        select: { id: true, name: true, participantType: true, shortName: true, nationality: true, abbreviation: true, ranking: true, createdAt: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.participantProviderMapping.findMany({
        where: { sportLeagueId },
        select: { participantId: true, externalId: true, lastSeenAt: true, mappedAt: true },
        // Of two providers' mappings, the latest made names the participant's feed id.
        orderBy: [{ mappedAt: 'desc' }, { id: 'asc' }],
      }),
      // The players' roster rows in the league's current Season (#2025).
      this.prisma.sportLeagueSeasonParticipantTeam.findMany({
        where: { sportLeagueId, season: { currentOf: { is: { id: sportLeagueId } } } },
        select: {
          participantId: true,
          lastSeenAt: true,
          rating: true,
          // Their team, through its row in the Season (#2337).
          seasonTeam: { select: { participantId: true, team: { select: { name: true } } } },
          position: { select: { code: true } },
          // The slot the stored rating is as of (#2028), named as every screen names a slot.
          ratingAsOf: { select: { id: true, label: true, definition: { select: { name: true, slotKind: true, weekNumber: true } } } },
        },
      }),
    ]);
    if (league === null) return null;
    const mappingByParticipant = new Map<string, { externalId: string; lastSeenAt: Date | null }>();
    for (const mapping of mappings) {
      if (!mappingByParticipant.has(mapping.participantId)) {
        mappingByParticipant.set(mapping.participantId, { externalId: mapping.externalId, lastSeenAt: mapping.lastSeenAt });
      }
    }
    const rosterByPlayer = new Map(rosterRows.map((row) => [row.participantId, {
      teamId: row.seasonTeam.participantId,
      teamName: row.seasonTeam.team.name,
      positionCode: row.position.code,
      lastSeenAt: row.lastSeenAt,
      rating: row.rating,
      ratingAsOf: row.ratingAsOf === null ? null : {
        seasonSlotId: row.ratingAsOf.id,
        name: row.ratingAsOf.label === null ? row.ratingAsOf.definition.name : testSlotName({ ...row.ratingAsOf.definition, label: row.ratingAsOf.label }),
        slotKind: row.ratingAsOf.definition.slotKind,
        weekNumber: row.ratingAsOf.definition.weekNumber,
      },
    }]));
    return participants.map((participant) => ({
      participant,
      mapping: mappingByParticipant.get(participant.id) ?? null,
      roster: rosterByPlayer.get(participant.id) ?? null,
    }));
  }

  async readPositions(sportLeagueId: string): Promise<SportLeaguePosition[] | null> {
    const [league, positions] = await Promise.all([
      this.prisma.sportLeague.findUnique({ where: { id: sportLeagueId }, select: { id: true } }),
      this.prisma.sportLeaguePosition.findMany({
        where: { sportLeagueId },
        select: {
          id: true,
          code: true,
          displayOrder: true,
          isFieldEligible: true,
          providerCodes: {
            select: {
              providerCode: true,
              sportLeagueProviderMapping: {
                select: { providerLeague: { select: { code: true, name: true, provider: { select: { code: true } } } } },
              },
            },
            orderBy: [{ sportLeagueProviderMapping: { providerLeague: { code: 'asc' } } }, { providerCode: 'asc' }],
          },
        },
        orderBy: [{ displayOrder: 'asc' }, { code: 'asc' }],
      }),
    ]);
    if (league === null) return null;
    return positions.map(({ providerCodes, ...position }) => ({ ...position, providerCodes: providerCodes.map(toProviderCode) }));
  }

  async readConferences(sportLeagueId: string): Promise<SportLeagueConference[] | null> {
    const providerCodes = {
      select: {
        providerCode: true,
        sportLeagueProviderMapping: { select: { providerLeague: { select: { code: true, name: true, provider: { select: { code: true } } } } } },
      },
      orderBy: [{ sportLeagueProviderMapping: { providerLeague: { code: 'asc' as const } } }, { providerCode: 'asc' as const }],
    };
    const [league, conferences] = await Promise.all([
      this.prisma.sportLeague.findUnique({ where: { id: sportLeagueId }, select: { id: true } }),
      this.prisma.sportLeagueConference.findMany({
        where: { sportLeagueId },
        select: {
          id: true,
          code: true,
          name: true,
          description: true,
          displayOrder: true,
          providerCodes,
          divisions: {
            select: { id: true, code: true, name: true, description: true, displayOrder: true, providerCodes },
            orderBy: [{ displayOrder: 'asc' }, { code: 'asc' }],
          },
        },
        orderBy: [{ displayOrder: 'asc' }, { code: 'asc' }],
      }),
    ]);
    if (league === null) return null;
    return conferences.map((conference) => ({
      ...conference,
      providerCodes: conference.providerCodes.map(toProviderCode),
      divisions: conference.divisions.map((division) => ({ ...division, providerCodes: division.providerCodes.map(toProviderCode) })),
    }));
  }

  async readEventPlayerField(sportEventId: string, seasonSlotId?: string): Promise<SportEventPlayerFieldRow[] | null> {
    const event = await this.prisma.sportEvent.findUnique({ where: { id: sportEventId }, select: { sportLeagueSeasonId: true } });
    if (event === null) return null;
    const rows = await this.prisma.sportEventParticipant.findMany({
      where: { sportEventId, teamSportEventParticipantId: { not: null } },
      select: {
        id: true,
        participantId: true,
        status: true,
        teamSportEventParticipantId: true,
        participant: { select: {
          name: true,
          rosterRows: { where: { sportLeagueSeasonId: event.sportLeagueSeasonId }, select: { position: { select: { code: true } } } },
        } },
        teamRow: { select: { participant: { select: { name: true } } } },
      },
    });
    // Each player's tier in the asked slot's player set (#2054): one valuation per slot and row (a unique key), read only when a slot is named.
    const tiers = seasonSlotId === undefined ? [] : await this.prisma.sportEventSlotParticipantValuation.findMany({
      where: { sportEventId, setKind: TierSetKind.PLAYER, slot: { sportLeagueSeasonCompetitionSlotId: seasonSlotId } },
      select: { sportEventParticipantId: true, tier: { select: { tierNumber: true } } },
    });
    const tierNumberOf = new Map(tiers.map((valuation) => [valuation.sportEventParticipantId, valuation.tier?.tierNumber ?? null]));
    return rows.flatMap((row) => (row.teamSportEventParticipantId === null || row.teamRow === null ? [] : [{
      sportEventParticipantId: row.id,
      participantId: row.participantId,
      name: row.participant.name,
      status: row.status,
      teamSportEventParticipantId: row.teamSportEventParticipantId,
      teamName: row.teamRow.participant.name,
      // One roster row per Season and player (a unique key), so at most one here.
      positionCode: row.participant.rosterRows.at(0)?.position.code ?? null,
      tierNumber: tierNumberOf.get(row.id) ?? null,
    }])).sort((a, b) => a.teamName.localeCompare(b.teamName) || a.name.localeCompare(b.name) || a.sportEventParticipantId.localeCompare(b.sportEventParticipantId));
  }

  async readEventPageFacts(sportEventId: string): Promise<SportEventPageFacts | null> {
    const event = await this.prisma.sportEvent.findUnique({
      where: { id: sportEventId },
      select: { ...EVENT_SELECT, sportLeagueId: true },
      relationLoadStrategy: 'join',
    });
    if (event === null) return null;
    const { sportLeagueId, ...eventRow } = event;
    const [league, latestRunGroups, field, page, seatSeeds] = await Promise.all([
      this.league(sportLeagueId),
      this.prisma.providerSyncRun.groupBy({ by: ['kind'], where: { sportEventId }, _max: { createdAt: true } }),
      this.prisma.sportEventParticipant.findMany({
        where: { sportEventId, ...FIELD_ROWS },
        select: { id: true, participantId: true, status: true, oddsToWin: true, seedNumber: true, ranking: true, participant: { select: { name: true } } },
        orderBy: { id: 'asc' },
      }),
      // A page names a slot definition (#2010, #2050): the event's page shows one of its slots.
      this.prisma.eventPage.findFirst({
        where: { sportLeagueId, definition: { seasonSlots: { some: { eventSlot: { sportEventId } } } }, isActive: true },
        select: { urlSegment: true, sportLeague: { select: { urlSegment: true, sport: { select: { urlSegment: true } } } } },
        orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
      }),
      // A seated event's seeds are its seats' (#2182, 10h.2c.5).
      readSeatSeeds(this.prisma, [sportEventId]),
    ]);
    // Every event names a sport league (a foreign key), so it is there.
    if (league === null) return null;
    const keys = latestRunGroups.flatMap((group) => (group._max.createdAt === null ? [] : [{ sportEventId, kind: group.kind, createdAt: group._max.createdAt }]));
    const participantIds = field.map((row) => row.participantId);
    const [runRows, mappings] = await Promise.all([
      keys.length === 0 ? [] : this.prisma.providerSyncRun.findMany({ where: { OR: keys }, select: RUN_SELECT, orderBy: { id: 'asc' } }),
      participantIds.length === 0 ? [] : this.prisma.participantProviderMapping.findMany({
        where: { sportLeagueId, participantId: { in: participantIds } },
        select: { participantId: true, externalId: true, lastSeenAt: true },
        // Of two providers' mappings, the latest made names the participant's feed id, as on the League page.
        orderBy: [{ mappedAt: 'desc' }, { id: 'asc' }],
      }),
    ]);
    const mappingByParticipant = new Map<string, { externalId: string; lastSeenAt: Date | null }>();
    for (const mapping of mappings) {
      if (!mappingByParticipant.has(mapping.participantId)) {
        mappingByParticipant.set(mapping.participantId, { externalId: mapping.externalId, lastSeenAt: mapping.lastSeenAt });
      }
    }
    return {
      league,
      event: toPageEvent(eventRow, await eventNamesOf(this.prisma, [eventRow])),
      latestRuns: oneRunPerKind(runRows.map(toRun)),
      field: field.map((row) => ({
        id: row.id,
        status: row.status,
        oddsToWin: row.oddsToWin === null ? null : row.oddsToWin.toNumber(),
        seedNumber: seededBySeat({ sportEventId, participantId: row.participantId, seedNumber: row.seedNumber }, seatSeeds).seedNumber,
        ranking: row.ranking,
        name: row.participant.name,
        mapping: mappingByParticipant.get(row.participantId) ?? null,
      })),
      eventPagePath: page ? buildEventPagePath({ sportUrlSegment: page.sportLeague.sport.urlSegment, sportLeagueUrlSegment: page.sportLeague.urlSegment, urlSegment: page.urlSegment }) : null,
    };
  }

  private async league(sportLeagueId: string): Promise<SportLeaguePageLeague | null> {
    const row = await this.prisma.sportLeague.findUnique({ where: { id: sportLeagueId }, select: LEAGUE_SELECT });
    return row === null ? null : toPageLeague(row);
  }
}


/**
 * A sync kind's mapping's provider league as the Syncs card names and edits it (#3282): what every
 * sync provider read selects, with how its provider's syncs start, whose keys its documents use
 * and its expected gaps between loads, and whether its provider is on with its webhooks (#3383).
 */
const PAGE_MAPPING_SELECT = {
  ...SELECTED_MAPPING_SELECT,
  providerLeague: {
    select: {
      ...SELECTED_MAPPING_SELECT.providerLeague.select,
      provider: { select: { ...SELECTED_MAPPING_SELECT.providerLeague.select.provider.select, syncStart: true, namesOurKeys: true, webhooksEnabled: true } },
      syncExpectations: { select: { syncKind: true, expectedGapMinutes: true }, orderBy: { syncKind: 'asc' } },
    },
  },
} satisfies Prisma.SportLeagueProviderMappingSelect;

type PageProviderLeagueRow = Prisma.SportLeagueProviderMappingGetPayload<{ select: typeof PAGE_MAPPING_SELECT }>['providerLeague'];

const LEAGUE_SELECT = {
  id: true, isActive: true, timeZone: true, autoReleaseDaysBeforeStart: true,
  syncProviders: { select: { syncKind: true, sportLeagueProviderMapping: { select: PAGE_MAPPING_SELECT } }, orderBy: { syncKind: 'asc' } },
  sport: { select: { sport: true } },
  platformTierProfile: { select: { sources: { orderBy: { orderIndex: 'asc' }, select: { basis: true } } } },
} satisfies Prisma.SportLeagueSelect;

function toPageLeague(row: Prisma.SportLeagueGetPayload<{ select: typeof LEAGUE_SELECT }>): SportLeaguePageLeague {
  const { sport, syncProviders, platformTierProfile, ...league } = row;
  return {
    ...league,
    sport: sport.sport,
    syncProviders: syncProviders.map(({ syncKind, sportLeagueProviderMapping }) => ({
      syncKind,
      mapping: {
        ...toSelectedProviderMapping(sportLeagueProviderMapping),
        syncProvider: syncProviderOf(sportLeagueProviderMapping.providerLeague),
        syncProviderSwitch: syncProviderSwitchOf(sportLeagueProviderMapping.providerLeague.provider),
      },
    })),
    tierSources: platformTierProfile.sources.map(({ basis }) => basis),
  };
}

function syncProviderOf(row: PageProviderLeagueRow): SportLeagueSyncProvider {
  return {
    providerId: row.provider.id,
    providerLeagueId: row.id,
    name: row.provider.name,
    startsOnLoad: row.provider.syncStart === ProviderSyncStart.ON_LOAD,
    namesOurKeys: row.provider.namesOurKeys,
    loadExpectations: row.syncExpectations.map(({ syncKind, expectedGapMinutes }) => ({ syncKind, expectedGapMinutes })),
  };
}

function syncProviderSwitchOf(provider: PageProviderLeagueRow['provider']): SportLeaguePageMapping['syncProviderSwitch'] {
  return { code: provider.code, isEnabled: provider.isEnabled, webhooksEnabled: provider.webhooksEnabled };
}

type RunRow = Prisma.ProviderSyncRunGetPayload<{ select: typeof RUN_SELECT }>;
type EventRow = Prisma.SportEventGetPayload<{ select: typeof EVENT_SELECT }>;

function toPageEvent({ autoReleaseCheckedAt, autoReleaseOutcome, autoReleaseFailedChecks, slots, sportLeagueSeason, _count, ...event }: EventRow, names: ReadonlyMap<string, EventName>): SportLeaguePageEvent {
  const isTestData = slots.some(({ seasonSlot }) => seasonSlot.isTestData);
  return {
    ...event,
    ...eventNameIn(names, event.id),
    isTestData,
    slots: slots.map(({ seasonSlot }) => seasonSlot),
    kindSyncProviders: eventKindSyncProvidersOf(sportLeagueSeason.sportLeague, isTestData, _count),
    // The check constraint sets the time and the outcome together.
    lastReleaseCheck: autoReleaseCheckedAt === null || autoReleaseOutcome === null
      ? null
      : { checkedAt: autoReleaseCheckedAt, outcome: autoReleaseOutcome, failedChecks: autoReleaseFailedChecks },
  };
}

function toRun(row: RunRow): SportLeaguePageRun {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    outcomeCode: row.outcomeCode,
    errorMessage: row.errorMessage,
    changedCount: row.status === ProviderSyncRunStatus.COMPLETED ? row.changedCount : null,
  };
}

/** Two runs of one kind written in the same instant: either is the latest; keep the first read. */
function oneRunPerKind(runs: readonly SportLeaguePageRun[]): SportLeaguePageRun[] {
  const byKind = new Map<string, SportLeaguePageRun>();
  for (const run of runs) if (!byKind.has(run.kind)) byKind.set(run.kind, run);
  return [...byKind.values()];
}

/** A provider code row with the provider league it is from (#2001, #2052). */
function toProviderCode({ providerCode, sportLeagueProviderMapping: { providerLeague } }: {
  providerCode: string;
  sportLeagueProviderMapping: { providerLeague: { code: string; name: string; provider: { code: ProviderCode } } };
}): SportLeaguePositionProviderCode {
  return { providerCode, provider: providerLeague.provider.code, providerLeagueCode: providerLeague.code, providerLeagueName: providerLeague.name };
}
