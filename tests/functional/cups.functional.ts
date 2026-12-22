import { entrySlotPath } from '../support/entry-slots';
import { randomUUID } from 'node:crypto';
import { getEvent, acceptInvitation, addEventParticipants, applyEventRaceResults, autoAssignEventSlotPrices, autoAssignEventSlotTiers, createContest, createEvent, createParticipant, createTestSlot, enterContest, generateInviteLink, getChampionship, getCupProjection, getCupSquadPoints, getHistorySummary, getSquadHistory, getSquadLatestContests, getSquadRecurringContests, getSquadYear, listChampionshipProfiles, listChampionshipYears, listContestConfigTemplates, listContestResults, listCups, listCupSeasons, listEventParticipants, listPerpetualTrophies, listRecords, listSportLeagues, openContest, releaseEvent, selectContestPick, setSportLeagueSeasonScheduleState, submitContestEntry, updateLeagueCupSettings, type Client } from '@poolmaster/contract/sdk';
import { ContestResultCount, CupContestCount, SummaryTile, CupStatus, CupTrophy, RecordType, ContestType, SeasonSlotStatus, Sport, TrophyKind } from '@poolmaster/shared/domain';
import {
  ChampionshipProfilesResponseSchema,
  ChampionshipResponseSchema,
  ContestResultListResponseSchema,
  SquadLatestContestsResponseSchema,
  ChampionshipYearListResponseSchema,
  CupListResponseSchema,
  CupProjectionResponseSchema,
  CupSeasonListResponseSchema,
  CupSquadPointsResponseSchema,
  HistorySummaryResponseSchema,
  LeagueResponseSchema,
  PerpetualTrophyListResponseSchema,
  RecordListResponseSchema,
  SquadHistoryResponseSchema,
  SquadRecurringContestsResponseSchema,
  SquadYearResponseSchema,
} from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, rootAdminUserId, inCurrentSeason, setEventSlotsStatus } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma, runYearEnd } from './setup';
import { awaitSentMailMatching } from './mail';
import { keyedSlotDefinitionId } from '../support/event-edition';
import { testSlotIdIn, uniqueTestSlotLabel } from '../support/test-slots';
import { expectDefined } from '../support/expect-defined';
import { ALL_CONTESTS_PROFILE, CUP_CONTESTS_PROFILE, FIELD_BEATEN_PROFILE, STANDARD_PROFILE, TOP_TEN_PROFILE, placesOf } from '../support/points-profiles';
import { standardPricingFor } from './standard-pricing';
import { byParticipantId, setFieldRows } from './field-rows';
import { tierSetSlotPath } from './tier-set-slot';
import { setSlotStatusByHand } from '../support/slot-status-by-hand';
import { refreshSeasonCompetitionAndPhase } from '../support/season-competition-statuses';

// A league's 2099 World Marathon Majors (men) Cup end to end (#841): the cup is made with the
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
/** The run in a slot definition key, which is upper case words joined by underscores. */
const RUN_KEY = `CUPS_${Date.now()}`;
const SEASON = 2099;

/** One of the league's cups as its season's Cups page reads it: the season list, found by id. */
async function seasonCup(client: Client, leagueId: string, cupId: string) {
  const season = CupListResponseSchema.parse(expectDefined((await listCups({ client, path: { id: leagueId }, query: { championshipYear: SEASON } })).data));
  return expectDefined(season.cups.find((cup) => cup.id === cupId));
}
const RUNNERS = ['Kiplimo', 'Lemma', 'Kipruto', 'Tola', 'Abdi'];
const COMMISSIONER_LINEUP = ['Kiplimo', 'Lemma', 'Kipruto', 'Tola'];
const MEMBER_LINEUP = ['Kiplimo', 'Lemma', 'Kipruto', 'Abdi'];

const created = { sportEventIds: new Set<string>(), participantIds: new Set<string>(), slotDefinitionIds: new Set<string>() };

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  if (eventIds.length) {
    await db.contestEntryPick.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventParticipantStanding.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    // A race is a FIELD match in its event (#2008); its sides hold the field rows.
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  if (created.slotDefinitionIds.size) {
    await db.contestConfigTemplateSlot.deleteMany({ where: { sportLeagueCompetitionSlotId: { in: [...created.slotDefinitionIds] } } });
    await db.sportLeagueSeasonCompetitionSlot.deleteMany({ where: { sportLeagueCompetitionSlotId: { in: [...created.slotDefinitionIds] } } });
    await db.sportLeagueCompetitionSlot.deleteMany({ where: { id: { in: [...created.slotDefinitionIds] } } });
  }
  if (created.participantIds.size) {
    await db.participant.deleteMany({ where: { id: { in: [...created.participantIds] } } });
  }
}

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: sports league cups and the league championship (#841, #863)', () => {
  // Runs a whole season of races, settles, rescores and a year end: about 30 s alone, so it gets its own budget.
  it('makes the season\'s cup with its first contest, lists it by championship year (refusing the old seasonYear parameter with 400), then ranks squads on STANDARD points from settled races, sharing 1st on a tie and moving the climber, and writes the league championship year alike; a new points profile rescores the open cup and year, and a closed year and crowned cup keep theirs', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Cup Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const majorsMen = expectDefined(expectDefined((await listSportLeagues({ client: a, query: { sport: Sport.RUNNING } })).data)
      .sportLeagues.find((league) => league.name === 'World Marathon Majors (men)'));
    const runnerIds: string[] = [];
    for (const runner of RUNNERS) {
      const id = expectDefined((await createParticipant({ client: a, body: { sportLeagueId: majorsMen.id, participantType: 'INDIVIDUAL', name: `${runner} ${RUN}` } })).data).participant.id;
      created.participantIds.add(id);
      runnerIds.push(id);
    }

    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Pacer', leagueName: `Cup Harriers ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Split Timer' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
    const tieredTemplate = expectDefined(expectDefined((await listContestConfigTemplates({
      client: commissioner.client,
      query: { sportLeagueId: majorsMen.id },
    })).data).templates.find((template) => template.templateKey === 'wmm-men-tiered-top-10'));

    /** A released race with the five runners, tiered one to a tier by ranking. */
    // Each race is run in a slot of its own definition (#2010), which a perpetual trophy is kept
    // by: a test slot of that definition in the race's Season, then the race on it (#2004).
    const releaseRace = async (name: string, slotKey: string, startDate: string, eventYear = SEASON) => {
      const slotDefinitionId = await keyedSlotDefinitionId(getFunctionalPrisma(), majorsMen.id, `${slotKey}_${RUN_KEY}`, { name: `${name} ${RUN}` });
      created.slotDefinitionIds.add(slotDefinitionId);
      // The contests are made from the league's tiered template, which lists the race's own
      // definition as a migration's template lists the league's (#2014).
      await getFunctionalPrisma().contestConfigTemplateSlot.createMany({
        data: [{ sportLeagueId: majorsMen.id, templateId: tieredTemplate.id, sportLeagueCompetitionSlotId: slotDefinitionId }],
        skipDuplicates: true,
      });
      await inCurrentSeason(majorsMen.id, eventYear);
      const slot = expectDefined((await createTestSlot({
        client: a,
        path: { sportLeagueId: majorsMen.id },
        body: { slotDefinitionId, label: uniqueTestSlotLabel(), startsAt: startDate },
      })).data).slot;
      const eventId = expectDefined((await createEvent({
        client: a,
        body: { seasonSlotIds: [slot.id], name: `${name} ${RUN}`, autoLifecycleEnabled: false },
      })).data).event.id;
      created.sportEventIds.add(eventId);
      await addEventParticipants({ client: a, path: { eventId }, body: { participantIds: runnerIds } });
      await setFieldRows({
        client: a,
        path: { eventId },
        body: { rows: RUNNERS.map((runner, index) => ({ playerName: `${runner} ${RUN}`, ranking: index + 1, seedNumber: index + 1 })) },
      });
      await autoAssignEventSlotTiers({ client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: 1 } });
      await autoAssignEventSlotPrices({ client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) });
      await releaseEvent({ client: a, path: { eventId } });
      expect((await getEvent({ client: a, path: { eventId } })).data.event.status).toBe('SCHEDULED');
      return eventId;
    };

    /** Both squads' entries in an open contest on the race, submitted. */
    const enterSquads = async (eventId: string, contestId: string) => {
      const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
      const fieldRowOf = (runner: string) => expectDefined(field.find((row) => row.participant.name === `${runner} ${RUN}`)).id;
      for (const [client, lineup] of [[commissioner.client, COMMISSIONER_LINEUP], [member.client, MEMBER_LINEUP]] as const) {
        const entryId = expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
        for (const runner of lineup) {
          await selectContestPick({ client, path: { contestId, entryId, sportEventParticipantId: fieldRowOf(runner) } });
        }
        expect((await submitContestEntry({ throwOnError: false, client, path: await entrySlotPath(client, contestId, entryId, eventId) })).response?.status).toBe(200);
      }
    };

    /** The race's official result: `finish` is runner to place. */
    const applyResults = async (eventId: string, finish: Record<string, number>) => {
      const rows = await byParticipantId(a, eventId, RUNNERS.map((runner) => ({
        playerName: `${runner} ${RUN}`,
        resultStatus: 'FINISHED' as const,
        finishPosition: expectDefined(finish[runner]),
        startPosition: null,
      })));
      expect((await applyEventRaceResults({ throwOnError: false, client: a, path: { eventId }, body: { isOfficial: true, rows } })).response?.status).toBe(200);
    };

    /** A contest on the race, both squads entered, settled on `finish` (runner to place). */
    const openRaceContest = async (eventId: string, name: string) => {
      const contestId = expectDefined((await createContest({
        client: commissioner.client,
        path: { id: league.id },
        body: { name, sportEventIds: [eventId], contestType: ContestType.TIERED, templateId: tieredTemplate.id },
      })).data).contest.id;
      await openContest({ client: commissioner.client, path: { id: league.id, contestId } });
      return contestId;
    };
    const runContest = async (eventId: string, name: string, finish: Record<string, number>) => {
      const contestId = await openRaceContest(eventId, name);
      await enterSquads(eventId, contestId);
      await setEventSlotsStatus(a, eventId, 'IN_PROGRESS');
      await applyResults(eventId, finish);
      expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
      return contestId;
    };

    // --- The first race: the member's Abdi 3rd beats the commissioner's Tola 4th ---------------
    const harbour = await releaseRace('Harbour Marathon', 'HARBOUR', `${SEASON}-04-19T13:30:00.000Z`);
    const valley = await releaseRace('Valley Marathon', 'VALLEY', `${SEASON}-10-11T13:30:00.000Z`);
    // The Coast picks open before the first race settles: a year whose contests are all final
    // closes (test slots with no contest on them hold nothing), and a closed year takes no contest.
    const coast = await releaseRace('Coast Marathon', 'COAST', `${SEASON}-11-01T13:30:00.000Z`);
    const coastContest = await openRaceContest(coast, `Coast Picks ${RUN}`);
    // The races above are test slots, which a cup never covers: it covers the Season's real slots,
    // and one with none made is never over (#2622). The Season's one real race was run in March,
    // its slot, competition and phase finished as the sync and the status service leave them.
    const db = getFunctionalPrisma();
    const { currentSeasonId } = await db.sportLeague.findUniqueOrThrow({ where: { id: majorsMen.id }, select: { currentSeasonId: true } });
    const realSlotId = await testSlotIdIn(db, majorsMen.id, expectDefined(currentSeasonId ?? undefined), new Date(`${SEASON}-03-01T13:30:00.000Z`), new Date(`${SEASON}-03-01T18:00:00.000Z`), false);
    await setSlotStatusByHand(db, [realSlotId], SeasonSlotStatus.COMPLETED, await rootAdminUserId());
    const { sportLeagueSeasonCompetitionId } = await db.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: realSlotId }, select: { sportLeagueSeasonCompetitionId: true } });
    await refreshSeasonCompetitionAndPhase(db, sportLeagueSeasonCompetitionId);
    const harbourContest = await runContest(harbour, `Harbour Picks ${RUN}`, { Kiplimo: 1, Kipruto: 2, Abdi: 3, Tola: 4, Lemma: 5 });

    const afterOne = CupListResponseSchema.parse(expectDefined((await listCups({
      client: member.client,
      path: { id: league.id },
      query: { championshipYear: SEASON },
    })).data));
    expect(afterOne.cups).toHaveLength(1);
    const cupId = expectDefined(afterOne.cups[0]).id;
    expect(afterOne.cups[0]?.name).toBe(`${SEASON} World Marathon Majors (men) Season Cup`);
    expect(afterOne.cups[0]?.standings.map((row) => [row.displayPosition, row.points, row.wins, row.movement])).toEqual([
      ['1', 1000, 1, null],
      ['2', 800, 0, null],
    ]);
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
    // The year picker offers the season.
    expect(CupSeasonListResponseSchema.parse(expectDefined((await listCupSeasons({ client: member.client, path: { id: league.id } })).data)).championshipYears)
      .toEqual([SEASON]);

    // --- The second race goes the other way: level on everything, so they share 1st -----------
    const valleyContest = await runContest(valley, `Valley Picks ${RUN}`, { Kiplimo: 1, Kipruto: 2, Tola: 3, Abdi: 4, Lemma: 5 });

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
      [coastContest, CupContestCount.NOT_FINAL, 0],
    ]);

    const breakdown = CupSquadPointsResponseSchema.parse(expectDefined((await getCupSquadPoints({
      client: commissioner.client,
      path: { id: league.id, cupId, squadId: memberSquadId },
    })).data)).squadPoints;
    expect(breakdown.cupId).toBe(cupId);
    expect(breakdown.cupName).toBe(`${String(SEASON)} World Marathon Majors (men) Season Cup`);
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
    const years = ChampionshipYearListResponseSchema.parse(expectDefined((await listChampionshipYears({
      client: commissioner.client,
      path: { id: league.id },
    })).data)).years;
    expect(years.map((row) => [row.year, row.isOver, row.leaders.length])).toEqual([[year, false, 2]]);

    // --- Drill-through: the year's contests newest first, then the member's Played and its 1sts --
    const yearContests = async (query: { squadId?: string; place?: number; finishOf?: string; enteredOnly?: boolean }) => ContestResultListResponseSchema.parse(expectDefined((await listContestResults({
      client: member.client,
      path: { id: league.id },
      query: { year, ...query },
    })).data)).contests;
    expect((await yearContests({})).map((row) => [row.contestId, row.count, row.winners.length, row.rankedEntryCount, row.sportLeagueName])).toEqual([
      [valleyContest, ContestResultCount.COUNTED, 1, 2, 'World Marathon Majors (men)'],
      [harbourContest, ContestResultCount.COUNTED, 1, 2, 'World Marathon Majors (men)'],
    ]);
    expect((await yearContests({ squadId: memberSquadId })).map((row) => [row.contestId, row.squadFinish])).toEqual([
      [valleyContest, { place: 2, tied: false, displayPlace: '2', points: 800 }],
      [harbourContest, { place: 1, tied: false, displayPlace: '1', points: 1000 }],
    ]);
    expect((await yearContests({ squadId: memberSquadId, place: 1 })).map((row) => row.contestId)).toEqual([harbourContest]);
    const placeAlone = await listContestResults({ throwOnError: false, client: member.client, path: { id: league.id }, query: { year, place: 1 } });
    expect(placeAlone.response?.status).toBe(400);
    expect(placeAlone.error?.error.code).toBe('SQUAD_ID_REQUIRED');
    const strangerSquad = await listContestResults({ throwOnError: false, client: member.client, path: { id: league.id }, query: { year, squadId: randomUUID() } });
    expect(strangerSquad.response?.status).toBe(404);
    expect(strangerSquad.error?.error.code).toBe('SQUAD_NOT_FOUND');
    // My team's Past contests (#3135): the latest few the team entered, newest first, and All a year
    // at a time of only the contests it entered.
    const latest = SquadLatestContestsResponseSchema.parse(expectDefined((await getSquadLatestContests({
      client: member.client,
      path: { id: league.id, squadId: memberSquadId },
    })).data));
    expect(latest).toMatchObject({ hasMore: false });
    expect(latest.contests.map((row) => [row.contestId, row.squadEntered, row.squadFinish?.place])).toEqual([
      [valleyContest, true, 2],
      [harbourContest, true, 1],
    ]);
    expect((await yearContests({ finishOf: memberSquadId, enteredOnly: true })).map((row) => row.contestId)).toEqual([valleyContest, harbourContest]);

    // --- No cup weight (#2023): every contest counts x1, and the opt-out route is gone ---------
    const optOut = await commissioner.client.put({
      throwOnError: false,
      url: `/api/v1/leagues/${league.id}/contest-management/contests/${coastContest}/cup-weight`,
      body: {},
    });
    expect(optOut.response?.status).toBe(404);

    // --- Points profile: custom points, 10 for 1st, 5 for 2nd; each squad has one of each ------
    const custom = await updateLeagueCupSettings({
      client: commissioner.client,
      path: { id: league.id },
      body: { cupName: '  Harriers Shield  ', platformPointsProfileId: null, customPoints: placesOf([10, 5]), platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id, hallOfLameVisible: true },
    });
    const customLeague = LeagueResponseSchema.parse(expectDefined(custom.data)).league;
    expect(customLeague).toMatchObject({ cupName: 'Harriers Shield', platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id });
    const choices = ChampionshipProfilesResponseSchema.parse(expectDefined((await listChampionshipProfiles({ client: member.client, path: { id: league.id }, query: { year } })).data));
    expect(choices.pointsProfiles.map((profile) => [profile.code, profile.places.map((row) => row.points)])).toEqual([
      ['FIELD_BEATEN', []],
      ['STANDARD', STANDARD_PROFILE.places.map((row) => row.points)],
      ['TOP_TEN', TOP_TEN_PROFILE.places.map((row) => row.points)],
      [null, [10, 5]],
    ]);
    expect(choices.pointsProfiles.at(-1)?.id).toBe(customLeague.platformPointsProfileId);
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
    expect(rescored.contests.find((row) => row.contestId === coastContest)).toMatchObject({ count: CupContestCount.NOT_FINAL });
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
    await enterSquads(coast, coastContest);
    await setEventSlotsStatus(a, coast, 'IN_PROGRESS');
    await applyResults(coast, { Abdi: 1, Kiplimo: 2, Kipruto: 3, Lemma: 4, Tola: 5 });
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
    expect(crowned.standings.map((row) => [row.displayPosition, row.points, row.trophy, row.movement])).toEqual([
      ['1', 250, CupTrophy.CHAMPION, null],
      ['2', 200, CupTrophy.RUNNER_UP, null],
    ]);
    // A crowned cup's standings are final, so it has no projection.
    const crownedProjection = await getCupProjection({ throwOnError: false, client: member.client, path: { id: league.id, cupId } });
    expect(crownedProjection.response?.status).toBe(409);
    expect(crownedProjection.error?.error.code).toBe('CUP_CROWNED');

    // Past the settle date the year end runs (#2666), closing the year on the custom points.
    await runYearEnd(league.id, SEASON);
    // The close sends the year in review by itself (#2666): no commissioner presses Send.
    const review = await awaitSentMailMatching(member.email, (mail) => mail.subject.endsWith(`${String(SEASON)} in Cup Harriers ${RUN}`));
    expect(review.text).toContain(`${String(SEASON)} World Marathon Majors (men) Season Cup: 1st of 2, 25 points · Champion`);

    // A crowned cup keeps the profile it was crowned on.
    await updateLeagueCupSettings({
      client: commissioner.client,
      path: { id: league.id },
      body: { cupName: 'Harriers Shield', platformPointsProfileId: STANDARD_PROFILE.id, customPoints: null, platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id, hallOfLameVisible: true },
    });
    const kept = await seasonCup(member.client, league.id, cupId);
    expect(Object.fromEntries(kept.standings.map((row) => [row.squadId === memberSquadId ? 'member' : 'commissioner', [row.points, row.pointsAfter, row.trophy]])))
      .toEqual({ member: [250, [100, 150, 250], CupTrophy.CHAMPION], commissioner: [200, [50, 150, 200], CupTrophy.RUNNER_UP] });

    // --- All years: the 2099 year, over once its year end has run (past its settle date, #2666), its champion beside its crowned cup ---
    const summary = HistorySummaryResponseSchema.parse(expectDefined((await getHistorySummary({ client: member.client, path: { id: league.id } })).data)).summary;
    expect(summary.years.map((row) => [row.year, row.isOver, row.champions.length, row.cups.map((cup) => [cup.name, cup.status, cup.contestsCounted, cup.winners.length])])).toEqual([
      [SEASON, true, 1, [[`${SEASON} World Marathon Majors (men) Season Cup`, CupStatus.CROWNED, 3, 1]]],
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
    await updateLeagueCupSettings({
      client: commissioner.client,
      path: { id: league.id },
      body: { cupName: 'Harriers Shield', platformPointsProfileId: STANDARD_PROFILE.id, customPoints: null, platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id, hallOfLameVisible: false },
    });
    expect((await readRecords()).map((record) => record.type)).toEqual([
      RecordType.MOST_CHAMPIONSHIPS,
      RecordType.MOST_WINS_IN_A_YEAR,
      RecordType.MOST_WINS_ALL_TIME,
      RecordType.LONGEST_PODIUM_RUN,
      RecordType.BIGGEST_FIELD_WON,
    ]);

    // --- The member's squad page (#872): its 2099 championship row and cup row ---
    const squadYear = async (forYear: number) => SquadYearResponseSchema.parse(expectDefined((await getSquadYear({
      client: member.client,
      path: { id: league.id, squadId: memberSquadId },
      query: { year: forYear },
    })).data)).squadYear;
    const thisYear = await squadYear(year);
    expect(thisYear.championship).toMatchObject({
      name: `${year} Harriers Shield`,
      squadCount: 2,
      pointsBehindLeader: 0,
      contestsCounted: 3,
      // The year closed on the custom points (10, 5) and keeps them though the league is back on
      // Standard: two 1sts and a 2nd. It is over, so no movement.
      standing: { squadId: memberSquadId, displayPosition: '1', points: 250, movement: null, played: 3 },
    });
    expect(thisYear.cups.map((row) => [row.name, row.status, row.standing.displayPosition, row.squadCount, row.standing.points, row.standing.trophy])).toEqual([
      [`${SEASON} World Marathon Majors (men) Season Cup`, CupStatus.CROWNED, '1', 2, 250, CupTrophy.CHAMPION],
    ]);
    const history = SquadHistoryResponseSchema.parse(expectDefined((await getSquadHistory({
      client: member.client,
      path: { id: league.id, squadId: memberSquadId },
    })).data)).squadHistory;
    expect(history.years.map((row) => row.year)).toEqual([SEASON]);
    expect(history.medals).toEqual({ firsts: 2, seconds: 1, thirds: 0, topTens: 3 });
    // The year's championship and the crowned cup are both on the shelf.
    expect(history.trophies.map((row) => [row.kind, row.year, row.trophy, row.name])).toEqual([
      [TrophyKind.CHAMPIONSHIP, SEASON, CupTrophy.CHAMPION, `${SEASON} Harriers Shield`],
      [TrophyKind.CUP, SEASON, CupTrophy.CHAMPION, `${SEASON} World Marathon Majors (men) Season Cup`],
    ]);
    const unknownSquad = await getSquadYear({ throwOnError: false, client: member.client, path: { id: league.id, squadId: randomUUID() }, query: { year } });
    expect(unknownSquad.response?.status).toBe(404);
    expect(unknownSquad.error?.error.code).toBe('SQUAD_NOT_FOUND');

    // --- Perpetual trophies (#874, #2024): the Harbour Marathon picks, a slot that awards a trophy, make one from their first Season ---
    const perpetual = async () => PerpetualTrophyListResponseSchema.parse(expectDefined((await listPerpetualTrophies({ client: member.client, path: { id: league.id } })).data)).trophies;
    /** A trophy as `[name, contestType, [seasonName, member won][]]`. */
    const shape = (trophies: Awaited<ReturnType<typeof perpetual>>) => trophies.map((row) => [row.name, row.contestType, row.plates.map((plate) => [plate.seasonName, plate.winners.map((squad) => squad.squadId === memberSquadId)])]);
    // Each race's slot awards no trophy until its definition says so: the reference data's fact, set here.
    expect(await perpetual()).toEqual([]);
    await getFunctionalPrisma().sportLeagueCompetitionSlot.update({
      where: { sportLeagueId_key: { sportLeagueId: majorsMen.id, key: `HARBOUR_${RUN_KEY}` } },
      data: { awardsTrophy: true },
    });
    expect(shape(await perpetual())).toEqual([[`Harbour Marathon ${RUN} ${tieredTemplate.name}`, ContestType.TIERED, [[String(SEASON), [true]]]]]);
    const harbourAgain = await releaseRace('Harbour Marathon', 'HARBOUR', `${String(SEASON + 1)}-04-18T13:30:00.000Z`, SEASON + 1);
    const harbourAgainContest = await runContest(harbourAgain, `Harbour Picks again ${RUN}`, { Kiplimo: 1, Kipruto: 2, Tola: 3, Abdi: 4, Lemma: 5 });
    // The commissioner's Tola 3rd wins the second Season; the member won the first.
    expect(shape(await perpetual())).toEqual([[`Harbour Marathon ${RUN} ${tieredTemplate.name}`, ContestType.TIERED, [
      [String(SEASON + 1), [false]],
      [String(SEASON), [true]],
    ]]]);

    // --- The member's history in it (#1996): one row per Season, newest first, the first Season won ---
    const recurring = SquadRecurringContestsResponseSchema.parse(expectDefined((await getSquadRecurringContests({
      client: member.client,
      path: { id: league.id, squadId: memberSquadId },
    })).data)).sportLeagues;
    expect(recurring.map((row) => [row.sportLeagueId, row.recurringContests.map((contest) => contest.name)])).toEqual([
      [majorsMen.id, [`Harbour Marathon ${RUN} ${tieredTemplate.name}`]],
    ]);
    const seasons = expectDefined(expectDefined(recurring[0]).recurringContests[0]).seasons;
    expect(seasons.map((season) => [season.seasonName, season.finishes.map((finish) => finish.contestId)])).toEqual([
      [String(SEASON + 1), [harbourAgainContest]],
      [String(SEASON), [harbourContest]],
    ]);
    expect(expectDefined(expectDefined(seasons[1]).finishes[0]).place).toBe(1);
  }, 60_000);

  it('refuses championship settings from a member with 403, custom points without a place or past 50 places with 400, and another league\'s own points with 422', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Steward', leagueName: `Cup Rules ${RUN}` });
    const other = await buildLeagueWithCommissioner({ displayName: 'Neighbour', leagueName: `Cup Rules Next Door ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Bystander' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
    const body = (points: { platformPointsProfileId: string } | { customPoints: number[] }) => ({
      cupName: 'Rules Cup',
      platformPointsProfileId: 'platformPointsProfileId' in points ? points.platformPointsProfileId : null,
      customPoints: 'customPoints' in points ? placesOf(points.customPoints) : null,
      platformChampionshipProfileId: CUP_CONTESTS_PROFILE.id,
      hallOfLameVisible: true,
    });
    const update = (client: typeof member.client, leagueId: string, points: Parameters<typeof body>[0]) =>
      updateLeagueCupSettings({ throwOnError: false, client, path: { id: leagueId }, body: body(points) });

    expect((await update(member.client, league.id, { platformPointsProfileId: TOP_TEN_PROFILE.id })).response?.status).toBe(403);
    const empty = await update(commissioner.client, league.id, { customPoints: [] });
    expect(empty.response?.status).toBe(400);
    expect(empty.error?.error.code).toBe('CUP_CUSTOM_POINTS_INVALID');
    const tooLong = await update(commissioner.client, league.id, { customPoints: Array.from({ length: 51 }, () => 1) });
    expect(tooLong.response?.status).toBe(400);
    const theirs = LeagueResponseSchema.parse(expectDefined((await update(other.commissioner.client, other.league.id, { customPoints: [9] })).data)).league;
    const borrowed = await update(commissioner.client, league.id, { platformPointsProfileId: theirs.platformPointsProfileId });
    expect(borrowed.response?.status).toBe(422);
    expect(borrowed.error?.error.code).toBe('POINTS_PROFILE_NOT_ALLOWED');
    const stored = await update(commissioner.client, league.id, { platformPointsProfileId: TOP_TEN_PROFILE.id });
    expect(LeagueResponseSchema.parse(expectDefined(stored.data)).league).toMatchObject({
      cupName: 'Rules Cup',
      platformPointsProfileId: TOP_TEN_PROFILE.id,
      platformChampionshipProfileId: CUP_CONTESTS_PROFILE.id,
    });
  });
});
