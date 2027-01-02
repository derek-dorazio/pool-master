import { entrySlotPath } from '../support/entry-slots';
import { randomUUID } from 'node:crypto';
import {  getEvent, acceptInvitation, createContest, enterContest, generateInviteLink, getChampionship, getCupProjection, getCupSquadPoints, getHistorySummary, getSquadAllTimeHistory, getSquadLatestContests, getSquadYearHistory, listChampionshipProfiles, listSquadCountedContests, listSquadEnteredContests, listYearContests, listCups, listEventParticipants, listPerpetualTrophies, listRecords, openContest, selectContestPick, setSportLeagueSeasonScheduleState, submitContestEntry, updateLeagueChampionshipSettings, type Client , getChampionshipCalendar } from '@poolmaster/contract/sdk';
import { ContestResultCount, CupContestCount, SummaryTile, CupStatus, CupTrophy, RecordType, ContestType, SeasonSlotStatus, Sport, TrophyKind } from '@poolmaster/shared/domain';
import {
  ChampionshipProfilesResponseSchema,
  ChampionshipResponseSchema,
  ContestResultListResponseSchema,
  SquadLatestContestsResponseSchema,
  CupListResponseSchema,
  CupProjectionResponseSchema,
  CupSquadPointsResponseSchema,
  HistorySummaryResponseSchema,
  LeagueResponseSchema,
  PerpetualTrophyListResponseSchema,
  RecordListResponseSchema,
  SquadAllTimeHistoryResponseSchema,
  SquadYearHistoryResponseSchema,
} from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, copyOfSeededTemplate, promoteToRootAdmin, rootAdminUserId, inCurrentSeason, setEventSlotsStatus } from './builders';
import { releaseRace } from './loaded-race';
import { raceSeason, type TestRaceSeason } from '../support/test-data-races';
import { deleteTestDataLeagues, testDataLeague } from '../support/test-data-league';
import { seasonCupDefinition } from '../support/season-cup-definition';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma, runYearEnd } from './setup';
import { awaitSentMailMatching } from './mail';
import { expectDefined } from '../support/expect-defined';
import { ALL_CONTESTS_PROFILE, CUP_CONTESTS_PROFILE, FIELD_BEATEN_PROFILE, STANDARD_PROFILE, TOP_TEN_PROFILE } from '../support/points-profiles';
import { setSlotStatusByHand } from '../support/slot-status-by-hand';
import { refreshSeasonCompetitionAndPhase } from '../support/season-competition-statuses';

// A league's 2099 marathon majors (men) Cup end to end (#841): the cup is made with the
// league's first contest of the season, and two races settled through the real routes rank the
// two squads on STANDARD points from their entries' frozen places. The member wins the first race
// and the commissioner the second, so they finish level on points, wins and podiums and share 1st.
// The same settlements write the league championship (#863): its year shares 1st the same way,
// and its drill-through (#837) lists both contests, a squad's, and one cell of its matrix row.
// Then the commissioner's settings (#841 slice 3): a contest has no cup weight to set (#2023), and
// a custom points table rescores the cup at once while the championship keeps the points its
// contests earned when they settled. Then the third race goes live and the cup's projection
// (#841 slice 5) counts it as if it ended now. Last, crowning (#841 slice 4): refused while a
// contest is live; once the third race is final the cup is crowned with the member champion, has
// no projection, and keeps its points when the table changes again. All years (#837) then lists
// the 2099 championship year, over, beside the cup and its champion, and the record book counts
// all three races. Last, the member's squad page (#872) reads its own championship row and its
// crowned cup row, and its history shelves the championship and the crowned cup.

const RUN = `cups-${Date.now()}`;
const SEASON = 2099;
/** The majors' league, of this run's own. */
const MAJORS = `Majors (men) ${RUN}`;

/** One of the league's cups as its season's Cups page reads it: the season list, found by id. */
async function seasonCup(client: Client, leagueId: string, cupId: string) {
  const season = CupListResponseSchema.parse(expectDefined((await listCups({ client, path: { id: leagueId }, query: { championshipYear: SEASON } })).data));
  return expectDefined(season.cups.find((cup) => cup.id === cupId));
}
const RUNNERS = ['Kiplimo', 'Lemma', 'Kipruto', 'Tola', 'Abdi'];
const COMMISSIONER_LINEUP = ['Kiplimo', 'Lemma', 'Kipruto', 'Tola'];
const MEMBER_LINEUP = ['Kiplimo', 'Lemma', 'Kipruto', 'Abdi'];

/** The sport leagues this run added, whose fields its entries' picks name. */
const sportLeagueIds: string[] = [];

afterAll(async () => {
  await cleanupFunctionalData();
  const db = getFunctionalPrisma();
  await db.contestEntryPick.deleteMany({ where: { sportEventParticipant: { sportEvent: { sportLeagueId: { in: sportLeagueIds } } } } });
  await deleteTestDataLeagues(db);
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: sports league cups and the league championship (#841, #863)', () => {
  // Runs a whole season of races, settles, rescores and a year end: about 30 s alone, so it gets its own budget.
  it('makes the season\'s cup with its first contest, lists it by championship year (refusing the old seasonYear parameter with 400), then ranks squads on STANDARD points from settled races, sharing 1st on a tie and moving the climber, and writes the league championship year alike; a new points profile rescores the open cup and year, and a closed year and crowned cup keep theirs', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Cup Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const db = getFunctionalPrisma();
    // The majors are a league of the test's own, whose races load as test data documents (#3290):
    // each race in a slot definition of its own, which a perpetual trophy is kept by (#2010), the
    // five runners on its field ranked in order, and each finish as its result document states it.
    const majors = await testDataLeague(db, { sport: Sport.RUNNING, name: MAJORS, championshipYear: SEASON });
    sportLeagueIds.push(majors.sportLeagueId);
    // Its one cup is its Season Cup, as a migration gives the majors theirs.
    await seasonCupDefinition(db, majors.sportLeagueId);
    const runners = RUNNERS.map((runner) => ({ externalId: runner, name: `${runner} ${RUN}` }));
    const races = await raceSeason(db, majors, [
      { externalId: 'harbour', name: `Harbour Marathon ${RUN}`, day: 0, field: runners, finish: ['Kiplimo', 'Kipruto', 'Abdi', 'Tola', 'Lemma'] },
      { externalId: 'valley', name: `Valley Marathon ${RUN}`, day: 2, field: runners, finish: ['Kiplimo', 'Kipruto', 'Tola', 'Abdi', 'Lemma'] },
      { externalId: 'coast', name: `Coast Marathon ${RUN}`, day: 4, field: runners, finish: ['Abdi', 'Kiplimo', 'Kipruto', 'Lemma', 'Tola'] },
    ]);
    await races.load(a);
    const harbour = await races.eventIdOf(a, 'harbour');
    const valley = await races.eventIdOf(a, 'valley');
    const coast = await races.eventIdOf(a, 'coast');

    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Pacer', leagueName: `Cup Harriers ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Split Timer' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
    // The contests are made from the majors' tiered setup, which lists each race's own definition
    // as a migration's template lists the league's (#2014).
    const tieredTemplate = await db.contestConfigTemplate.findUniqueOrThrow({ where: { id: await copyOfSeededTemplate([harbour], 'wmm-men-tiered-top-10') }, select: { id: true, name: true } });
    const listRace = async (slotKey: string) => {
      const { id } = await db.sportLeagueCompetitionSlot.findUniqueOrThrow({ where: { sportLeagueId_key: { sportLeagueId: majors.sportLeagueId, key: slotKey } }, select: { id: true } });
      await db.contestConfigTemplateSlot.createMany({ data: [{ sportLeagueId: majors.sportLeagueId, templateId: tieredTemplate.id, sportLeagueCompetitionSlotId: id }], skipDuplicates: true });
    };
    await listRace(races.slotKeyOf('valley'));
    await listRace(races.slotKeyOf('coast'));

    /** Both squads' entries in an open contest on the race, submitted. */
    const enterSquads = async (eventId: string, contestId: string) => {
      const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
      const fieldRowOf = (runner: string) => expectDefined(field.find((row) => row.participant.name === `${runner} ${RUN}`)).id;
      for (const [client, lineup] of [[commissioner.client, COMMISSIONER_LINEUP], [member.client, MEMBER_LINEUP]] as const) {
        const entryId = expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
        for (const runner of lineup) {
          await selectContestPick({ client, path: { contestId, entryId, sportEventParticipantId: fieldRowOf(runner) } });
        }
        expect((await submitContestEntry({ body: {}, throwOnError: false, client, path: await entrySlotPath(client, contestId, entryId, eventId) })).response?.status).toBe(200);
      }
    };

    /** A contest on the race, opened. */
    const openRaceContest = async (eventId: string, name: string) => {
      const contestId = expectDefined((await createContest({
        client: commissioner.client,
        path: { id: league.id },
        body: { name, sportEventIds: [eventId], contestType: ContestType.TIERED, templateId: tieredTemplate.id },
      })).data).contest.id;
      await openContest({ client: commissioner.client, path: { id: league.id, contestId } });
      return contestId;
    };
    /** A contest on the race, both squads entered, settled on the race's result as its documents state it. */
    const runContest = async (season: TestRaceSeason, externalId: string, eventId: string, name: string) => {
      const contestId = await openRaceContest(eventId, name);
      await enterSquads(eventId, contestId);
      await setEventSlotsStatus(a, eventId, 'IN_PROGRESS');
      await season.playThrough(a, externalId);
      expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
      return contestId;
    };

    // --- The first race: the member's Abdi 3rd beats the commissioner's Tola 4th ---------------
    await releaseRace(a, harbour);
    await releaseRace(a, valley);
    // The Coast picks open before the first race settles: a year whose contests are all final
    // closes (test slots with no contest on them hold nothing), and a closed year takes no contest.
    await releaseRace(a, coast);
    const coastContest = await openRaceContest(coast, `Coast Picks ${RUN}`);
    // The races above are test slots, which a cup never covers: it covers the Season's synced
    // slots, and one with none made is never over (#2622). The Season's synced slots, one for each
    // race's definition, were run, their slots, competition and phase finished as the sync and the
    // status service leave them.
    const synced = await db.sportLeagueSeasonCompetitionSlot.findMany({ where: { sportLeagueSeasonId: majors.seasonId, isTestData: false }, select: { id: true, sportLeagueSeasonCompetitionId: true } });
    expect(synced).toHaveLength(3);
    await setSlotStatusByHand(db, synced.map((slot) => slot.id), SeasonSlotStatus.COMPLETED, await rootAdminUserId());
    for (const competitionId of new Set(synced.map((slot) => slot.sportLeagueSeasonCompetitionId))) await refreshSeasonCompetitionAndPhase(db, competitionId);
    const harbourContest = await runContest(races, 'harbour', harbour, `Harbour Picks ${RUN}`);

    const afterOne = CupListResponseSchema.parse(expectDefined((await listCups({
      client: member.client,
      path: { id: league.id },
      query: { championshipYear: SEASON },
    })).data));
    expect(afterOne.cups).toHaveLength(1);
    const cupId = expectDefined(afterOne.cups[0]).id;
    expect(afterOne.cups[0]?.name).toBe(`${SEASON} ${MAJORS} Season Cup`);
    expect(afterOne.cups[0]?.standings.map((row) => [row.displayPosition, row.points, row.wins, row.movement])).toEqual([
      ['1', 1000, 1, null],
      ['2', 800, 0, null],
    ]);
    expect(afterOne.cups[0]?.standings.map((row) => [row.podiumPlace, row.leadMargin])).toEqual([['FIRST', 200], ['SECOND', null]]);
    const memberSquadId = expectDefined(afterOne.cups[0]?.standings[0]).squadId;
    // The year is the championship year by name: the old seasonYear parameter is refused.
    // The SDK's types no longer have the old name, so the request goes through the client it wraps.
    const byOldName = await member.client.get({
      throwOnError: false,
      security: [{ scheme: 'bearer', type: 'http' }],
      url: '/api/v1/leagues/{id}/cups/',
      path: { id: league.id },
      query: { seasonYear: SEASON },
    });
    expect(byOldName.response?.status).toBe(400);
    // The calendar the year picker lists has the season.
    expect(expectDefined((await getChampionshipCalendar({ client: member.client, path: { id: league.id } })).data).years.map((row) => row.championshipYear)).toEqual([SEASON]);

    // --- The second race goes the other way: level on everything, so they share 1st -----------
    const valleyContest = await runContest(races, 'valley', valley, `Valley Picks ${RUN}`);

    const cup = await seasonCup(member.client, league.id, cupId);
    expect(cup.standings.map((row) => [row.displayPosition, row.tied, row.points, row.wins, row.podiums, row.contestsCounted])).toEqual([
      ['T1', true, 1800, 1, 2, 2],
      ['T1', true, 1800, 1, 2, 2],
    ]);
    // The commissioner's squad climbed from 2nd to T1; the member's held 1st.
    expect(Object.fromEntries(cup.standings.map((row) => [row.squadId === memberSquadId ? 'member' : 'commissioner', row.movement])))
      .toEqual({ member: 0, commissioner: 1 });
    // The race chart's lines: each squad's running total after each counted contest.
    expect(Object.fromEntries(cup.standings.map((row) => [row.squadId === memberSquadId ? 'member' : 'commissioner', row.pointsAfter])))
      .toEqual({ member: [1000, 1800], commissioner: [800, 1800] });
    expect(cup.contests.map((row) => [row.contestId, row.count, row.winners.length])).toEqual([
      [harbourContest, CupContestCount.COUNTED, 1],
      [valleyContest, CupContestCount.COUNTED, 1],
      [coastContest, CupContestCount.OPEN, 0],
    ]);
    expect(cup).toMatchObject({ nextContestToCount: { id: coastContest, count: CupContestCount.OPEN }, isSportLeagueDefault: true });

    const breakdown = CupSquadPointsResponseSchema.parse(expectDefined((await getCupSquadPoints({
      client: commissioner.client,
      path: { id: league.id, cupId, squadId: memberSquadId },
    })).data)).squadPoints;
    expect(breakdown.cupId).toBe(cupId);
    expect(breakdown.cupName).toBe(`${String(SEASON)} ${MAJORS} Season Cup`);
    expect(breakdown.points).toBe(1800);
    expect(breakdown.contests.map((row) => [row.contestId, row.displayPlace, row.points])).toEqual([
      [harbourContest, '1', 1000],
      [valleyContest, '2', 800],
    ]);
    // A cup the league does not have answers CUP_NOT_FOUND rather than an empty breakdown.
    const noCup = await getCupSquadPoints({
      throwOnError: false,
      client: member.client,
      path: { id: league.id, cupId: randomUUID(), squadId: memberSquadId },
    });
    expect(noCup.response?.status).toBe(404);
    expect(noCup.error?.error.code).toBe('CUP_NOT_FOUND');

    // --- The league championship: both races' contests count in their Season's championship year,
    // 2099, so the year is level the same way ---
    const year = SEASON;
    const championship = ChampionshipResponseSchema.parse(expectDefined((await getChampionship({
      client: member.client,
      path: { id: league.id, year },
    })).data)).championship;
    expect(championship).toMatchObject({ year, cupName: `Cup Harriers ${RUN} Cup`, name: `${year} Cup Harriers ${RUN} Cup`, isOver: false, contestsCounted: 2, contestsToGo: 1 });
    expect(championship.standings.map((row) => [row.displayPosition, row.tied, row.points, row.finishes.slice(0, 2), row.played])).toEqual([
      ['T1', true, 1800, [1, 1], 2],
      ['T1', true, 1800, [1, 1], 2],
    ]);
    // A shared 1st: both lead, and neither is ahead.
    expect(championship.standings.map((row) => [row.podiumPlace, row.leadMargin])).toEqual([['FIRST', null], ['FIRST', null]]);
    expect(expectDefined((await getChampionshipCalendar({ client: commissioner.client, path: { id: league.id } })).data).years.map((row) => row.championshipYear)).toEqual([year]);

    // --- Drill-through: the year's contests newest first, then the member's Played and its 1sts --
    const path = { id: league.id };
    const memberPath = { ...path, squadId: memberSquadId };
    const yearContests = ContestResultListResponseSchema.parse(expectDefined((await listYearContests({ client: member.client, path, query: { year } })).data)).contests;
    expect(yearContests.map((row) => [row.contestId, row.count, row.winners.length, row.rankedEntryCount, row.sportLeagueName])).toEqual([
      [valleyContest, ContestResultCount.COUNTED, 1, 2, MAJORS],
      [harbourContest, ContestResultCount.COUNTED, 1, 2, MAJORS],
    ]);
    const countedContests = async (place?: number) => ContestResultListResponseSchema.parse(expectDefined((await listSquadCountedContests({ client: member.client, path: memberPath, query: { year, place } })).data)).contests;
    expect((await countedContests()).map((row) => [row.contestId, row.squadFinish])).toEqual([
      [valleyContest, { place: 2, tied: false, displayPlace: '2', points: 800 }],
      [harbourContest, { place: 1, tied: false, displayPlace: '1', points: 1000 }],
    ]);
    expect((await countedContests(1)).map((row) => row.contestId)).toEqual([harbourContest]);
    const strangerSquad = await listSquadCountedContests({ throwOnError: false, client: member.client, path: { ...path, squadId: randomUUID() }, query: { year } });
    expect(strangerSquad.response?.status).toBe(404);
    expect(strangerSquad.error?.error.code).toBe('SQUAD_NOT_FOUND');
    // My team's Past contests (#3135): the latest few the team entered, newest first, and All a year
    // at a time of only the contests it entered.
    const latest = SquadLatestContestsResponseSchema.parse(expectDefined((await getSquadLatestContests({
      client: member.client,
      path: { id: league.id, squadId: memberSquadId },
    })).data));
    expect(latest).toMatchObject({ hasMore: false });
    expect(latest.contests.map((row) => [row.contestId, row.squadFinish?.place])).toEqual([
      [valleyContest, 2],
      [harbourContest, 1],
    ]);
    const enteredContests = ContestResultListResponseSchema.parse(expectDefined((await listSquadEnteredContests({ client: member.client, path: memberPath, query: { year } })).data)).contests;
    expect(enteredContests.map((row) => row.contestId)).toEqual([valleyContest, harbourContest]);

    // --- No cup weight (#2023): every contest counts x1, and the opt-out route is gone ---------
    const optOut = await commissioner.client.put({
      throwOnError: false,
      url: `/api/v1/leagues/${league.id}/contest-management/contests/${coastContest}/cup-weight`,
      body: {},
    });
    expect(optOut.response?.status).toBe(404);

    // --- Points profile: custom points, 10 for 1st, 5 for 2nd; each squad has one of each ------
    const custom = await updateLeagueChampionshipSettings({
      client: commissioner.client,
      path: { id: league.id },
      body: { championshipSwitch: 'ON', cupsSwitch: 'ON', cupName: '  Harriers Shield  ', pointsSource: 'CUSTOM', customPoints: [10, 5], platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id, hallOfLameVisible: true },
    });
    expect(LeagueResponseSchema.parse(expectDefined(custom.data)).league).toMatchObject({ cupName: 'Harriers Shield', platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id });
    const choices = ChampionshipProfilesResponseSchema.parse(expectDefined((await listChampionshipProfiles({ client: member.client, path: { id: league.id }, query: { year } })).data));
    expect(choices.pointsProfiles.map((profile) => [profile.code, profile.places.map((row) => row.points)])).toEqual([
      ['FIELD_BEATEN', []],
      ['STANDARD', STANDARD_PROFILE.places.map((row) => row.points)],
      ['TOP_TEN', TOP_TEN_PROFILE.places.map((row) => row.points)],
    ]);
    expect(choices.currentPoints).toEqual({ pointsSource: 'CUSTOM', customPoints: [10, 5] });
    expect(choices.pointsProfiles.find((profile) => profile.id === FIELD_BEATEN_PROFILE.id)?.preview.at(0)).toEqual({ place: 1, points: choices.previewEntryCount });
    expect(choices.championshipProfiles.map((profile) => [profile.id, profile.countedContestCount])).toEqual([
      [ALL_CONTESTS_PROFILE.id, choices.finalContestCount],
      [CUP_CONTESTS_PROFILE.id, choices.finalContestCount],
    ]);
    expect([choices.customPointsMaxPlaces, choices.customPointsMax]).toEqual([50, 1000]);
    // Profiles are never edited: no route changes one.
    expect((await commissioner.client.put({ throwOnError: false, url: `/api/v1/leagues/${league.id}/championship/profiles/${STANDARD_PROFILE.id}`, body: {} })).response?.status).toBe(404);
    const rescored = await seasonCup(member.client, league.id, cupId);
    expect(rescored.standings.map((row) => [row.displayPosition, row.points])).toEqual([['T1', 150], ['T1', 150]]);
    expect(rescored.contests.find((row) => row.contestId === coastContest)).toMatchObject({ count: CupContestCount.OPEN });
    // The open year rescores on the new profile at once, as the cup does.
    const rescoredChampionship = ChampionshipResponseSchema.parse(expectDefined((await getChampionship({
      client: member.client,
      path: { id: league.id, year },
    })).data)).championship;
    expect(rescoredChampionship.cupName).toBe('Harriers Shield');
    expect(rescoredChampionship.standings.map((row) => row.points)).toEqual([150, 150]);

    // --- Projected points: the Coast race's result is in with the member's Abdi in front, but
    // the race is still in progress, so its contest is live. The projection counts it as if it
    // ended now: 10 more for the member, 5 for the commissioner, who drops from T1 to 2nd ---
    expect(rescored.isProjectionOffered).toBe(false);
    await enterSquads(coast, coastContest);
    await setEventSlotsStatus(a, coast, 'IN_PROGRESS');
    await races.playThrough(a, 'coast');
    expect(await seasonCup(member.client, league.id, cupId)).toMatchObject({ isProjectionOffered: true, nextContestToCount: { id: coastContest, count: CupContestCount.LIVE } });
    const projection = CupProjectionResponseSchema.parse(expectDefined((await getCupProjection({
      client: member.client,
      path: { id: league.id, cupId },
    })).data)).projection;
    expect(projection.contests).toEqual([{ contestId: coastContest, name: `Coast Picks ${RUN}` }]);
    expect(projection.standings.map((row) => [row.squadId === memberSquadId ? 'member' : 'commissioner', row.displayPosition, row.points, row.movement])).toEqual([
      ['member', '1', 250, 0],
      ['commissioner', '2', 200, -1],
    ]);

    // --- Crowning (#2036): no one crowns a cup. It crowns on its own once every contest it counts
    // is final and its Season's slots are over: the live Coast contest holds it open ---
    expect((await seasonCup(member.client, league.id, cupId)).status).toBe(CupStatus.OPEN);
    expect((await commissioner.client.post({ throwOnError: false, url: `/api/v1/leagues/${league.id}/cups/${cupId}/crown` })).response?.status).toBe(404);
    // The cup covers every slot of its Season, so it crowns only once the Season's schedule is
    // stated complete (#2644): a root admin states it, as for a league whose feed never says so.
    const coastEvent = expectDefined((await getEvent({ client: a, path: { eventId: coast } })).data).event;
    await setSportLeagueSeasonScheduleState({ client: a, path: { sportLeagueId: coastEvent.sportLeagueId, sportLeagueSeasonId: coastEvent.sportLeagueSeasonId }, body: { scheduleState: 'COMPLETE', note: 'The majors published the whole season.' } });
    // The Coast race goes final, and every contest the cup counts is final: the crowning job runs.
    expect((await setEventSlotsStatus(a, coast, 'COMPLETED')).data.event.status).toBe('COMPLETED');

    const crowned = await seasonCup(member.client, league.id, cupId);
    expect(crowned.status).toBe(CupStatus.CROWNED);
    expect(crowned.crownedAt).not.toBeNull();
    expect(crowned.isProjectionOffered).toBe(false);
    expect(crowned.standings.map((row) => [row.displayPosition, row.points, row.trophy, row.movement])).toEqual([
      ['1', 250, CupTrophy.CHAMPION, null],
      ['2', 200, CupTrophy.RUNNER_UP, null],
    ]);
    expect(crowned.standings.map((row) => [row.podiumPlace, row.leadMargin])).toEqual([['FIRST', 50], ['SECOND', null]]);
    // A crowned cup's standings are final, so it has no projection.
    const crownedProjection = await getCupProjection({ throwOnError: false, client: member.client, path: { id: league.id, cupId } });
    expect(crownedProjection.response?.status).toBe(409);
    expect(crownedProjection.error?.error.code).toBe('CUP_CROWNED');

    // --- Perpetual trophies (#874, #2024): the Harbour Marathon picks, a slot that awards a trophy, make one from their first Season ---
    const perpetual = async () => PerpetualTrophyListResponseSchema.parse(expectDefined((await listPerpetualTrophies({ client: member.client, path: { id: league.id } })).data)).trophies;
    /** A trophy as `[name, contestType, [seasonName, member won][]]`. */
    const shape = (trophies: Awaited<ReturnType<typeof perpetual>>) => trophies.map((row) => [row.name, row.contestType, row.plates.map((plate) => [plate.seasonName, plate.winners.map((squad) => squad.squadId === memberSquadId)])]);
    // Each race's slot awards no trophy until its definition says so: the reference data's fact, set here.
    expect(await perpetual()).toEqual([]);
    const setHarbourTrophy = (awardsTrophy: boolean) => db.sportLeagueCompetitionSlot.update({
      where: { sportLeagueId_key: { sportLeagueId: majors.sportLeagueId, key: races.slotKeyOf('harbour') } },
      data: { awardsTrophy },
    });
    await setHarbourTrophy(true);
    const firstPlate = [`Harbour Marathon ${RUN} ${tieredTemplate.name}`, ContestType.TIERED, [[String(SEASON), [true]]]];
    expect(shape(await perpetual())).toEqual([firstPlate]);

    // Past the settle date the year end runs (#2666), closing the year on the custom points.
    await runYearEnd(league.id, SEASON);
    // The close sends the year in review by itself (#2666): no commissioner presses Send.
    const review = await awaitSentMailMatching(member.email, (mail) => mail.subject.endsWith(`${String(SEASON)} in Cup Harriers ${RUN}`));
    expect(review.text).toContain(`${String(SEASON)} ${MAJORS} Season Cup: 1st of 2, 25 points · Champion`);

    // A crowned cup keeps the profile it was crowned on.
    await updateLeagueChampionshipSettings({
      client: commissioner.client,
      path: { id: league.id },
      body: { championshipSwitch: 'ON', cupsSwitch: 'ON', cupName: 'Harriers Shield', pointsSource: 'PROFILE', platformPointsProfileId: STANDARD_PROFILE.id, platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id, hallOfLameVisible: true },
    });
    const kept = await seasonCup(member.client, league.id, cupId);
    expect(Object.fromEntries(kept.standings.map((row) => [row.squadId === memberSquadId ? 'member' : 'commissioner', [row.points, row.pointsAfter, row.trophy]])))
      .toEqual({ member: [250, [100, 150, 250], CupTrophy.CHAMPION], commissioner: [200, [50, 150, 200], CupTrophy.RUNNER_UP] });

    // --- All years: the 2099 year, over once its year end has run (past its settle date, #2666), its champion beside its crowned cup ---
    const summary = HistorySummaryResponseSchema.parse(expectDefined((await getHistorySummary({ client: member.client, path: { id: league.id } })).data)).summary;
    expect(summary.years.map((row) => [row.year, row.isOver, row.champions.length, row.cups.map((cup) => [cup.name, cup.status, cup.contestsCounted, cup.winners.length])])).toEqual([
      [SEASON, true, 1, [[`${SEASON} ${MAJORS} Season Cup`, CupStatus.CROWNED, 3, 1]]],
    ]);
    expect(summary.tiles.map((tile) => [tile.tile, tile.count, tile.squads.length])).toEqual([
      [SummaryTile.MOST_CHAMPIONSHIPS, 1, 1],
      [SummaryTile.MOST_CUPS, 1, 1],
    ]);

    // --- The record book: the member won twice and the year, the commissioner once ---
    const readRecords = async () => RecordListResponseSchema.parse(expectDefined((await listRecords({ client: member.client, path: { id: league.id } })).data)).records;
    const records = await readRecords();
    const holderOf = (squadId: string) => (squadId === memberSquadId ? 'member' : 'commissioner');
    expect(records.map((record) => [
      record.type,
      record.best.value,
      record.best.holders.map((holder) => [holderOf(holder.squad.squadId), holder.year]),
      record.nextBest === null ? null : [record.nextBest.value, record.nextBest.holders.map((holder) => holderOf(holder.squad.squadId))],
    ])).toEqual([
      [RecordType.MOST_CHAMPIONSHIPS, 1, [['member', null]], null],
      [RecordType.MOST_WINS_IN_A_YEAR, 2, [['member', year]], [1, ['commissioner']]],
      [RecordType.MOST_WINS_ALL_TIME, 2, [['member', null]], [1, ['commissioner']]],
      [RecordType.LONGEST_PODIUM_RUN, 3, expect.arrayContaining([['member', year], ['commissioner', year]]), null],
      [RecordType.BIGGEST_FIELD_WON, 2, expect.arrayContaining([['member', year], ['commissioner', year]]), null],
      // The Hall of Lame: no 4th or last place in two-entry contests.
      [RecordType.MOST_RUNNER_UPS, 2, [['commissioner', null]], [1, ['member']]],
      // Each squad went one contest without a win.
      [RecordType.LONGEST_DROUGHT, 1, expect.arrayContaining([['member', year], ['commissioner', year]]), null],
    ]);
    // The API says which records are the Hall of Lame's, so the page lists them apart.
    expect(records.filter((record) => record.isHallOfLame).map((record) => record.type)).toEqual([RecordType.MOST_RUNNER_UPS, RecordType.LONGEST_DROUGHT]);
    // Hiding the Hall of Lame takes its rows out for every member, and leaves the record book.
    await updateLeagueChampionshipSettings({
      client: commissioner.client,
      path: { id: league.id },
      body: { championshipSwitch: 'ON', cupsSwitch: 'ON', cupName: 'Harriers Shield', pointsSource: 'PROFILE', platformPointsProfileId: STANDARD_PROFILE.id, platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id, hallOfLameVisible: false },
    });
    expect((await readRecords()).map((record) => record.type)).toEqual([
      RecordType.MOST_CHAMPIONSHIPS,
      RecordType.MOST_WINS_IN_A_YEAR,
      RecordType.MOST_WINS_ALL_TIME,
      RecordType.LONGEST_PODIUM_RUN,
      RecordType.BIGGEST_FIELD_WON,
    ]);

    // --- The member's squad page (#872): its 2099 championship row and cup row ---
    const squadYear = async (forYear: number) => SquadYearHistoryResponseSchema.parse(expectDefined((await getSquadYearHistory({
      client: member.client,
      path: { id: league.id, squadId: memberSquadId },
      query: { year: forYear },
    })).data)).squadYearHistory;
    const thisYear = await squadYear(year);
    expect(thisYear.championship.place).toMatchObject({
      name: `${year} Harriers Shield`,
      squadCount: 2,
      pointsBehindLeader: 0,
      contestsCounted: 3,
      // The year closed on the custom points (10, 5) and keeps them though the league is back on
      // Standard: two 1sts and a 2nd. It is over, so no movement.
      standing: { squadId: memberSquadId, displayPosition: '1', points: 250, movement: null, played: 3 },
    });
    expect(thisYear.cups.places.map((row) => [row.name, row.status, row.standing.displayPosition, row.squadCount, row.standing.points, row.standing.trophy])).toEqual([
      [`${SEASON} ${MAJORS} Season Cup`, CupStatus.CROWNED, '1', 2, 250, CupTrophy.CHAMPION],
    ]);
    // Its three counted contests, each with its own finish.
    expect(thisYear.contests.areCounted).toBe(true);
    expect(thisYear.contests.results.map((row) => row.squadFinish?.place).sort((left, right) => Number(left) - Number(right))).toEqual([1, 1, 2]);
    const history = SquadAllTimeHistoryResponseSchema.parse(expectDefined((await getSquadAllTimeHistory({
      client: member.client,
      path: { id: league.id, squadId: memberSquadId },
    })).data)).squadAllTimeHistory;
    expect(history.years.placed.map((row) => [row.year, row.championship?.place.position, row.championship?.squadCount])).toEqual([[SEASON, 1, 2]]);
    expect(history.trophyCase.medals).toEqual({ firsts: 2, seconds: 1, thirds: 0, topTens: 3 });
    // The year's championship and the crowned cup are both on the shelf.
    expect(history.trophyCase.trophies.map((row) => [row.kind, row.year, row.trophy, row.name])).toEqual([
      [TrophyKind.CHAMPIONSHIP, SEASON, CupTrophy.CHAMPION, `${SEASON} Harriers Shield`],
      [TrophyKind.CUP, SEASON, CupTrophy.CHAMPION, `${SEASON} ${MAJORS} Season Cup`],
    ]);
    // The records it holds are the record book's rows it is a holder of.
    expect(history.records.held.map((row) => row.type)).toEqual((await readRecords()).filter((row) => row.best.holders.some((holder) => holder.squad.squadId === memberSquadId)).map((row) => row.type));
    const unknownSquad = await getSquadYearHistory({ throwOnError: false, client: member.client, path: { id: league.id, squadId: randomUUID() }, query: { year } });
    expect(unknownSquad.response?.status).toBe(404);
    expect(unknownSquad.error?.error.code).toBe('SQUAD_NOT_FOUND');

    // --- Perpetual trophies once the year is closed: each plate is the one the close saved, so taking
    // the slot's trophy away afterwards changes nothing the league won ---
    await setHarbourTrophy(false);
    expect(shape(await perpetual())).toEqual([firstPlate]);
    await setHarbourTrophy(true);
    // The next Season's Harbour Marathon is run in the same slot definition, as the same race is each year.
    await inCurrentSeason(majors.sportLeagueId, SEASON + 1);
    const nextSeasonId = expectDefined((await db.sportLeague.findUniqueOrThrow({ where: { id: majors.sportLeagueId }, select: { currentSeasonId: true } })).currentSeasonId ?? undefined);
    const nextYear = await raceSeason(db, { ...majors, seasonId: nextSeasonId, providerSeasonId: `${majors.providerSeasonId}-next` }, [
      { externalId: 'harbour-again', name: `Harbour Marathon ${RUN}`, day: 0, field: runners, finish: ['Kiplimo', 'Kipruto', 'Tola', 'Abdi', 'Lemma'], slotKey: races.slotKeyOf('harbour') },
    ]);
    await nextYear.load(a);
    const harbourAgain = await nextYear.eventIdOf(a, 'harbour-again');
    await releaseRace(a, harbourAgain);
    const harbourAgainContest = await runContest(nextYear, 'harbour-again', harbourAgain, `Harbour Picks again ${RUN}`);
    // The commissioner's Tola 3rd wins the second Season; the member won the first.
    expect(shape(await perpetual())).toEqual([[`Harbour Marathon ${RUN} ${tieredTemplate.name}`, ContestType.TIERED, [
      [String(SEASON + 1), [false]],
      [String(SEASON), [true]],
    ]]]);

    // --- The member's history in it (#1996): one row per Season, newest first, the first Season won ---
    const recurring = SquadAllTimeHistoryResponseSchema.parse(expectDefined((await getSquadAllTimeHistory({
      client: member.client,
      path: { id: league.id, squadId: memberSquadId },
    })).data)).squadAllTimeHistory.recurringContests.sportLeagues;
    expect(recurring.map((row) => [row.sportLeagueId, row.recurringContests.map((contest) => contest.name)])).toEqual([
      [majors.sportLeagueId, [`Harbour Marathon ${RUN} ${tieredTemplate.name}`]],
    ]);
    const seasons = expectDefined(expectDefined(recurring[0]).recurringContests[0]).seasons;
    expect(seasons.map((season) => [season.seasonName, season.finishes.map((finish) => finish.contestId)])).toEqual([
      [String(SEASON + 1), [harbourAgainContest]],
      [String(SEASON), [harbourContest]],
    ]);
    expect(expectDefined(expectDefined(seasons[1]).finishes[0]).place).toBe(1);
  }, 60_000);

  it('refuses championship settings from a member with 403, no custom points, more than 50 and neither kind of points with 400, and points that rise or another league\'s own points with 422 naming the field', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Steward', leagueName: `Cup Rules ${RUN}` });
    const other = await buildLeagueWithCommissioner({ displayName: 'Neighbour', leagueName: `Cup Rules Next Door ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Bystander' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
    const body = (points: { pointsSource: 'PROFILE'; platformPointsProfileId: string } | { pointsSource: 'CUSTOM'; customPoints: number[] }) => ({
      championshipSwitch: 'ON' as const,
      cupsSwitch: 'ON' as const,
      cupName: 'Rules Cup',
      platformChampionshipProfileId: CUP_CONTESTS_PROFILE.id,
      hallOfLameVisible: true,
      ...points,
    });
    const update = (client: typeof member.client, leagueId: string, points: Parameters<typeof body>[0]) =>
      updateLeagueChampionshipSettings({ throwOnError: false, client, path: { id: leagueId }, body: body(points) });

    const picked = (platformPointsProfileId: string) => ({ pointsSource: 'PROFILE' as const, platformPointsProfileId });
    const custom = (customPoints: number[]) => ({ pointsSource: 'CUSTOM' as const, customPoints });
    const readPoints = async () => ChampionshipProfilesResponseSchema.parse(expectDefined((await listChampionshipProfiles({ client: commissioner.client, path: { id: league.id }, query: { year: SEASON } })).data)).currentPoints;

    expect((await update(member.client, league.id, picked(TOP_TEN_PROFILE.id))).response?.status).toBe(403);
    expect((await update(commissioner.client, league.id, custom([]))).response?.status).toBe(400);
    expect((await update(commissioner.client, league.id, custom(Array.from({ length: 51 }, () => 1)))).response?.status).toBe(400);
    const neither = { ...body(custom([1])), customPoints: undefined };
    expect((await commissioner.client.put({ throwOnError: false, url: `/api/v1/leagues/${league.id}/championship-settings`, body: neither })).response?.status).toBe(400);
    const rising = await update(commissioner.client, league.id, custom([5, 9]));
    expect(rising.response?.status).toBe(422);
    expect(rising.error?.error).toMatchObject({ code: 'CUP_CUSTOM_POINTS_INVALID', details: { field: 'customPoints' } });
    expect((await update(other.commissioner.client, other.league.id, custom([9]))).response?.status).toBe(200);
    const { platformPointsProfileId: theirs } = await getFunctionalPrisma().league.findUniqueOrThrow({ where: { id: other.league.id }, select: { platformPointsProfileId: true } });
    const borrowed = await update(commissioner.client, league.id, picked(theirs));
    expect(borrowed.response?.status).toBe(422);
    expect(borrowed.error?.error).toMatchObject({ code: 'POINTS_PROFILE_NOT_ALLOWED', details: { field: 'platformPointsProfileId' } });
    expect(await readPoints()).toEqual(picked(STANDARD_PROFILE.id));
    const stored = await update(commissioner.client, league.id, picked(TOP_TEN_PROFILE.id));
    expect(LeagueResponseSchema.parse(expectDefined(stored.data)).league).toMatchObject({ cupName: 'Rules Cup', platformChampionshipProfileId: CUP_CONTESTS_PROFILE.id });
    expect(await readPoints()).toEqual(picked(TOP_TEN_PROFILE.id));
  });
});
