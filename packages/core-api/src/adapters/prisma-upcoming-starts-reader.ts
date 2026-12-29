/**
 * The root admin's Upcoming starts read (#3065, epic #3063), over Prisma: a fixed few statements
 * however many slots and Games there are. The open start findings are read first, so a slot or Game
 * holding one shows at any age; then the slots whose posted span meets the window or that hold a
 * finding, each with its Games kicking off in the window or holding one.
 */
import type { Prisma } from '@prisma/client';
import type { StartFindingGameView, StartFindingSubject, UpcomingStartFindingView, UpcomingStartSlotView, UpcomingStartsReader } from '@poolmaster/shared/db';
import {
  ACTIVE_LEAGUE_CONTEST_STATUSES,
  gameKickoffWithPrecisionOf,
  ProviderSyncFindingKind,
  ProviderSyncFindingStatus,
  START_FINDING_KINDS, ProviderSyncKind
} from '@poolmaster/shared/domain';
import { eventNameIn, eventNamesOf } from './event-names';
import { gameKickoffWhere } from './prisma-game-kickoff';
import { placesByConfirmedGames, placesByWindow } from './slot-placement';
import { REAL_EVENT, SYNCED_LEAGUE } from './prisma-synced-event';
import type { RepositoryClient } from '../core/repository-client';
import { kindMappingIdOf, kindSyncSelect } from './prisma-sync-provider';
import { lockOf } from './prisma-lock';

/** An event a provider syncs: of a synced league, and no test event. */
const SYNCED_EVENT: Prisma.SportEventWhereInput = { sportLeague: SYNCED_LEAGUE, ...REAL_EVENT };

const GAME_SELECT = {
  id: true,
  gameNumber: true,
  scheduledDate: true,
  scheduledDatePrecision: true,
  status: true,
  locksAt: true,
  lockSource: true,
  sportEventId: true,
  providerMappings: { select: { sportLeagueProviderMappingId: true, externalId: true, sportLeagueProviderMapping: { select: { providerLeague: { select: { providerId: true } } } } } },
  match: {
    select: {
      matchNumber: true,
      scheduledDate: true,
      scheduledDatePrecision: true,
      sides: { select: { sideNumber: true, sportEventParticipant: { select: { participant: { select: { name: true } } } } }, orderBy: { sideNumber: 'asc' } },
    },
  },
} as const satisfies Prisma.SportEventRoundMatchGameSelect;

const SLOT_SELECT = {
  id: true,
  startsAt: true,
  startsAtPrecision: true,
  status: true,
  locksAt: true,
  lockSource: true,
  definition: {
    select: {
      name: true,
      slotKind: true,
      weekNumber: true,
      sportLeague: { select: { id: true, name: true, timeZone: true, sport: { select: { sport: true, urlSegment: true } }, syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { id: true }) } },
      providerMappings: { select: { sportLeagueProviderMappingId: true, matchType: true } },
    },
  },
  contestSlots: { where: { contest: { status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] } } }, select: { contestId: true }, take: 1 },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotSelect;

export class PrismaUpcomingStartsReader implements UpcomingStartsReader {
  constructor(private readonly prisma: RepositoryClient) {}

  async findUpcomingStarts(input: { from: Date; to: Date }): Promise<UpcomingStartSlotView[]> {
    const findings = await this.prisma.providerSyncFinding.findMany({
      where: { status: ProviderSyncFindingStatus.OPEN, kind: { in: [...START_FINDING_KINDS] } },
      select: { id: true, kind: true, status: true, seasonSlotId: true, sportEventId: true, providerValue: true, sportLeague: { select: { syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { id: true }) } } },
      orderBy: { id: 'asc' },
    });
    // A Game finding names its Game by its league's events provider's id for it, on its event (#3064, #3288).
    const gameFindings = findings.flatMap(({ id, kind, status, sportEventId, providerValue, sportLeague }) => {
      const mappingId = kindMappingIdOf(sportLeague.syncProviders);
      return kind === ProviderSyncFindingKind.GAME_KICKOFF_MISSING && sportEventId !== null && providerValue !== null && mappingId !== null
        ? [{ id, kind, status, sportEventId, sportLeagueProviderMappingId: mappingId, externalId: providerValue }]
        : [];
    });
    const findingGameWheres = gameFindings.map(namedGameWhere);
    // The slots of the Games holding a finding, found from the Games, which their event indexes.
    const findingGameSlots = findingGameWheres.length === 0 ? [] : await this.prisma.sportEventRoundMatchGame.findMany({
      where: { OR: findingGameWheres },
      select: { eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } },
      orderBy: { id: 'asc' },
    });
    const slotFindingIds = findings.flatMap((finding) => (finding.seasonSlotId === null ? [] : [finding.seasonSlotId]));
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: {
        isTestData: false,
        definition: { sportLeague: SYNCED_LEAGUE },
        OR: [
          // Its posted span meets the window, so its start or one of its Games' kickoffs may be in it.
          { endsAt: { gte: input.from }, startsAt: { lte: input.to } },
          { id: { in: [...new Set([...slotFindingIds, ...findingGameSlots.map((game) => game.eventSlot.sportLeagueSeasonCompetitionSlotId)])] } },
        ],
      },
      select: {
        ...SLOT_SELECT,
        eventSlot: {
          select: {
            sportEvent: { select: { id: true, name: true, status: true } },
            games: {
              where: { movedToGameId: null, eventSlot: { sportEvent: SYNCED_EVENT }, OR: [gameKickoffWhere({ gte: input.from, lte: input.to }), ...findingGameWheres] },
              select: GAME_SELECT,
              orderBy: { id: 'asc' },
            },
          },
        },
      },
      orderBy: { id: 'asc' },
    });
    const events = slots.flatMap((slot) => (slot.eventSlot === null ? [] : [slot.eventSlot.sportEvent]));
    const names = await eventNamesOf(this.prisma, events);
    const findingsOfSlot = groupBy(findings.flatMap((finding) => (finding.seasonSlotId === null ? [] : [{ key: finding.seasonSlotId, view: { id: finding.id, kind: finding.kind, status: finding.status } }])));

    return slots.flatMap((slot): UpcomingStartSlotView[] => {
      const { definition } = slot;
      const event = slot.eventSlot?.sportEvent ?? null;
      const games = (slot.eventSlot?.games ?? []).map((game) => {
        const kickoff = gameKickoffWithPrecisionOf(game, game.match);
        return {
          id: game.id,
          matchNumber: game.match.matchNumber,
          gameNumber: game.gameNumber,
          kickoff: kickoff?.at ?? null,
          kickoffPrecision: kickoff?.precision ?? null,
          status: game.status,
          lock: lockOf(game),
          sides: game.match.sides.map((side) => ({ sideNumber: side.sideNumber, participantName: side.sportEventParticipant?.participant.name ?? null })),
          openFindings: gameFindings
            .filter((finding) => namesGame(finding, game))
            .map((finding) => ({ id: finding.id, kind: finding.kind, status: finding.status })),
          sportEventId: game.sportEventId,
        };
      }).sort(byStart((game) => game.kickoff));
      const openFindings = findingsOfSlot.get(slot.id) ?? [];
      const startsInWindow = slot.startsAt !== null && slot.startsAt >= input.from && slot.startsAt <= input.to;
      // A slot under way since before the window shows only for its Games in it.
      if (!startsInWindow && openFindings.length === 0 && games.length === 0) return [];
      const eventsMappingId = kindMappingIdOf(definition.sportLeague.syncProviders);
      const selectedMappings = definition.providerMappings.filter((mapping) => mapping.sportLeagueProviderMappingId === eventsMappingId);
      return [{
        seasonSlotId: slot.id,
        sportLeague: { id: definition.sportLeague.id, name: definition.sportLeague.name, sport: definition.sportLeague.sport.sport, sportUrlSegment: definition.sportLeague.sport.urlSegment, timeZone: definition.sportLeague.timeZone },
        name: definition.name,
        slotKind: definition.slotKind,
        weekNumber: definition.weekNumber,
        startsAt: slot.startsAt,
        startsAtPrecision: slot.startsAtPrecision,
        status: slot.status,
        lock: lockOf(slot),
        event: event === null ? null : { id: event.id, name: eventNameIn(names, event.id), status: event.status },
        placedByWindow: selectedMappings.some((mapping) => placesByWindow(mapping.matchType)),
        placedByConfirmedGames: selectedMappings.some((mapping) => placesByConfirmedGames(mapping.matchType)),
        covered: slot.contestSlots.length > 0,
        openFindings,
        games,
      }];
    }).sort(byStart((slot) => slot.startsAt));
  }

  async findStartFindingGames(findings: readonly StartFindingSubject[]): Promise<ReadonlyMap<string, StartFindingGameView[]>> {
    const gameFindings = findings.filter((finding) => finding.kind === ProviderSyncFindingKind.GAME_KICKOFF_MISSING && finding.sportEventId !== null && finding.providerValue !== null);
    const slotFindings = findings.filter((finding) => finding.kind === ProviderSyncFindingKind.START_TIME_MISSING && finding.seasonSlotId !== null);
    if (gameFindings.length === 0 && slotFindings.length === 0) return new Map();
    // A Game finding names its Game by its league's events provider's id for it (#3064, #3288).
    const leagues = gameFindings.length === 0 ? [] : await this.prisma.sportLeague.findMany({
      where: { id: { in: [...new Set(gameFindings.map((finding) => finding.sportLeagueId))] } },
      select: { id: true, syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { id: true }) },
      orderBy: { id: 'asc' },
    });
    const mappingOfLeague = new Map(leagues.map((league) => [league.id, kindMappingIdOf(league.syncProviders)]));
    const named = gameFindings.flatMap((finding) => {
      const mappingId = mappingOfLeague.get(finding.sportLeagueId) ?? null;
      return mappingId === null || finding.sportEventId === null || finding.providerValue === null
        ? []
        : [{ id: finding.id, sportEventId: finding.sportEventId, sportLeagueProviderMappingId: mappingId, externalId: finding.providerValue }];
    });
    const slotIds = [...new Set(slotFindings.flatMap((finding) => (finding.seasonSlotId === null ? [] : [finding.seasonSlotId])))];
    // A slot's Games are found from its event's slot, which their event indexes: read from the slots.
    const eventSlots = slotIds.length === 0 ? [] : (await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { id: { in: slotIds } },
      select: { id: true, eventSlot: { select: { id: true, sportEventId: true } } },
      orderBy: { id: 'asc' },
    })).flatMap((slot) => (slot.eventSlot === null ? [] : [{ seasonSlotId: slot.id, ...slot.eventSlot }]));
    const wheres: Prisma.SportEventRoundMatchGameWhereInput[] = [
      ...named.map(namedGameWhere),
      ...eventSlots.map((eventSlot) => ({ sportEventId: eventSlot.sportEventId, sportEventSlotId: eventSlot.id })),
    ];
    if (wheres.length === 0) return new Map();
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      // A test event's kickoffs are set in its bracket, so its Games are never filled here.
      where: { movedToGameId: null, eventSlot: { sportEvent: SYNCED_EVENT }, OR: wheres },
      select: {
        id: true,
        gameNumber: true,
        scheduledDate: true,
        scheduledDatePrecision: true,
        status: true,
        sportEventId: true,
        providerMappings: { select: { sportLeagueProviderMappingId: true, externalId: true } },
        match: { select: { matchNumber: true, scheduledDate: true, scheduledDatePrecision: true } },
        sportEventSlotId: true,
        eventSlot: { select: { sportEvent: { select: { status: true } } } },
      },
      orderBy: { id: 'asc' },
    });
    const views = games.map((game) => {
      const kickoff = gameKickoffWithPrecisionOf(game, game.match);
      const view: StartFindingGameView = {
        id: game.id,
        matchNumber: game.match.matchNumber,
        gameNumber: game.gameNumber,
        kickoff: kickoff?.at ?? null,
        kickoffPrecision: kickoff?.precision ?? null,
        status: game.status,
        sportEventId: game.sportEventId,
        eventStatus: game.eventSlot.sportEvent.status,
      };
      return { game, view };
    });
    return new Map([
      ...named.map((finding): [string, StartFindingGameView[]] => [finding.id, views.filter(({ game }) => namesGame(finding, game)).map(({ view }) => view)]),
      ...slotFindings.map((finding): [string, StartFindingGameView[]] => {
        const eventSlot = eventSlots.find((each) => each.seasonSlotId === finding.seasonSlotId);
        return [finding.id, eventSlot === undefined ? [] : views.filter(({ game }) => game.sportEventId === eventSlot.sportEventId && game.sportEventSlotId === eventSlot.id).map(({ view }) => view)];
      }),
    ]);
  }
}

/** A Game finding's Game as it names it (#3064, #3288): its league's events provider's id for it, on its event. */
interface NamedGame {
  sportEventId: string;
  sportLeagueProviderMappingId: string;
  externalId: string;
}

/** The Game a Game finding names, as a Game read's filter. */
function namedGameWhere(named: NamedGame): Prisma.SportEventRoundMatchGameWhereInput {
  return { sportEventId: named.sportEventId, providerMappings: { some: { sportLeagueProviderMappingId: named.sportLeagueProviderMappingId, externalId: named.externalId } } };
}

/** Whether a Game read is the one a Game finding names. */
function namesGame(named: NamedGame, game: { sportEventId: string; providerMappings: ReadonlyArray<{ sportLeagueProviderMappingId: string; externalId: string }> }): boolean {
  return game.sportEventId === named.sportEventId
    && game.providerMappings.some((mapping) => mapping.sportLeagueProviderMappingId === named.sportLeagueProviderMappingId && mapping.externalId === named.externalId);
}

/** Earliest start first, undated last. */
function byStart<T>(startOf: (row: T) => Date | null): (left: T, right: T) => number {
  return (left, right) => {
    const [leftStart, rightStart] = [startOf(left), startOf(right)];
    if (leftStart === null || rightStart === null) return (leftStart === null ? 1 : 0) - (rightStart === null ? 1 : 0);
    return leftStart.getTime() - rightStart.getTime();
  };
}

function groupBy(entries: ReadonlyArray<{ key: string; view: UpcomingStartFindingView }>): Map<string, UpcomingStartFindingView[]> {
  const groups = new Map<string, UpcomingStartFindingView[]>();
  for (const { key, view } of entries) groups.set(key, [...(groups.get(key) ?? []), view]);
  return groups;
}
