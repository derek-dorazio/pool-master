/**
 * One roster contest of each kind on a played set's event (test code, #748, #3290 slice D2): a
 * tiered, a budget and a random draw contest from the sport league's first setup of each kind that
 * Create contest offers on the event, each entered by two teams who pick the way the contest type
 * picks (a lineup within the tiers, a lineup within the salary cap, or the commissioner's draw) and
 * submit. A row that plays a committed set to its end sets them up after its event is released and
 * before it plays; once the set is played, each settled board must rank the two entries by their
 * totals, and each total must be the sum of the entry's best N picks under the contest's counting
 * rule. The rows play the set once for their own checks and these alike.
 */
import {
  createContest,
  getContest,
  getContestLeaderboard,
  getEvent,
  getSelectionState,
  listContestConfigTemplates,
  openContest,
  runContestDraw,
  selectContestPick,
  submitContestEntry,
  type Client,
} from '@poolmaster/contract/sdk';
import { ContestFormat, ContestStatus, ContestType, PARTICIPANT_SCORING_DEFINITIONS, compareScores, type Sport } from '@poolmaster/shared/domain';
import {
  ContestLeaderboardResponseSchema,
  SelectionStateResponseSchema,
  type ContestEntryStandingDto,
  type ScoredContestEntryPickDto,
  type SelectionStateResponse,
} from '@poolmaster/shared/dto';
import { PrismaClient } from '@prisma/client';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { scoreOfText } from '../support/score-text';
import { must, SEASON_DATABASE_URL } from './harness';
import { awaitPickRoom, enter, entrySlotOf, seasonCast, type Member } from './journey';
import type { SeasonRun } from './run';

export const ROSTER_CONTEST_TYPES = [ContestType.TIERED, ContestType.BUDGET_PICK, ContestType.RANDOM_DRAW] as const;
export type RosterContestType = (typeof ROSTER_CONTEST_TYPES)[number];

/**
 * A lineup the room accepts. Tiered: each tier's `picksFromGroup`, the first entry from the top of
 * each tier and the second from the bottom. Budget: the first entry the cheapest lineup, the second
 * the cheapest but one swapped for the dearest the cap still allows, so the two differ.
 */
function lineupFor(room: SelectionStateResponse, order: 'FIRST' | 'SECOND'): string[] {
  const groups = expectDefined(room.selectionGroups, 'selection groups');
  if (room.contestType === ContestType.TIERED) {
    return groups.flatMap((group) => {
      const available = group.participants.filter((row) => row.isAvailable);
      const ordered = order === 'FIRST' ? available : [...available].reverse();
      return ordered.slice(0, group.picksFromGroup).map((row) => row.sportEventParticipantId);
    });
  }
  const priced = groups.flatMap((group) => group.participants)
    .filter((row) => row.isAvailable && row.price !== null && row.price !== undefined)
    .sort((left, right) => (left.price ?? 0) - (right.price ?? 0));
  const cheapest = priced.slice(0, room.rosterSize);
  if (order === 'FIRST') return cheapest.map((row) => row.sportEventParticipantId);
  const cap = expectDefined(room.lineupSummary, 'the budget summary').salaryCap;
  const kept = cheapest.slice(0, -1);
  const keptCost = kept.reduce((sum, row) => sum + (row.price ?? 0), 0);
  const swap = expectDefined([...priced].reverse().find((row) => !kept.includes(row) && keptCost + (row.price ?? 0) <= cap), 'a pick the cap allows');
  return [...kept, swap].map((row) => row.sportEventParticipantId);
}

/** The pick's score in its sport's block. */
function scoreOf(pick: ScoredContestEntryPickDto): number | null {
  return scoreOfText(pick.golf?.scoreToParText) ?? pick.race?.points ?? pick.knockout?.points ?? null;
}

/** An entry's best N pick scores summed, N the counting rule's count, best by the definition's direction. */
function expectedTotal(entry: ContestEntryStandingDto, count: number, direction: 'LOWER_IS_BETTER' | 'HIGHER_IS_BETTER'): number {
  return entry.picks.map(scoreOf)
    .filter((score): score is number => score !== null)
    .sort((left, right) => compareScores(direction, left, right))
    .slice(0, count)
    .reduce((sum, score) => sum + score, 0);
}

interface Journey {
  contestId: string;
  entryIds: string[];
  /** Each entry's submitted lineup; empty for a draw. */
  lineups: Map<string, string[]>;
  drawnRosterSize: number | undefined;
  member: Member;
}

/** The roster contests set up on a released event, and the check of each once its event is played. */
export interface RosterJourneys {
  /** After the set is played: the contest settled, its board ranked by each entry's best counting picks. */
  expectSettled: (contestType: RosterContestType) => Promise<void>;
}

/** A contest of each roster kind on the released event, in a league of the cast's own, each entered and picked by two teams. */
export async function rosterJourneysOn(run: SeasonRun, sport: Sport, sportLeagueId: string, eventId: string, label: string): Promise<RosterJourneys> {
  const league = expectDefined((await seasonCast(run, `${label} rosters`)).at(1), 'a cast league');
  const commissioner = league.commissioner;
  const member = expectDefined(league.members[1], 'a member');
  const { event } = await must(getEvent({ client: commissioner.client, path: { eventId } }), 'Read the event');
  const { templates } = await must(listContestConfigTemplates({ client: commissioner.client, query: { sportLeagueId, slotDefinitionIds: event.slotDefinitionIds } }), 'List the setups');
  const journeys = new Map<RosterContestType, Journey>();
  for (const contestType of ROSTER_CONTEST_TYPES) {
    // The league's first setup of the type, in its own order.
    const preset = expectDefined(templates.filter((template) => template.contestFormat === ContestFormat.ROSTER && template.contestType === contestType).sort((left, right) => left.sortOrder - right.sortOrder).at(0), `a ${contestType} setup`);
    const created = await createContest({ throwOnError: false, client: commissioner.client, path: { id: league.leagueId }, body: { name: `${label} ${contestType}`, sportEventIds: [eventId], contestType, templateId: preset.id } });
    expect([created.response?.status, created.error]).toEqual([201, undefined]);
    const contestId = expectDefined(created.data).contest.id;
    expect((await must(openContest({ client: commissioner.client, path: { id: league.leagueId, contestId } }), 'Open the contest')).contest.status).toBe(ContestStatus.OPEN);

    // --- Both teams enter; each picks its lineup, or the commissioner draws them --------------
    const entrants = [commissioner, member];
    const entryIds: string[] = [];
    for (const entrant of entrants) entryIds.push(await enter(entrant, contestId));
    const lineups = new Map<string, string[]>();
    let drawnRosterSize: number | undefined;
    if (contestType === ContestType.RANDOM_DRAW) {
      const drawn = expectMatchesSchema(SelectionStateResponseSchema, await must(runContestDraw({ client: commissioner.client, path: { contestId } }), 'Run the draw'));
      expect(drawn.entries.map((entry) => entry.status)).toEqual(['SUBMITTED', 'SUBMITTED']);
      drawnRosterSize = drawn.rosterSize;
    } else {
      for (const [index, entrant] of entrants.entries()) {
        const entryId = expectDefined(entryIds[index]);
        await awaitPickRoom(entrant, contestId, entryId);
        const room = expectMatchesSchema(SelectionStateResponseSchema, await must(getSelectionState({ client: entrant.client, path: { contestId }, query: { entryId } }), 'Read the pick room'));
        const lineup = lineupFor(room, index === 0 ? 'FIRST' : 'SECOND');
        lineups.set(entryId, lineup);
        for (const participantId of lineup) {
          const pick = await selectContestPick({ throwOnError: false, client: entrant.client, path: { contestId, entryId, sportEventParticipantId: participantId } });
          expect([pick.response?.status, pick.error]).toEqual([200, undefined]);
        }
        const submitted = await submitContestEntry({ throwOnError: false, client: entrant.client, path: { contestId, entryId, contestSeasonSlotId: await entrySlotOf(entrant.client, contestId) } });
        expect([submitted.response?.status, submitted.error]).toEqual([200, undefined]);
      }
    }
    if (contestType === ContestType.BUDGET_PICK) {
      expect([...lineups.values()][1]?.slice().sort()).not.toEqual([...lineups.values()][0]?.slice().sort());
    }
    journeys.set(contestType, { contestId, entryIds, lineups, drawnRosterSize, member });
  }
  return {
    expectSettled: async (contestType) => {
      const { contestId, entryIds, lineups, drawnRosterSize, member: reader } = expectDefined(journeys.get(contestType), `the ${contestType} contest`);
      await expectRanked(reader.client, sport, contestId, entryIds, lineups, drawnRosterSize);
    },
  };
}

async function expectRanked(client: Client, sport: Sport, contestId: string, entryIds: readonly string[], lineups: Map<string, string[]>, drawnRosterSize: number | undefined): Promise<void> {
  expect((await must(getContest({ client, path: { contestId } }), 'Read the contest')).contest.status).toBe(ContestStatus.COMPLETED);
  const board = expectMatchesSchema(ContestLeaderboardResponseSchema, await must(getContestLeaderboard({ client, path: { contestId } }), 'Read the leaderboard'));
  const { direction } = PARTICIPANT_SCORING_DEFINITIONS[board.scoringDefinitionId];
  expect(board.sport).toBe(sport);
  expect(board.entries.map((entry) => entry.entryId).sort()).toEqual([...entryIds].sort());
  for (const entry of board.entries) {
    // The board shows exactly the lineup the entry submitted, or a full drawn roster.
    const picked = entry.picks.map((pick) => pick.sportEventParticipantId).sort();
    if (drawnRosterSize === undefined) expect(picked).toEqual(expectDefined(lineups.get(entry.entryId), entry.entryId).slice().sort());
    else expect(new Set(picked).size).toBe(drawnRosterSize);
    expect(entry.picks.some((pick) => scoreOf(pick) !== null)).toBe(true);
    expect(scoreOfText(entry.totalScoreText)).toBe(expectedTotal(entry, board.countingRule.count, direction));
    const scored = entry.picks.filter((pick) => scoreOf(pick) !== null);
    expect(scored.filter((pick) => !pick.isDropped)).toHaveLength(Math.min(board.countingRule.count, scored.length));
  }
  // Best total first, and the positions follow the totals.
  const [first, second] = board.entries;
  expect(compareScores(direction, scoreOfText(expectDefined(first).totalScoreText), scoreOfText(expectDefined(second).totalScoreText))).toBeLessThanOrEqual(0);
  expect(expectDefined(expectDefined(first).position)).toBeLessThanOrEqual(expectDefined(expectDefined(second).position));
  expect(expectDefined(first).position === expectDefined(second).position).toBe(scoreOfText(expectDefined(first).totalScoreText) === scoreOfText(expectDefined(second).totalScoreText));

  // The settled standings hold the board's totals, read from the run's own database.
  const prisma = new PrismaClient({ datasourceUrl: SEASON_DATABASE_URL });
  try {
    const settled = await prisma.contestEntryStanding.findMany({ where: { contestId } });
    expect(Object.fromEntries(settled.map((standing) => [standing.contestEntryId, standing.totalScore])))
      .toEqual(Object.fromEntries(board.entries.map((entry) => [entry.entryId, scoreOfText(entry.totalScoreText)])));
  } finally {
    await prisma.$disconnect();
  }
}
