/**
 * The root admin's Upcoming starts read (#3065, epic #3063), over Prisma: a fixed few statements
 * however many slots and Games there are. The open start findings are read first, so a slot or Game
 * holding one shows at any age; then the slots whose posted span meets the window or that hold a
 * finding, each with its Games kicking off in the window or holding one.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import type { UpcomingStartFindingView, UpcomingStartSlotView, UpcomingStartsReader } from '@poolmaster/shared/db';
import {
  ACTIVE_LEAGUE_CONTEST_STATUSES,
  gameKickoffWithPrecisionOf,
  ProviderSyncFindingKind,
  ProviderSyncFindingStatus,
  START_FINDING_KINDS,
} from '@poolmaster/shared/domain';
import { eventNameIn, eventNamesOf } from './event-names';
import { gameKickoffWhere } from './prisma-game-kickoff';
import { placesByConfirmedGames, placesByWindow } from './slot-placement';
import { NOT_TEST_EVENT, SYNCED_LEAGUE } from './prisma-synced-event';

/** An event a provider syncs: of a synced league, and no test event. */
const SYNCED_EVENT: Prisma.SportEventWhereInput = { sportLeague: SYNCED_LEAGUE, ...NOT_TEST_EVENT };

const GAME_SELECT = {
  id: true,
  gameNumber: true,
  scheduledDate: true,
  scheduledDatePrecision: true,
  status: true,
  sportEventId: true,
  providerMappings: { select: { sportLeagueProviderMappingId: true, externalId: true } },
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
  status: true,
  definition: {
    select: {
      name: true,
      slotKind: true,
      weekNumber: true,
      sportLeague: { select: { id: true, name: true, sport: { select: { sport: true, urlSegment: true } }, selectedProviderMappingId: true } },
      providerMappings: { select: { sportLeagueProviderMappingId: true, matchType: true } },
    },
  },
  contestSlots: { where: { contest: { status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] } } }, select: { contestId: true }, take: 1 },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotSelect;

export class PrismaUpcomingStartsReader implements UpcomingStartsReader {
  constructor(private readonly prisma: PrismaClient) {}

  async findUpcomingStarts(input: { from: Date; to: Date }): Promise<UpcomingStartSlotView[]> {
    const findings = await this.prisma.providerSyncFinding.findMany({
      where: { status: ProviderSyncFindingStatus.OPEN, kind: { in: [...START_FINDING_KINDS] } },
      select: { id: true, kind: true, seasonSlotId: true, sportEventId: true, providerValue: true, sportLeague: { select: { selectedProviderMappingId: true } } },
      orderBy: { id: 'asc' },
    });
    // A Game finding names its Game by its league's provider's id for it, on its event (#3064).
    const gameFindings = findings.flatMap(({ id, kind, sportEventId, providerValue, sportLeague }) => (kind === ProviderSyncFindingKind.GAME_KICKOFF_MISSING
      && sportEventId !== null && providerValue !== null && sportLeague.selectedProviderMappingId !== null
      ? [{ id, kind, sportEventId, sportLeagueProviderMappingId: sportLeague.selectedProviderMappingId, externalId: providerValue }]
      : []));
    const findingGameWheres = gameFindings.map((finding): Prisma.SportEventRoundMatchGameWhereInput => ({
      sportEventId: finding.sportEventId,
      providerMappings: { some: { sportLeagueProviderMappingId: finding.sportLeagueProviderMappingId, externalId: finding.externalId } },
    }));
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
    const listedGames = slots.flatMap((slot) => slot.eventSlot?.games ?? []);
    const [names, enteredKickoffs] = await Promise.all([
      eventNamesOf(this.prisma, events),
      // A kickoff a root admin entered is held by its Game's waived GAME_KICKOFF_MISSING (#3066), as
      // `ProviderSyncFindingService.enteredKickoffValuesOfSource` reads it for the sync.
      listedGames.length === 0 ? [] : this.prisma.providerSyncFinding.findMany({
        where: { kind: ProviderSyncFindingKind.GAME_KICKOFF_MISSING, status: ProviderSyncFindingStatus.WAIVED, sportEventId: { in: [...new Set(listedGames.map((game) => game.sportEventId))] } },
        select: { sportEventId: true, providerValue: true, sportLeague: { select: { selectedProviderMappingId: true } } },
        orderBy: { id: 'asc' },
      }),
    ]);
    const findingsOfSlot = groupBy(findings.flatMap((finding) => (finding.seasonSlotId === null ? [] : [{ key: finding.seasonSlotId, view: { id: finding.id, kind: finding.kind } }])));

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
          sides: game.match.sides.map((side) => ({ sideNumber: side.sideNumber, participantName: side.sportEventParticipant?.participant.name ?? null })),
          openFindings: gameFindings
            .filter((finding) => finding.sportEventId === game.sportEventId && game.providerMappings.some((mapping) => mapping.sportLeagueProviderMappingId === finding.sportLeagueProviderMappingId && mapping.externalId === finding.externalId))
            .map((finding) => ({ id: finding.id, kind: finding.kind })),
          kickoffEntered: enteredKickoffs.some((hold) => hold.sportEventId === game.sportEventId
            && game.providerMappings.some((mapping) => mapping.sportLeagueProviderMappingId === hold.sportLeague.selectedProviderMappingId && mapping.externalId === hold.providerValue)),
        };
      }).sort(byStart((game) => game.kickoff));
      const openFindings = findingsOfSlot.get(slot.id) ?? [];
      const startsInWindow = slot.startsAt !== null && slot.startsAt >= input.from && slot.startsAt <= input.to;
      // A slot under way since before the window shows only for its Games in it.
      if (!startsInWindow && openFindings.length === 0 && games.length === 0) return [];
      const selectedMappings = definition.providerMappings.filter((mapping) => mapping.sportLeagueProviderMappingId === definition.sportLeague.selectedProviderMappingId);
      return [{
        seasonSlotId: slot.id,
        sportLeague: { id: definition.sportLeague.id, name: definition.sportLeague.name, sport: definition.sportLeague.sport.sport, sportUrlSegment: definition.sportLeague.sport.urlSegment },
        name: definition.name,
        slotKind: definition.slotKind,
        weekNumber: definition.weekNumber,
        startsAt: slot.startsAt,
        status: slot.status,
        event: event === null ? null : { id: event.id, name: eventNameIn(names, event.id), status: event.status },
        placedByWindow: selectedMappings.some((mapping) => placesByWindow(mapping.matchType)),
        placedByConfirmedGames: selectedMappings.some((mapping) => placesByConfirmedGames(mapping.matchType)),
        covered: slot.contestSlots.length > 0,
        openFindings,
        games,
      }];
    }).sort(byStart((slot) => slot.startsAt));
  }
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
