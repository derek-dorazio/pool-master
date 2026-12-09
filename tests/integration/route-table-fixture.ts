/**
 * #2817 — the route table test's world: two leagues, A active and B inactive, each with a
 * commissioner, a member, a team, an OPEN golf contest on an event of its own, an entry, a cup, a
 * league invitation, an invite link and a team co-owner invitation; and a root admin.
 *
 * `idsOf` maps each id a route names (in its path, query or body) to one league's row, so the
 * route table test can call any route with league A's ids and swap in league B's.
 *
 * Scaffolding only: no assertions here.
 */
import { randomUUID } from 'crypto';
import { ContestStatus, ContestType, PickEmMode, SportEventStatus } from '@poolmaster/shared/domain';
import { buildCreateLeaguePayload, createTestUser, getApp, getPrisma, withoutJsonBodyHeaders, type TestUserResult, ensureSeasonCupDefinition } from './helpers';
import { DAY, seedEventWithField, seedFootballWeek, seedTiers } from './list-route-seeds';
import { squaresGameCreate } from '../support/squares-game-row';
import { contestOnEvents, contestTemplateId, entrySlotsCreate } from '../support/contest-rows';
import { newScoringConfigurationId, templateScoringConfigurationId } from '../support/scoring-configuration';
import { newRulesConfigurationId } from '../support/rules-configuration';
import { fixtureSeasonId } from '../support/event-edition';
import { expectDefined } from '../support/expect-defined';

/** One league of the route table's world and the ids its routes name. */
export interface RouteTableLeague {
  league: { id: string; leagueCode: string };
  commissioner: TestUserResult;
  member: TestUserResult;
  /** Every id a route can name, by the name the route gives it, the roster contest's for a contest's. */
  ids: Readonly<Record<RouteTableId, string>>;
  /** The league's contest of each format (`contestFormatOf`). */
  contests: Readonly<Record<ContestFormat, FixtureContest>>;
}

/** The league's ids for a route on `path`: its contest's, by the route's format. */
export function idsForPath(league: RouteTableLeague, path: string): Record<RouteTableId, string> {
  return { ...league.ids, ...league.contests[contestFormatOf(path)] };
}

/**
 * The ids a route names that belong to one league: swapping one for league B's must be refused.
 * The keys are the path parameter names; body and query names map onto them in `ID_ALIASES`.
 */
export const LEAGUE_SCOPED_IDS = ['id', 'contestId', 'entryId', 'squadId', 'cupId', 'uid', 'userId', 'invitationId', 'ownerInvitationId', 'code'] as const;
export type LeagueScopedId = typeof LEAGUE_SCOPED_IDS[number];

/**
 * Ids a route names that are not a league's (a sport event, its field, a Season slot, a template):
 * each league's own is used, so a call differs from its league-A twin only in the league-scoped id
 * swapped. `contestSeasonSlotId` is a contest's, so it follows the contest's league.
 */
export const NEUTRAL_IDS = ['sportEventId', 'sportEventParticipantId', 'contestSeasonSlotId', 'seasonSlotId', 'templateId', 'sportEventRoundMatchId'] as const;
export type NeutralId = typeof NEUTRAL_IDS[number];

export type RouteTableId = LeagueScopedId | NeutralId;

/**
 * The contest a route's path is for: a game-picks route a pick'em contest's, a squares route a
 * squares contest's, any other the roster contest's. A route given a contest of another format
 * refuses it for that (409 CONTEST_FORMAT_MISMATCH) before it reads the entry, so the entry's
 * scope is checked on a contest of the route's own format.
 */
export type ContestFormat = 'roster' | 'gamePicks' | 'squares';

export function contestFormatOf(path: string): ContestFormat {
  if (path.includes('/game-picks')) return 'gamePicks';
  if (path.includes('/squares')) return 'squares';
  return 'roster';
}

/** One contest of a league and the ids a route names inside it. */
export interface FixtureContest {
  contestId: string;
  entryId: string;
  contestSeasonSlotId: string;
  sportEventId: string;
  /** A team in its game, for a game-picks contest. */
  sportEventParticipantId?: string;
}

/**
 * Two routes call a team co-owner invitation `invitationId` too; under `/owner-invitations/` it
 * is that one (`idNameOf`).
 */
export function idNameOf(path: string, name: string): string {
  return name === 'invitationId' && path.includes('/owner-invitations/') ? 'ownerInvitationId' : name;
}

/** Body and query field names that name one of the ids above under another name. */
export const ID_ALIASES: Readonly<Record<string, RouteTableId>> = {
  leagueId: 'id',
  contestEntryId: 'entryId',
  sportEventIds: 'sportEventId',
};

export interface RouteTableWorld {
  a: RouteTableLeague;
  b: RouteTableLeague;
  rootAdmin: TestUserResult;
}

/** What the fixture reads from a create route's answer: the invitation it made, when it made one. */
interface CreatedInvitation { invitation?: { id?: unknown; inviteCode?: unknown } }

async function inject(method: 'POST' | 'GET', url: string, caller: TestUserResult, payload?: unknown) {
  const response = await getApp().inject({
    method,
    url,
    headers: payload === undefined ? withoutJsonBodyHeaders(caller.headers) : caller.headers,
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  if (response.statusCode >= 300) throw new Error(`fixture: ${method} ${url} answered ${String(response.statusCode)} ${response.body}`);
  return response.json<CreatedInvitation>();
}

/** An OPEN pick'em or squares contest on an upcoming NFL week of one game, with the team's draft entry. */
async function seedGameContest(leagueId: string, squad: { id: string; name: string }, contestType: typeof ContestType.PICK_EM | typeof ContestType.SQUARES, name: string): Promise<FixtureContest & { sportEventRoundMatchId: string; sportEventParticipantId: string }> {
  const prisma = getPrisma();
  const { event, games: [game] } = await seedFootballWeek({ games: 1, startDate: new Date(Date.now() + 30 * DAY), status: SportEventStatus.SCHEDULED });
  const match = expectDefined(game);
  const contest = await prisma.contest.create({
    data: {
      leagueId,
      ...(await contestOnEvents(prisma, [event.id])),
      ...(contestType === ContestType.SQUARES ? { squaresGame: await squaresGameCreate(prisma, match.id) } : {}),
      name,
      status: ContestStatus.OPEN,
      contestType,
    },
    select: { id: true, seasonSlots: { select: { id: true } } },
  });
  const templateId = await contestTemplateId(prisma, contest.id);
  await prisma.contestConfiguration.create({
    data: {
      contestId: contest.id,
      templateId,
      scoringConfigurationId: await templateScoringConfigurationId(prisma, templateId),
      rulesConfigurationId: await newRulesConfigurationId(prisma, contestType === ContestType.SQUARES
        ? { contestType, maxSquaresPerEntry: 10 }
        : { contestType, mode: PickEmMode.STRAIGHT_UP }),
    },
  });
  const entry = await prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: await entrySlotsCreate(prisma, contest.id) },
  });
  return { contestId: contest.id, entryId: entry.id, contestSeasonSlotId: expectDefined(contest.seasonSlots[0]).id, sportEventId: event.id, sportEventRoundMatchId: match.id, sportEventParticipantId: expectDefined(match.sides[0]?.sportEventParticipantId ?? undefined) };
}

/** A field of the `invitation` a create route answers with. */
function invitationField(response: CreatedInvitation, field: 'id' | 'inviteCode'): string {
  const value = response.invitation?.[field];
  if (typeof value !== 'string') throw new Error(`fixture: no invitation.${field} in ${JSON.stringify(response)}`);
  return value;
}

/** One league made through the API by its commissioner, with a member, a contest, an entry and the invitations its routes name. */
async function seedLeague(label: string): Promise<RouteTableLeague> {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const commissioner = await createTestUser({ displayName: `Route ${label} Commissioner ${suffix}` });
  const member = await createTestUser({ displayName: `Route ${label} Member ${suffix}` });
  const payload = buildCreateLeaguePayload(`Route table ${label} ${suffix}`);
  await inject('POST', '/api/v1/leagues', commissioner, payload);
  const league = await prisma.league.findUniqueOrThrow({ where: { leagueCode: payload.leagueCode }, select: { id: true, leagueCode: true } });
  const leagueId = league.id;

  await prisma.leagueMembership.create({ data: { leagueId, userId: member.user.id, role: 'MEMBER', status: 'ACTIVE' } });
  const squad = await prisma.squad.create({ data: { leagueId, createdBy: member.user.id, name: `Route ${label} Team ${suffix}` } });
  await prisma.squadMembership.create({ data: { squadId: squad.id, leagueId, userId: member.user.id } });

  // An OPEN tiered golf contest on an upcoming event of its own, with the member's team's draft entry.
  const { event, field } = await seedEventWithField(2, { startsInDays: 30 });
  await seedTiers(event.id, field, 2);
  const contest = await prisma.contest.create({
    data: {
      leagueId,
      ...(await contestOnEvents(prisma, [event.id])),
      name: `Route ${label} Contest ${suffix}`,
      status: ContestStatus.OPEN,
      contestType: ContestType.TIERED,
    },
    select: { id: true, sportLeagueSeasonId: true, seasonSlots: { select: { id: true, sportLeagueSeasonCompetitionSlotId: true } } },
  });
  const templateId = await contestTemplateId(prisma, contest.id);
  await prisma.contestConfiguration.create({
    data: {
      contestId: contest.id,
      templateId,
      scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }),
    },
  });
  const entry = await prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: await entrySlotsCreate(prisma, contest.id) },
  });
  const contestSlot = expectDefined(contest.seasonSlots[0]);

  const pickEm = await seedGameContest(leagueId, squad, ContestType.PICK_EM, `Route ${label} Pick'em ${suffix}`);
  const squares = await seedGameContest(leagueId, squad, ContestType.SQUARES, `Route ${label} Squares ${suffix}`);

  const sportLeagueId = event.sportLeagueId;
  const cup = await prisma.cup.create({
    data: { leagueId, sportLeagueId, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeagueId, event.startDate.getUTCFullYear()), cupDefinitionId: await ensureSeasonCupDefinition(sportLeagueId, prisma) },
  });

  // The invitations its routes name, made as the commissioner and the team's owner make them.
  await inject('POST', `/api/v1/leagues/${leagueId}/invitations`, commissioner, { emails: [`route-${label.toLowerCase()}-${suffix}@integration.test`] });
  const invitation = await prisma.leagueInvitation.findFirstOrThrow({ where: { leagueId, email: { not: null } }, select: { id: true } });
  const link = await inject('POST', `/api/v1/leagues/${leagueId}/invite-link`, commissioner, {});
  const ownerInvitation = await inject('POST', `/api/v1/leagues/${leagueId}/squads/${squad.id}/owner-invitations`, member, { email: `route-owner-${label.toLowerCase()}-${suffix}@integration.test` });

  return {
    league,
    commissioner,
    member,
    ids: {
      id: leagueId,
      contestId: contest.id,
      entryId: entry.id,
      squadId: squad.id,
      cupId: cup.id,
      uid: member.user.id,
      userId: member.user.id,
      invitationId: invitation.id,
      ownerInvitationId: invitationField(ownerInvitation, 'id'),
      code: invitationField(link, 'inviteCode'),
      sportEventId: event.id,
      sportEventParticipantId: expectDefined(field[0]).id,
      contestSeasonSlotId: contestSlot.id,
      seasonSlotId: contestSlot.sportLeagueSeasonCompetitionSlotId,
      templateId,
      sportEventRoundMatchId: pickEm.sportEventRoundMatchId,
    },
    contests: {
      roster: { contestId: contest.id, entryId: entry.id, contestSeasonSlotId: contestSlot.id, sportEventId: event.id },
      gamePicks: pickEm,
      squares,
    },
  };
}

/** League A active, league B inactivated by its commissioner, and a root admin. */
export async function seedRouteTableWorld(): Promise<RouteTableWorld> {
  const a = await seedLeague('A');
  const b = await seedLeague('B');
  await inject('POST', `/api/v1/leagues/${b.ids.id}/inactivate`, b.commissioner);
  const rootAdmin = await createTestUser({ displayName: 'Route Table Root Admin', isRootAdmin: true });
  return { a, b, rootAdmin };
}
