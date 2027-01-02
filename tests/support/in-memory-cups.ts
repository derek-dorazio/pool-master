/**
 * An in-memory CupRepository (#841, #2036): the sport leagues' cup definitions, cups, the crowned
 * cups' saved records and each league's points profile (#2035), held in plain arrays so a service
 * test can build a season and read it back. With it, what the cups ask of other owners (#3998), over
 * the same arrays: the Seasons and their real slots (`championshipSeasons`), the events on the slots
 * (`championshipEvents`), the contests (`cupContests`) and their settled finishes (`contestFinishes`).
 */
import { unexercised } from './unexercised';
import type { ChampionshipEventReader, ChampionshipSeasonReader, ContestFinishRepository, CountableCupContest, CupCountingRule, CupCrownResult, CupCrowningRecord, CupKey, CupRepository, CupSeason, CupSeasonSlot, LeagueRepository, OpenCupContest, SeasonIdentity } from '@poolmaster/shared/db';
import {
  ContestStatus,
  ContestType,
  CupCoverage,
  CupName,
  CupStatus,
  SeasonScheduleState,
  contestCountsInCup,
  squadContestFinishes,
  type ChampionshipProfile,
  type ContestSquadFinish,
  type Cup,
  type CupDefinition,
  type EventNameFields,
  type League,
  type PointsProfile,
  type RankedContestEntry,
} from '@poolmaster/shared/domain';
import type { CupContests } from '../../packages/core-api/src/modules/cups/cup-contests';
import { buildLeague } from '../factories';
import { InMemoryCrownedCups } from './in-memory-crowned-cups';
import { ALL_CONTESTS_PROFILE, InMemoryPointsProfiles, STANDARD_PROFILE } from './points-profiles';

/** A Season by its sports league and year, which the tests name it by; `inMemorySeasonId` is its id. */
export interface InMemorySeasonKey {
  sportLeagueId: string;
  championshipYear: number;
}

/** The id the fake gives a sports league's Season of a year. */
export function inMemorySeasonId({ sportLeagueId, championshipYear }: InMemorySeasonKey): string {
  return `${sportLeagueId}-${String(championshipYear)}`;
}

/** A contest as the cup reads it, with the league and Season it belongs to. */
export interface InMemoryCupContest extends Omit<OpenCupContest, 'sportLeagueSeasonId'>, InMemorySeasonKey {
  leagueId: string;
}

/** A real Season slot of its Season, with the name of the event that plays it; null while it has none. */
export interface InMemorySeasonSlot extends CupSeasonSlot, InMemorySeasonKey {
  event: EventNameFields | null;
}

/** A Season and whether its schedule is complete (#2644); null while no source has said. */
export interface InMemoryCupSeason extends InMemorySeasonKey, Pick<CupSeason, 'scheduleState'> {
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
  readonly finishes: ContestSquadFinish[] = [];
  /** What each crowning saved (#3971), as a crowned cup's pages read it. */
  readonly crownedCups: InMemoryCrownedCups;
  /** The sports leagues' names; one not listed is named by its id. */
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

  countOfSportLeague = unexercised('CupRepository.countOfSportLeague');

  async findDefinitions(ids: readonly string[]): Promise<CupDefinition[]> {
    return this.definitions.filter((definition) => ids.includes(definition.id));
  }

  async findDefinitionsOfSeason(sportLeagueSeasonId: string): Promise<CupDefinition[]> {
    const season = this.seasonById(sportLeagueSeasonId);
    return this.definitions.filter((definition) => definition.sportLeagueId === season?.sportLeagueId);
  }

  async findCountingRules(leagueId: string, championshipYears: readonly number[]): Promise<CupCountingRule[]> {
    return this.cups
      .filter((cup) => cup.leagueId === leagueId && championshipYears.includes(this.yearOf(cup)))
      .map((cup) => ({ sportLeagueSeasonId: cup.sportLeagueSeasonId, definition: this.definitionOf(cup) }));
  }

  /** The Season of the sports league and year, made with no stated schedule when it is not known yet; answers it. */
  season(sportLeagueId: string, championshipYear: number): InMemoryCupSeason {
    const known = this.seasons.find((each) => each.id === inMemorySeasonId({ sportLeagueId, championshipYear }));
    if (known !== undefined) return known;
    const season = { id: inMemorySeasonId({ sportLeagueId, championshipYear }), sportLeagueId, championshipYear, scheduleState: null };
    this.seasons.push(season);
    return season;
  }

  /** A Season a test made, or one a contest or slot it added is in; undefined for none. */
  private seasonById(id: string): InMemoryCupSeason | undefined {
    const known = this.seasons.find((each) => each.id === id);
    if (known !== undefined) return known;
    const named = [...this.contests, ...this.seasonSlots].find((row) => inMemorySeasonId(row) === id);
    return named === undefined ? undefined : this.season(named.sportLeagueId, named.championshipYear);
  }

  private yearOf(cup: Cup): number {
    const season = this.seasonById(cup.sportLeagueSeasonId);
    if (season === undefined) throw new Error(`No Season ${cup.sportLeagueSeasonId}`);
    return season.championshipYear;
  }

  private definitionOf(cup: Cup): CupDefinition {
    const definition = this.definitions.find((candidate) => candidate.id === cup.cupDefinitionId);
    if (definition === undefined) throw new Error(`No definition ${cup.cupDefinitionId}`);
    return definition;
  }

  /** States a Season's schedule complete (#2644), as its feed or a root admin does: an all-slots cup waits on it. */
  stateScheduleComplete(sportLeagueId: string, championshipYear: number): void {
    this.season(sportLeagueId, championshipYear).scheduleState = SeasonScheduleState.COMPLETE;
  }

  /** The Seasons the cups are in, as the sport catalog answers them. */
  readonly championshipSeasons: Pick<ChampionshipSeasonReader, 'findIdentities' | 'findCupSeasons'> = {
    findIdentities: async (sportLeagueSeasonIds) => new Map(sportLeagueSeasonIds.flatMap((id): Array<[string, SeasonIdentity]> => {
      const season = this.seasonById(id);
      if (season === undefined) return [];
      const { sportLeagueId, championshipYear } = season;
      return [[id, { id, name: String(championshipYear), championshipYear, sportLeagueId, sportLeagueName: this.sportLeagueNames.get(sportLeagueId) ?? sportLeagueId }]];
    })),
    findCupSeasons: async (sportLeagueSeasonIds) => [...new Set(sportLeagueSeasonIds)].flatMap((id): CupSeason[] => {
      const season = this.seasonById(id);
      if (season === undefined) return [];
      return [{
        sportLeagueSeasonId: id,
        scheduleState: season.scheduleState,
        slots: this.seasonSlots
          .filter((slot) => inMemorySeasonId(slot) === id)
          .map(({ id: slotId, slotDefinitionId, status, endsAt, lastDay }) => ({ id: slotId, slotDefinitionId, status, endsAt, lastDay })),
      }];
    }),
  };

  /** The events on the slots, as the events' owner names them. */
  readonly championshipEvents: Pick<ChampionshipEventReader, 'findNamesOnSlots'> = {
    findNamesOnSlots: async (seasonSlotIds) => new Map(this.seasonSlots
      .filter((slot) => seasonSlotIds.includes(slot.id))
      .flatMap(({ id, event }) => (event === null ? [] : [[id, { sportEventId: `event-${id}`, name: event }] as const]))),
  };

  /** Every finish `settle` wrote or a test added, as the championship's owner answers them. */
  readonly contestFinishes: Pick<ContestFinishRepository, 'findOfContests'> = {
    findOfContests: async (contestIds) => this.finishes
      .filter((finish) => contestIds.includes(finish.contestId))
      .sort((left, right) => left.place - right.place || (left.squadId < right.squadId ? -1 : 1)),
  };

  /** The contests as the cups count them. */
  readonly cupContests: Pick<CupContests, 'findContest' | 'findCountable' | 'findListed' | 'findIdsCountedInCups'> = {
    findContest: async (contestId) => {
      const row = this.contests.find((contest) => contest.id === contestId);
      return row === undefined ? null : { ...countableOf(row), leagueId: row.leagueId };
    },
    findCountable: async (leagueId, sportLeagueSeasonIds) => this.contestsOf(leagueId, sportLeagueSeasonIds).map(countableOf),
    findListed: async (leagueId, sportLeagueSeasonIds) => this.contestsOf(leagueId, sportLeagueSeasonIds)
      .sort((left, right) => left.firstEventStartsAt.getTime() - right.firstEventStartsAt.getTime() || left.id.localeCompare(right.id))
      .map((row) => ({ ...countableOf(row), firstEventStartsAt: row.firstEventStartsAt })),
    findIdsCountedInCups: async (leagueId, championshipYears) => {
      const rules = await this.findCountingRules(leagueId, championshipYears);
      return new Set(this.contestsOf(leagueId, rules.map((rule) => rule.sportLeagueSeasonId))
        .filter((contest) => rules.some((rule) => rule.sportLeagueSeasonId === inMemorySeasonId(contest) && contestCountsInCup(contest, rule.definition)))
        .map((contest) => contest.id));
    },
  };

  /** The league's contests of the Seasons, drafts left out. */
  private contestsOf(leagueId: string, sportLeagueSeasonIds: readonly string[]): InMemoryCupContest[] {
    return this.contests.filter((contest) => contest.leagueId === leagueId && contest.status !== ContestStatus.DRAFT && sportLeagueSeasonIds.includes(inMemorySeasonId(contest)));
  }

  async findOpenAllSlotsCupsOfSeason(sportLeagueSeasonId: string): Promise<Cup[]> {
    return this.openAllSlotsCupsOf(sportLeagueSeasonId);
  }

  async countOpenAllSlotsCupsOfSeason(sportLeagueSeasonId: string): Promise<number> {
    return this.openAllSlotsCupsOf(sportLeagueSeasonId).length;
  }

  private openAllSlotsCupsOf(sportLeagueSeasonId: string): Cup[] {
    return this.cups.filter((cup) => cup.status === CupStatus.OPEN && cup.sportLeagueSeasonId === sportLeagueSeasonId && this.definitionOf(cup).coverage === CupCoverage.ALL_SLOTS);
  }

  async findOpenCupsCoveringSlot(seasonSlotId: string): Promise<Cup[]> {
    const slot = this.seasonSlots.find((candidate) => candidate.id === seasonSlotId);
    if (slot === undefined) return [];
    return this.cups.filter((cup) => {
      const definition = this.definitionOf(cup);
      return cup.status === CupStatus.OPEN && cup.sportLeagueSeasonId === inMemorySeasonId(slot)
        && (definition.coverage === CupCoverage.ALL_SLOTS || definition.slotDefinitionIds.includes(slot.slotDefinitionId));
    });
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

  async findByLeagueSeason(leagueId: string, sportLeagueSeasonId: string): Promise<Cup[]> {
    return this.cups.filter((cup) => cup.leagueId === leagueId && cup.sportLeagueSeasonId === sportLeagueSeasonId);
  }

  async findOpenByLeagueYear(leagueId: string, championshipYear: number): Promise<Cup[]> {
    return this.cups.filter((cup) => cup.leagueId === leagueId && this.yearOf(cup) === championshipYear && cup.status === CupStatus.OPEN);
  }

  async countOpenByLeagueYear(leagueId: string, championshipYear: number): Promise<number> {
    return (await this.findOpenByLeagueYear(leagueId, championshipYear)).length;
  }

  async findOpenByLeague(leagueId: string): Promise<Cup[]> {
    return this.cups.filter((cup) => cup.leagueId === leagueId && cup.status === CupStatus.OPEN);
  }

  /** A league delete's write, which no test makes through this world. */
  deleteAllOfLeague = unexercised('CupRepository.deleteAllOfLeague');

  /** Writes a contest's finishes as settlement does: from its ranked entries. */
  settle(contestId: string): void {
    const contest = this.contests.find((candidate) => candidate.id === contestId);
    if (contest === undefined) {
      throw new Error(`No contest ${contestId}`);
    }
    const entries = this.rankedEntries.filter((entry) => entry.contestId === contestId);
    // A Re-settle replaces the finishes settled before.
    this.finishes.splice(0, this.finishes.length, ...this.finishes.filter((finish) => finish.contestId !== contestId));
    this.finishes.push(...squadContestFinishes(entries).map((finish) => ({ ...finish, contestId, leagueId: contest.leagueId, championshipYear: contest.championshipYear })));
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
    const definition = this.definitionOf(cup);
    this.crownedCups.records.push({
      leagueId: cup.leagueId,
      cup: {
        id: cupId,
        sportLeagueId: cup.sportLeagueId,
        championshipYear: crowning.championshipYear,
        sportLeagueName: crowning.sportLeagueName,
        nameKind: definition.nameKind,
        properName: definition.properName,
      },
      crownedAt: crowning.crownedAt,
      pointsProfileId: crowning.pointsProfileId,
      standings: crowning.standings.map(({ cupId: _cupId, ...standing }) => standing),
      contests: crowning.contests.map((contest) => ({ ...contest, id: `saved-${contest.contestId}` })),
    });
    return { status: 'crowned', cup: crowned };
  }

  async countSavedStandingsOfSquad(squadId: string): Promise<number> {
    return this.crownedCups.records.flatMap((record) => record.standings).filter((standing) => standing.squadId === squadId).length;
  }
}

function countableOf(row: InMemoryCupContest): CountableCupContest {
  const { id, name, status, contestType, countsInCups, slotDefinitionIds, completedAt } = row;
  return { id, sportLeagueSeasonId: inMemorySeasonId(row), name, status, contestType, countsInCups, slotDefinitionIds, completedAt };
}

function sameKey(left: CupKey, right: CupKey): boolean {
  return left.leagueId === right.leagueId && left.sportLeagueSeasonId === right.sportLeagueSeasonId && left.cupDefinitionId === right.cupDefinitionId;
}
