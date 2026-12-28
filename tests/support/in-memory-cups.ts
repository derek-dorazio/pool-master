/**
 * An in-memory CupRepository (#841, #2036): the sport leagues' cup definitions and real Season
 * slots, cups, the contests of their Seasons, the ranked entries of those contests, their settled
 * finishes, the crowned cups' saved records and each league's points profile (#2035), held in plain
 * arrays so a service test can build a season and read it back.
 */
import type { CountableCupContest, CupContestFinish, CupCrownResult, CupCrowningRecord, CupKey, CupRepository, CupSeason, CupSeasonSlot, LeagueCupContest, LeagueRepository, OpenCupContest } from '@poolmaster/shared/db';
import {
  ContestStatus,
  ContestType,
  CupCoverage,
  CupName,
  CupStatus,
  SeasonScheduleState,
  squadContestFinishes,
  type ChampionshipProfile,
  type Cup,
  type CupDefinition,
  type League,
  type PointsProfile,
  type RankedContestEntry,
} from '@poolmaster/shared/domain';
import { buildLeague } from '../factories';
import { InMemoryCrownedCups } from './in-memory-crowned-cups';
import { ALL_CONTESTS_PROFILE, InMemoryPointsProfiles, STANDARD_PROFILE } from './points-profiles';

/** A contest as the cup reads it, with the league and Season it belongs to. */
export interface InMemoryCupContest extends OpenCupContest, Omit<CupKey, 'cupDefinitionId'> {}

/** A real Season slot, by its id and its Season's (sport league, year) key, as `findOpenCupsCoveringSlot` finds it. */
export interface InMemorySeasonSlot extends CupSeasonSlot {
  id: string;
  sportLeagueId: string;
  championshipYear: number;
}

/** A Season's id and whether its schedule is complete (#2644), by its (sport league, year) key; a Season not listed has said nothing. */
export interface InMemoryCupSeason extends Pick<CupSeason, 'sportLeagueId' | 'championshipYear' | 'scheduleState'> {
  id: string;
}

/** A Season cup of every slot that counts tiered and budget contests: what most tests need. */
export function seasonCupDefinition(sportLeagueId: string, overrides: Partial<CupDefinition> = {}): CupDefinition {
  return {
    id: `${sportLeagueId}-season-cup`,
    sportLeagueId,
    key: 'SEASON',
    coverage: CupCoverage.ALL_SLOTS,
    nameKind: CupName.SEASON,
    properName: null,
    slotDefinitionIds: [],
    contestTypes: [ContestType.TIERED, ContestType.BUDGET_PICK],
    ...overrides,
  };
}

export class InMemoryCups implements CupRepository {
  readonly definitions: CupDefinition[] = [];
  readonly seasonSlots: InMemorySeasonSlot[] = [];
  readonly seasons: InMemoryCupSeason[] = [];
  readonly cups: Cup[] = [];
  readonly contests: InMemoryCupContest[] = [];
  /** Entries with a frozen place, which `settle` writes finishes from. */
  readonly rankedEntries: Array<RankedContestEntry & { contestId: string }> = [];
  readonly finishes: CupContestFinish[] = [];
  /** What each crowning saved (#3971), as a crowned cup's pages read it. */
  readonly crownedCups: InMemoryCrownedCups;
  /** The sports leagues' names a crowning copies onto the cup; one not listed is named by its id. */
  readonly sportLeagueNames = new Map<string, string>();
  private readonly leagueRows = new Map<string, League>();
  private sequence = 0;

  constructor(crownedCups = new InMemoryCrownedCups()) {
    this.crownedCups = crownedCups;
  }

  /** The points profiles the leagues and crowned cups name. */
  readonly pointsProfiles = new InMemoryPointsProfiles();

  /** The leagues `addLeague` made, as the cup and championship services read them (#1176). */
  readonly leagues: Pick<LeagueRepository, 'findById'> = {
    findById: (id) => Promise.resolve(this.leagueRows.get(id) ?? null),
  };

  /** A league the services can read, on the Standard profile and All contests unless told otherwise; a profile not yet known is added. */
  addLeague(leagueId: string, profile: PointsProfile = STANDARD_PROFILE, cupName = 'Pool Cup', championshipProfile: ChampionshipProfile = ALL_CONTESTS_PROFILE): void {
    if (!this.pointsProfiles.profiles.some((known) => known.id === profile.id)) this.pointsProfiles.profiles.push(profile);
    this.pointsProfiles.leagueProfileIds.set(leagueId, profile.id);
    this.leagueRows.set(leagueId, buildLeague({ id: leagueId, cupName, platformPointsProfileId: profile.id, platformChampionshipProfileId: championshipProfile.id }));
  }

  async findDefinitions(sportLeagueIds: readonly string[]): Promise<CupDefinition[]> {
    return this.definitions.filter((definition) => sportLeagueIds.includes(definition.sportLeagueId));
  }

  /** The Season of the sports league and year, made with no stated schedule when it is not known yet; answers it. */
  season(sportLeagueId: string, championshipYear: number): InMemoryCupSeason {
    const known = this.seasons.find((each) => each.sportLeagueId === sportLeagueId && each.championshipYear === championshipYear);
    if (known !== undefined) return known;
    const season = { id: `${sportLeagueId}-${String(championshipYear)}`, sportLeagueId, championshipYear, scheduleState: null };
    this.seasons.push(season);
    return season;
  }

  /** States a Season's schedule complete (#2644), as its feed or a root admin does: an all-slots cup waits on it. */
  stateScheduleComplete(sportLeagueId: string, championshipYear: number): void {
    this.season(sportLeagueId, championshipYear).scheduleState = SeasonScheduleState.COMPLETE;
  }

  async findSeasons(seasons: ReadonlyArray<Pick<CupKey, 'sportLeagueId' | 'championshipYear'>>): Promise<CupSeason[]> {
    const keys = [...new Map(seasons.map((season) => [`${season.sportLeagueId}:${String(season.championshipYear)}`, season] as const)).values()];
    return keys.flatMap(({ sportLeagueId, championshipYear }) => {
      const slots = this.seasonSlots.filter((slot) => slot.sportLeagueId === sportLeagueId && slot.championshipYear === championshipYear);
      const season = this.seasons.find((each) => each.sportLeagueId === sportLeagueId && each.championshipYear === championshipYear);
      // A Season is known by its slots or its stated schedule; one with neither is not found.
      if (season === undefined && slots.length === 0) return [];
      return [{
        sportLeagueId,
        championshipYear,
        scheduleState: season?.scheduleState ?? null,
        slots: slots.map(({ slotDefinitionId, status, endsAt, lastDay, event }) => ({ slotDefinitionId, status, endsAt, lastDay, event })),
      }];
    });
  }

  async findOpenAllSlotsCupsOfSeason(sportLeagueSeasonId: string): Promise<Cup[]> {
    return this.openAllSlotsCupsOf(sportLeagueSeasonId);
  }

  async countOpenAllSlotsCupsOfSeason(sportLeagueSeasonId: string): Promise<number> {
    return this.openAllSlotsCupsOf(sportLeagueSeasonId).length;
  }

  private openAllSlotsCupsOf(sportLeagueSeasonId: string): Cup[] {
    const season = this.seasons.find((each) => each.id === sportLeagueSeasonId);
    if (season === undefined) return [];
    return this.cups.filter((cup) => cup.status === CupStatus.OPEN && cup.sportLeagueId === season.sportLeagueId && cup.championshipYear === season.championshipYear
      && this.definitions.find((definition) => definition.id === cup.cupDefinitionId)?.coverage === CupCoverage.ALL_SLOTS);
  }

  async findOpenCupsCoveringSlot(seasonSlotId: string): Promise<Cup[]> {
    const slot = this.seasonSlots.find((candidate) => candidate.id === seasonSlotId);
    if (slot === undefined) return [];
    return this.cups.filter((cup) => {
      const definition = this.definitions.find((candidate) => candidate.id === cup.cupDefinitionId);
      return cup.status === CupStatus.OPEN && cup.sportLeagueId === slot.sportLeagueId && cup.championshipYear === slot.championshipYear
        && definition !== undefined
        && (definition.coverage === CupCoverage.ALL_SLOTS || definition.slotDefinitionIds.includes(slot.slotDefinitionId));
    });
  }

  async findLeagueContest(contestId: string): Promise<LeagueCupContest | null> {
    const row = this.contests.find((contest) => contest.id === contestId);
    if (row === undefined) return null;
    const { leagueId, championshipYear, sportLeagueId, ...contest } = row;
    return { leagueId, championshipYear, sportLeagueId, contest };
  }

  async ensure(key: CupKey): Promise<Cup> {
    const existing = this.cups.find((cup) => sameKey(cup, key));
    if (existing) {
      return existing;
    }
    this.sequence += 1;
    const cup: Cup = {
      id: `cup-${this.sequence}`,
      ...key,
      status: CupStatus.OPEN,
      crownedAt: null,
      createdAt: new Date(Date.UTC(2026, 0, this.sequence)),
    };
    this.cups.push(cup);
    return cup;
  }

  async findById(id: string): Promise<Cup | null> {
    return this.cups.find((cup) => cup.id === id) ?? null;
  }

  async findByLeagueSeason(leagueId: string, championshipYear: number): Promise<Cup[]> {
    return this.cups.filter((cup) => cup.leagueId === leagueId && cup.championshipYear === championshipYear);
  }

  async findOpenByLeagueYear(leagueId: string, championshipYear: number): Promise<Cup[]> {
    return this.cups.filter((cup) => cup.leagueId === leagueId && cup.championshipYear === championshipYear && cup.status === CupStatus.OPEN);
  }

  async findOpenByLeague(leagueId: string): Promise<Cup[]> {
    return this.cups.filter((cup) => cup.leagueId === leagueId && cup.status === CupStatus.OPEN);
  }

  async findOpenCupYears(leagueId: string): Promise<number[]> {
    const years = this.contests
      .filter((contest) => contest.leagueId === leagueId && contest.status !== ContestStatus.DRAFT
        && this.cups.some((cup) => cup.leagueId === leagueId && cup.status === CupStatus.OPEN && cup.sportLeagueId === contest.sportLeagueId && cup.championshipYear === contest.championshipYear))
      .map((contest) => contest.championshipYear);
    return [...new Set(years)].sort((left, right) => right - left);
  }

  async findContestsOfSeasons(leagueId: string, seasons: ReadonlyArray<Pick<CupKey, 'championshipYear' | 'sportLeagueId'>>): Promise<LeagueCupContest[]> {
    return this.contests
      .filter((contest) => contest.leagueId === leagueId && contest.status !== ContestStatus.DRAFT
        && seasons.some((season) => season.sportLeagueId === contest.sportLeagueId && season.championshipYear === contest.championshipYear))
      .sort((left, right) => left.firstEventStartsAt.getTime() - right.firstEventStartsAt.getTime())
      .map(({ leagueId: league, championshipYear, sportLeagueId, ...contest }) => ({ leagueId: league, championshipYear, sportLeagueId, contest }));
  }

  async findCountableContestsOfSeasons(leagueId: string, seasons: ReadonlyArray<Pick<CupKey, 'championshipYear' | 'sportLeagueId'>>): Promise<Array<Pick<LeagueCupContest, 'championshipYear' | 'sportLeagueId'> & { contest: CountableCupContest }>> {
    return (await this.findContestsOfSeasons(leagueId, seasons)).map(({ championshipYear, sportLeagueId, contest: { name: _name, firstEventStartsAt: _firstEventStartsAt, ...contest } }) => ({ championshipYear, sportLeagueId, contest }));
  }

  /** Writes a contest's finishes as settlement does: from its ranked entries. */
  settle(contestId: string): void {
    const contest = this.contests.find((candidate) => candidate.id === contestId);
    if (contest === undefined) {
      throw new Error(`No contest ${contestId}`);
    }
    const entries = this.rankedEntries.filter((entry) => entry.contestId === contestId);
    this.finishes.push(...squadContestFinishes(entries).map((finish) => ({ ...finish, contestId })));
  }

  async findFinishes(contestIds: readonly string[]): Promise<CupContestFinish[]> {
    return this.finishes.filter((finish) => contestIds.includes(finish.contestId));
  }

  async crown(cupId: string, crowning: CupCrowningRecord): Promise<CupCrownResult> {
    const index = this.cups.findIndex((cup) => cup.id === cupId && cup.status === CupStatus.OPEN);
    if (index < 0) {
      return { status: 'notCrowned' };
    }
    const cup = this.cups[index];
    const crowned = { ...cup, status: CupStatus.CROWNED, crownedAt: crowning.crownedAt };
    this.pointsProfiles.frozenIds.add(crowning.pointsProfileId);
    this.cups[index] = crowned;
    const definition = this.definitions.find((candidate) => candidate.id === cup.cupDefinitionId);
    if (definition === undefined) throw new Error(`No definition ${cup.cupDefinitionId}`);
    this.crownedCups.records.push({
      leagueId: cup.leagueId,
      cup: {
        id: cupId,
        sportLeagueId: cup.sportLeagueId,
        championshipYear: cup.championshipYear,
        sportLeagueName: this.sportLeagueNames.get(cup.sportLeagueId) ?? cup.sportLeagueId,
        nameKind: definition.nameKind,
        properName: definition.properName,
      },
      crownedAt: crowning.crownedAt,
      standings: crowning.standings.map(({ cupId: _cupId, ...standing }) => standing),
      contests: crowning.contests.map((contest) => ({ ...contest, id: `saved-${contest.contestId}` })),
    });
    return { status: 'crowned', cup: crowned };
  }
}

function sameKey(left: CupKey, right: CupKey): boolean {
  return left.leagueId === right.leagueId && left.championshipYear === right.championshipYear && left.sportLeagueId === right.sportLeagueId
    && left.cupDefinitionId === right.cupDefinitionId;
}
