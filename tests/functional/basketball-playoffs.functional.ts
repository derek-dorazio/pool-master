import { entrySlotPath } from '../support/entry-slots';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  acceptInvitation,
  createContest,
  enterContest,
  generateInviteLink,
  getContest,
  getContestLeaderboard,
  getEvent,
  getEventBracket,
  getSeasonSlotBracketSeats,
  listContestConfigTemplates,
  listEventParticipants,
  listEventRounds,
  listEvents,
  listSportLeagues,
  openContest,
  submitContestEntry,
  selectContestPick,
} from '@poolmaster/shared/generated/hey-api';
import { ContestFormat, ContestStatus, ContestType, Sport } from '@poolmaster/shared/domain';
import { LoadAction, LoadMode } from '../../packages/core-api/scripts/seed-golf/load-report';
import { loadSportData } from '../../packages/core-api/scripts/seed-golf/seed-golf';
import { parseSportDataFile, type SportDataFile } from '../../packages/core-api/scripts/seed-golf/sport-data-file';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, type RegisteredUserContext, setEventSlotsStatus } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { EVERY_GAME_PLAYED, tagBoxScores } from '../support/sport-test-seed';
import { sportRowKeys } from '../support/sport-rows';
import { withHomeAwayRead } from '../support/match-requests';
import { deleteRunParticipants } from './season-seats';

// The NBA and WNBA playoffs end to end over HTTP (#706): each test seed loads into its seeded sport
// league, played out series by series, the play-in tournament's winners seeded 7 and 8. A
// commissioner runs a contest from the NBA's default template (one team from each of four tiers,
// round values doubling 1, 2, 4, 8), a member picks a lineup that includes a play-in winner, and
// the settled contest scores each team for the series it won.

const RUN = `nba-${Date.now()}`;
const SEED_DIR = join(__dirname, '../../packages/core-api/scripts/seed-golf');

const created = { sportEventIds: new Set<string>() };

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  // The run's players, read before its fields go (the loader finds a player by name, #2040).
  const runParticipantIds = (await db.sportEventParticipant.findMany({ where: { sportEventId: { in: eventIds } }, select: { participantId: true } }))
    .map((row) => row.participantId);
  if (eventIds.length) {
    await db.contestEntryPick.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventParticipantStanding.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  // Only those no other event's field still holds.
  await deleteRunParticipants(db, runParticipantIds, { unfieldedOnly: true });
}

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
  await disconnectFunctionalPrisma();
});

/** The test seed, its teams and events tagged with this run so they never meet another suite's. */
function taggedSeed(fileName: string, eventName: (leagueName: string) => string): SportDataFile {
  const file = parseSportDataFile(JSON.parse(readFileSync(join(SEED_DIR, fileName), 'utf8')) as unknown);
  const tagged = (key: string | null) => (key === null ? null : `${RUN}-${key}`);
  for (const league of file.sportLeagues) {
    const [playoffs] = league.events;
    playoffs.name = eventName(league.name);
    for (const player of league.players) player.key = expectDefined(tagged(player.key));
    for (const entry of playoffs.field) entry.player = expectDefined(tagged(entry.player));
    for (const match of playoffs.matches ?? []) match.sides = match.sides.map((side) => ({ ...side, player: tagged(side.player) }));
    tagBoxScores(league, (key) => expectDefined(tagged(key)));
  }
  return file;
}

/** Loads a seed dated from today (release refuses an event that has started). */
async function loadSeed(admin: RegisteredUserContext, file: SportDataFile): Promise<void> {
  await loadSportData(file, { getClient: () => Promise.resolve(admin.client), now: new Date(), mode: LoadMode.APPLY, resultsThrough: EVERY_GAME_PLAYED });
}

/** One of a loaded seed's sport leagues and its event. */
async function findPlayoffs(admin: RegisteredUserContext, file: SportDataFile, leagueIndex = 0) {
  const leagueName = file.sportLeagues[leagueIndex].name;
  const sportLeague = expectDefined(expectDefined((await listSportLeagues({ client: admin.client, query: { sport: Sport.BASKETBALL } })).data).sportLeagues
    .find((league) => league.name === leagueName), leagueName);
  const eventName = file.sportLeagues[leagueIndex].events[0].name;
  const event = expectDefined(expectDefined((await listEvents({ client: admin.client, query: { sportLeagueId: sportLeague.id } })).data).events
    .find((row) => row.name === eventName), eventName);
  created.sportEventIds.add(event.id);
  return { sportLeague, event };
}

async function loadPlayoffs(admin: RegisteredUserContext, file: SportDataFile) {
  await loadSeed(admin, file);
  return findPlayoffs(admin, file);
}

describe('SDK Functional: NBA and WNBA playoffs', () => {
  beforeAll(async () => {
    // The migration's reference row, restored in case an earlier suite cleared the sports table.
    await getFunctionalPrisma().sport.upsert({
      where: { sport: Sport.BASKETBALL },
      create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) },
      update: {},
    });
  });

  it('loads the played NBA playoffs with the play-in winners seeded 7 and 8, then scores and settles an entry from the NBA\'s default tiered template by series won', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Playoff Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    const file = taggedSeed('basketball-2026-nba-playoffs-test.json', () => `NBA Playoffs ${RUN}`);
    const { sportLeague: nba, event } = await loadPlayoffs(admin, file);
    expect(expectDefined((await listEventRounds({ client: a, path: { eventId: event.id } })).data).rounds.map((round) => round.slot.slotKind)).toEqual(['ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL']);
    expect([event.status, event.roundCount]).toEqual(['SCHEDULED', 4]);

    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId: event.id } })).data).participants;
    expect(field.filter((row) => (row.seedNumber ?? 0) >= 7).map((row) => [row.participant.name, row.seedNumber]).sort((left, right) => String(left[0]).localeCompare(String(right[0])))).toEqual([
      ['Orlando Magic', 8], ['Philadelphia 76ers', 7], ['Phoenix Suns', 8], ['Portland Trail Blazers', 7],
    ]);
    const rowOf = (team: string) => expectDefined(field.find((row) => row.participant.name === team), team).id;
    const bracket = expectDefined((await getEventBracket({ client: a, path: { eventId: event.id } })).data).matches;
    const final = withHomeAwayRead(expectDefined(bracket.find((match) => match.roundNumber === 4)));
    // The file gives each Game of the series, so the Finals score is the Games won: the Knicks win
    // four of five, three of them in San Antonio.
    expect([final.homeSportEventParticipantId, final.winnerSide, final.homeScore, final.awayScore]).toEqual([rowOf('San Antonio Spurs'), 'AWAY', 1, 4]);

    // Loading the same file again changes nothing.
    const again = await loadSportData(file, { getClient: () => Promise.resolve(a), now: new Date(), mode: LoadMode.DRY_RUN });
    expect(again.filter((row) => row.action !== LoadAction.SKIP)).toEqual([]);

    // --- A contest from the NBA's default template ----------------------------------------------
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Playoff Commissioner', leagueName: `Hardwood ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Playoff Member' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });

    const templates = expectDefined((await listContestConfigTemplates({
      client: commissioner.client,
      query: { sportLeagueId: nba.id },
    })).data).templates
      .filter((template) => template.contestFormat === ContestFormat.ROSTER);
    const tiered = expectDefined(templates.find((template) => template.isDefault && template.contestType === ContestType.TIERED), 'the NBA tiered default');
    expect(tiered.templateKey).toBe('nba-tiered-pick-3');

    const contest = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { name: `Playoff Pool ${RUN}`, sportEventIds: [event.id], contestType: ContestType.TIERED, templateId: tiered.id },
    });
    expect(contest.response?.status).toBe(201);
    const contestId = expectDefined(contest.data).contest.id;
    expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data?.contest.status).toBe(ContestStatus.OPEN);

    // One team from each tier by seed (#2164): the 1 and 2 seeds, the 3 to 5 seeds, and the rest.
    const lineup = ['San Antonio Spurs', 'New York Knicks', 'Minnesota Timberwolves'];
    const entryId = expectDefined((await enterContest({ client: member.client, path: { contestId } })).data).entry.id;
    for (const team of lineup) {
      expect((await selectContestPick({ throwOnError: false, client: member.client, path: { contestId, entryId, sportEventParticipantId: rowOf(team) } })).response?.status).toBe(200);
    }
    expect((await submitContestEntry({ throwOnError: false, client: member.client, path: await entrySlotPath(member.client, contestId, entryId, event.id) })).response?.status).toBe(200);

    // --- Tip-off, then settled ----------------------------------------------------------------------
    expect((await setEventSlotsStatus(a, event.id, 'IN_PROGRESS')).data?.event.status).toBe('IN_PROGRESS');
    const board = expectDefined((await getContestLeaderboard({ client: member.client, path: { contestId } })).data);
    const points = Object.fromEntries(board.entries.flatMap((entry) => entry.picks)
      .map((pick) => [expectDefined(field.find((row) => row.id === pick.sportEventParticipantId)).participant.name, pick.knockout?.points]));
    // The Knicks win every series, 1 + 2 + 4 + 8; the Spurs lose the Finals, 1 + 2 + 4; the
    // Timberwolves lose the conference semifinals, 1.
    expect(points).toEqual({
      'San Antonio Spurs': 7,
      'New York Knicks': 15,
      'Minnesota Timberwolves': 1,
    });

    expect((await setEventSlotsStatus(a, event.id, 'COMPLETED')).data?.event.status).toBe('COMPLETED');
    expect(expectDefined((await getContest({ client: member.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    const settled = await getFunctionalPrisma().contestEntryStanding.findUniqueOrThrow({ where: { contestEntryId: entryId } });
    expect([settled.totalScore, settled.displayPosition]).toEqual([23, '1']);
  });

  it('loads the played WNBA playoffs as three rounds named by the WNBA, Golden State beating Atlanta four Games to three in the Finals', async () => {
    const admin = await buildRegisteredUser({ displayName: 'WNBA Director' });
    await promoteToRootAdmin(admin);

    const { event } = await loadPlayoffs(admin, taggedSeed('basketball-2026-wnba-playoffs-test.json', () => `WNBA Playoffs ${RUN}`));

    expect(expectDefined((await listEventRounds({ client: admin.client, path: { eventId: event.id } })).data).rounds.map((round) => round.slot.slotKind)).toEqual(['QUARTERFINAL', 'SEMIFINAL', 'FINAL']);
    expect([event.status, event.roundCount]).toEqual(['SCHEDULED', 3]);
    const field = expectDefined((await listEventParticipants({ client: admin.client, path: { eventId: event.id } })).data).participants;
    const bracket = expectDefined((await getEventBracket({ client: admin.client, path: { eventId: event.id } })).data).matches;
    const final = withHomeAwayRead(expectDefined(bracket.find((match) => match.roundNumber === 3)));
    const winnerRowId = final.winnerSide === 'HOME' ? final.homeSportEventParticipantId : final.awaySportEventParticipantId;
    const winner = expectDefined(field.find((row) => row.id === winnerRowId));
    // The file gives each Game, so the Finals score is the Games won; Golden State hosted Game 1.
    expect([winner.participant.name, final.winnerSide, final.homeScore, final.awayScore]).toEqual(['Golden State Valkyries', 'HOME', 4, 3]);
    expect(bracket.every((match) => match.status === 'COMPLETED')).toBe(true);
  });

  // Loads two whole 68-team tournaments, First Four included, over HTTP: over half the 30 s default under load.
  it('loads the played 2026 men\'s and women\'s March Madness with its First Four: each game\'s teams on its play-in seats, its winner linked into an empty round-of-64 seat and carried there, Michigan and UCLA the champions', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Tournament Director' });
    await promoteToRootAdmin(admin);
    const file = taggedSeed('basketball-2026-ncaa-tournaments-test.json', (leagueName) => `${leagueName} Tournament ${RUN}`);
    await loadSeed(admin, file);

    for (const [leagueIndex, champion, runnerUp, firstFourWinners] of [
      [0, 'Michigan Wolverines', 'UConn Huskies', ['Howard Bison', 'Texas Longhorns', 'Prairie View A&M Panthers', 'Miami (OH) RedHawks']],
      [1, 'UCLA Bruins', 'South Carolina Gamecocks', ['Nebraska Cornhuskers', 'Missouri State Lady Bears', 'Southern Jaguars', 'Virginia Cavaliers']],
    ] as const) {
      const { event } = await findPlayoffs(admin, file, leagueIndex);
      expect([event.status, event.roundCount]).toEqual(['SCHEDULED', 7]);
      const field = expectDefined((await listEventParticipants({ client: admin.client, path: { eventId: event.id } })).data).participants;
      expect(field).toHaveLength(68);
      const nameOf = (rowId: string | null) => expectDefined(field.find((row) => row.id === rowId)).participant.name;

      // The First Four's eight teams hold its play-in seats; each game's winner goes to a round-of-64 seat that holds no team.
      const [playInSlot, roundOf64Slot] = expectDefined((await getEvent({ client: admin.client, path: { eventId: event.id } })).data).event.slots;
      const playIn = expectDefined((await getSeasonSlotBracketSeats({ client: admin.client, path: { seasonSlotId: playInSlot.id } })).data).slot;
      const roundOf64 = expectDefined((await getSeasonSlotBracketSeats({ client: admin.client, path: { seasonSlotId: roundOf64Slot.id } })).data).slot;
      expect(playIn.seats.every((seat) => seat.seed === null && seat.participantId !== null)).toBe(true);
      expect(playIn.seats).toHaveLength(8);
      expect(playIn.playInLinks.map((link) => [link.matchNumber, link.outcome])).toEqual([[1, 'WINNER'], [2, 'WINNER'], [3, 'WINNER'], [4, 'WINNER']]);
      const fedSeats = playIn.playInLinks.map((link) => expectDefined(roundOf64.seats.find((seat) => seat.id === link.toSeatId)));
      expect(fedSeats.map((seat) => seat.participantId)).toEqual([null, null, null, null]);

      const bracket = expectDefined((await getEventBracket({ client: admin.client, path: { eventId: event.id } })).data).matches;
      expect(bracket).toHaveLength(67);
      expect(bracket.every((match) => match.status === 'COMPLETED')).toBe(true);
      // Each First Four game's winner is carried onto the round-of-64 side it advances to.
      const carried = bracket.filter((match) => match.roundNumber === 1).map((match) => {
        const to = expectDefined(match.advancesTo);
        const next = expectDefined(bracket.find((each) => each.id === to.matchId));
        return nameOf(expectDefined(next.sides.find((side) => side.sideNumber === to.sideNumber)).sportEventParticipantId);
      });
      expect(carried).toEqual(firstFourWinners);

      const final = withHomeAwayRead(expectDefined(bracket.find((match) => match.roundNumber === 7)));
      const [winnerRow, loserRow] = final.winnerSide === 'HOME'
        ? [final.homeSportEventParticipantId, final.awaySportEventParticipantId]
        : [final.awaySportEventParticipantId, final.homeSportEventParticipantId];
      expect([nameOf(winnerRow), nameOf(loserRow)]).toEqual([champion, runnerUp]);
    }

    const again = await loadSportData(file, { getClient: () => Promise.resolve(admin.client), now: new Date(), mode: LoadMode.DRY_RUN });
    expect(again.filter((row) => row.action !== LoadAction.SKIP)).toEqual([]);
  }, 60_000);
});
