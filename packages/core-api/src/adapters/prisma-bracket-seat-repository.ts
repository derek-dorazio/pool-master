/**
 * Prisma adapter for the bracket seats of Season slots (#2182): the slots' seats and their
 * competitions' seed groups, in a fixed number of statements however many slots and seats; what
 * setting a slot's seats needs of the Season; the write that sets seats' teams; and a root admin's
 * write of a Season's teams. The event that plays a slot and its matches are the events owner's.
 */

import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { BackgroundJobRepository, BracketSeatRepository, BracketSeatTeam, ConferencePlace, SeasonSeatGroup, SeasonSeedGroupName, SeasonSlotSeatRows, SeasonTeamRow, SeatedPair, SlotBrackets, SlotKindDefinitionReader, SlotSeats } from '@poolmaster/shared/db';
import { compareSeasonSlots, CompetitionFieldSource, PlayInLinkTargetKind, ProviderSyncKind, SlotKind, type BackgroundJobRequest, type BracketSeat, type PlayInLink, type PlayoffFieldSeat } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { copyTestPlayInLinks } from './prisma-play-in-link-copy';
import { forgetReads, forgettingReads, memoizedReadGroups, ReadMemoKey } from '../core/request-read-memo';
import { kindMappingOf, kindSyncSelect } from './prisma-sync-provider';

/** A Season seat as the bracket reads it: its team read through the Season team it holds. */
const SEAT_SELECT = {
  id: true, seedGroupId: true, seed: true, matchNumber: true, startingSideNumber: true, teamSetAt: true, seasonTeam: { select: { participantId: true } },
} as const;

function seatOf(seat: { id: string; seedGroupId: string | null; seed: number | null; matchNumber: number | null; startingSideNumber: number | null; teamSetAt: Date | null; seasonTeam: { participantId: string } | null }, slotId: string): BracketSeat {
  return {
    seatId: seat.id, slotId, seedGroupId: seat.seedGroupId, seed: seat.seed, matchNumber: seat.matchNumber, startingSideNumber: seat.startingSideNumber,
    participantId: seat.seasonTeam?.participantId ?? null, teamSetAt: seat.teamSetAt,
  };
}

/** A play-in link as the bracket reads it (10h.2f.2). */
export const PLAY_IN_LINK_SELECT = { seasonSlotId: true, matchNumber: true, outcome: true, toSeasonSeatId: true, toMatchNumber: true, toSideNumber: true } as const;

export function toPlayInLink(link: { seasonSlotId: string; matchNumber: number; outcome: PlayInLink['outcome']; toSeasonSeatId: string | null; toMatchNumber: number | null; toSideNumber: number | null }): PlayInLink {
  // The table's check holds exactly one target: a seat, or a match and side.
  const target: PlayInLink['target'] = link.toSeasonSeatId !== null
    ? { kind: PlayInLinkTargetKind.SEAT, seatId: link.toSeasonSeatId }
    : { kind: PlayInLinkTargetKind.SIDE, matchNumber: link.toMatchNumber ?? 0, sideNumber: link.toSideNumber ?? 0 };
  return { slotId: link.seasonSlotId, matchNumber: link.matchNumber, outcome: link.outcome, target };
}

/**
 * The play-in links of the Season slots given, in slot, match and outcome order. A request that asks
 * for an event's bracket and its teams' seeds reads each slot's links once.
 */
export async function playInLinksOf(prisma: Pick<ClientFor<'sportCatalog'>, 'sportLeagueSeasonCompetitionPlayInLink'>, seasonSlotIds: readonly string[]): Promise<PlayInLink[]> {
  if (seasonSlotIds.length === 0) return [];
  const slotIds = [...new Set(seasonSlotIds)].sort();
  const links = await memoizedReadGroups(prisma, ReadMemoKey.playInLinks, slotIds, async (missing) => {
    const rows = await prisma.sportLeagueSeasonCompetitionPlayInLink.findMany({
      where: { seasonSlotId: { in: [...missing] } },
      orderBy: [{ seasonSlotId: 'asc' }, { matchNumber: 'asc' }, { outcome: 'asc' }],
      select: PLAY_IN_LINK_SELECT,
    });
    return new Map(missing.map((id) => [id, rows.filter((row) => row.seasonSlotId === id).map(toPlayInLink)]));
  });
  return [...links.values()].flat();
}

/** A Season slot with how it is played and its seats. */
const SLOT_SEATS_SELECT = {
  id: true,
  pairing: true,
  definition: { select: { slotKind: true } },
  bracketSeats: { select: SEAT_SELECT },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotSelect;

function toSlotSeats(slot: Prisma.SportLeagueSeasonCompetitionSlotGetPayload<{ select: typeof SLOT_SEATS_SELECT }>, slotKinds: SlotKindDefinitionReader): SlotSeats {
  return { seasonSlotId: slot.id, kindDefinition: slotKinds.definitionOf(slot.definition.slotKind), pairing: slot.pairing, seats: slot.bracketSeats.map((seat) => seatOf(seat, slot.id)) };
}

export class PrismaBracketSeatRepository implements BracketSeatRepository {
  constructor(
    private readonly prisma: ClientFor<'sportCatalog'>,
    private readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>,
    private readonly slotKinds: SlotKindDefinitionReader,
  ) {}

  async findSlotSeats(seasonSlotIds: readonly string[]): Promise<BracketSeat[]> {
    if (seasonSlotIds.length === 0) return [];
    const seats = await this.prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({
      relationLoadStrategy: 'join',
      where: { sportLeagueSeasonCompetitionSlotId: { in: [...new Set(seasonSlotIds)] } },
      select: { ...SEAT_SELECT, sportLeagueSeasonCompetitionSlotId: true },
    });
    return seats.map((seat) => seatOf(seat, seat.sportLeagueSeasonCompetitionSlotId));
  }

  async findPublishedSeatsOfCompetitions(slotDefinitionIds: readonly string[]): Promise<ReadonlyMap<string, PlayoffFieldSeat[]>> {
    if (slotDefinitionIds.length === 0) return new Map();
    const seats = await this.prisma.sportLeagueCompetitionSlotBracketSeat.findMany({
      relationLoadStrategy: 'join',
      where: { slot: { competition: { slots: { some: { id: { in: [...new Set(slotDefinitionIds)] } } } } } },
      select: { sportLeagueCompetitionId: true, seedGroupId: true, seed: true, slot: { select: { slotKind: true } } },
    });
    const byCompetition = new Map<string, PlayoffFieldSeat[]>();
    for (const { sportLeagueCompetitionId, seedGroupId, seed, slot } of seats) {
      byCompetition.set(sportLeagueCompetitionId, [...(byCompetition.get(sportLeagueCompetitionId) ?? []), { slotKind: slot.slotKind, seedGroupId, seed }]);
    }
    return byCompetition;
  }

  async findSlotBrackets(seasonSlotIds: readonly string[]): Promise<SlotBrackets> {
    if (seasonSlotIds.length === 0) return NO_BRACKETS;
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...new Set(seasonSlotIds)] } },
      select: {
        ...SLOT_SEATS_SELECT,
        definition: { select: { slotKind: true, sportLeagueCompetitionId: true, competition: { select: { fieldSource: true } } } },
      },
    });
    if (!rows.some((slot) => slot.bracketSeats.length > 0)) return NO_BRACKETS;
    const slots = rows.map((slot) => ({ ...toSlotSeats(slot, this.slotKinds), sportLeagueCompetitionId: slot.definition.sportLeagueCompetitionId, fieldSource: slot.definition.competition.fieldSource }));
    const playInSlotIds = slots.filter((slot) => slot.kindDefinition.code === SlotKind.PLAY_IN).map((slot) => slot.seasonSlotId);
    const [seedGroups, links] = await Promise.all([
      this.prisma.sportLeagueCompetitionSeedGroup.findMany({
        where: { sportLeagueCompetitionId: { in: [...new Set(slots.map((slot) => slot.sportLeagueCompetitionId))] } },
        orderBy: [{ sportLeagueCompetitionId: 'asc' }, { orderIndex: 'asc' }],
        select: { id: true, name: true, conferenceId: true, sportLeagueCompetitionId: true },
      }),
      // The play-in slots' links (10h.2f.2): a link belongs to a PLAY_IN slot only, so slots with
      // none read no links, and their bracket loads spend no statement on them.
      playInLinksOf(this.prisma, playInSlotIds),
    ]);
    return { slots, seedGroups, playInLinks: links };
  }

  async isEventSeatsFed(sportEventId: string): Promise<boolean> {
    // An event never crosses competitions (#2154), so its slots' competitions agree.
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findFirst({
      where: { eventSlot: { sportEventId }, bracketSeats: { some: {} }, definition: { competition: { fieldSource: CompetitionFieldSource.SEATS } } },
      select: { id: true },
    });
    return slot !== null;
  }

  async setTeams(teams: readonly BracketSeatTeam[], groups: readonly SeasonSeatGroup[], jobs: readonly BackgroundJobRequest[]): Promise<void> {
    if (teams.length === 0 && groups.length === 0 && jobs.length === 0) return;
    const seasonTeamIdOf = await this.seasonTeamIds(teams);
    // A seat's team, and its (group, seed), are unique on its Season slot, so a swap clears both seats before setting either.
    await forgettingReads(ReadMemoKey.sportEventSeatSeeds, () => this.prisma.$transaction([
      ...(teams.length === 0 ? [] : [this.prisma.sportLeagueSeasonCompetitionSlotBracketSeat.updateMany({ where: { id: { in: teams.map((team) => team.seatId) } }, data: { seasonTeamId: null, teamSetAt: null } })]),
      // A seat whose group only the Season sets (10h.3a): none on most leagues' writes, so no statement.
      ...(groups.length === 0 ? [] : [this.prisma.sportLeagueSeasonCompetitionSlotBracketSeat.updateMany({ where: { id: { in: groups.map((group) => group.seatId) } }, data: { seedGroupId: null } })]),
      // poolmaster-allow-query-in-loop: one update per seat whose team changes, a few at most per sync, each row its own value (waits on #2836)
      ...teams.flatMap((team) => (team.participantId === null ? [] : [this.prisma.sportLeagueSeasonCompetitionSlotBracketSeat.update({ where: { id: team.seatId }, data: { seasonTeamId: seasonTeamIdOf(team), teamSetAt: team.teamSetAt } })])),
      // poolmaster-allow-query-in-loop: one update per Season-set group, eight at most (a World Cup's thirds)
      ...groups.flatMap((group) => (group.seedGroupId === null ? [] : [this.prisma.sportLeagueSeasonCompetitionSlotBracketSeat.update({ where: { id: group.seatId }, data: { seedGroupId: group.seedGroupId } })])),
    ]));
    await this.jobQueue.enqueueAll(jobs);
  }

  /**
   * Each seat's Season team row, by the seat's Season and the team: one read of the seats and one
   * of their Seasons' teams. A team that is not one of the seat's Season's teams throws: the
   * service and the feed's rule seat only Season teams.
   */
  private async seasonTeamIds(teams: readonly BracketSeatTeam[]): Promise<(team: BracketSeatTeam) => string> {
    const seated = teams.filter((team) => team.participantId !== null);
    if (seated.length === 0) return () => { throw new Error('No seat takes a team.'); };
    const seats = await this.prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({
      where: { id: { in: seated.map((team) => team.seatId) } },
      select: { id: true, sportLeagueSeasonId: true },
    });
    const seasonOf = new Map(seats.map((seat) => [seat.id, seat.sportLeagueSeasonId]));
    const rows = await this.prisma.sportLeagueSeasonTeam.findMany({
      where: { sportLeagueSeasonId: { in: [...new Set(seasonOf.values())] }, participantId: { in: seated.flatMap((team) => (team.participantId === null ? [] : [team.participantId])) } },
      select: { id: true, sportLeagueSeasonId: true, participantId: true },
    });
    const rowsBySeason = new Map<string, Map<string, string>>();
    for (const row of rows) rowsBySeason.set(row.sportLeagueSeasonId, (rowsBySeason.get(row.sportLeagueSeasonId) ?? new Map<string, string>()).set(row.participantId, row.id));
    return (team) => {
      const season = seasonOf.get(team.seatId);
      const id = season === undefined || team.participantId === null ? undefined : rowsBySeason.get(season)?.get(team.participantId);
      if (id === undefined) throw new Error(`Participant ${team.participantId ?? 'none'} is not one of seat ${team.seatId}'s Season's teams.`);
      return id;
    };
  }

  async findSeatedPairs(seasonSlotIds: readonly string[]): Promise<SeatedPair[]> {
    if (seasonSlotIds.length === 0) return [];
    const seats = await this.prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({
      relationLoadStrategy: 'join',
      where: { sportLeagueSeasonCompetitionSlotId: { in: [...seasonSlotIds] }, matchNumber: { not: null }, seasonTeamId: { not: null } },
      orderBy: [{ sportLeagueSeasonCompetitionSlotId: 'asc' }, { matchNumber: 'asc' }, { startingSideNumber: 'asc' }],
      select: { sportLeagueSeasonCompetitionSlotId: true, matchNumber: true, seasonTeam: { select: { participantId: true } } },
    });
    // Each slot's seats by their match: a match's two seats, in side order.
    const bySlot = new Map<string, Map<number, string[]>>();
    for (const { sportLeagueSeasonCompetitionSlotId: slotId, matchNumber, seasonTeam } of seats) {
      if (matchNumber === null || seasonTeam === null) continue;
      const byMatch = bySlot.get(slotId) ?? new Map<number, string[]>();
      byMatch.set(matchNumber, [...(byMatch.get(matchNumber) ?? []), seasonTeam.participantId]);
      bySlot.set(slotId, byMatch);
    }
    return [...bySlot].flatMap(([seasonSlotId, byMatch]) => [...byMatch.values()].flatMap(([first, second, ...more]) => (
      first === undefined || second === undefined || more.length > 0 ? [] : [{ seasonSlotId, participantIds: [first, second] as const }]
    )));
  }

  async findForSeasonSlot(seasonSlotId: string, sportEventId: string | null): Promise<SeasonSlotSeatRows | null> {
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({
      where: { id: seasonSlotId },
      select: {
        sportLeagueId: true,
        sportLeagueSeasonId: true,
        sportLeagueSeasonCompetitionId: true,
        isTestData: true,
        definition: { select: { sportLeagueCompetitionId: true, slotKind: true } },
        // The provider league the league's events sync reads (#2182, 10h.2c.4, #3288), and its id for the Season.
        season: {
          select: {
            providerMappings: { where: { sportLeagueProviderMapping: { syncKinds: { some: { syncKind: ProviderSyncKind.EVENTS } } } }, select: { providerSeasonId: true } },
            sportLeague: { select: { syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { id: true, providerLeagueId: true }) } },
          },
        },
      },
    });
    if (slot === null) return null;
    const mapping = kindMappingOf(slot.season.sportLeague.syncProviders);
    // A test slot's competition is its test event's own slots (or the slot alone before its event
    // exists); a real slot's is every real slot of the Season competition.
    const scope = slot.isTestData
      ? (sportEventId === null ? { id: seasonSlotId } : { eventSlot: { sportEventId } })
      : { sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId, isTestData: false };
    const [seats, seedGroups, teams, seasonSlots, links] = await Promise.all([
      // Every seat of the competition in scope, a team holding one at most (10h.2c.5).
      this.prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({
        where: { sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId, seasonSlot: scope },
        orderBy: [{ seed: 'asc' }, { id: 'asc' }],
        select: { ...SEAT_SELECT, sportLeagueSeasonCompetitionSlotId: true, definitionSeat: { select: { seedGroupId: true, seed: true } } },
      }),
      this.prisma.sportLeagueCompetitionSeedGroup.findMany({
        where: { sportLeagueCompetitionId: slot.definition.sportLeagueCompetitionId },
        orderBy: { orderIndex: 'asc' },
        select: {
          id: true, code: true, name: true, conferenceId: true, namedPerSeason: true,
          // Its name this Season (10h.2f): one row at most, by the unique key.
          seasonNames: { where: { sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId }, select: { name: true } },
        },
      }),
      this.prisma.sportLeagueSeasonTeam.findMany({ where: { sportLeagueSeasonId: slot.sportLeagueSeasonId }, select: { participantId: true, conferenceId: true } }),
      // Each slot a seat can be on, as the competition's bracket reads it (#3407), and its play-in links (10h.2f.2).
      this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
        where: { sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId, ...scope },
        select: { id: true, pairing: true, startsAt: true, isTestData: true, label: true, definition: { select: { key: true, slotKind: true, weekNumber: true, name: true } } },
      }),
      // A seat takes one link in the whole Season competition (its unique key), so a link into a seat
      // in scope counts whatever slot it comes from: a freed test slot can still hold one (#2423).
      this.prisma.sportLeagueSeasonCompetitionPlayInLink.findMany({
        where: { sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId, OR: [{ seasonSlot: scope }, { toSeat: { is: { seasonSlot: scope } } }] },
        orderBy: [{ seasonSlotId: 'asc' }, { matchNumber: 'asc' }, { outcome: 'asc' }],
        select: PLAY_IN_LINK_SELECT,
      }),
    ]);
    return {
      sportLeagueId: slot.sportLeagueId,
      slotKind: slot.definition.slotKind,
      competitionSlots: seasonSlots
        .map(({ definition, ...each }) => ({ ...each, ...definition }))
        .sort(compareSeasonSlots)
        .map((each) => ({ slotId: each.id, kindDefinition: this.slotKinds.definitionOf(each.slotKind), pairing: each.pairing, name: each.name, weekNumber: each.weekNumber })),
      sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId,
      sportLeagueCompetitionId: slot.definition.sportLeagueCompetitionId,
      seats: seats.map((seat) => seatOf(seat, seat.sportLeagueSeasonCompetitionSlotId)),
      seasonGroupSeatIds: new Set(seats.flatMap((seat) => (seat.definitionSeat.seed !== null && seat.definitionSeat.seedGroupId === null ? [seat.id] : []))),
      playInLinks: links.map(toPlayInLink),
      seedGroups: seedGroups.map(({ seasonNames, ...group }) => ({ ...group, seasonName: seasonNames.at(0)?.name ?? null })),
      teams,
      eventsMapping: mapping === null ? null : {
        sportLeagueProviderMappingId: mapping.id,
        providerLeagueId: mapping.providerLeagueId,
        providerSeasonId: slot.season.providerMappings.at(0)?.providerSeasonId ?? null,
      },
    };
  }

  async findConferences(sportLeagueId: string): Promise<ConferencePlace[]> {
    const rows = await this.prisma.sportLeagueConference.findMany({ relationLoadStrategy: 'join', where: { sportLeagueId }, select: { id: true, name: true, divisions: { select: { id: true } } } });
    return rows.map(({ divisions, ...conference }) => ({ ...conference, divisionIds: divisions.map((division) => division.id) }));
  }

  async findSeasonTeamParticipantIds(sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, string[]>> {
    if (sportLeagueSeasonIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonTeam.findMany({ where: { sportLeagueSeasonId: { in: [...new Set(sportLeagueSeasonIds)] } }, select: { sportLeagueSeasonId: true, participantId: true } });
    const teamsBySeason = new Map<string, string[]>();
    for (const { sportLeagueSeasonId, participantId } of rows) {
      const teams = teamsBySeason.get(sportLeagueSeasonId) ?? [];
      teams.push(participantId);
      teamsBySeason.set(sportLeagueSeasonId, teams);
    }
    return teamsBySeason;
  }

  async findSeasonTeamIds(sportLeagueSeasonId: string): Promise<string[]> {
    const rows = await this.prisma.sportLeagueSeasonTeam.findMany({ where: { sportLeagueSeasonId }, select: { id: true }, orderBy: { id: 'asc' } });
    return rows.map((row) => row.id);
  }

  async findSeasonTeamIdsOf(sportLeagueSeasonId: string, participantIds: readonly string[]): Promise<Map<string, string>> {
    if (participantIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonTeam.findMany({ where: { sportLeagueSeasonId, participantId: { in: [...participantIds] } }, select: { id: true, participantId: true } });
    return new Map(rows.map((row) => [row.participantId, row.id]));
  }

  async findParticipantIdsOfTeams(sportLeagueSeasonTeamIds: readonly string[]): Promise<Map<string, string>> {
    if (sportLeagueSeasonTeamIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonTeam.findMany({ where: { id: { in: [...sportLeagueSeasonTeamIds] } }, select: { id: true, participantId: true } });
    return new Map(rows.map((row) => [row.id, row.participantId]));
  }

  async hasSeasonTeams(sportLeagueSeasonId: string): Promise<boolean> {
    return (await this.prisma.sportLeagueSeasonTeam.findFirst({ where: { sportLeagueSeasonId }, select: { id: true } })) !== null;
  }

  async addSeasonTeams(target: { sportLeagueId: string; sportLeagueSeasonId: string }, rows: readonly SeasonTeamRow[]): Promise<string[]> {
    if (rows.length === 0) return [];
    const { sportLeagueId, sportLeagueSeasonId } = target;
    const existing = new Set((await this.prisma.sportLeagueSeasonTeam.findMany({
      where: { sportLeagueSeasonId, participantId: { in: rows.map((row) => row.participantId) } },
      select: { participantId: true },
    })).map((row) => row.participantId));
    const created = rows.filter((row) => !existing.has(row.participantId));
    // A concurrent sync of the same Season may have written a row since the read: its first write stands too.
    if (created.length > 0) {
      await this.prisma.sportLeagueSeasonTeam.createMany({
        data: created.map((row) => ({ id: randomUUID(), sportLeagueId, sportLeagueSeasonId, participantId: row.participantId, conferenceId: row.conferenceId, divisionId: row.divisionId })),
        skipDuplicates: true,
      });
    }
    return created.map((row) => row.participantId);
  }

  async setSeasonSeedGroupNames(target: { sportLeagueSeasonCompetitionId: string; sportLeagueCompetitionId: string }, names: readonly SeasonSeedGroupName[]): Promise<void> {
    if (names.length === 0) return;
    const { sportLeagueSeasonCompetitionId, sportLeagueCompetitionId } = target;
    const cleared = names.flatMap((each) => (each.name === null ? [each.seedGroupId] : []));
    await this.prisma.$transaction([
      ...(cleared.length === 0 ? [] : [this.prisma.sportLeagueSeasonCompetitionSeedGroup.deleteMany({ where: { sportLeagueSeasonCompetitionId, seedGroupId: { in: cleared } } })]),
      // poolmaster-allow-query-in-loop: one upsert per seed group a root admin names, four at most, in one transaction
      ...names.flatMap(({ seedGroupId, name }) => (name === null ? [] : [this.prisma.sportLeagueSeasonCompetitionSeedGroup.upsert({
        where: { sportLeagueSeasonCompetitionId_seedGroupId: { sportLeagueSeasonCompetitionId, seedGroupId } },
        create: { sportLeagueSeasonCompetitionId, sportLeagueCompetitionId, seedGroupId, name },
        update: { name },
      })])),
    ]);
    forgetReads(ReadMemoKey.seedGroupNames);
  }

  async setPlayInLinks({ seasonSlotId, sportLeagueSeasonCompetitionId }: { seasonSlotId: string; sportLeagueSeasonCompetitionId: string }, links: readonly PlayInLink[], jobs: readonly BackgroundJobRequest[]): Promise<void> {
    await this.prisma.sportLeagueSeasonCompetitionPlayInLink.deleteMany({ where: { seasonSlotId } });
    if (links.length > 0) {
      await this.prisma.sportLeagueSeasonCompetitionPlayInLink.createMany({
        data: links.map((link) => ({
          sportLeagueSeasonCompetitionId,
          seasonSlotId,
          matchNumber: link.matchNumber,
          outcome: link.outcome,
          toSeasonSeatId: link.target.kind === PlayInLinkTargetKind.SEAT ? link.target.seatId : null,
          toMatchNumber: link.target.kind === PlayInLinkTargetKind.SIDE ? link.target.matchNumber : null,
          toSideNumber: link.target.kind === PlayInLinkTargetKind.SIDE ? link.target.sideNumber : null,
        })),
      });
    }
    forgetReads(ReadMemoKey.playInLinks);
    await this.jobQueue.enqueueAll(jobs);
  }

  async linkTestPlayInSlots(groups: ReadonlyArray<readonly string[]>): Promise<void> {
    await copyTestPlayInLinks(this.prisma, groups);
  }
}

/** No slot asked about has a seat. */
const NO_BRACKETS: SlotBrackets = { slots: [], seedGroups: [], playInLinks: [] };
