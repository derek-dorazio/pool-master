/**
 * Prisma adapter for a postseason event's bracket seats (#2182): the event's rounds with their
 * Season slots' seats and its competition's seed groups, in a fixed number of statements however
 * many rounds and seats it has; a Season slot's seats with the Season's teams and whether the
 * league's provider sends seeds; the write that sets seats' teams; the teams holding each match
 * of a set of Season slots, by their feed ids; and a root admin's write of a Season's teams.
 */

import { randomUUID } from 'node:crypto';
import { type Prisma, PrismaParticipantType, PrismaPredictionVoidReason } from '@prisma/client';
import { updateMatch, updateMatchesWhere } from './match-status';
import type { BracketMatchHolder, BracketSeatRepository, ConferenceCodes, BracketSeatTeam, EventBracketSeats, PlayInMatchAdvances, PlayInSeatPickVoids, SeasonSeatGroup, SeasonSeedGroupName, SeasonSlotBracketSeats, SeasonTeamRow, SeasonTeamsTarget, SeasonTeamView } from '@poolmaster/shared/db';
import { CompetitionFieldSource, PlayInLinkTargetKind, ProviderPlayoffSeeds, ProviderSyncKind, SlotKind, SportEventStatus, type BracketSeat, type PlayInLink, type ProviderCode } from '@poolmaster/shared/domain';
import { kindMappingOf, kindSyncSelect } from './prisma-sync-provider';
import { forgettingReads, ReadMemoKey } from '../core/request-read-memo';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';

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

/** An event's slots as its rounds and their seats: the part of `EventBracketSeats` one statement reads. */
function roundsAndSeats(slots: readonly { roundNumber: number; slot: { id: string; pairing: EventBracketSeats['rounds'][number]['pairing']; definition: { slotKind: SlotKind }; bracketSeats: Parameters<typeof seatOf>[0][] } }[]): Pick<EventBracketSeats, 'rounds' | 'seats'> {
  return {
    rounds: slots.map(({ roundNumber, slot }) => ({ roundNumber, seasonSlotId: slot.id, slotKind: slot.definition.slotKind, pairing: slot.pairing })),
    seats: slots.flatMap(({ slot }) => slot.bracketSeats.map((seat) => seatOf(seat, slot.id))),
  };
}

/** An event's rounds, each with its Season slot, the slot's definition and seats. */
const EVENT_SEATS_SELECT = {
  roundSchedule: {
    orderBy: { roundNumber: 'asc' },
    select: {
      roundNumber: true,
      eventSlot: {
        select: {
          seasonSlot: {
            select: {
              id: true,
              pairing: true,
              definition: {
                select: {
                  slotKind: true,
                  sportLeagueCompetitionId: true,
                  competition: { select: { fieldSource: true } },
                },
              },
              bracketSeats: { select: SEAT_SELECT },
            },
          },
        },
      },
    },
  },
} as const satisfies Prisma.SportEventSelect;

/** An event's read rounds as its slots, each with its round number. */
function slotsOf<Slot>(event: { roundSchedule: ReadonlyArray<{ roundNumber: number; eventSlot: { seasonSlot: Slot } }> }): Array<{ roundNumber: number; slot: Slot }> {
  return event.roundSchedule.map((round) => ({ roundNumber: round.roundNumber, slot: round.eventSlot.seasonSlot }));
}

export class PrismaBracketSeatRepository implements BracketSeatRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  /** The event's rounds, each with its Season slot, the slot's definition and seats: one statement. */
  private readEventSeats(sportEventId: string) {
    return this.prisma.sportEvent.findUnique({ where: { id: sportEventId }, select: EVENT_SEATS_SELECT });
  }

  async findSeatsForEvent(sportEventId: string): Promise<Pick<EventBracketSeats, 'rounds' | 'seats'> | null> {
    const event = await this.readEventSeats(sportEventId);
    if (event === null) return null;
    const slots = slotsOf(event);
    if (!slots.some(({ slot }) => slot.bracketSeats.length > 0)) return null;
    return roundsAndSeats(slots);
  }

  async findForEvent(sportEventId: string): Promise<EventBracketSeats | null> {
    return (await this.findForEvents([sportEventId])).get(sportEventId) ?? null;
  }

  /**
   * Every event's rounds and seats in one statement, then the seed groups of all their
   * competitions and the links of all their play-in slots in one each: three statements at most,
   * however many events.
   */
  async findForEvents(sportEventIds: readonly string[]): Promise<ReadonlyMap<string, EventBracketSeats>> {
    if (sportEventIds.length === 0) return new Map();
    const events = await this.prisma.sportEvent.findMany({ where: { id: { in: [...new Set(sportEventIds)] } }, select: { id: true, ...EVENT_SEATS_SELECT } });
    const seated = events.map((event) => ({ id: event.id, slots: slotsOf(event) })).filter(({ slots }) => slots.some(({ slot }) => slot.bracketSeats.length > 0));
    if (seated.length === 0) return new Map();
    const competitionIds = [...new Set(seated.flatMap(({ slots }) => slots.map(({ slot }) => slot.definition.sportLeagueCompetitionId)))];
    const playInSlotIds = seated.flatMap(({ slots }) => slots.filter(({ slot }) => slot.definition.slotKind === SlotKind.PLAY_IN).map(({ slot }) => slot.id));
    const [seedGroups, links] = await Promise.all([
      this.prisma.sportLeagueCompetitionSeedGroup.findMany({
        where: { sportLeagueCompetitionId: { in: competitionIds } },
        orderBy: [{ sportLeagueCompetitionId: 'asc' }, { orderIndex: 'asc' }],
        select: { id: true, name: true, conferenceId: true, sportLeagueCompetitionId: true },
      }),
      // The events' play-in slots' links (10h.2f.2): a link belongs to a PLAY_IN slot only, so
      // events with none read no links, and their bracket loads spend no statement on them.
      playInSlotIds.length === 0 ? [] : this.prisma.sportLeagueSeasonCompetitionPlayInLink.findMany({
        where: { seasonSlotId: { in: playInSlotIds } },
        orderBy: [{ seasonSlotId: 'asc' }, { matchNumber: 'asc' }, { outcome: 'asc' }],
        select: PLAY_IN_LINK_SELECT,
      }),
    ]);
    return new Map(seated.map(({ id, slots }) => {
      const competitions = new Set(slots.map(({ slot }) => slot.definition.sportLeagueCompetitionId));
      const slotIds = new Set(slots.map(({ slot }) => slot.id));
      return [id, {
        ...roundsAndSeats(slots),
        seedGroups: seedGroups.filter((group) => competitions.has(group.sportLeagueCompetitionId)).map(({ id: groupId, name, conferenceId }) => ({ id: groupId, name, conferenceId })),
        // An event never crosses competitions (#2154), so its slots' competitions agree.
        fieldSource: slots.some(({ slot }) => slot.definition.competition.fieldSource === CompetitionFieldSource.SEATS) ? CompetitionFieldSource.SEATS : CompetitionFieldSource.FEED,
        playInLinks: links.filter((link) => slotIds.has(link.seasonSlotId)).map(toPlayInLink),
      }] as const;
    }));
  }

  async setTeams(teams: readonly BracketSeatTeam[], groups: readonly SeasonSeatGroup[]): Promise<void> {
    if (teams.length === 0 && groups.length === 0) return;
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

  async findMatchHolders(sportLeagueSeasonId: string, seasonSlotIds: readonly string[], sportLeagueProviderMappingId: string): Promise<BracketMatchHolder[]> {
    if (seasonSlotIds.length === 0) return [];
    // A team's feed id at the provider the league's selected mapping names, as the Season's conference teams are read.
    const feedIds = { providerMappings: {
      where: { participantType: PrismaParticipantType.TEAM, provider: { leagues: { some: { sportLeagues: { some: { id: sportLeagueProviderMappingId } } } } } },
      select: { externalId: true },
    } };
    const [seats, matches] = await Promise.all([
      this.prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({
        where: { sportLeagueSeasonCompetitionSlotId: { in: [...seasonSlotIds] }, matchNumber: { not: null }, seasonTeamId: { not: null } },
        orderBy: [{ sportLeagueSeasonCompetitionSlotId: 'asc' }, { matchNumber: 'asc' }, { startingSideNumber: 'asc' }],
        select: { sportLeagueSeasonCompetitionSlotId: true, matchNumber: true, seasonTeam: { select: { team: { select: feedIds } } } },
      }),
      this.prisma.sportEventRoundMatch.findMany({
        where: { sportEventRound: { eventSlot: { sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: { in: [...seasonSlotIds] } } } },
        select: {
          sportEventRound: { select: { eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } },
          sides: { orderBy: { sideNumber: 'asc' }, select: { sportEventParticipant: { select: { participant: { select: feedIds } } } } },
        },
      }),
    ]);
    // Each slot's seats by their match: a match's two seats, in side order.
    const seatTeams = new Map<string, Map<number, Array<string | undefined>>>();
    for (const seat of seats) {
      if (seat.matchNumber === null) continue;
      const bySlot = seatTeams.get(seat.sportLeagueSeasonCompetitionSlotId) ?? new Map<number, Array<string | undefined>>();
      bySlot.set(seat.matchNumber, [...(bySlot.get(seat.matchNumber) ?? []), seat.seasonTeam?.team.providerMappings.at(0)?.externalId]);
      seatTeams.set(seat.sportLeagueSeasonCompetitionSlotId, bySlot);
    }
    const seated = [...seatTeams].flatMap(([seasonSlotId, bySlot]) => [...bySlot.values()].map((teams) => ({ seasonSlotId, teams })));
    const stored = matches.map((match) => ({
      seasonSlotId: match.sportEventRound.eventSlot.sportLeagueSeasonCompetitionSlotId,
      teams: match.sides.map((side) => side.sportEventParticipant?.participant.providerMappings.at(0)?.externalId),
    }));
    return [...seated, ...stored].flatMap(({ seasonSlotId, teams }) => {
      const [first, second] = teams;
      return teams.length === 2 && first !== undefined && second !== undefined ? [{ seasonSlotId, teamFeedIds: [first, second] as const }] : [];
    });
  }

  async findForSeasonSlot(seasonSlotId: string): Promise<SeasonSlotBracketSeats | null> {
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({
      where: { id: seasonSlotId },
      select: {
        sportLeagueId: true,
        sportLeagueSeasonId: true,
        sportLeagueSeasonCompetitionId: true,
        isTestData: true,
        definition: { select: { sportLeagueCompetitionId: true, slotKind: true } },
        eventSlot: { select: { sportEvent: { select: { id: true, status: true } } } },
        // The provider the league's events sync reads (#2182, 10h.2c.4, #3288): whether it sends seeds, and its id for the Season.
        season: {
          select: {
            providerMappings: { select: { sportLeagueProviderMappingId: true, providerSeasonId: true } },
            sportLeague: { select: { syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { id: true, providerLeague: { select: { provider: { select: { id: true, code: true } }, playoffSeeds: true } } }) } },
          },
        },
      },
    });
    if (slot === null) return null;
    const selected = kindMappingOf(slot.season.sportLeague.syncProviders);
    // A test slot's competition is its test event's own slots (or the slot alone before its event
    // exists); a real slot's is every real slot of the Season competition.
    const testEventId = slot.eventSlot?.sportEvent.id;
    const scope = slot.isTestData
      ? (testEventId === undefined ? { id: seasonSlotId } : { eventSlot: { sportEventId: testEventId } })
      : { sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId, isTestData: false };
    const [seats, seedGroups, teams, seasonSlots, links, otherValues] = await Promise.all([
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
          // Its value at the selected provider (10h.3a): one row at most, by the unique key.
          providerValues: { where: { sportLeagueProviderMappingId: { in: selected === null ? [] : [selected.id] } }, select: { providerValue: true } },
        },
      }),
      this.prisma.sportLeagueSeasonTeam.findMany({
        where: { sportLeagueSeasonId: slot.sportLeagueSeasonId },
        orderBy: [{ team: { name: 'asc' } }, { participantId: 'asc' }],
        select: {
          participantId: true,
          conferenceId: true,
          team: {
            select: {
              name: true,
              // Its feed id at the selected provider, which that provider's seeds name it by. No
              // constraint holds a team to one feed id per provider (the unique key is the feed id
              // per league), so a team mapped twice takes its lowest feed id, as the sync's
              // unlisted-team report does; a seed naming the other leaves its seat empty for review.
              providerMappings: {
                where: { providerId: { in: selected === null ? [] : [selected.providerLeague.provider.id] }, participantType: PrismaParticipantType.TEAM },
                orderBy: { externalId: 'asc' },
                select: { externalId: true },
                take: 1,
              },
            },
          },
        },
      }),
      // The kind of each slot a seat can be on, and the competition's play-in links (10h.2f.2).
      this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
        where: { sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId, ...scope },
        select: { id: true, definition: { select: { slotKind: true } } },
      }),
      // A seat takes one link in the whole Season competition (its unique key), so a link into a seat
      // in scope counts whatever slot it comes from: a freed test slot can still hold one (#2423).
      this.prisma.sportLeagueSeasonCompetitionPlayInLink.findMany({
        where: { sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId, OR: [{ seasonSlot: scope }, { toSeat: { is: { seasonSlot: scope } } }] },
        orderBy: [{ seasonSlotId: 'asc' }, { matchNumber: 'asc' }, { outcome: 'asc' }],
        select: PLAY_IN_LINK_SELECT,
      }),
      // The league's other competitions' group values at the selected provider (#3398).
      selected === null ? [] : this.prisma.sportLeagueCompetitionSeedGroupProviderMapping.findMany({
        where: { sportLeagueProviderMappingId: selected.id, sportLeagueCompetitionId: { not: slot.definition.sportLeagueCompetitionId } },
        select: { providerValue: true },
      }),
    ]);
    const event = slot.eventSlot?.sportEvent ?? null;
    return {
      seasonSlotId,
      sportLeagueId: slot.sportLeagueId,
      slotKind: slot.definition.slotKind,
      slotKinds: new Map(seasonSlots.map((each) => [each.id, each.definition.slotKind])),
      event: event === null ? null : { id: event.id, isDraft: event.status === SportEventStatus.DRAFT },
      sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId,
      sportLeagueCompetitionId: slot.definition.sportLeagueCompetitionId,
      seats: seats.map((seat) => seatOf(seat, seat.sportLeagueSeasonCompetitionSlotId)),
      seasonGroupSeatIds: new Set(seats.flatMap((seat) => (seat.definitionSeat.seed !== null && seat.definitionSeat.seedGroupId === null ? [seat.id] : []))),
      playInLinks: links.map(toPlayInLink),
      seedGroups: seedGroups.map((group) => ({ id: group.id, code: group.code, name: group.name, conferenceId: group.conferenceId, namedPerSeason: group.namedPerSeason, seasonName: group.seasonNames.at(0)?.name ?? null })),
      teams: teams.map((team) => ({ participantId: team.participantId, name: team.team.name, conferenceId: team.conferenceId, feedId: team.team.providerMappings.at(0)?.externalId ?? null })),
      providerSeeds: selected?.providerLeague.playoffSeeds ?? ProviderPlayoffSeeds.NOT_SENT,
      providerSeasonId: selected === null ? null : slot.season.providerMappings.find((mapping) => mapping.sportLeagueProviderMappingId === selected.id)?.providerSeasonId ?? null,
      provider: selected?.providerLeague.provider ?? null,
      providerGroupValues: new Map(seedGroups.flatMap((group) => group.providerValues.map((value) => [value.providerValue, group.id] as const))),
      providerGroupValuesOfOtherCompetitions: new Set(otherValues.map((value) => value.providerValue)),
    };
  }

  async findSeasonTeamsTarget(sportLeagueSeasonId: string, participantIds: readonly string[]): Promise<SeasonTeamsTarget | null> {
    const season = await this.prisma.sportLeagueSeason.findUnique({ where: { id: sportLeagueSeasonId }, select: { sportLeagueId: true } });
    if (season === null) return null;
    const [teams, conferences] = await Promise.all([
      this.prisma.participant.findMany({
        where: { id: { in: [...participantIds] }, sportLeagueId: season.sportLeagueId, participantType: PrismaParticipantType.TEAM },
        select: { id: true },
      }),
      this.prisma.sportLeagueConference.findMany({ where: { sportLeagueId: season.sportLeagueId }, select: { id: true, divisions: { select: { id: true } } } }),
    ]);
    return {
      sportLeagueId: season.sportLeagueId,
      teamIds: new Set(teams.map((team) => team.id)),
      divisionsOf: new Map(conferences.map((conference) => [conference.id, new Set(conference.divisions.map((division) => division.id))])),
    };
  }

  /**
   * One read of the teams' rows, the new rows in one `createMany` and each moved team's row by
   * itself, in one transaction, then one read of the Season's teams.
   */
  async setSeasonTeams(target: { sportLeagueId: string; sportLeagueSeasonId: string }, rows: readonly SeasonTeamRow[]): Promise<SeasonTeamView[]> {
    const { sportLeagueId, sportLeagueSeasonId } = target;
    const existing = await this.prisma.sportLeagueSeasonTeam.findMany({
      where: { sportLeagueSeasonId, participantId: { in: rows.map((row) => row.participantId) } },
      select: { id: true, participantId: true, conferenceId: true, divisionId: true },
    });
    const existingOf = new Map(existing.map((row) => [row.participantId, row]));
    const created = rows.filter((row) => !existingOf.has(row.participantId));
    const moved = rows.flatMap((row) => {
      const before = existingOf.get(row.participantId);
      return before === undefined || (before.conferenceId === row.conferenceId && before.divisionId === row.divisionId) ? [] : [{ id: before.id, row }];
    });
    if (created.length > 0 || moved.length > 0) {
      await this.prisma.$transaction([
        ...(created.length === 0 ? [] : [this.prisma.sportLeagueSeasonTeam.createMany({
          data: created.map((row) => ({ sportLeagueId, sportLeagueSeasonId, participantId: row.participantId, conferenceId: row.conferenceId, divisionId: row.divisionId })),
        })]),
        // poolmaster-allow-query-in-loop: one update per team a root admin moves to another conference or division, a few at most, each row its own value (waits on #2836)
        ...moved.map(({ id, row }) => this.prisma.sportLeagueSeasonTeam.update({ where: { id }, data: { conferenceId: row.conferenceId, divisionId: row.divisionId } })),
      ]);
    }
    const teams = await this.prisma.sportLeagueSeasonTeam.findMany({
      where: { sportLeagueSeasonId },
      orderBy: [{ team: { name: 'asc' } }, { participantId: 'asc' }],
      select: { participantId: true, conferenceId: true, divisionId: true, team: { select: { name: true } } },
    });
    return teams.map((team) => ({ participantId: team.participantId, name: team.team.name, conferenceId: team.conferenceId, divisionId: team.divisionId }));
  }

  async findConferenceCodesAt(sportLeagueId: string, providerCode: ProviderCode): Promise<ConferenceCodes[]> {
    const atProvider = { sportLeagueProviderMapping: { providerLeague: { provider: { code: providerCode } } } };
    const codes = { where: atProvider, select: { providerCode: true, sportLeagueProviderMappingId: true } };
    return this.prisma.sportLeagueConference.findMany({
      where: { sportLeagueId },
      select: { id: true, name: true, providerCodes: codes, divisions: { select: { id: true, providerCodes: codes } } },
    });
  }

  async findSeasonTeamIds(sportLeagueSeasonId: string): Promise<string[]> {
    const rows = await this.prisma.sportLeagueSeasonTeam.findMany({ where: { sportLeagueSeasonId }, select: { id: true }, orderBy: { id: 'asc' } });
    return rows.map((row) => row.id);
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
  }

  async setPlayInLinks(
    target: { seasonSlotId: string; sportLeagueSeasonCompetitionId: string },
    links: readonly PlayInLink[],
    advances: readonly PlayInMatchAdvances[],
    seatPickVoids: PlayInSeatPickVoids | null,
  ): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      await writePlayInLinks(tx, target, links, advances);
      if (seatPickVoids === null || seatPickVoids.seasonSeatIds.length === 0) return 0;
      // A re-pointed seat's picks were made for other teams: voided, as a postponed game's are (#2016).
      const voided = await tx.contestEntryRoundMatchPrediction.updateMany({
        where: { fedSeasonSeatId: { in: [...seatPickVoids.seasonSeatIds] }, voidedAt: null },
        data: { voidedAt: seatPickVoids.at, voidReason: PrismaPredictionVoidReason.PLAY_IN_LINK_CHANGED },
      });
      return voided.count;
    });
  }
}

/** A slot's links replaced, and each re-applied play-in match's advance columns cleared, then set. */
async function writePlayInLinks(
  tx: RepositoryTransactionClient,
  { seasonSlotId, sportLeagueSeasonCompetitionId }: { seasonSlotId: string; sportLeagueSeasonCompetitionId: string },
  links: readonly PlayInLink[],
  advances: readonly PlayInMatchAdvances[],
): Promise<void> {
  const matchIds = advances.map((each) => each.sportEventRoundMatchId);
  const cleared = { advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null };
  await tx.sportLeagueSeasonCompetitionPlayInLink.deleteMany({ where: { seasonSlotId } });
  if (links.length > 0) {
    await tx.sportLeagueSeasonCompetitionPlayInLink.createMany({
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
  // A match's advance side is unique, so every re-applied match is cleared before any is set.
  if (matchIds.length > 0) await updateMatchesWhere(tx, { id: { in: matchIds } }, cleared);
  for (const { sportEventRoundMatchId, ...columns } of advances) {
    // One update per play-in match a link correction re-applies, four at most
    await updateMatch(tx, sportEventRoundMatchId, columns);
  }
}
