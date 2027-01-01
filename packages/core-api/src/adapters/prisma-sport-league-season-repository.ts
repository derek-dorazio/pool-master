/**
 * Prisma adapter for a sport league's Seasons (#2003): what the events sync reads of them, and the
 * daily current-Season recompute's reads and writes, and its slots as an event create reads them.
 * Seasons are added by migration, so nothing here creates one; a labelled test slot is added here
 * (#2004).
 */
import { Prisma, PrismaSlotProviderMatchType, PrismaStartPrecision } from '@prisma/client';
import { SYNCED_LEAGUE } from './prisma-synced-event';
import type { RowLocks } from './row-locks';
import { lockOf, notLockedWhere, sameLockGroups } from './prisma-lock';
import type {
  CoverableSeasonSlotRow,
  CurrentSeasonSlotRow,
  NameMatchedSlotsRecord,
  SeasonSlotGameChoices,
  SeasonSlotWindowTarget,
  SeasonSlotStartFacts,
  MappingSessionTypes,
  AdminOverrideSyncEffectWriter,
  BackgroundJobRepository,
  ChampionshipYearRepository,
  ProviderSyncFindingRepository,
  SeasonSlotStartWrite,
  ListedSeasonSlot,
  SeasonSlotLockKind, SeasonSlotName, SetChoiceSeasonSlot,
  SeasonSlotInSeason,
  OpenWeekSlot, RatingWindowSlot,
  SyncSlotRow,
  TestSyncSlotRow,
  TimedStartSlotRow,
  WeekPollSlotRow,
  TestSlotFacts,
  SportLeagueCurrentSeasonFacts,
  SportLeagueSeasonRepository,
  SportLeagueSlotStart,
  WatchedSeasonSlot,
  SyncedSlotsRecord,
  SyncedSlotsWritten,
  SeasonSlotDates,
  SlotLockFacts,
  SlotLockWrites,
  SyncableSportLeagueSeason,
  FirstGameCompetition,
  TestSeasonSlotCreate,
  TestSlotCreateResult,
  NextSeasonCreate,
  NextSeasonCreateOutcome,
  NextSeasonFacts,
  SeasonProviderIdAdd,
  SeasonProviderIdAddOutcome,
  SeasonNamedAtProvider,
  SeasonProviderIdRow,
  SeasonProviderIdFacts,
  SeasonProviderIdLookup,
  SeasonScheduleStateFacts,
  SeasonScheduleStateWrite,
  SlotKindDefinitionReader,
} from '@poolmaster/shared/db';
import { dayOnlySlotsDueInBand, seasonSlotNotDueWhere } from './prisma-season-slot-started';
import { kindMappingIdOf, kindMappingOf, kindSyncSelect, syncingFrom } from './prisma-sync-provider';
import { calendarWeek, NOT_OVER_SEASON_SLOT_STATUSES, SlotKind, ProviderSyncKind, ratingWindowSeasonIds, ProviderSyncFindingKind, type BackgroundJobRequest, type CompetitionFormat, type SlotWindow, SlotWindowStatus, type SlotWindowStatusMove, type ParticipantType, atMostOne, isSlotStatusSettled, type ProviderDateSpan, type SportLeagueSeason, SeasonSlotStatus, StartPrecision, type StartWithPrecision, SeasonScheduleState } from '@poolmaster/shared/domain';
import { LISTED_SLOT_SELECT, SEASON_SLOT_SELECT, toSeasonSlot, type SeasonSlotRow } from './season-slot-select';
import { slotPlaceOf } from './slot-place-select';
import { createSeasonSlot, createSeasonSlots, moveSlotWindowStatus, updateSeasonSlot, updateSeasonSlotsWhere, writeSlotWindow } from './season-slot-status';
import { createSeasonCompetitions, createSeasonPhases, updateSeasonCompetitionsWhere } from './season-competition-status';
import type { WithoutStatus } from './without-status';
import { memoizedReadGroups, ReadMemoKey } from '../core/request-read-memo';
import { mayFailOnConstraint } from '../core/unit-of-work';
import { readSeasonDateWindow } from './prisma-slot-provider-place';
import type { ClientFor, TransactionClientFor } from '../composition/model-owners';
import { copyPlayInLinks } from './prisma-play-in-link-copy';

/** A Season slot not finished yet: neither completed nor cancelled (`isSlotStatusSettled`). */
const UNFINISHED_SLOT_STATUSES = Object.values(SeasonSlotStatus).filter((status) => !isSlotStatusSettled(status));

const SEASON_SELECT = { id: true, sportLeagueId: true, name: true, championshipYear: true, startsAt: true, endsAt: true } as const;
const SLOT_IN_SEASON_SELECT = {
  ...SEASON_SLOT_SELECT,
  sportLeagueId: true,
  sportLeagueSeasonId: true,
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotSelect;

function toSlotInSeason(row: Prisma.SportLeagueSeasonCompetitionSlotGetPayload<{ select: typeof SLOT_IN_SEASON_SELECT }>): SeasonSlotInSeason {
  const { sportLeagueId, sportLeagueSeasonId, ...slot } = row;
  return { slot: toSeasonSlot(slot), sportLeagueId, sportLeagueSeasonId };
}

/** The session types a provider mapping plays as Rounds. */
const SESSION_TYPES_SELECT = {
  providerLeagueId: true,
  sessionTypes: { select: { providerSessionType: true }, orderBy: { providerSessionType: 'asc' } },
} as const satisfies Prisma.SportLeagueProviderMappingSelect;

function toMappingSessionTypes(row: Prisma.SportLeagueProviderMappingGetPayload<{ select: typeof SESSION_TYPES_SELECT }>): MappingSessionTypes {
  return { providerLeagueId: row.providerLeagueId, sessionTypes: row.sessionTypes.map((type) => type.providerSessionType) };
}

/** A sync's confirming of a guessed window once the slot's games arrive. */
const CONFIRM_WINDOW: SlotWindowStatusMove<typeof SlotWindowStatus.CONFIRMED> = { from: [SlotWindowStatus.TENTATIVE], to: SlotWindowStatus.CONFIRMED };

/** A Season read with its ids at one provider mapping, which holds one at most for it. */
function toSyncableSeason({ providerMappings, ...season }: SportLeagueSeason & { providerMappings: ReadonlyArray<{ providerSeasonId: string }> }): SyncableSportLeagueSeason {
  return { ...season, providerSeasonId: providerMappings.at(0)?.providerSeasonId ?? null };
}

/** A slot's competition, as the events sync groups and names its events by. */
const SYNC_COMPETITION_SELECT = { name: true, eventGrouping: true } as const satisfies Prisma.SportLeagueCompetitionSelect;

/** What the events sync reads of any slot, a test slot's whole answer. */
const TEST_SYNC_SLOT_SELECT = {
  id: true,
  sportLeagueId: true,
  sportLeagueCompetitionSlotId: true,
  sportLeagueSeasonCompetitionId: true,
  seasonCompetition: { select: { competition: { select: SYNC_COMPETITION_SELECT } } },
  startsAt: true,
  startsAtPrecision: true,
  endsAt: true,
  endsAtPrecision: true,
  status: true,
  definition: { select: { key: true, name: true, slotKind: true, matchFormat: true, weekNumber: true } },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotSelect;

/** A Season of the league of a provider mapping whose provider names our own keys (`Provider.namesOurKeys`), the only one whose feed reaches a test slot (#3290). */
const inLeagueAtOurKeys = (sportLeagueProviderMappingId: string) => ({
  season: { sportLeague: { sportLeagueProviderMappings: { some: { id: sportLeagueProviderMappingId, providerLeague: { provider: { namesOurKeys: true } } } } } },
}) satisfies Prisma.SportLeagueSeasonCompetitionSlotWhereInput;

function toTestSyncSlotRow(row: Prisma.SportLeagueSeasonCompetitionSlotGetPayload<{ select: typeof TEST_SYNC_SLOT_SELECT }>): TestSyncSlotRow {
  return {
    seasonSlotId: row.id,
    sportLeagueId: row.sportLeagueId,
    slotDefinitionId: row.sportLeagueCompetitionSlotId,
    key: row.definition.key,
    slotKind: row.definition.slotKind,
    slotName: row.definition.name,
    matchFormat: row.definition.matchFormat,
    status: row.status,
    startsAt: row.startsAt,
    startsAtPrecision: row.startsAtPrecision,
    endsAt: row.endsAt,
    endsAtPrecision: row.endsAtPrecision,
    seasonCompetitionId: row.sportLeagueSeasonCompetitionId,
    competitionName: row.seasonCompetition.competition.name,
    competitionGrouping: row.seasonCompetition.competition.eventGrouping,
  };
}

/** Other owners' named writes, which a Season's own writes make in the same unit of work. */
export interface SeasonWriterDeps {
  /** The Season's row lock, the first step of a unit that writes its slots or events. */
  readonly locks: Pick<RowLocks, 'sportLeagueSeason'>;
  readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>;
  /** What a feed's write of a schedule state or a slot's start does to the root admins' overrides it met. */
  readonly overrideSyncEffects: AdminOverrideSyncEffectWriter;
  /** The findings a Season's write answers: a schedule not complete, a next Season missing. */
  readonly findings: Pick<ProviderSyncFindingRepository, 'resolveOpenOfSeason' | 'resolveOpenOfLeagues'>;
  /** The championship year a new Season names. */
  readonly championshipYears: Pick<ChampionshipYearRepository, 'ensure'>;
  /** What each slot kind is: which take a weekly poll, and what a slot answered is of (#4515). */
  readonly slotKinds: SlotKindDefinitionReader;
}

export class PrismaSportLeagueSeasonRepository implements SportLeagueSeasonRepository {
  constructor(private readonly prisma: ClientFor<'sportCatalog'>, private readonly deps: SeasonWriterDeps) {}

  async findEventsProviderLeagueIdOfSeason(sportLeagueSeasonId: string): Promise<string | null> {
    const season = await this.prisma.sportLeagueSeason.findUnique({
      where: { id: sportLeagueSeasonId },
      select: { sportLeague: { select: { syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { providerLeagueId: true }) } } },
    });
    return season === null ? null : kindMappingOf(season.sportLeague.syncProviders)?.providerLeagueId ?? null;
  }

  /**
   * Cases:
   * - a Season of the league: its name, state and unfinished real slots (test slots left out)
   * - a Season of another league, or none: `season` null
   * - no such league: null
   */
  async findScheduleStateFacts(sportLeagueId: string, sportLeagueSeasonId: string): Promise<SeasonScheduleStateFacts | null> {
    const [league, season, unfinishedSlotCount] = await Promise.all([
      this.prisma.sportLeague.findUnique({ where: { id: sportLeagueId }, select: { id: true } }),
      this.prisma.sportLeagueSeason.findUnique({ where: { id: sportLeagueSeasonId, sportLeagueId }, select: { name: true, scheduleState: true } }),
      this.prisma.sportLeagueSeasonCompetitionSlot.count({ where: { sportLeagueId, sportLeagueSeasonId, isTestData: false, status: { in: UNFINISHED_SLOT_STATUSES } } }),
    ]);
    if (league === null) return null;
    return { season: season === null ? null : { name: season.name, scheduleState: season.scheduleState, unfinishedSlotCount } };
  }

  async findScheduleStates(sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, SeasonScheduleState | null>> {
    if (sportLeagueSeasonIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeason.findMany({ where: { id: { in: [...sportLeagueSeasonIds] } }, select: { id: true, scheduleState: true } });
    return new Map(rows.map((row) => [row.id, row.scheduleState] as const));
  }

  async writeScheduleState({ sportLeagueSeasonId, scheduleState, enterableFacts }: SeasonScheduleStateWrite, jobs: readonly BackgroundJobRequest[]): Promise<void> {
    await this.prisma.sportLeagueSeason.update({ where: { id: sportLeagueSeasonId }, data: { scheduleState }, select: { id: true } });
    // A feed's write changes the standing override of the value in the same unit of work (#3281).
    await this.deps.overrideSyncEffects.applySyncEffects(enterableFacts.overrideEffects, enterableFacts.at);
    // A schedule stated complete resolves the Season's SEASON_SCHEDULE_NOT_COMPLETE in the same write (#2644).
    if (scheduleState === SeasonScheduleState.COMPLETE) await this.deps.findings.resolveOpenOfSeason({ kind: ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE, sportLeagueSeasonId }, enterableFacts.at);
    if (jobs.length > 0) await this.deps.jobQueue.enqueueAll(jobs);
  }

  async findListedSlots(seasonSlotIds: readonly string[]): Promise<ListedSeasonSlot[]> {
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: [...new Set(seasonSlotIds)] } }, select: LISTED_SLOT_SELECT });
    return rows.map(({ definition, eventSlot, ...slot }) => ({
      ...slot,
      key: definition.key,
      slotKind: definition.slotKind,
      weekNumber: definition.weekNumber,
      ...slotPlaceOf(definition),
      sportEventId: eventSlot?.sportEventId ?? null,
    }));
  }

  async findLeagueOfSeason(sportLeagueSeasonId: string): Promise<{ sportLeagueId: string; participantType: ParticipantType } | null> {
    const season = await this.prisma.sportLeagueSeason.findUnique({
      where: { id: sportLeagueSeasonId },
      select: { sportLeague: { select: { id: true, participantType: true } } },
    });
    return season === null ? null : { sportLeagueId: season.sportLeague.id, participantType: season.sportLeague.participantType };
  }

  async findForSync(sportLeagueId: string, sportLeagueProviderMappingId: string): Promise<SyncableSportLeagueSeason[]> {
    const rows = await this.prisma.sportLeagueSeason.findMany({
      where: { sportLeagueId },
      select: {
        ...SEASON_SELECT,
        providerMappings: { where: { sportLeagueProviderMappingId }, select: { providerSeasonId: true } },
      },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toSyncableSeason);
  }

  async findSeasonForSync({ sportLeagueId, sportLeagueSeasonId }: { sportLeagueId: string; sportLeagueSeasonId: string }, sportLeagueProviderMappingId: string): Promise<SyncableSportLeagueSeason | null> {
    const row = await this.prisma.sportLeagueSeason.findUnique({
      where: { id: sportLeagueSeasonId, sportLeagueId },
      select: {
        ...SEASON_SELECT,
        providerMappings: { where: { sportLeagueProviderMappingId }, select: { providerSeasonId: true } },
      },
    });
    return row === null ? null : toSyncableSeason(row);
  }

  async findCompetitionsAwaitingFirstGame(sportLeagueId: string, sportLeagueProviderMappingId: string): Promise<FirstGameCompetition[]> {
    const league = await this.prisma.sportLeague.findUnique({
      where: { id: sportLeagueId },
      select: { currentSeasonId: true, seasons: { select: { id: true }, orderBy: { championshipYear: 'desc' } } },
    });
    // A league with no current Season has no rating window, so nothing is read.
    if (league?.currentSeasonId == null) return [];
    const seasonIds = ratingWindowSeasonIds(league.seasons, league.currentSeasonId);
    if (seasonIds.length === 0) return [];
    const byWeek = { sportLeagueProviderMappingId, matchType: PrismaSlotProviderMatchType.CALENDAR_WEEK };
    const competitions = await this.prisma.sportLeagueSeasonCompetition.findMany({
      // Joined, so the database reads one slot of each competition rather than every week (#4205).
      relationLoadStrategy: 'join',
      where: {
        sportLeagueSeasonId: { in: seasonIds },
        firstGameAt: null,
        competition: { slots: { some: { providerMappings: { some: byWeek } } } },
        season: { providerMappings: { some: { sportLeagueProviderMappingId } } },
      },
      select: {
        id: true,
        sportLeagueSeasonId: true,
        season: { select: { startsAt: true, providerMappings: { where: { sportLeagueProviderMappingId }, select: { providerSeasonId: true } } } },
        // Week 1: the competition's real Season slot of the lowest week a calendar-week mapping matches.
        slots: {
          where: { isTestData: false, definition: { weekNumber: { not: null }, providerMappings: { some: byWeek } } },
          select: { id: true },
          orderBy: [{ definition: { weekNumber: 'asc' } }, { id: 'asc' }],
          take: 1,
        },
      },
      orderBy: { id: 'asc' },
    });
    return competitions.flatMap((competition) => {
      const providerSeasonId = competition.season.providerMappings.at(0)?.providerSeasonId;
      // The read's one slot (`take: 1`), of the competition's lowest calendar week.
      const weekOne = atMostOne(competition.slots, 'week-one slot');
      return providerSeasonId === undefined || weekOne === undefined ? [] : [{
        sportLeagueSeasonCompetitionId: competition.id,
        sportLeagueSeasonId: competition.sportLeagueSeasonId,
        providerSeasonId,
        seasonStartsAt: competition.season.startsAt,
        weekOneSeasonSlotId: weekOne.id,
      }];
    });
  }

  findDateWindowSpan(sportLeagueProviderMappingId: string, providerSeasonId: string): Promise<ProviderDateSpan | null> {
    return readSeasonDateWindow(this.prisma, sportLeagueProviderMappingId, providerSeasonId);
  }

  async recordFirstGame(sportLeagueSeasonCompetitionId: string, firstGameAt: Date): Promise<boolean> {
    // Written once (Write: ONCE): a first game already read stands.
    const { count } = await updateSeasonCompetitionsWhere(this.prisma, { id: sportLeagueSeasonCompetitionId, firstGameAt: null }, { firstGameAt });
    return count > 0;
  }

  async findCurrentSeasonFacts(now: Date): Promise<SportLeagueCurrentSeasonFacts[]> {
    return this.currentSeasonFactsOf({}, now);
  }

  async findCurrentSeasonFactsOfLeague(sportLeagueId: string, now: Date): Promise<SportLeagueCurrentSeasonFacts | null> {
    return (await this.currentSeasonFactsOf({ id: sportLeagueId }, now)).at(0) ?? null;
  }

  /**
   * The current-Season facts of the leagues `leagues` selects, each caller passing its fixed shape.
   * Due: a Season still to start becomes current once the sync has made an event in it (`currentSeasonOf`).
   */
  private async currentSeasonFactsOf(leagues: Prisma.SportLeagueWhereInput, now: Date): Promise<SportLeagueCurrentSeasonFacts[]> {
    const leagueRows = await this.prisma.sportLeague.findMany({ where: leagues, select: { id: true, currentSeasonId: true }, orderBy: { id: 'asc' } });
    // The leagues' Seasons by their league, through the index that leads with it.
    const ofLeagues = { sportLeagueId: { in: leagueRows.map((league) => league.id) } };
    const [seasons, synced] = await Promise.all([
      this.prisma.sportLeagueSeason.findMany({ where: ofLeagues, select: { id: true, sportLeagueId: true, startsAt: true, endsAt: true } }),
      // A Season ahead of now the sync has made an event in: one with a provider id (#2004), asked
      // of each Season still to start, never of the events of Seasons begun or over (#3752).
      this.prisma.sportLeagueSeason.findMany({
        where: { ...ofLeagues, startsAt: { gt: now }, sportEvents: { some: { providerMappings: { some: {} } } } },
        select: { id: true },
      }),
    ]);
    const withSyncedEvent = new Set(synced.map((season) => season.id));
    return leagueRows.map((league) => ({
      sportLeagueId: league.id,
      currentSeasonId: league.currentSeasonId,
      seasons: seasons
        .filter((season) => season.sportLeagueId === league.id)
        .map((season) => ({ id: season.id, startsAt: season.startsAt, endsAt: season.endsAt, hasSyncedEvent: withSyncedEvent.has(season.id) })),
    }));
  }

  async setCurrentSeasons(changes: ReadonlyArray<{ sportLeagueId: string; currentSeasonId: string | null }>): Promise<void> {
    if (changes.length === 0) return;
    // poolmaster-allow-query-in-loop: one update per league whose current Season moved, each to its own value; a handful a day, at a Season's turn (waits on #2836)
    await this.prisma.$transaction(changes.map((change) => this.prisma.sportLeague.update({
      where: { id: change.sportLeagueId },
      data: { currentSeasonId: change.currentSeasonId },
      select: { id: true },
    })));
  }

  async findNextSeasonFacts(sportLeagueId: string): Promise<NextSeasonFacts | null> {
    const league = await this.prisma.sportLeague.findUnique({
      where: { id: sportLeagueId },
      select: { id: true, name: true, syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { id: true, providerLeagueId: true }) },
      relationLoadStrategy: 'join',
    });
    if (league === null) return null;
    const eventsMapping = kindMappingOf(league.syncProviders);
    const seasons = await this.prisma.sportLeagueSeason.findMany({
      where: { sportLeagueId },
      select: {
        id: true, name: true, championshipYear: true, startsAt: true, endsAt: true,
        // The id the mapping the league's events sync reads gives it (#3288): none when the events are not synced.
        providerMappings: { where: { sportLeagueProviderMapping: { syncKinds: { some: { sportLeagueId, syncKind: ProviderSyncKind.EVENTS } } } }, select: { providerSeasonId: true } },
      },
      orderBy: [{ startsAt: 'desc' }, { id: 'asc' }],
    });
    return {
      sportLeagueId: league.id,
      sportLeagueName: league.name,
      eventsMapping,
      seasons: seasons.map((season) => ({
        id: season.id,
        name: season.name,
        championshipYear: season.championshipYear,
        startsAt: season.startsAt,
        endsAt: season.endsAt,
        providerSeasonId: eventsMapping === null ? null : season.providerMappings[0]?.providerSeasonId ?? null,
      })),
    };
  }

  async createNextSeason(input: NextSeasonCreate, jobs: readonly BackgroundJobRequest[]): Promise<NextSeasonCreateOutcome> {
    const { id: sportLeagueSeasonId, sportLeagueId, sportLeagueProviderMappingId } = input;
    try {
      await mayFailOnConstraint(() => this.prisma.$transaction(async (tx) => {
        // The year the Season counts for gets its ChampionshipYear row with the first Season that
        // names it (#2666); a year another league's Season named already keeps its row.
        await this.deps.championshipYears.ensure(input.championshipYear);
        await tx.sportLeagueSeason.create({
          data: { id: sportLeagueSeasonId, sportLeagueId, name: input.name, championshipYear: input.championshipYear, startsAt: input.startsAt, endsAt: input.endsAt },
          select: { id: true },
        });
        await tx.sportLeagueSeasonProviderMapping.create({
          data: { sportLeagueId, sportLeagueSeasonId, sportLeagueProviderMappingId, providerSeasonId: input.providerSeasonId },
          select: { id: true },
        });
        const [phases, competitions, definitions] = await Promise.all([
          tx.sportLeaguePhase.findMany({ where: { sportLeagueId }, select: { id: true } }),
          tx.sportLeagueCompetition.findMany({ where: { sportLeagueId }, select: { id: true, sportLeaguePhaseId: true } }),
          // A definition the mapping places by tournament name gets its Season slot from the sync,
          // once a tournament's name matches it (#2011), as every migrated Season has it.
          tx.sportLeagueCompetitionSlot.findMany({
            where: { sportLeagueId, NOT: { providerMappings: { some: { sportLeagueProviderMappingId, matchType: PrismaSlotProviderMatchType.NAME_PATTERN } } } },
            select: SLOT_DEFINITION_COPY_SELECT,
          }),
        ]);
        await createSeasonPhases(tx, phases.map((phase) => ({ sportLeagueId, sportLeagueSeasonId, sportLeaguePhaseId: phase.id })));
        const seasonCompetitions = await createSeasonCompetitions(
          tx,
          competitions.map((competition) => ({ sportLeagueId, sportLeagueSeasonId, sportLeaguePhaseId: competition.sportLeaguePhaseId, sportLeagueCompetitionId: competition.id })),
          { id: true, sportLeagueCompetitionId: true },
        );
        const seasonCompetitionIdByCompetition = new Map(seasonCompetitions.map((competition) => [competition.sportLeagueCompetitionId, competition.id]));
        const slots = await createSeasonSlots(
          tx,
          definitions.flatMap((definition) => {
            const sportLeagueSeasonCompetitionId = seasonCompetitionIdByCompetition.get(definition.sportLeagueCompetitionId);
            return sportLeagueSeasonCompetitionId === undefined ? [] : [seasonSlotFromDefinition(definition, { sportLeagueId, sportLeagueSeasonId, sportLeagueSeasonCompetitionId })];
          }),
          { id: true, sportLeagueCompetitionSlotId: true, sportLeagueSeasonCompetitionId: true, isTestData: true },
        );
        await copyBracketSeats(tx, sportLeagueId, sportLeagueSeasonId, slots);
        if (input.currentSeasonId !== undefined) {
          await tx.sportLeague.update({ where: { id: sportLeagueId }, data: { currentSeasonId: input.currentSeasonId }, select: { id: true } });
        }
        // The league has its next Season: its NEXT_SEASON_MISSING finding resolves with the write (#3303).
        await this.deps.findings.resolveOpenOfLeagues({ kind: ProviderSyncFindingKind.NEXT_SEASON_MISSING, sportLeagueIds: [sportLeagueId] }, input.createdAt);
        if (jobs.length > 0) await this.deps.jobQueue.enqueueAll(jobs);
      }));
    } catch (error) {
      // A Season written meanwhile with the same championship year or provider id: the checks
      // before the write found neither, so another admin's write won.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return 'CONFLICT';
      throw error;
    }
    return 'CREATED';
  }

  async findSeasonProviderIdFacts(input: SeasonProviderIdLookup): Promise<SeasonProviderIdFacts | null> {
    const { sportLeagueId, sportLeagueSeasonId, providerLeagueId, providerSeasonId } = input;
    const [league, season, mapping] = await Promise.all([
      this.prisma.sportLeague.findUnique({ where: { id: sportLeagueId }, select: { name: true } }),
      this.prisma.sportLeagueSeason.findUnique({ where: { id: sportLeagueSeasonId, sportLeagueId }, select: { name: true } }),
      this.prisma.sportLeagueProviderMapping.findUnique({ where: { sportLeagueId_providerLeagueId: { sportLeagueId, providerLeagueId } }, select: { id: true } }),
    ]);
    if (league === null) return null;
    const ids = mapping === null ? [] : await this.prisma.sportLeagueSeasonProviderMapping.findMany({
      where: { sportLeagueId, sportLeagueProviderMappingId: mapping.id, OR: [{ sportLeagueSeasonId }, { providerSeasonId }] },
      select: { sportLeagueSeasonId: true, providerSeasonId: true, season: { select: { name: true } } },
    });
    return {
      sportLeagueName: league.name,
      seasonName: season?.name ?? null,
      sportLeagueProviderMappingId: mapping?.id ?? null,
      providerSeasonIdThere: ids.find((row) => row.sportLeagueSeasonId === sportLeagueSeasonId)?.providerSeasonId ?? null,
      holderName: ids.find((row) => row.providerSeasonId === providerSeasonId)?.season.name ?? null,
    };
  }

  async findNamedAtProviderLeague(providerLeagueId: string, kind: ProviderSyncKind, providerSeasonId: string): Promise<SeasonNamedAtProvider[]> {
    return this.prisma.sportLeagueSeasonProviderMapping.findMany({
      where: { providerSeasonId, sportLeagueProviderMapping: syncingFrom(providerLeagueId, kind) },
      select: { sportLeagueId: true, sportLeagueSeasonId: true },
      orderBy: { sportLeagueSeasonId: 'asc' },
    });
  }

  async addMissingProviderIds(sportLeagueId: string, rows: readonly SeasonProviderIdRow[]): Promise<number> {
    if (rows.length === 0) return 0;
    const { count } = await this.prisma.sportLeagueSeasonProviderMapping.createMany({ data: rows.map((row) => ({ ...row, sportLeagueId })), skipDuplicates: true });
    return count;
  }

  async addSeasonProviderId(input: SeasonProviderIdAdd): Promise<SeasonProviderIdAddOutcome> {
    try {
      const row = await mayFailOnConstraint(() => this.prisma.sportLeagueSeasonProviderMapping.create({ data: { ...input }, select: { id: true } }));
      return { outcome: 'ADDED', sportLeagueSeasonProviderMappingId: row.id };
    } catch (error) {
      // An id written meanwhile for the Season there, or the same id for another Season: the checks
      // before the write found neither, so another admin's write won.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return { outcome: 'CONFLICT' };
      throw error;
    }
  }

  async findSlotLockKinds(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, SeasonSlotLockKind>> {
    if (seasonSlotIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { id: { in: [...new Set(seasonSlotIds)] } },
      select: { id: true, locksAt: true, sportLeagueId: true, definition: { select: { slotKind: true } } },
      relationLoadStrategy: 'join',
    });
    return new Map(rows.map(({ id, locksAt, sportLeagueId, definition }) => [id, { lockTime: locksAt, kindDefinition: this.deps.slotKinds.definitionOf(definition.slotKind), sportLeagueId }] as const));
  }

  async findLatestCompletedSlotId(sportLeagueId: string): Promise<string | null> {
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findFirst({
      where: { sportLeagueId, status: SeasonSlotStatus.COMPLETED, isTestData: false },
      select: { id: true },
      orderBy: [{ startsAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
    });
    return slot?.id ?? null;
  }

  async findRatingWindowSlots(sportLeagueId: string, sportLeagueSeasonId: string): Promise<RatingWindowSlot[]> {
    const seasonIds = await this.ratingWindowSeasons(sportLeagueId, sportLeagueSeasonId);
    if (seasonIds.length === 0) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueId, sportLeagueSeasonId: { in: seasonIds }, status: SeasonSlotStatus.COMPLETED, isTestData: false },
      select: { id: true, startsAt: true },
      orderBy: { id: 'asc' },
    });
    return slots.map(({ id, startsAt }) => ({ seasonSlotId: id, startsAt }));
  }

  async findOpenWeekSlots(sportLeagueId: string, sportLeagueSeasonId: string, slotDefinitionIds: readonly string[]): Promise<OpenWeekSlot[]> {
    if (slotDefinitionIds.length === 0) return [];
    const seasonIds = await this.ratingWindowSeasons(sportLeagueId, sportLeagueSeasonId);
    if (seasonIds.length === 0) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      relationLoadStrategy: 'join',
      where: {
        sportLeagueId,
        sportLeagueSeasonId: { in: seasonIds },
        sportLeagueCompetitionSlotId: { in: [...slotDefinitionIds] },
        isTestData: false,
        status: { in: [...NOT_OVER_SEASON_SLOT_STATUSES] },
        seasonCompetition: { firstGameAt: { not: null } },
        definition: { weekNumber: { not: null } },
      },
      select: {
        id: true,
        sportLeagueSeasonId: true,
        seasonCompetition: { select: { firstGameAt: true, competition: { select: { sportLeague: { select: { timeZone: true } } } } } },
        definition: { select: { weekNumber: true } },
      },
      orderBy: { id: 'asc' },
    });
    return slots.flatMap(({ id, sportLeagueSeasonId: seasonId, seasonCompetition, definition }) => {
      const { firstGameAt, competition } = seasonCompetition;
      // Both are asked for; the check narrows the type.
      if (firstGameAt === null || definition.weekNumber === null) return [];
      return [{ seasonSlotId: id, sportLeagueSeasonId: seasonId, week: calendarWeek(firstGameAt, competition.sportLeague.timeZone, definition.weekNumber) }];
    });
  }

  /** The Seasons a rating window reaches from this one (`ratingWindowSeasonIds`). */
  private async ratingWindowSeasons(sportLeagueId: string, sportLeagueSeasonId: string): Promise<string[]> {
    return ratingWindowSeasonIds(await this.prisma.sportLeagueSeason.findMany({ where: { sportLeagueId }, select: { id: true }, orderBy: { championshipYear: 'desc' } }), sportLeagueSeasonId);
  }

  async findTeamsOfSeason(sportLeagueSeasonId: string): Promise<ReadonlyMap<string, string>> {
    const teams = await this.prisma.sportLeagueSeasonTeam.findMany({ where: { sportLeagueSeasonId }, select: { id: true, participantId: true } });
    return new Map(teams.map((team) => [team.id, team.participantId] as const));
  }

  async findSlotLockTimes(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, Date | null>> {
    if (seasonSlotIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: [...new Set(seasonSlotIds)] } }, select: { id: true, locksAt: true } });
    return new Map(rows.map(({ id, locksAt }) => [id, locksAt] as const));
  }

  async findSetChoiceSlots(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, SetChoiceSeasonSlot>> {
    if (seasonSlotIds.length === 0) return new Map();
    // Remembered with the events' own reads: a contest's rules, room and reply each choose a set.
    return memoizedReadGroups(this.prisma, ReadMemoKey.sportEventSetChoiceSlots, [...new Set(seasonSlotIds)], async (missing) => {
      const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
        where: { id: { in: [...missing] } },
        select: {
          id: true, sportLeagueCompetitionSlotId: true, status: true, locksAt: true, startsAt: true, label: true, isTestData: true,
          definition: { select: { key: true, slotKind: true, weekNumber: true, competition: { select: { orderIndex: true, phase: { select: { phase: true } } } } } },
        },
        relationLoadStrategy: 'join',
      });
      return new Map(rows.map(({ id, sportLeagueCompetitionSlotId, status, locksAt, startsAt, label, isTestData, definition: { competition, ...definition } }) => [id, {
        place: { id, startsAt, label, isTestData, ...definition, phase: competition.phase.phase, competitionOrderIndex: competition.orderIndex },
        slotDefinitionId: sportLeagueCompetitionSlotId,
        status,
        locksAt,
      }] as const));
    });
  }

  async findNextSlotStarts(now: Date, testSlotIds: readonly string[]): Promise<SportLeagueSlotStart[]> {
    const dueInBand = await dayOnlySlotsDueInBand(this.prisma, now);
    const toCome: Prisma.SportLeagueSeasonCompetitionSlotWhereInput = { OR: [{ isTestData: false, ...seasonSlotNotDueWhere(now, dueInBand) }, { isTestData: true, id: { in: [...testSlotIds] } }] };
    // The earliest of each precision, one read each on the (precision, start) index (#3537): a
    // day-only start is stored at its day's 00:00 UTC, which must not beat a timed slot earlier that day.
    const starts = await Promise.all([this.earliestSlotStarts(toCome, StartPrecision.DATE_TIME), this.earliestSlotStarts(toCome, StartPrecision.DATE)]);
    return starts.flat();
  }

  private async earliestSlotStarts(where: Prisma.SportLeagueSeasonCompetitionSlotWhereInput, startsAtPrecision: StartPrecision): Promise<SportLeagueSlotStart[]> {
    const groups = await this.prisma.sportLeagueSeasonCompetitionSlot.groupBy({ by: ['sportLeagueId'], where: { ...where, startsAtPrecision }, _min: { startsAt: true } });
    // A slot has a precision exactly when it has a start (database check), so every group has one.
    return groups.flatMap(({ sportLeagueId, _min: { startsAt } }) => (startsAt === null ? [] : [{ sportLeagueId, startsAt, startsAtPrecision }]));
  }

  async findSlotsToWatch({ from, to }: { from: Date; to: Date }, seasonSlotIds: readonly string[]): Promise<WatchedSeasonSlot[]> {
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      relationLoadStrategy: 'join',
      // Its posted span meets the window, so its start or one of its Games' kickoffs may be in it.
      where: { isTestData: false, definition: { sportLeague: SYNCED_LEAGUE }, OR: [{ endsAt: { gte: from }, startsAt: { lte: to } }, { id: { in: [...seasonSlotIds] } }] },
      select: {
        id: true, startsAt: true, startsAtPrecision: true, status: true, locksAt: true, lockSource: true, sportLeagueCompetitionSlotId: true,
        definition: { select: { name: true, slotKind: true, weekNumber: true, sportLeague: { select: { id: true, name: true, timeZone: true, sport: { select: { sport: true, urlSegment: true } } } } } },
      },
      orderBy: { id: 'asc' },
    });
    return slots.map(({ id, startsAt, startsAtPrecision, status, sportLeagueCompetitionSlotId, definition: { sportLeague, ...definition }, ...lock }) => ({
      id, slotDefinitionId: sportLeagueCompetitionSlotId, ...definition, startsAt, startsAtPrecision, status, lock: lockOf(lock),
      sportLeague: { id: sportLeague.id, name: sportLeague.name, sport: sportLeague.sport.sport, sportUrlSegment: sportLeague.sport.urlSegment, timeZone: sportLeague.timeZone },
    }));
  }

  async findTestSlotFacts(seasonSlotId: string): Promise<TestSlotFacts | null> {
    return this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({ where: { id: seasonSlotId }, select: { sportLeagueId: true, isTestData: true } });
  }

  async findCoverableSlots(sportLeagueSeasonId: string, slotDefinitionIds: readonly string[]): Promise<CoverableSeasonSlotRow[]> {
    if (slotDefinitionIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueSeasonId, sportLeagueCompetitionSlotId: { in: [...slotDefinitionIds] } },
      select: { id: true, sportLeagueCompetitionSlotId: true, sportLeagueSeasonCompetitionId: true, isTestData: true, status: true, locksAt: true, startsAt: true, label: true },
    });
    return rows.map((row) => ({
      id: row.id,
      slotDefinitionId: row.sportLeagueCompetitionSlotId,
      seasonCompetitionId: row.sportLeagueSeasonCompetitionId,
      isTestData: row.isTestData,
      status: row.status,
      locksAt: row.locksAt,
      startsAt: row.startsAt,
      label: row.label,
    }));
  }

  async findCurrentSeasonSlots(slotDefinitionIds: readonly string[]): Promise<CurrentSeasonSlotRow[]> {
    if (slotDefinitionIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueCompetitionSlotId: { in: [...slotDefinitionIds] }, season: { currentOf: { isNot: null } } },
      select: { ...SLOT_IN_SEASON_SELECT, sportLeagueSeasonCompetitionId: true },
      orderBy: { id: 'asc' },
    });
    return rows.map(({ sportLeagueSeasonCompetitionId, ...row }) => ({ ...toSlotInSeason(row), seasonCompetitionId: sportLeagueSeasonCompetitionId }));
  }

  async findFirstSetUpWeekSlotIds(seasonCompetitionIds: readonly string[]): Promise<string[]> {
    if (seasonCompetitionIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueSeasonCompetition.findMany({
      where: { id: { in: [...new Set(seasonCompetitionIds)] } },
      select: {
        slots: {
          where: { status: { not: SeasonSlotStatus.CANCELLED }, definition: { slotKind: SlotKind.WEEK, templateSlots: { some: { template: { active: true } } } } },
          // The first week: lowest week number, then key.
          orderBy: [{ definition: { weekNumber: 'asc' } }, { definition: { key: 'asc' } }],
          take: 1,
          select: { id: true },
        },
      },
      relationLoadStrategy: 'join',
    });
    return rows.flatMap(({ slots }) => slots.map((slot) => slot.id));
  }

  async findDefaultListedSlotsStartingBetween(after: Date, by: Date): Promise<CurrentSeasonSlotRow[]> {
    return this.findDefaultListedSlotsStarting({}, after, by);
  }

  async findDefaultListedSlotsOfSportLeaguesStartingBetween(sportLeagueIds: readonly string[], after: Date, by: Date): Promise<CurrentSeasonSlotRow[]> {
    if (sportLeagueIds.length === 0) return [];
    return this.findDefaultListedSlotsStarting({ sportLeagueId: { in: [...new Set(sportLeagueIds)] } }, after, by);
  }

  /**
   * The current Season slots `where` picks that an active default setup lists, starting after `after` and by `by`.
   *
   * Due: the commissioner notices, coming up and ready for contests, for setups starting in the window.
   */
  private async findDefaultListedSlotsStarting(where: Prisma.SportLeagueSeasonCompetitionSlotWhereInput, after: Date, by: Date): Promise<CurrentSeasonSlotRow[]> {
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: {
        ...where,
        // Every dated slot has a precision (database check): naming them lets the precision-and-start index serve the window.
        startsAtPrecision: { in: Object.values(PrismaStartPrecision) },
        startsAt: { gt: after, lte: by },
        season: { currentOf: { isNot: null } },
        definition: { templateSlots: { some: { template: { active: true, isDefault: true } } } },
      },
      select: { ...SLOT_IN_SEASON_SELECT, sportLeagueSeasonCompetitionId: true },
      orderBy: { id: 'asc' },
    });
    return rows.map(({ sportLeagueSeasonCompetitionId, ...row }) => ({ ...toSlotInSeason(row), seasonCompetitionId: sportLeagueSeasonCompetitionId }));
  }

  async findDefinitionIdsOfSlots(seasonSlotIds: readonly string[]): Promise<string[]> {
    if (seasonSlotIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: [...seasonSlotIds] } }, select: { sportLeagueCompetitionSlotId: true } });
    return [...new Set(rows.map((row) => row.sportLeagueCompetitionSlotId))];
  }

  async findSlotNames(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, SeasonSlotName>> {
    if (seasonSlotIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { id: { in: [...new Set(seasonSlotIds)] } },
      select: { id: true, label: true, definition: { select: { name: true, slotKind: true, weekNumber: true } } },
      relationLoadStrategy: 'join',
    });
    return new Map(rows.map(({ id, label, definition }) => [id, { name: label ?? definition.name, slotKind: definition.slotKind, weekNumber: definition.weekNumber }] as const));
  }

  async findSeasonNames(sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (sportLeagueSeasonIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeason.findMany({ where: { id: { in: [...new Set(sportLeagueSeasonIds)] } }, select: { id: true, name: true } });
    return new Map(rows.map(({ id, name }) => [id, name] as const));
  }

  async lockForWrite(sportLeagueSeasonId: string): Promise<void> {
    await this.deps.locks.sportLeagueSeason(sportLeagueSeasonId);
  }

  async deleteTestSlot(seasonSlotId: string): Promise<void> {
    await this.prisma.sportLeagueSeasonCompetitionSlot.deleteMany({ where: { id: seasonSlotId, isTestData: true } });
  }

  async createTestSlot(input: TestSeasonSlotCreate): Promise<TestSlotCreateResult> {
    const definition = await this.prisma.sportLeagueCompetitionSlot.findUnique({
      where: { id: input.slotDefinitionId, sportLeagueId: input.sportLeagueId },
      select: SLOT_DEFINITION_COPY_SELECT,
    });
    if (definition === null) return { outcome: 'DEFINITION_NOT_FOUND' };
    const competition = await this.prisma.sportLeagueSeasonCompetition.findUnique({
      where: {
        sportLeagueSeasonId_sportLeagueCompetitionId: { sportLeagueSeasonId: input.sportLeagueSeasonId, sportLeagueCompetitionId: definition.sportLeagueCompetitionId },
      },
      select: { id: true },
    });
    if (competition === null) return { outcome: 'COMPETITION_NOT_IN_SEASON' };
    let row: SeasonSlotRow;
    try {
      row = await mayFailOnConstraint(() => this.prisma.$transaction(async (tx) => {
        const created = await createSeasonSlot(tx, {
          ...seasonSlotFromDefinition(definition, { sportLeagueId: input.sportLeagueId, sportLeagueSeasonId: input.sportLeagueSeasonId, sportLeagueSeasonCompetitionId: competition.id }),
          // Its dates as they were stated, each with its precision (#3707): a document's day-only start stays a day.
          startsAt: input.start.at,
          startsAtPrecision: input.start.precision,
          ...(input.end === null ? { endsAt: null, endsAtPrecision: null } : { endsAt: input.end.at, endsAtPrecision: input.end.precision }),
          isTestData: true,
          label: input.label,
        }, SEASON_SLOT_SELECT);
        await copyBracketSeats(tx, input.sportLeagueId, input.sportLeagueSeasonId, [{ id: created.id, sportLeagueCompetitionSlotId: input.slotDefinitionId, sportLeagueSeasonCompetitionId: competition.id, isTestData: true }]);
        return created;
      }));
    } catch (error) {
      // The Season's unique key on its definition and label.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return { outcome: 'LABEL_TAKEN' };
      throw error;
    }
    return { outcome: 'CREATED', slot: toSeasonSlot(row) };
  }

  async findSyncSlotRows(sportLeagueSeasonId: string, sportLeagueProviderMappingId: string): Promise<SyncSlotRow[]> {
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueSeasonId, isTestData: false },
      select: {
        ...TEST_SYNC_SLOT_SELECT,
        seasonCompetition: { select: { firstGameAt: true, competition: { select: {
          ...SYNC_COMPETITION_SELECT,
          // The league's time zone, which its calendar weeks break in (#2142).
          sportLeague: { select: { timeZone: true } },
          // A conference's competition places only its teams' games (#2052).
          conference: { select: { seasonTeams: { where: { sportLeagueSeasonId }, select: { participantId: true } } } },
        } } } },
        windowStartsAt: true,
        windowEndsAt: true,
        windowStatus: true,
        providerLinks: { where: { sportLeagueProviderMappingId }, select: { providerValue: true } },
        // The games a root admin confirmed on the slot (#2349): a game with no place is placed only so.
        placedGames: { where: { sportLeagueProviderMappingId }, select: { externalId: true } },
      },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => {
      const { firstGameAt, competition } = row.seasonCompetition;
      return {
        ...toTestSyncSlotRow(row),
        // A Season slot has one link per provider mapping (the links' unique key).
        linkedCode: row.providerLinks.at(0)?.providerValue ?? null,
        conferenceTeamIds: competition.conference?.seasonTeams.map((team) => team.participantId) ?? null,
        confirmedGameIds: new Set(row.placedGames.map((game) => game.externalId)),
        // The database check sets the three window columns together.
        window: row.windowStartsAt !== null && row.windowEndsAt !== null && row.windowStatus !== null
          ? { startsAt: row.windowStartsAt, endsAt: row.windowEndsAt, status: row.windowStatus }
          : null,
        calendarWeek: firstGameAt === null || row.definition.weekNumber === null ? null : calendarWeek(firstGameAt, competition.sportLeague.timeZone, row.definition.weekNumber),
      };
    });
  }

  async findTestSyncSlotRows(sportLeagueSeasonId: string, sportLeagueProviderMappingId: string): Promise<TestSyncSlotRow[]> {
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      // Only for a provider mapping whose provider names our own keys: one read, which finds none for any other.
      where: {
        sportLeagueSeasonId,
        isTestData: true,
        ...inLeagueAtOurKeys(sportLeagueProviderMappingId),
      },
      select: TEST_SYNC_SLOT_SELECT,
      orderBy: { id: 'asc' },
    });
    return rows.map(toTestSyncSlotRow);
  }

  async findTimedStartSlotRows(sportLeagueSeasonId: string, sportLeagueProviderMappingId: string): Promise<TimedStartSlotRow[]> {
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueSeasonId, isTestData: false, status: SeasonSlotStatus.SCHEDULED, startsAt: { not: null } },
      select: {
        sportLeagueCompetitionSlotId: true,
        status: true,
        startsAt: true,
        startsAtPrecision: true,
        providerLinks: { where: { sportLeagueProviderMappingId }, select: { providerValue: true } },
      },
      orderBy: { id: 'asc' },
      relationLoadStrategy: 'join',
    });
    // A Season slot has one link per provider mapping (the links' unique key).
    return rows.map(({ sportLeagueCompetitionSlotId, providerLinks, ...row }) => ({ ...row, slotDefinitionId: sportLeagueCompetitionSlotId, linkedCode: providerLinks.at(0)?.providerValue ?? null }));
  }

  async findWeekPollSlotRows(sportLeagueSeasonId: string, sportLeagueProviderMappingId: string): Promise<WeekPollSlotRow[]> {
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: {
        sportLeagueSeasonId,
        definition: { slotKind: { in: this.deps.slotKinds.allDefinitions().filter((kind) => kind.takesPoll).map((kind) => kind.code) } },
        OR: [{ isTestData: false }, { isTestData: true, ...inLeagueAtOurKeys(sportLeagueProviderMappingId) }],
      },
      select: { id: true, sportLeagueCompetitionSlotId: true, status: true, startsAt: true, isTestData: true, definition: { select: { slotKind: true } } },
      orderBy: [{ isTestData: 'asc' }, { id: 'asc' }],
      relationLoadStrategy: 'join',
    });
    return rows.map((row) => ({ seasonSlotId: row.id, slotDefinitionId: row.sportLeagueCompetitionSlotId, kindDefinition: this.deps.slotKinds.definitionOf(row.definition.slotKind), status: row.status, startsAt: row.startsAt, testSlot: row.isTestData }));
  }

  async findSessionTypes(sportLeagueProviderMappingId: string): Promise<MappingSessionTypes | null> {
    const mapping = await this.prisma.sportLeagueProviderMapping.findUnique({ relationLoadStrategy: 'join', where: { id: sportLeagueProviderMappingId }, select: SESSION_TYPES_SELECT });
    return mapping === null ? null : toMappingSessionTypes(mapping);
  }

  async findScoredFormats(sportLeagueProviderMappingId: string): Promise<CompetitionFormat[]> {
    const rows = await this.prisma.sportLeagueProviderMappingScoredFormat.findMany({
      where: { sportLeagueProviderMappingId },
      select: { format: true },
    });
    return rows.map((row) => row.format);
  }

  async findScoresSessionTypes(sportLeagueId: string): Promise<MappingSessionTypes | null> {
    const mapping = await this.prisma.sportLeagueProviderMapping.findFirst({
      relationLoadStrategy: 'join',
      // The provider mapping the league's scores sync reads (#3288).
      where: { syncKinds: { some: { sportLeagueId, syncKind: ProviderSyncKind.SCORES } } },
      select: SESSION_TYPES_SELECT,
    });
    return mapping === null ? null : toMappingSessionTypes(mapping);
  }

  async linkNameMatchedSlots(input: NameMatchedSlotsRecord): Promise<{ competitionMissing: string[] }> {
    if (input.links.length === 0 && input.creates.length === 0) return { competitionMissing: [] };
    const { sportLeagueId, sportLeagueSeasonId, sportLeagueProviderMappingId } = input;
    return this.prisma.$transaction(async (tx) => {
      const definitionIds = input.creates.map((create) => create.slotDefinitionId);
      const [definitions, competitions] = definitionIds.length === 0 ? [[], []] : await Promise.all([
        tx.sportLeagueCompetitionSlot.findMany({
          where: { sportLeagueId, id: { in: definitionIds } },
          select: SLOT_DEFINITION_COPY_SELECT,
        }),
        tx.sportLeagueSeasonCompetition.findMany({ where: { sportLeagueSeasonId }, select: { id: true, sportLeagueCompetitionId: true } }),
      ]);
      const seasonCompetitionIdByCompetition = new Map(competitions.map((competition) => [competition.sportLeagueCompetitionId, competition.id]));
      const definitionById = new Map(definitions.map((definition) => [definition.id, definition]));
      const creatable = input.creates.flatMap((create) => {
        const definition = definitionById.get(create.slotDefinitionId);
        const seasonCompetitionId = definition === undefined ? undefined : seasonCompetitionIdByCompetition.get(definition.sportLeagueCompetitionId);
        return definition === undefined || seasonCompetitionId === undefined ? [] : [{ create, definition, seasonCompetitionId }];
      });
      const created = creatable.length === 0 ? [] : await createSeasonSlots(
        tx,
        creatable.map(({ definition, seasonCompetitionId }) => seasonSlotFromDefinition(definition, { sportLeagueId, sportLeagueSeasonId, sportLeagueSeasonCompetitionId: seasonCompetitionId })),
        { id: true, sportLeagueCompetitionSlotId: true, sportLeagueSeasonCompetitionId: true, isTestData: true },
      );
      await copyBracketSeats(tx, sportLeagueId, sportLeagueSeasonId, created);
      const codeByDefinition = new Map(input.creates.map((create) => [create.slotDefinitionId, create.code]));
      const links = [
        ...input.links,
        ...created.flatMap((slot) => {
          const code = codeByDefinition.get(slot.sportLeagueCompetitionSlotId);
          return code === undefined ? [] : [{ seasonSlotId: slot.id, code }];
        }),
      ];
      await tx.sportLeagueSeasonCompetitionSlotProviderMapping.createMany({
        data: links.map((link) => ({ sportLeagueId, sportLeagueSeasonCompetitionSlotId: link.seasonSlotId, sportLeagueProviderMappingId, providerValue: link.code })),
        // A slot or a code already linked keeps its link: the links' unique keys skip it.
        skipDuplicates: true,
      });
      const made = new Set(creatable.map(({ create }) => create.slotDefinitionId));
      return { competitionMissing: input.creates.flatMap((create) => (made.has(create.slotDefinitionId) ? [] : [create.slotDefinitionId])) };
    });
  }

  async findSlotGameChoices(seasonSlotId: string): Promise<SeasonSlotGameChoices | null> {
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({
      where: { id: seasonSlotId },
      select: {
        sportLeagueId: true,
        sportLeagueSeasonId: true,
        sportLeagueCompetitionSlotId: true,
        windowStartsAt: true,
        windowEndsAt: true,
        season: { select: { sportLeague: { select: { syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { id: true }) } } } },
      },
    });
    if (slot === null) return null;
    const mappingId = kindMappingIdOf(slot.season.sportLeague.syncProviders);
    const base = {
      seasonSlotId,
      slotDefinitionId: slot.sportLeagueCompetitionSlotId,
      sportLeagueId: slot.sportLeagueId,
      sportLeagueSeasonId: slot.sportLeagueSeasonId,
      window: slot.windowStartsAt === null || slot.windowEndsAt === null ? null : { startsAt: slot.windowStartsAt, endsAt: slot.windowEndsAt },
    };
    if (mappingId === null) return { ...base, provider: null, confirmed: new Map() };
    const [season, confirmed] = await Promise.all([
      this.prisma.sportLeagueSeasonProviderMapping.findUnique({
        where: { sportLeagueSeasonId_sportLeagueProviderMappingId: { sportLeagueSeasonId: slot.sportLeagueSeasonId, sportLeagueProviderMappingId: mappingId } },
        select: { providerSeasonId: true },
      }),
      this.prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.findMany({
        where: { sportLeagueProviderMappingId: mappingId, seasonSlot: { sportLeagueSeasonId: slot.sportLeagueSeasonId } },
        select: { externalId: true, sportLeagueSeasonCompetitionSlotId: true },
      }),
    ]);
    return {
      ...base,
      provider: { sportLeagueProviderMappingId: mappingId, providerSeasonId: season?.providerSeasonId ?? null },
      confirmed: new Map(confirmed.map((row) => [row.externalId, row.sportLeagueSeasonCompetitionSlotId])),
    };
  }

  async setSlotGames(input: { sportLeagueId: string; sportLeagueProviderMappingId: string; seasonSlotId: string; externalIds: readonly string[] }): Promise<void> {
    const { sportLeagueId, sportLeagueProviderMappingId, seasonSlotId, externalIds } = input;
    await this.prisma.$transaction([
      // The slot keeps only its listed games, and a listed game leaves any other slot.
      this.prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.deleteMany({
        where: { sportLeagueProviderMappingId, OR: [{ sportLeagueSeasonCompetitionSlotId: seasonSlotId }, { externalId: { in: [...externalIds] } }] },
      }),
      this.prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.createMany({
        data: externalIds.map((externalId) => ({ sportLeagueId, sportLeagueSeasonCompetitionSlotId: seasonSlotId, sportLeagueProviderMappingId, externalId })),
      }),
    ]);
  }

  async findSlotWindowTarget(seasonSlotId: string): Promise<SeasonSlotWindowTarget | null> {
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({
      where: { id: seasonSlotId },
      select: {
        status: true,
        sportLeagueCompetitionSlotId: true,
        season: { select: { sportLeague: { select: { syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { id: true }) } } } },
        // The windows already set on its competition's other slots, which the new one must not overlap.
        seasonCompetition: { select: { slots: {
          where: { id: { not: seasonSlotId }, windowStartsAt: { not: null }, windowEndsAt: { not: null } },
          select: { id: true, sportLeagueCompetitionSlotId: true, windowStartsAt: true, windowEndsAt: true, definition: { select: { key: true } } },
        } } },
      },
    });
    if (slot === null) return null;
    return {
      seasonSlotId,
      slotDefinitionId: slot.sportLeagueCompetitionSlotId,
      status: slot.status,
      eventsMappingId: kindMappingIdOf(slot.season.sportLeague.syncProviders),
      otherWindows: slot.seasonCompetition.slots.flatMap((other) => (other.windowStartsAt === null || other.windowEndsAt === null
        ? []
        : [{ seasonSlotId: other.id, slotDefinitionId: other.sportLeagueCompetitionSlotId, key: other.definition.key, startsAt: other.windowStartsAt, endsAt: other.windowEndsAt }])),
    };
  }

  async setSlotWindow(seasonSlotId: string, window: SlotWindow, jobs: readonly BackgroundJobRequest[]): Promise<void> {
    await writeSlotWindow(this.prisma, seasonSlotId, window);
    if (jobs.length > 0) await this.deps.jobQueue.enqueueAll(jobs);
  }

  async findSlotStartFacts(seasonSlotIds: readonly string[]): Promise<SeasonSlotStartFacts[]> {
    if (seasonSlotIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { id: { in: [...new Set(seasonSlotIds)] } },
      select: {
        id: true, sportLeagueId: true, sportLeagueSeasonId: true, isTestData: true, status: true,
        startsAt: true, startsAtPrecision: true, endsAt: true, endsAtPrecision: true,
      },
      orderBy: { id: 'asc' },
    });
    return rows.map(({ id, startsAt, startsAtPrecision, endsAt, endsAtPrecision, ...slot }) => ({
      seasonSlotId: id,
      ...slot,
      start: startsAt === null || startsAtPrecision === null ? null : { at: startsAt, precision: startsAtPrecision },
      end: endsAt === null || endsAtPrecision === null ? null : { at: endsAt, precision: endsAtPrecision },
    }));
  }

  async findSlotStarts(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, StartWithPrecision | null>> {
    if (seasonSlotIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: [...new Set(seasonSlotIds)] } }, select: { id: true, startsAt: true, startsAtPrecision: true } });
    return new Map(rows.map((row) => [row.id, row.startsAt === null || row.startsAtPrecision === null ? null : { at: row.startsAt, precision: row.startsAtPrecision }] as const));
  }

  async writeSlotStart({ seasonSlotId, start, end, jobs }: SeasonSlotStartWrite): Promise<void> {
    await updateSeasonSlot(this.prisma, seasonSlotId, {
      ...(start === null ? { startsAt: null, startsAtPrecision: null } : { startsAt: start.at, startsAtPrecision: start.precision }),
      ...(end === null ? { endsAt: null, endsAtPrecision: null } : { endsAt: end.at, endsAtPrecision: end.precision }),
    });
    if (jobs.length > 0) await this.deps.jobQueue.enqueueAll(jobs);
  }

  async findSlotDates(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, SeasonSlotDates>> {
    if (seasonSlotIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { id: { in: [...new Set(seasonSlotIds)] } },
      select: { id: true, startsAt: true, startsAtPrecision: true, endsAt: true, endsAtPrecision: true, status: true },
    });
    return new Map(rows.map(({ id, ...dates }) => [id, dates] as const));
  }

  async findSlotLockFacts(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, SlotLockFacts>> {
    if (seasonSlotIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...new Set(seasonSlotIds)] } },
      select: {
        id: true, status: true, startsAt: true, startsAtPrecision: true, windowStartsAt: true, locksAt: true, lockSource: true,
        definition: { select: { sportLeague: { select: { timeZone: true, platformLockProfileId: true } } } },
      },
    });
    return new Map(rows.map((row) => [row.id, {
      seasonSlotId: row.id,
      status: row.status,
      startsAt: row.startsAt,
      startsAtPrecision: row.startsAtPrecision,
      windowStartsAt: row.windowStartsAt,
      lock: lockOf(row),
      sportLeague: row.definition.sportLeague,
    }] as const));
  }

  async writeSlotLocks({ slots, now, jobs }: SlotLockWrites): Promise<void> {
    // Slots moving to the same lock are written together.
    for (const { ids, lock } of sameLockGroups(slots, (slot) => slot.seasonSlotId)) {
      await updateSeasonSlotsWhere(this.prisma, { id: { in: ids }, ...notLockedWhere(now) }, lock);
    }
    if (jobs.length > 0) await this.deps.jobQueue.enqueueAll(jobs);
  }

  async recordSyncedSlots(input: SyncedSlotsRecord): Promise<SyncedSlotsWritten> {
    // One update per slot whose games moved, each to its own dates, and only while its start is
    // the one the writer read (#3909): a root admin's start entered since stands, as the two
    // writers rule asks (`architecture-rules.md` §5), and the next run decides the slot again.
    const skippedSeasonSlotIds: string[] = [];
    for (const change of input.slotDates) {
      const { count } = await updateSeasonSlotsWhere(this.prisma, { id: change.seasonSlotId, startsAt: change.read.startsAt, startsAtPrecision: change.read.startsAtPrecision }, { startsAt: change.startsAt, startsAtPrecision: change.startsAtPrecision, endsAt: change.endsAt, endsAtPrecision: change.endsAtPrecision });
      if (count === 0) skippedSeasonSlotIds.push(change.seasonSlotId);
    }
    if (input.confirmedWindows.length > 0) await moveSlotWindowStatus(this.prisma, input.confirmedWindows, CONFIRM_WINDOW);
    // The new starts change the standing start fills they reached with them (#3498); a skipped
    // slot's are not written, since its start did not move (#3909).
    const skipped = new Set(skippedSeasonSlotIds);
    await this.deps.overrideSyncEffects.applySyncEffects(input.startFills.effects.filter((effect) => !skipped.has(effect.seasonSlotId)), input.startFills.at);
    if (input.jobs.length > 0) await this.deps.jobQueue.enqueueAll(input.jobs);
    return { skippedSeasonSlotIds };
  }
}

/** What a Season slot copies from its definition (#1995): read with this select, written by `seasonSlotFromDefinition`. */
const SLOT_DEFINITION_COPY_SELECT = { id: true, sportLeagueCompetitionId: true, seriesFormat: true, seriesGames: true, pairing: true } as const;
type SlotDefinitionCopy = Prisma.SportLeagueCompetitionSlotGetPayload<{ select: typeof SLOT_DEFINITION_COPY_SELECT }>;

/**
 * One Season slot's row from its definition: the one place a Season slot takes the definition's
 * COPY fields, for the test-slot create, the sync's name-matched create and a root admin's new
 * Season alike (#1995), so a new COPY column cannot be missed by one of them.
 */
function seasonSlotFromDefinition(
  definition: SlotDefinitionCopy,
  at: { sportLeagueId: string; sportLeagueSeasonId: string; sportLeagueSeasonCompetitionId: string },
): WithoutStatus<Prisma.SportLeagueSeasonCompetitionSlotUncheckedCreateInput & Prisma.SportLeagueSeasonCompetitionSlotCreateManyInput> {
  return {
    sportLeagueId: at.sportLeagueId,
    sportLeagueSeasonId: at.sportLeagueSeasonId,
    sportLeagueSeasonCompetitionId: at.sportLeagueSeasonCompetitionId,
    sportLeagueCompetitionSlotId: definition.id,
    seriesFormat: definition.seriesFormat,
    seriesGames: definition.seriesGames,
    pairing: definition.pairing,
  };
}

/**
 * Copies each new Season slot's bracket seats from its definition (#2182), with no team yet: the
 * feed's seed, a root admin or a skill sets the team, never a derivation. Two queries however many
 * slots: one read of the definitions' seats, one write.
 */
async function copyBracketSeats(
  tx: TransactionClientFor<'sportCatalog'>,
  sportLeagueId: string,
  sportLeagueSeasonId: string,
  seasonSlots: ReadonlyArray<{ id: string; sportLeagueCompetitionSlotId: string; sportLeagueSeasonCompetitionId: string; isTestData: boolean }>,
): Promise<void> {
  if (seasonSlots.length === 0) return;
  const seats = await tx.sportLeagueCompetitionSlotBracketSeat.findMany({
    where: { sportLeagueCompetitionSlotId: { in: [...new Set(seasonSlots.map((slot) => slot.sportLeagueCompetitionSlotId))] } },
    select: { id: true, sportLeagueCompetitionId: true, sportLeagueCompetitionSlotId: true, seedGroupId: true, seed: true, matchNumber: true, startingSideNumber: true },
  });
  if (seats.length === 0) return;
  await tx.sportLeagueSeasonCompetitionSlotBracketSeat.createMany({
    data: seasonSlots.flatMap((slot) => seats.filter((seat) => seat.sportLeagueCompetitionSlotId === slot.sportLeagueCompetitionSlotId).map((seat) => ({
      sportLeagueId,
      sportLeagueCompetitionId: seat.sportLeagueCompetitionId,
      sportLeagueCompetitionSlotId: seat.sportLeagueCompetitionSlotId,
      sportLeagueSeasonCompetitionSlotId: slot.id,
      sportLeagueSeasonId,
      sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId,
      isTestData: slot.isTestData,
      definitionSeatId: seat.id,
      seedGroupId: seat.seedGroupId,
      seed: seat.seed,
      matchNumber: seat.matchNumber,
      startingSideNumber: seat.startingSideNumber,
    }))),
  });
  await copyPlayInLinks(tx, seasonSlots);
}
