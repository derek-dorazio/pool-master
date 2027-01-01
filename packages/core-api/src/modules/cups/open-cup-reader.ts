/**
 * A league's open cups, worked out on read from their contests' settled finishes on the league's
 * points profile as it stands (#2036), and what crowning a due one writes.
 * Don't use for: what a crowned cup shows, which is read from what its crowning saved (`CrownedCupHistory`).
 */
import type { ChampionshipEventReader, ChampionshipSeasonReader, ContestFinishRepository, CountableCupContest, CrownedCupContestRecord, CupCrowningRecord, CupRepository, CupSeason, CupSeasonSlot, LeagueRepository, OpenCupContest, PointsProfileRepository, SeasonIdentity, SlotEventName } from '@poolmaster/shared/db';
import {
  podiumPlaceFor,
  assertNever,
  CodedError,
  ContestStatus,
  contestCountsInCup,
  type ContestSquadFinish,
  type Cup,
  CupContestCount,
  CupCoverage,
  type CupDefinition,
  type CupStanding,
  isActiveSquad,
  isSeasonScheduleComplete,
  isSlotStatusSettled,
  nextContestToCount,
  PodiumPlace,
  pointsOf,
  type PointsProfile,
  rankCupTallies,
  type RankedContestEntry,
  type Squad,
  type SquadContestFinish,
  squadContestFinishes,
  tallyPodiumPlace,
  trophyForPlace,
  withPodium,
} from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import type { OpenYears } from '../championship/open-championship-reader';
import type { CupContests } from './cup-contests';
import { byName, type CupChampionsView, type CupContestView, type CupExpectedCrowning, type CupIdentityView, type CupPlaceView, type CupProjectionView, type CupSquadContestView, type CupSquadPointsView, type CupView, type SquadCupView } from './cup-views';

/**
 * What crowning a due cup writes: its frozen standings, the points profile they were scored on,
 * and its own record of each final contest it counts with each squad's points in it (#3971).
 */
export type CupCrowning = Omit<CupCrowningRecord, 'crownedAt'>;

/**
 * What holds a cup from crowning once every slot it covers has finished (#2036): the counted
 * contests not final yet, and the end of the last covered slot (null when an end is unknown).
 */
export interface CupCrowningHold {
  contestIds: string[];
  lastSlotEndsAt: Date | null;
}

/** Live contests' places as they stand, by entry and by contest id: each contest's own leaderboard, read together (#1315). */
export interface CupLivePositions {
  livePositionsOfMany(contests: readonly Pick<OpenCupContest, 'id' | 'contestType'>[]): Promise<Map<string, RankedContestEntry[]>>;
}

export interface OpenCupReaderDeps {
  /** What each open cup's definition counts and calls it. */
  cups: Pick<CupRepository, 'findDefinitions'>;
  /** The league's contests a cup can count. */
  contests: Pick<CupContests, 'findCountable' | 'findListed'>;
  finishes: Pick<ContestFinishRepository, 'findOfContests'>;
  /** Each cup's Season: what names the cup, and the slots its crowning waits on. */
  seasons: Pick<ChampionshipSeasonReader, 'findCupSeasons' | 'findIdentities'>;
  /** The name of the event a cup is expected to crown after. */
  events: Pick<ChampionshipEventReader, 'findNamesOnSlots'>;
  /** The league's points profile comes from its row, read once per request (#1176). */
  leagues: Pick<LeagueRepository, 'findById'>;
  /** The points profile an open cup scores on (#2035): the league's. */
  pointsProfiles: Pick<PointsProfileRepository, 'findByIds'>;
  liveContests: CupLivePositions;
  now: Clock;
}

/** A final contest of a cup with each squad's finish in it. */
interface SettledContest<Contest extends CountableCupContest = CountableCupContest> {
  contest: Contest;
  finishes: SquadContestFinish[];
}

/** What an open cup's standings are worked out from: its points profile, every contest it counts, and the settled ones that count. */
interface CupStandingsSeason<Contest extends CountableCupContest> {
  profile: PointsProfile;
  contests: Contest[];
  settled: Map<string, SettledContest<Contest>>;
  /** In the order they went final. */
  counted: SettledContest<Contest>[];
}

/** An open cup with its definition and the contests its definition counts, as the views read it. */
interface ListedCup<Contest extends CountableCupContest = OpenCupContest> {
  cup: Cup;
  definition: CupDefinition;
  contests: Contest[];
}

export class OpenCupReader {
  constructor(private readonly deps: OpenCupReaderDeps) {}

  /**
   * The open cups' views with their standings and contests, each cup that counts a listed contest.
   * However many cups, it reads the league, its points profile, the cups' definitions, contests,
   * Seasons and their slots, their final contests' finishes and the last slots' event names once each.
   */
  async readCups(leagueId: string, cups: readonly Cup[], leagueSquads: readonly Squad[]): Promise<CupView[]> {
    const listed = cups.length === 0 ? [] : await this.listedCups(cups, this.deps.contests.findListed(leagueId, seasonIdsOf(cups)));
    if (listed.length === 0) return [];
    const league = await this.deps.leagues.findById(leagueId);
    if (league === null) {
      throw new CodedError('CUP_NOT_FOUND', `League ${leagueId} no longer exists.`);
    }
    const seasonIds = seasonIdsOf(listed.map(({ cup }) => cup));
    const [identities, finishes, seasons, profiles] = await Promise.all([
      this.deps.seasons.findIdentities(seasonIds),
      this.deps.finishes.findOfContests(listed.flatMap((row) => finalContestIds(row.contests))),
      this.deps.seasons.findCupSeasons(seasonIds),
      this.deps.pointsProfiles.findByIds([league.platformPointsProfileId]),
    ]);
    const profile = requireProfile(profiles, league.platformPointsProfileId);
    const byContest = groupByContest(finishes);
    const squadById = new Map(leagueSquads.map((squad) => [squad.id, squad]));
    const rows = listed.map((row) => ({ ...row, covered: coveredSlots(row, seasons) }));
    const eventNames = await this.deps.events.findNamesOnSlots(rows.flatMap(({ covered }) => lastSlotOf(covered)?.id ?? []));

    return rows.map(({ covered, ...row }): CupView => {
      const { contests, settled, counted } = seasonOf(profile, row.contests, byContest);
      const squads = cupSquads(leagueSquads, counted);
      const pointsAfter = runningPoints(profile, squads, counted);
      const contestViews = contests.map((contest): CupContestView => {
        const settledRow = settled.get(contest.id);
        return {
          id: contest.id,
          contestId: contest.id,
          name: contest.name,
          contestType: contest.contestType,
          firstEventStartsAt: contest.firstEventStartsAt,
          completedAt: contest.completedAt,
          count: contestCount(contest, settledRow?.finishes ?? []),
          winners: (settledRow?.finishes ?? []).filter((finish) => finish.place === 1).flatMap((finish) => squadById.get(finish.squadId) ?? []),
        };
      });
      return {
        leagueId,
        cup: openIdentity(row, requireSeason(row.cup, identities)),
        crownedAt: null,
        standings: withPodium(openPlaces(profile, squads, counted)).map((place) => ({ ...place, pointsAfter: pointsAfter.get(place.squad.id) ?? [] })),
        contests: contestViews,
        nextContestToCount: nextContestToCount(contestViews),
        isShown: counted.length > 0,
        isOver: isCupSeasonFinished(covered, contests),
        expectedCrowning: expectedCrowningOf(covered, eventNames),
        isRecentlyCrowned: false,
        isProjectionOffered: liveContestsOf(contests).length > 0,
      };
    });
  }

  /**
   * The open cups given with who leads each, on what the page read of the league's open years: the
   * open part of the All years summary.
   * Don't use for: a crowned cup's champions (`CrownedCupHistory.readChampions`), or the Cups page (`readCups`).
   */
  async readLeaders(cups: readonly Cup[], openYears: OpenYears): Promise<CupChampionsView[]> {
    return (await this.readPlaces(cups, openYears)).map(({ standings, ...cup }) => ({
      ...cup,
      winners: byName(standings.filter((row) => tallyPodiumPlace(row) === PodiumPlace.FIRST).map((row) => row.squad)),
    }));
  }

  /**
   * One squad's row of each of the open cups given, on what the page read of the league's open
   * years: a squad's page. Every squad ranks in an open cup, so its row needs them all.
   */
  async readSquadCups(squad: Squad, cups: readonly Cup[], openYears: OpenYears): Promise<SquadCupView[]> {
    return (await this.readPlaces(cups, openYears)).map(({ standings, ...cup }) => ({
      ...cup,
      squadCount: standings.length,
      standing: standings.find((row) => row.squad.id === squad.id) ?? null,
    }));
  }

  /**
   * Each open cup's places without its contests, its season's slots or the race chart's line: what a
   * page of many cups shows. It reads the cups' definitions, which contests they count and what
   * names their Seasons; the finishes, points profile and squads are the page's own, its finishes read
   * first, so a contest completed since shows no result until the page is next read.
   */
  private async readPlaces(cups: readonly Cup[], { leagueId, profiles, finishes, leagueSquads }: OpenYears): Promise<Array<Pick<CupChampionsView, 'cup' | 'isShown' | 'contestsCounted'> & { standings: CupPlaceView[] }>> {
    const listed = cups.length === 0 ? [] : await this.listedCups(cups, this.deps.contests.findCountable(leagueId, seasonIdsOf(cups)));
    if (listed.length === 0) return [];
    const identities = await this.deps.seasons.findIdentities(seasonIdsOf(listed.map(({ cup }) => cup)));
    const byContest = groupByContest(finishes);
    return listed.map((row) => {
      const { counted } = seasonOf(profiles.points, row.contests, byContest);
      const squads = cupSquads(leagueSquads, counted);
      return {
        cup: openIdentity(row, requireSeason(row.cup, identities)),
        isShown: counted.length > 0,
        contestsCounted: counted.length,
        standings: openPlaces(profiles.points, squads, counted),
      };
    });
  }

  /** One squad's points in an open cup, each counted contest scored on the league's profile now. */
  async readSquadPoints(cup: Cup, squad: Squad): Promise<CupSquadPointsView> {
    const [listed, identities] = await Promise.all([this.listedCup(cup, this.deps.contests.findCountable(cup.leagueId, [cup.sportLeagueSeasonId])), this.deps.seasons.findIdentities([cup.sportLeagueSeasonId])]);
    const { profile, counted } = await this.loadSeason(listed);
    const contests = counted.map(({ contest, finishes }): CupSquadContestView => {
      const finish = finishes.find((candidate) => candidate.squadId === squad.id) ?? null;
      return { id: contest.id, contestId: contest.id, name: contest.name, completedAt: contest.completedAt, finish, points: finish === null ? 0 : pointsOf(profile, finish) };
    });
    return { cup: openIdentity(listed, requireSeason(cup, identities)), squad, points: contests.reduce((sum, row) => sum + row.points, 0), contests };
  }

  /**
   * An open cup's standings if every live contest it counts ended now: each live contest scores
   * from its leaderboard's places as they stand, on top of the contests already counted. Nothing
   * is stored; the page greys it as "if it ended now". A crowned cup's standings are frozen, so it
   * has no projection. It builds every live contest's leaderboard, so a viewer asks for it.
   * Don't use for: a cup's standings (`readCups`), or whether a projection is offered (`CupView.isProjectionOffered`).
   */
  async readProjection(cup: Cup, leagueSquads: readonly Squad[]): Promise<CupProjectionView> {
    const asOf = this.deps.now();
    const season = await this.loadSeason(await this.listedCup(cup, this.deps.contests.findListed(cup.leagueId, [cup.sportLeagueSeasonId])));
    const live = liveContestsOf(season.contests);
    const positions = await this.deps.liveContests.livePositionsOfMany(live);
    const projected = live.map((contest): SettledContest => ({
      contest,
      finishes: squadContestFinishes(positions.get(contest.id) ?? []),
    }));
    const all = [...season.counted, ...projected];
    const squads = cupSquads(leagueSquads, all);
    const standingNow = new Map(rankCupTallies(tallyCup(season.profile, squads, season.counted)).map((row) => [row.squadId, row]));
    const standings = rankCupTallies(tallyCup(season.profile, squads, all)).map((row) => {
      const current = standingNow.get(row.squadId);
      return {
        squad: row.squad,
        position: row.position,
        tied: row.tied,
        displayPosition: row.displayPosition,
        points: row.points,
        movement: (current?.position ?? row.position) - row.position,
      };
    });
    return { cup, asOf, contests: live, standings };
  }

  /**
   * What crowning the cup would write, when it is due: it is open, every slot it covers has
   * finished (a cancelled slot counts as finished) and every contest it counts is final. Its
   * standings score on the league's points profile as it stands, which the crowning freezes; 1st,
   * 2nd and 3rd with points take the trophies (ties share). With them, the cup's own record of
   * each contest it counts and each squad's points in it (#3971), which a crowned cup's pages read
   * in place of the contests. Null while it is not due.
   */
  async crowningOf(cup: Cup, leagueSquads: readonly Squad[]): Promise<CupCrowning | null> {
    const listed = await this.listedCup(cup, this.deps.contests.findListed(cup.leagueId, [cup.sportLeagueSeasonId]));
    const [season, seasons, identities] = await Promise.all([
      this.loadSeason(listed),
      this.deps.seasons.findCupSeasons([cup.sportLeagueSeasonId]),
      this.deps.seasons.findIdentities([cup.sportLeagueSeasonId]),
    ]);
    if (!isCupSeasonFinished(coveredSlots(listed, seasons), season.contests)) {
      return null;
    }
    const standings = rankCupTallies(tallyCup(season.profile, cupSquads(leagueSquads, season.counted), season.counted))
      .map((row): CupStanding => ({
        cupId: cup.id,
        squadId: row.squadId,
        position: row.position,
        displayPosition: row.displayPosition,
        points: row.points,
        wins: row.wins,
        podiums: row.podiums,
        contestsCounted: row.contestsCounted,
        trophy: trophyForPlace(row.position, row.points),
      }));
    const { championshipYear, sportLeagueName } = requireSeason(cup, identities);
    return { pointsProfileId: season.profile.id, championshipYear, sportLeagueName, standings, contests: crownedContestsOf(season) };
  }

  /**
   * The contests crowning a cup would save now, scored on the points profile given: what a crowned
   * cup's job compares with the ones its crowning saved (#4542), on the profile it was crowned on,
   * so a league that changed its points since is no correction. Built as `crowningOf` builds them.
   * Don't use for: anything a crowned cup shows (`CrownedCupHistory`).
   */
  async crownedContestsNow(cup: Cup, pointsProfileId: string): Promise<CrownedCupContestRecord[]> {
    const { contests } = await this.listedCup(cup, this.deps.contests.findListed(cup.leagueId, [cup.sportLeagueSeasonId]));
    return crownedContestsOf(await this.loadSeasonOn(pointsProfileId, contests));
  }

  /**
   * The counted contests an open cup still waits on once every slot it covers has finished
   * (#2036); null while a covered slot is still to finish, while which slots it covers is not
   * known (#2644), or when nothing holds it.
   */
  async crowningHoldOf(cup: Cup): Promise<CupCrowningHold | null> {
    const [listed, seasons] = await Promise.all([this.listedCup(cup, this.deps.contests.findCountable(cup.leagueId, [cup.sportLeagueSeasonId])), this.deps.seasons.findCupSeasons([cup.sportLeagueSeasonId])]);
    const covered = coveredSlots(listed, seasons);
    if (!areCoveredSlotsFinished(covered)) return null;
    const contestIds = listed.contests.filter((contest) => contest.status !== ContestStatus.COMPLETED).map((contest) => contest.id);
    return contestIds.length === 0 ? null : { contestIds, lastSlotEndsAt: lastSlotOf(covered)?.endsAt ?? null };
  }

  /** One open cup with its definition and the contests its definition counts, from its Season's contests, read by the caller's one call. */
  private async listedCup<Contest extends CountableCupContest>(cup: Cup, contestsRead: Promise<readonly Contest[]>): Promise<ListedCup<Contest>> {
    const [definitions, contests] = await Promise.all([this.deps.cups.findDefinitions([cup.cupDefinitionId]), contestsRead]);
    const definition = definitions.at(0);
    if (definition === undefined) {
      throw new CodedError('CUP_NOT_FOUND', `Cup ${cup.id}'s definition no longer exists.`);
    }
    return { cup, definition, contests: contests.filter((contest) => contestCountsInCup(contest, definition)) };
  }

  /**
   * The open cups that count a listed contest, each with its definition and the contests its
   * definition counts, from the league's contests of their Seasons, read by the caller's one call. A cup none of whose
   * contests is listed (its only contest still a draft, or moved to another Season) is left out.
   */
  private async listedCups<Contest extends CountableCupContest>(
    cups: readonly Cup[],
    contestsRead: Promise<readonly Contest[]>,
  ): Promise<ListedCup<Contest>[]> {
    const [rows, contests] = await Promise.all([this.deps.cups.findDefinitions(cups.map((cup) => cup.cupDefinitionId)), contestsRead]);
    const definitions = new Map(rows.map((definition) => [definition.id, definition]));
    return cups.flatMap((cup) => {
      const definition = definitions.get(cup.cupDefinitionId);
      if (definition === undefined) return [];
      const counted = contests.filter((contest) => contest.sportLeagueSeasonId === cup.sportLeagueSeasonId && contestCountsInCup(contest, definition));
      return counted.length === 0 ? [] : [{ cup, definition, contests: counted }];
    });
  }

  /**
   * An open cup's contests and the final ones that count, each scored from its settled finishes,
   * x1 (#2023), on the league's points profile as it stands.
   */
  private async loadSeason<Contest extends CountableCupContest>({ cup, contests }: ListedCup<Contest>): Promise<CupStandingsSeason<Contest>> {
    const league = await this.deps.leagues.findById(cup.leagueId);
    if (league === null) {
      throw new CodedError('CUP_NOT_FOUND', `Cup ${cup.id}'s league no longer exists.`);
    }
    return this.loadSeasonOn(league.platformPointsProfileId, contests);
  }

  /** The contests given and the final ones that count, scored on the points profile given. */
  private async loadSeasonOn<Contest extends CountableCupContest>(pointsProfileId: string, contests: Contest[]): Promise<CupStandingsSeason<Contest>> {
    const [finishes, profiles] = await Promise.all([
      this.deps.finishes.findOfContests(finalContestIds(contests)),
      this.deps.pointsProfiles.findByIds([pointsProfileId]),
    ]);
    return seasonOf(requireProfile(profiles, pointsProfileId), contests, groupByContest(finishes));
  }
}

/**
 * What a crowning saves of each final contest its cup counts, in the order they went final, with
 * each squad's points in it; one nobody placed in has no finishes.
 */
function crownedContestsOf({ profile, settled }: CupStandingsSeason<OpenCupContest>): CrownedCupContestRecord[] {
  return [...settled.values()]
    .sort(inFinalOrder)
    .map(({ contest, finishes }): CrownedCupContestRecord => ({
      contestId: contest.id,
      contestName: contest.name,
      contestType: contest.contestType,
      firstEventStartsAt: contest.firstEventStartsAt,
      endedAt: contest.completedAt,
      rankedEntryCount: finishes.at(0)?.rankedEntryCount ?? 0,
      finishes: finishes.map((finish) => ({ squadId: finish.squadId, place: finish.place, tiedCount: finish.tiedCount, points: pointsOf(profile, finish) })),
    }));
}

function seasonIdsOf(cups: readonly Cup[]): string[] {
  return [...new Set(cups.map((cup) => cup.sportLeagueSeasonId))];
}

function requireSeason(cup: Cup, identities: ReadonlyMap<string, SeasonIdentity>): SeasonIdentity {
  const season = identities.get(cup.sportLeagueSeasonId);
  if (season === undefined) throw new CodedError('CUP_NOT_FOUND', `Cup ${cup.id}'s Season no longer exists.`);
  return season;
}

function openIdentity({ cup, definition }: Pick<ListedCup, 'cup' | 'definition'>, { championshipYear, sportLeagueName }: SeasonIdentity): CupIdentityView {
  return {
    id: cup.id,
    sportLeagueId: cup.sportLeagueId,
    championshipYear,
    sportLeagueName,
    nameKind: definition.nameKind,
    properName: definition.properName,
    status: cup.status,
  };
}

/**
 * The real slots of a cup's Season its definition covers, and whether that coverage is known
 * (#2644): every slot for ALL_SLOTS, known only once the Season's schedule is stated COMPLETE,
 * since its slots may be made as its feed names them; the listed ones otherwise, known once each
 * listed slot definition has its Season slot. The one rule `areCoveredSlotsFinished`,
 * `lastSlotOf` and the views read.
 */
interface CoveredSlots {
  slots: readonly CupSeasonSlot[];
  isKnown: boolean;
}

function coveredSlots({ cup, definition }: Pick<ListedCup, 'cup' | 'definition'>, seasons: readonly CupSeason[]): CoveredSlots {
  const season = seasons.find((each) => each.sportLeagueSeasonId === cup.sportLeagueSeasonId);
  if (season === undefined) return { slots: [], isKnown: false };
  if (definition.coverage === CupCoverage.ALL_SLOTS) return { slots: season.slots, isKnown: isSeasonScheduleComplete(season.scheduleState) };
  const listed = new Set(definition.slotDefinitionIds);
  const slots = season.slots.filter((slot) => listed.has(slot.slotDefinitionId));
  return { slots, isKnown: definition.slotDefinitionIds.every((slotDefinitionId) => slots.some((slot) => slot.slotDefinitionId === slotDefinitionId)) };
}

/**
 * Whether every slot a cup covers has finished, a cancelled one too (`isSlotStatusSettled`), and
 * its coverage is known (`coveredSlots`): an all-slots cup waits on its Season's schedule stated
 * complete, a listed-slots cup on each listed slot made. A cup with no covered Season slot is not over.
 */
function areCoveredSlotsFinished(covered: CoveredSlots): boolean {
  return covered.isKnown && covered.slots.length > 0 && covered.slots.every((slot) => isSlotStatusSettled(slot.status));
}

/**
 * Whether a cup's season is over: every slot it covers has finished (`areCoveredSlotsFinished`)
 * and every contest it counts is final. The calendar never decides it.
 */
function isCupSeasonFinished(covered: CoveredSlots, contests: readonly OpenCupContest[]): boolean {
  return areCoveredSlotsFinished(covered) && contests.every((contest) => contest.status === ContestStatus.COMPLETED);
}

/** A covered slot whose end is known. */
type EndedCupSeasonSlot = CupSeasonSlot & { endsAt: Date };

/**
 * The covered slot that ends last; null while the cup's coverage is not known (#2644: the last
 * slot made is a guess while more may come) or any covered slot's end is unknown.
 */
function lastSlotOf(covered: CoveredSlots): EndedCupSeasonSlot | null {
  if (!covered.isKnown) return null;
  let last: EndedCupSeasonSlot | null = null;
  for (const { endsAt, ...slot } of covered.slots) {
    if (endsAt === null) return null;
    if (last === null || endsAt.getTime() > last.endsAt.getTime()) last = { ...slot, endsAt };
  }
  return last;
}

/** The end of the last slot a cup covers (`lastSlotOf`), with the event that plays it. */
function expectedCrowningOf(covered: CoveredSlots, eventNames: ReadonlyMap<string, SlotEventName>): CupExpectedCrowning | null {
  const last = lastSlotOf(covered);
  return last === null ? null : { at: last.endsAt, lastDay: last.lastDay, event: eventNames.get(last.id)?.name ?? null };
}

/** The live contests of those an open cup counts: what a projection scores, and what offers one. */
function liveContestsOf(contests: readonly OpenCupContest[]): OpenCupContest[] {
  return contests.filter((contest) => contest.status === ContestStatus.ACTIVE);
}

function finalContestIds(contests: readonly CountableCupContest[]): string[] {
  return contests.filter((contest) => contest.status === ContestStatus.COMPLETED).map((contest) => contest.id);
}

/** A points profile among those read: never deleted while a league or a crowned cup names it, so a missing one is a broken row. */
function requireProfile(profiles: readonly PointsProfile[], pointsProfileId: string): PointsProfile {
  const profile = profiles.find((each) => each.id === pointsProfileId);
  if (profile === undefined) throw new Error(`Points profile ${pointsProfileId} was not found.`);
  return profile;
}

/** A cup's season from its contests and the settled finishes of the league's contests, scored on `profile`. */
function seasonOf<Contest extends CountableCupContest>(profile: PointsProfile, contests: readonly Contest[], finishesByContest: ReadonlyMap<string, ContestSquadFinish[]>): CupStandingsSeason<Contest> {
  const settled = new Map(contests
    .filter((contest) => contest.status === ContestStatus.COMPLETED)
    .map((contest): [string, SettledContest<Contest>] => [contest.id, { contest, finishes: finishesByContest.get(contest.id) ?? [] }]));
  const counted = [...settled.values()]
    .filter((row) => contestCount(row.contest, row.finishes) === CupContestCount.COUNTED)
    .sort(inFinalOrder);
  return { profile, contests: [...contests], settled, counted };
}

/**
 * In the order they went final, two that ended together by id: the one order an open cup's movement
 * and race chart run in, on every page, and the order its crowning saves.
 */
function inFinalOrder(left: SettledContest, right: SettledContest): number {
  return (left.contest.completedAt?.getTime() ?? 0) - (right.contest.completedAt?.getTime() ?? 0) || left.contest.id.localeCompare(right.contest.id);
}

/** The squads a cup shows: every active squad, at 0 until it places, and an inactive one once it has placed. */
function cupSquads(leagueSquads: readonly Squad[], counted: readonly SettledContest[]): Squad[] {
  const placed = new Set(counted.flatMap((row) => row.finishes.map((finish) => finish.squadId)));
  return leagueSquads
    .filter((squad) => isActiveSquad(squad) || placed.has(squad.id))
    .sort((left, right) => left.name.localeCompare(right.name));
}

/** An open cup's places, ranked now, with each squad's movement since before the latest counted contest. */
function openPlaces(profile: PointsProfile, squads: readonly Squad[], counted: readonly SettledContest[]): CupPlaceView[] {
  const before = counted.length >= 2 ? rankCupTallies(tallyCup(profile, squads, counted.slice(0, -1))) : null;
  return rankCupTallies(tallyCup(profile, squads, counted)).map((row) => {
    const previous = before?.find((candidate) => candidate.squadId === row.squadId);
    return {
      squad: row.squad,
      position: row.position,
      tied: row.tied,
      displayPosition: row.displayPosition,
      points: row.points,
      wins: row.wins,
      podiums: row.podiums,
      contestsCounted: row.contestsCounted,
      movement: previous === undefined ? null : previous.position - row.position,
      trophy: null,
    };
  });
}

function groupByContest(finishes: readonly ContestSquadFinish[]): Map<string, ContestSquadFinish[]> {
  const grouped = new Map<string, ContestSquadFinish[]>();
  for (const finish of finishes) {
    grouped.set(finish.contestId, [...(grouped.get(finish.contestId) ?? []), finish]);
  }
  return grouped;
}

/**
 * Where a contest stands in an open cup, by its status alone: once COMPLETED it counts if somebody
 * placed in it. No contest status is "cancelled": one whose events were all cancelled completes with
 * nobody placed. A draft is never read into a cup (`CupContests`), so one here is a broken read.
 */
function contestCount({ id, status }: Pick<CountableCupContest, 'id' | 'status'>, finishes: readonly SquadContestFinish[]): CupContestCount {
  switch (status) {
    case ContestStatus.DRAFT:
      throw new Error(`Contest ${id} is a draft, which no cup lists.`);
    case ContestStatus.OPEN:
      return CupContestCount.OPEN;
    case ContestStatus.ACTIVE:
      return CupContestCount.LIVE;
    case ContestStatus.COMPLETED:
      return finishes.length > 0 ? CupContestCount.COUNTED : CupContestCount.NO_RESULT;
    default:
      return assertNever(status, 'contest status');
  }
}

/** Each squad's running total after each counted contest, in the order they went final. */
function runningPoints(profile: PointsProfile, squads: readonly Squad[], counted: readonly SettledContest[]): Map<string, number[]> {
  return new Map(squads.map((squad) => {
    let total = 0;
    return [squad.id, counted.map(({ finishes }) => {
      const finish = finishes.find((candidate) => candidate.squadId === squad.id);
      total += finish === undefined ? 0 : pointsOf(profile, finish);
      return total;
    })];
  }));
}

/** Each squad's points, wins, podiums and counted contests over the contests given. */
function tallyCup(profile: PointsProfile, squads: readonly Squad[], counted: readonly SettledContest[]) {
  return squads.map((squad) => {
    const finishes = counted.flatMap(({ finishes: all }) => {
      const finish = all.find((candidate) => candidate.squadId === squad.id);
      return finish === undefined ? [] : [{ finish, points: pointsOf(profile, finish) }];
    });
    return {
      squadId: squad.id,
      squad,
      points: finishes.reduce((sum, row) => sum + row.points, 0),
      wins: finishes.filter((row) => row.finish.place === 1).length,
      podiums: finishes.filter((row) => podiumPlaceFor(row.finish.place) !== null).length,
      contestsCounted: finishes.length,
    };
  });
}
