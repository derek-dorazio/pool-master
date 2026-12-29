/**
 * Prisma adapter for a sport league's Seasons (#2003): what the events sync reads of them, and the
 * daily current-Season recompute's reads and writes, and its slots as an event create reads them.
 * Seasons are added by migration, so nothing here creates one; a labelled test slot is added here
 * (#2004).
 */
import { Prisma, PrismaParticipantType, PrismaSlotProviderMatchType, PrismaStartPrecision } from '@prisma/client';
import { lockOf, notLockedWhere } from './prisma-lock';
import type {
  CoverableSeasonSlotRow,
  CurrentSeasonSlot,
  NameMatchedSlotsRecord,
  SeasonSlotGameChoices,
  SeasonSlotWindowTarget,
  SeasonSlotStartTarget,
  SeasonSlotStartWrite,
  SeasonSlotLockKind, SeasonSlotName,
  SeasonSlotWithEvent,
  SportLeagueCurrentSeasonFacts,
  SportLeagueSeasonRepository,
  SyncedSlotsRecord,
  SyncedSlotsWritten,
  EventSlotKickoffs,
  EventLockRule,
  EventLocks,
  EventLockSlot,
  LockWrites,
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
} from '@poolmaster/shared/db';
import { eventKindSyncProvidersOf, kindMappingIdOf, kindMappingOf, kindSyncSelect, NAMED_AT_OUR_KEYS_COUNT, SYNC_PROVIDER_SELECT, syncingFrom } from './prisma-sync-provider';
import { EventGrouping, SlotKind, vendorPlace, NOT_OVER_SPORT_EVENT_STATUSES, ProviderSyncKind, gameKickoffWithPrecisionOf, ratingWindowSeasonIds, type LockTime, SportEventStatus, type BackgroundJobRequest, type CompetitionFormat, type SlotNamePattern, type SlotWindow, SlotWindowStatus, type SlotWindowStatusMove, type SyncSeasonSlot, type ParticipantType, atMostOne, isSlotStatusSettled, isSlotDatedByHand, type SportLeagueSeason, SeasonSlotStatus, SeasonScheduleState, NO_PLAYED_SESSIONS, playedSessionsOf, type PlayedSessions } from '@poolmaster/shared/domain';
import { applyAdminOverrideSyncEffects } from './prisma-admin-override-repository';
import { SEASON_SLOT_SELECT, toSeasonSlot, type SeasonSlotRow } from './season-slot-select';
import { calendarWeekOf, PLACE_MATCH_TYPES, placeOfMappingRow, SLOT_PROVIDER_PLACE_SELECT } from './prisma-slot-provider-place';
import { backgroundJobsInsert, insertBackgroundJobs } from './prisma-background-job-repository';
import { resolveNextSeasonMissingIn, resolveSeasonScheduleNotCompleteIn } from './prisma-provider-sync-finding-repository';
import { createSeasonSlot, createSeasonSlots, moveSlotWindowStatus, updateSeasonSlot, updateSeasonSlotsWhere, writeSlotWindow } from './season-slot-status';
import { createSeasonCompetitions, createSeasonPhases, updateSeasonCompetitionsWhere } from './season-competition-status';
import { updateGamesWhere } from './match-status';
import type { WithoutStatus } from './without-status';
import { forgettingReads, ReadMemoKey } from '../core/request-read-memo';
import { CONFIRMED_GAMES_MATCH_TYPES, placedByWindowUnder, placesByConfirmedGames, placesByWindow, WINDOW_PLACED_MATCH_TYPES, windowsPlacedUnder } from './slot-placement';
import { mayFailOnConstraint } from '../core/unit-of-work';
import { ensureChampionshipYear } from './prisma-championship-year-repository';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';
import { copyEventPlayInLinks, copyPlayInLinks } from './prisma-play-in-link-copy';
import { syncMayWrite } from './prisma-synced-event';

/** A Season slot not finished yet: neither completed nor cancelled (`isSlotStatusSettled`). */
const UNFINISHED_SLOT_STATUSES = Object.values(SeasonSlotStatus).filter((status) => !isSlotStatusSettled(status));

const SEASON_SELECT = { id: true, sportLeagueId: true, name: true, championshipYear: true, startsAt: true, endsAt: true } as const;
const SLOT_WITH_EVENT_SELECT = {
  ...SEASON_SLOT_SELECT,
  sportLeagueId: true,
  sportLeagueSeasonId: true,
  eventSlot: { select: { sportEventId: true } },
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotSelect;

function toSlotWithEvent(row: Prisma.SportLeagueSeasonCompetitionSlotGetPayload<{ select: typeof SLOT_WITH_EVENT_SELECT }>): SeasonSlotWithEvent {
  const { sportLeagueId, sportLeagueSeasonId, eventSlot, ...slot } = row;
  return { slot: toSeasonSlot(slot), sportLeagueId, sportLeagueSeasonId, sportEventId: eventSlot?.sportEventId ?? null };
}

/**
 * A Game that dates its slot (#2689): not moved to another Game, with a kickoff (Game 1's is its
 * match's, `gameKickoffOf`). The events sync reads it (`findSyncSlots`' `datedByGames`) to leave
 * such a slot alone; `findEventSlotKickoffs` reads the same Games through `gameKickoffOf` to date
 * it. Change one and change the other: if they disagree, both writers date the slot and it flaps.
 * A test pins that they agree (sync-slot-matching integration).
 */
/** What a provider mapping's played sessions are answered from: whether its provider names our keys, and its session type rows. */
const PLAYED_SESSIONS_SELECT = {
  providerLeague: { select: { provider: { select: { namesOurKeys: true } } } },
  sessionTypes: { select: { providerSessionType: true }, orderBy: { providerSessionType: 'asc' } },
} as const satisfies Prisma.SportLeagueProviderMappingSelect;

function playedSessionsOfRow(row: Prisma.SportLeagueProviderMappingGetPayload<{ select: typeof PLAYED_SESSIONS_SELECT }>): PlayedSessions {
  return playedSessionsOf({ namesOurKeys: row.providerLeague.provider.namesOurKeys, sessionTypes: row.sessionTypes.map((type) => type.providerSessionType) });
}

const DATED_GAME_WHERE = {
  movedToGameId: null,
  OR: [
    { gameNumber: 1, match: { scheduledDate: { not: null } } },
    { gameNumber: { gt: 1 }, scheduledDate: { not: null } },
  ],
} satisfies Prisma.SportEventRoundMatchGameWhereInput;

/** A sync's confirming of a guessed window once the slot's games arrive. */
const CONFIRM_WINDOW: SlotWindowStatusMove<typeof SlotWindowStatus.CONFIRMED> = { from: [SlotWindowStatus.TENTATIVE], to: SlotWindowStatus.CONFIRMED };

/** A Season read with its ids at one provider mapping, which holds one at most for it. */
function toSyncableSeason({ providerMappings, ...season }: SportLeagueSeason & { providerMappings: ReadonlyArray<{ providerSeasonId: string }> }): SyncableSportLeagueSeason {
  return { ...season, providerSeasonId: providerMappings.at(0)?.providerSeasonId ?? null };
}

/** The sport league facts a lock is worked out by (`EventLockRule`). */
const LOCK_RULE_SELECT = { timeZone: true, platformLockProfile: { select: { leadMinutes: true, fallbackDaysBefore: true, fallbackMinuteOfDay: true } } } as const satisfies Prisma.SportLeagueSelect;

/** What one event slot's lock and its Games' are worked out from. */
const SLOT_LOCKS_SELECT = {
  seasonSlot: { select: { id: true, status: true, startsAt: true, startsAtPrecision: true, windowStartsAt: true, locksAt: true, lockSource: true } },
  games: {
    select: { id: true, gameNumber: true, status: true, movedToGameId: true, scheduledDate: true, scheduledDatePrecision: true, locksAt: true, lockSource: true, match: { select: { scheduledDate: true, scheduledDatePrecision: true } } },
    orderBy: { id: 'asc' },
  },
} as const satisfies Prisma.SportEventSlotSelect;

function toEventLockSlot({ seasonSlot, games }: Prisma.SportEventSlotGetPayload<{ select: typeof SLOT_LOCKS_SELECT }>): EventLockSlot {
  return {
    seasonSlotId: seasonSlot.id,
    status: seasonSlot.status,
    startsAt: seasonSlot.startsAt,
    startsAtPrecision: seasonSlot.startsAtPrecision,
    windowStartsAt: seasonSlot.windowStartsAt,
    lock: lockOf(seasonSlot),
    games: games.map((game) => ({
      gameId: game.id,
      status: game.status,
      moved: game.movedToGameId !== null,
      kickoff: gameKickoffWithPrecisionOf(game, game.match),
      lock: lockOf(game),
    })),
  };
}

export class PrismaSportLeagueSeasonRepository implements SportLeagueSeasonRepository {
  constructor(private readonly prisma: RepositoryClient) {}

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
    await this.prisma.$transaction(async (tx) => {
      await tx.sportLeagueSeason.update({ where: { id: sportLeagueSeasonId }, data: { scheduleState }, select: { id: true } });
      // A feed's write changes the standing override of the value in the same transaction (#3281).
      await applyAdminOverrideSyncEffects(tx, enterableFacts.overrideEffects, enterableFacts.at);
      // A schedule stated complete resolves the Season's SEASON_SCHEDULE_NOT_COMPLETE in the same write (#2644).
      if (scheduleState === SeasonScheduleState.COMPLETE) await resolveSeasonScheduleNotCompleteIn(tx, sportLeagueSeasonId, enterableFacts.at);
      if (jobs.length > 0) await backgroundJobsInsert(tx, jobs);
    });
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
      select: { id: true, name: true, syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { id: true, providerLeague: { select: { provider: { select: { syncStart: true } } } } }) },
      relationLoadStrategy: 'join',
    });
    if (league === null) return null;
    const mappingId = kindMappingIdOf(league.syncProviders);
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
      eventsMappingId: mappingId,
      eventsSyncStart: kindMappingOf(league.syncProviders)?.providerLeague.provider.syncStart ?? null,
      seasons: seasons.map((season) => ({
        id: season.id,
        name: season.name,
        championshipYear: season.championshipYear,
        startsAt: season.startsAt,
        endsAt: season.endsAt,
        providerSeasonId: mappingId === null ? null : season.providerMappings[0]?.providerSeasonId ?? null,
      })),
    };
  }

  async createNextSeason(input: NextSeasonCreate, jobs: readonly BackgroundJobRequest[]): Promise<NextSeasonCreateOutcome> {
    const { id: sportLeagueSeasonId, sportLeagueId, sportLeagueProviderMappingId } = input;
    try {
      await mayFailOnConstraint(() => this.prisma.$transaction(async (tx) => {
        // The year the Season counts for gets its ChampionshipYear row with the first Season that
        // names it (#2666); a year another league's Season named already keeps its row.
        await ensureChampionshipYear(tx, input.championshipYear);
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
        await resolveNextSeasonMissingIn(tx, sportLeagueId, input.createdAt);
        if (jobs.length > 0) await backgroundJobsInsert(tx, jobs);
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

  async findSlot(seasonSlotId: string): Promise<SeasonSlotWithEvent | null> {
    const row = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({ where: { id: seasonSlotId }, select: SLOT_WITH_EVENT_SELECT });
    return row === null ? null : toSlotWithEvent(row);
  }

  async findCoverableSlots(sportLeagueSeasonId: string, slotDefinitionIds: readonly string[]): Promise<CoverableSeasonSlotRow[]> {
    if (slotDefinitionIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueSeasonId, sportLeagueCompetitionSlotId: { in: [...slotDefinitionIds] } },
      select: { id: true, sportLeagueCompetitionSlotId: true, sportLeagueSeasonCompetitionId: true, isTestData: true, status: true, locksAt: true, startsAt: true, label: true, eventSlot: { select: { sportEventId: true } } },
    });
    return rows.map((row) => ({
      id: row.id,
      slotDefinitionId: row.sportLeagueCompetitionSlotId,
      seasonCompetitionId: row.sportLeagueSeasonCompetitionId,
      sportEventId: row.eventSlot?.sportEventId ?? null,
      isTestData: row.isTestData,
      status: row.status,
      locksAt: row.locksAt,
      startsAt: row.startsAt,
      label: row.label,
    }));
  }

  async findCurrentSeasonSlots(slotDefinitionIds: readonly string[]): Promise<CurrentSeasonSlot[]> {
    if (slotDefinitionIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueCompetitionSlotId: { in: [...slotDefinitionIds] }, season: { currentOf: { isNot: null } } },
      select: { ...SLOT_WITH_EVENT_SELECT, sportLeagueSeasonCompetitionId: true },
      orderBy: { id: 'asc' },
    });
    return rows.map(({ sportLeagueSeasonCompetitionId, ...row }) => ({ ...toSlotWithEvent(row), seasonCompetitionId: sportLeagueSeasonCompetitionId }));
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

  async findDefaultListedSlotsStartingBetween(after: Date, by: Date): Promise<CurrentSeasonSlot[]> {
    return this.findDefaultListedSlotsStarting({}, after, by);
  }

  async findDefaultListedSlotsOfSportLeaguesStartingBetween(sportLeagueIds: readonly string[], after: Date, by: Date): Promise<CurrentSeasonSlot[]> {
    if (sportLeagueIds.length === 0) return [];
    return this.findDefaultListedSlotsStarting({ sportLeagueId: { in: [...new Set(sportLeagueIds)] } }, after, by);
  }

  /**
   * The current Season slots `where` picks that an active default setup lists, starting after `after` and by `by`.
   *
   * Due: the commissioner notices, coming up and ready for contests, for setups starting in the window.
   */
  private async findDefaultListedSlotsStarting(where: Prisma.SportLeagueSeasonCompetitionSlotWhereInput, after: Date, by: Date): Promise<CurrentSeasonSlot[]> {
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: {
        ...where,
        // Every dated slot has a precision (database check): naming them lets the precision-and-start index serve the window.
        startsAtPrecision: { in: Object.values(PrismaStartPrecision) },
        startsAt: { gt: after, lte: by },
        season: { currentOf: { isNot: null } },
        definition: { templateSlots: { some: { template: { active: true, isDefault: true } } } },
      },
      select: { ...SLOT_WITH_EVENT_SELECT, sportLeagueSeasonCompetitionId: true },
      orderBy: { id: 'asc' },
    });
    return rows.map(({ sportLeagueSeasonCompetitionId, ...row }) => ({ ...toSlotWithEvent(row), seasonCompetitionId: sportLeagueSeasonCompetitionId }));
  }

  async findSlotsByIds(seasonSlotIds: readonly string[]): Promise<SeasonSlotWithEvent[]> {
    if (seasonSlotIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: [...seasonSlotIds] } }, select: SLOT_WITH_EVENT_SELECT });
    return rows.map(toSlotWithEvent);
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

  async findSlotLockKinds(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, SeasonSlotLockKind>> {
    if (seasonSlotIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { id: { in: [...new Set(seasonSlotIds)] } },
      select: { id: true, locksAt: true, sportLeagueId: true, definition: { select: { slotKind: true } } },
      relationLoadStrategy: 'join',
    });
    return new Map(rows.map(({ id, locksAt, sportLeagueId, definition }) => [id, { lockTime: locksAt, slotKind: definition.slotKind, sportLeagueId }] as const));
  }

  async findSlotLockTimes(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, Date | null>> {
    if (seasonSlotIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: [...new Set(seasonSlotIds)] } }, select: { id: true, locksAt: true } });
    return new Map(rows.map(({ id, locksAt }) => [id, locksAt] as const));
  }

  async findSeasonNames(sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (sportLeagueSeasonIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeason.findMany({ where: { id: { in: [...new Set(sportLeagueSeasonIds)] } }, select: { id: true, name: true } });
    return new Map(rows.map(({ id, name }) => [id, name] as const));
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

  async findSyncSlots(sportLeagueSeasonId: string, sportLeagueProviderMappingId: string): Promise<SyncSeasonSlot[]> {
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueSeasonId, isTestData: false },
      select: {
        id: true,
        sportLeagueCompetitionSlotId: true,
        sportLeagueSeasonCompetitionId: true,
        seasonCompetition: { select: { firstGameAt: true, competition: { select: {
          name: true,
          // The league's time zone, which its calendar weeks break in (#2142).
          sportLeague: { select: { timeZone: true } },
          eventGrouping: true,
          // A conference's competition places only its teams' games (#2052): the provider's feed
          // ids of the teams holding the conference this Season, in the same read.
          conference: { select: { seasonTeams: {
            where: { sportLeagueSeasonId },
            select: { team: { select: { providerMappings: {
              where: { participantType: PrismaParticipantType.TEAM, provider: { leagues: { some: { sportLeagues: { some: { id: sportLeagueProviderMappingId } } } } } },
              select: { externalId: true },
            } } } },
          } } },
        } } } },
        startsAt: true,
        startsAtPrecision: true,
        endsAt: true,
        endsAtPrecision: true,
        windowStartsAt: true,
        windowEndsAt: true,
        windowStatus: true,
        status: true,
        // Whether its event placed a Game with a kickoff in it (#2689): its dates then follow its Games.
        eventSlot: { select: { sportEventId: true, games: { where: DATED_GAME_WHERE, select: { id: true }, take: 1 } } },
        providerLinks: { where: { sportLeagueProviderMappingId }, select: { providerValue: true } },
        // The games a root admin confirmed on the slot (#2349): a game with no place is placed only so.
        placedGames: { where: { sportLeagueProviderMappingId }, select: { externalId: true } },
        definition: {
          select: {
            key: true,
            name: true,
            slotKind: true,
            matchFormat: true,
            weekNumber: true,
            providerMappings: {
              where: { sportLeagueProviderMappingId, matchType: { in: [...PLACE_MATCH_TYPES, ...WINDOW_PLACED_MATCH_TYPES, ...CONFIRMED_GAMES_MATCH_TYPES, PrismaSlotProviderMatchType.CALENDAR_WEEK] } },
              select: SLOT_PROVIDER_PLACE_SELECT,
            },
            _count: { select: { templateSlots: { where: { template: { active: true } } } } },
          },
        },
      },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => {
      const mappings = row.definition.providerMappings;
      // The mappings are the selected mapping's alone, so the owner's rule reads them as they are (#2771):
      // a slot placed by confirmed games is never placed by its window.
      const byWindow = mappings.some((mapping) => placesByWindow(mapping.matchType));
      return {
        seasonSlotId: row.id,
        slotDefinitionId: row.sportLeagueCompetitionSlotId,
        key: row.definition.key,
        slotKind: row.definition.slotKind,
        slotName: row.definition.name,
        // A slot has one row other than NAME_PATTERN per provider mapping (the mappings' partial unique key).
        providerPlace: mappings.map(placeOfMappingRow).find((place) => place !== null) ?? null,
        // A Season slot has one link per provider mapping (the links' unique key).
        linkedCode: row.providerLinks.at(0)?.providerValue ?? null,
        coveredByTemplate: row.definition._count.templateSlots > 0,
        sportEventId: row.eventSlot?.sportEventId ?? null,
        seasonCompetitionId: row.sportLeagueSeasonCompetitionId,
        competitionName: row.seasonCompetition.competition.name,
        eventGrouping: row.seasonCompetition.competition.eventGrouping,
        competitionGrouping: row.seasonCompetition.competition.eventGrouping,
        // The synced slots only (`isTestData: false` above).
        testSlot: false,
        conferenceTeams: conferenceTeamsOf(row.seasonCompetition.competition.conference),
        confirmedGameIds: new Set(row.placedGames.map((game) => game.externalId)),
        startsAt: row.startsAt,
        startsAtPrecision: row.startsAtPrecision,
        endsAt: row.endsAt,
        endsAtPrecision: row.endsAtPrecision,
        datedByGames: (row.eventSlot?.games.length ?? 0) > 0,
        status: row.status,
        matchFormat: row.definition.matchFormat,
        placedByWindow: byWindow,
        restOfPhase: mappings.some((mapping) => placesByConfirmedGames(mapping.matchType)),
        // The database check sets the three window columns together.
        window: byWindow && row.windowStartsAt !== null && row.windowEndsAt !== null && row.windowStatus !== null
          ? { startsAt: row.windowStartsAt, endsAt: row.windowEndsAt, status: row.windowStatus }
          : null,
        calendarWeek: calendarWeekOf(row),
      };
    });
  }

  async findTestSyncSlots(sportLeagueSeasonId: string, sportLeagueProviderMappingId: string): Promise<SyncSeasonSlot[]> {
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      // Only for a provider mapping whose provider names our own keys: one read, which finds none for any other.
      where: {
        sportLeagueSeasonId,
        isTestData: true,
        season: { sportLeague: { sportLeagueProviderMappings: { some: { id: sportLeagueProviderMappingId, providerLeague: { provider: { namesOurKeys: true } } } } } },
      },
      select: {
        id: true,
        sportLeagueCompetitionSlotId: true,
        sportLeagueSeasonCompetitionId: true,
        seasonCompetition: { select: { competition: { select: { name: true, eventGrouping: true } } } },
        startsAt: true,
        startsAtPrecision: true,
        endsAt: true,
        endsAtPrecision: true,
        status: true,
        eventSlot: { select: { sportEventId: true, games: { where: DATED_GAME_WHERE, select: { id: true }, take: 1 } } },
        definition: { select: { key: true, name: true, slotKind: true, matchFormat: true, _count: { select: { templateSlots: { where: { template: { active: true } } } } } } },
      },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => ({
      seasonSlotId: row.id,
      slotDefinitionId: row.sportLeagueCompetitionSlotId,
      key: row.definition.key,
      slotKind: row.definition.slotKind,
      slotName: row.definition.name,
      // Placed by its own id alone (#3290): never by its definition's mappings, a window, a week or a name.
      providerPlace: vendorPlace(row.id),
      linkedCode: null,
      coveredByTemplate: row.definition._count.templateSlots > 0,
      sportEventId: row.eventSlot?.sportEventId ?? null,
      seasonCompetitionId: row.sportLeagueSeasonCompetitionId,
      competitionName: row.seasonCompetition.competition.name,
      // A test slot holds an event of its own, never one of its competition's synced events: its
      // event's slots are the ones its document names (`providerEventGroupOf`).
      eventGrouping: EventGrouping.EVENT_PER_SLOT,
      // Its event is named as its competition's are (#3747): a postseason's by the competition.
      competitionGrouping: row.seasonCompetition.competition.eventGrouping,
      testSlot: true,
      // The document names the slot outright, so no conference narrows what it holds.
      conferenceTeams: null,
      confirmedGameIds: new Set<string>(),
      startsAt: row.startsAt,
      startsAtPrecision: row.startsAtPrecision,
      endsAt: row.endsAt,
      endsAtPrecision: row.endsAtPrecision,
      datedByGames: (row.eventSlot?.games.length ?? 0) > 0,
      status: row.status,
      matchFormat: row.definition.matchFormat,
      placedByWindow: false,
      restOfPhase: false,
      window: null,
      calendarWeek: null,
    }));
  }

  async findSlotNamePatterns(sportLeagueProviderMappingId: string): Promise<SlotNamePattern[]> {
    const rows = await this.prisma.sportLeagueCompetitionSlotProviderMapping.findMany({
      where: { sportLeagueProviderMappingId, matchType: PrismaSlotProviderMatchType.NAME_PATTERN, providerValue: { not: null } },
      select: { sportLeagueCompetitionSlotId: true, providerValue: true },
      orderBy: { id: 'asc' },
    });
    return rows.flatMap((row) => (row.providerValue === null ? [] : [{ slotDefinitionId: row.sportLeagueCompetitionSlotId, pattern: row.providerValue }]));
  }

  async findPlayedSessions(sportLeagueProviderMappingId: string): Promise<PlayedSessions> {
    const mapping = await this.prisma.sportLeagueProviderMapping.findUnique({ where: { id: sportLeagueProviderMappingId }, select: PLAYED_SESSIONS_SELECT });
    return mapping === null ? NO_PLAYED_SESSIONS : playedSessionsOfRow(mapping);
  }

  async findScoredFormats(sportLeagueProviderMappingId: string): Promise<CompetitionFormat[]> {
    const rows = await this.prisma.sportLeagueProviderMappingScoredFormat.findMany({
      where: { sportLeagueProviderMappingId },
      select: { format: true },
    });
    return rows.map((row) => row.format);
  }

  async findEventPlayedSessions(sportEventId: string): Promise<PlayedSessions> {
    const mapping = await this.prisma.sportLeagueProviderMapping.findFirst({
      // The provider mapping the event's league's scores sync reads (#3288).
      where: { syncKinds: { some: { syncKind: ProviderSyncKind.SCORES, sportLeague: { sportEvents: { some: { id: sportEventId } } } } } },
      select: PLAYED_SESSIONS_SELECT,
    });
    return mapping === null ? NO_PLAYED_SESSIONS : playedSessionsOfRow(mapping);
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
        eventSlot: { select: { sportEvent: { select: { id: true, status: true } } } },
        season: { select: { sportLeague: { select: { syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { id: true }) } } } },
      },
    });
    if (slot === null) return null;
    const mappingId = kindMappingIdOf(slot.season.sportLeague.syncProviders);
    const event = slot.eventSlot?.sportEvent ?? null;
    const base = {
      seasonSlotId,
      sportLeagueId: slot.sportLeagueId,
      window: slot.windowStartsAt === null || slot.windowEndsAt === null ? null : { startsAt: slot.windowStartsAt, endsAt: slot.windowEndsAt },
      event: event === null ? null : { id: event.id, isDraft: event.status === SportEventStatus.DRAFT },
    };
    if (mappingId === null) return { ...base, provider: null, confirmable: false, confirmed: new Map(), lockedSlotIds: new Set(), teamNames: new Map() };
    const [season, restOfPhase, confirmed, teams] = await Promise.all([
      this.prisma.sportLeagueSeasonProviderMapping.findUnique({
        where: { sportLeagueSeasonId_sportLeagueProviderMappingId: { sportLeagueSeasonId: slot.sportLeagueSeasonId, sportLeagueProviderMappingId: mappingId } },
        select: { providerSeasonId: true },
      }),
      this.prisma.sportLeagueCompetitionSlotProviderMapping.count({
        where: { sportLeagueCompetitionSlotId: slot.sportLeagueCompetitionSlotId, sportLeagueProviderMappingId: mappingId, matchType: { in: [...CONFIRMED_GAMES_MATCH_TYPES] } },
      }),
      this.prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.findMany({
        where: { sportLeagueProviderMappingId: mappingId, seasonSlot: { sportLeagueSeasonId: slot.sportLeagueSeasonId } },
        // Each game's slot, and whether the event playing that slot is released (#2349): its games are locked.
        select: { externalId: true, sportLeagueSeasonCompetitionSlotId: true, seasonSlot: { select: { eventSlot: { select: { sportEvent: { select: { status: true } } } } } } },
      }),
      this.prisma.sportLeagueSeasonTeam.findMany({
        where: { sportLeagueSeasonId: slot.sportLeagueSeasonId },
        select: { team: { select: { name: true, providerMappings: {
          where: { participantType: PrismaParticipantType.TEAM, provider: { leagues: { some: { sportLeagues: { some: { id: mappingId } } } } } },
          select: { externalId: true },
        } } } },
      }),
    ]);
    return {
      ...base,
      provider: { sportLeagueProviderMappingId: mappingId, providerSeasonId: season?.providerSeasonId ?? null },
      confirmable: restOfPhase > 0,
      confirmed: new Map(confirmed.map((row) => [row.externalId, row.sportLeagueSeasonCompetitionSlotId])),
      lockedSlotIds: new Set(confirmed.flatMap((row) => {
        const status = row.seasonSlot.eventSlot?.sportEvent.status;
        return status === undefined || status === SportEventStatus.DRAFT ? [] : [row.sportLeagueSeasonCompetitionSlotId];
      })),
      teamNames: new Map(teams.flatMap(({ team }) => team.providerMappings.map((mapping) => [mapping.externalId, team.name] as const))),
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
    const windowMappings = { where: { matchType: { in: [...WINDOW_PLACED_MATCH_TYPES] } }, select: { sportLeagueProviderMappingId: true, matchType: true } } satisfies Prisma.SportLeagueCompetitionSlot$providerMappingsArgs;
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({
      where: { id: seasonSlotId },
      select: {
        status: true,
        eventSlot: { select: { sportEventId: true } },
        season: { select: { sportLeague: { select: { syncProviders: kindSyncSelect(ProviderSyncKind.EVENTS, { id: true }) } } } },
        definition: { select: { providerMappings: windowMappings } },
        // The windows already set on its competition's other slots, which the new one must not overlap.
        seasonCompetition: { select: { slots: {
          where: { id: { not: seasonSlotId }, windowStartsAt: { not: null }, windowEndsAt: { not: null } },
          select: { id: true, windowStartsAt: true, windowEndsAt: true, definition: { select: { key: true, providerMappings: windowMappings } } },
        } } },
      },
    });
    if (slot === null) return null;
    const selected = kindMappingIdOf(slot.season.sportLeague.syncProviders);
    return {
      seasonSlotId,
      placedByWindow: placedByWindowUnder(selected, slot.definition.providerMappings),
      status: slot.status,
      sportEventId: slot.eventSlot?.sportEventId ?? null,
      otherWindows: windowsPlacedUnder(selected, slot.seasonCompetition.slots),
    };
  }

  async setSlotWindow(seasonSlotId: string, window: SlotWindow, jobs: readonly BackgroundJobRequest[]): Promise<void> {
    await writeSlotWindow(this.prisma, seasonSlotId, window);
    if (jobs.length > 0) await insertBackgroundJobs(this.prisma, jobs);
  }

  async findSlotStartTargets(seasonSlotIds: readonly string[]): Promise<SeasonSlotStartTarget[]> {
    if (seasonSlotIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { id: { in: [...new Set(seasonSlotIds)] } },
      select: {
        id: true, sportLeagueId: true, sportLeagueSeasonId: true, isTestData: true, status: true,
        startsAt: true, startsAtPrecision: true, endsAt: true, endsAtPrecision: true,
        // A Game moved to another is not placed here: the slot's start follows the Games it holds.
        // Its event's league syncs and whether our keys name it: whether a test slot's start is fed (#3706).
        eventSlot: {
          select: {
            sportEventId: true,
            _count: { select: { games: { where: { movedToGameId: null } } } },
            sportEvent: { select: { sportLeagueSeason: { select: { sportLeague: { select: SYNC_PROVIDER_SELECT } } }, _count: NAMED_AT_OUR_KEYS_COUNT } },
          },
        },
      },
      orderBy: { id: 'asc' },
      relationLoadStrategy: 'join',
    });
    return rows.map((row) => ({
      seasonSlotId: row.id,
      sportLeagueId: row.sportLeagueId,
      sportLeagueSeasonId: row.sportLeagueSeasonId,
      // A slot no event plays yet is fed by nothing.
      datedByHand: isSlotDatedByHand(row, {
        kindSyncProviders: row.eventSlot === null ? [] : eventKindSyncProvidersOf(row.eventSlot.sportEvent.sportLeagueSeason.sportLeague, row.isTestData, row.eventSlot.sportEvent._count),
      }),
      status: row.status,
      start: row.startsAt === null || row.startsAtPrecision === null ? null : { at: row.startsAt, precision: row.startsAtPrecision },
      end: row.endsAt === null || row.endsAtPrecision === null ? null : { at: row.endsAt, precision: row.endsAtPrecision },
      sportEventId: row.eventSlot?.sportEventId ?? null,
      hasPlacedGames: (row.eventSlot?._count.games ?? 0) > 0,
    }));
  }

  async writeSlotStart({ seasonSlotId, start, end, jobs }: SeasonSlotStartWrite): Promise<void> {
    await updateSeasonSlot(this.prisma, seasonSlotId, {
      ...(start === null ? { startsAt: null, startsAtPrecision: null } : { startsAt: start.at, startsAtPrecision: start.precision }),
      ...(end === null ? { endsAt: null, endsAtPrecision: null } : { endsAt: end.at, endsAtPrecision: end.precision }),
    });
    if (jobs.length > 0) await insertBackgroundJobs(this.prisma, jobs);
  }

  async findEventSlotKickoffs(sportEventIds: readonly string[]): Promise<EventSlotKickoffs[]> {
    if (sportEventIds.length === 0) return [];
    const rows = await this.prisma.sportEventSlot.findMany({
      // A slot's start is the events sync's fact: a test slot follows its Games only when its event
      // is fed by documents, as any fed slot does; one made by hand keeps the dates a root admin set
      // with it (#2689, #3706), by the one "is this fact fed" rule (`syncMayWrite`).
      where: { sportEventId: { in: [...sportEventIds] }, sportEvent: syncMayWrite(ProviderSyncKind.EVENTS) },
      select: {
        sportEventId: true,
        seasonSlot: { select: { id: true, startsAt: true, startsAtPrecision: true, endsAt: true, endsAtPrecision: true, status: true } },
        games: {
          // The Games `DATED_GAME_WHERE` counts, read through `gameKickoffOf`: the two must agree.
          where: { movedToGameId: null },
          select: { gameNumber: true, scheduledDate: true, scheduledDatePrecision: true, match: { select: { scheduledDate: true, scheduledDatePrecision: true } } },
        },
      },
      orderBy: { id: 'asc' },
    });
    return rows.map(({ sportEventId, seasonSlot, games }) => ({
      sportEventId,
      seasonSlotId: seasonSlot.id,
      startsAt: seasonSlot.startsAt,
      startsAtPrecision: seasonSlot.startsAtPrecision,
      endsAt: seasonSlot.endsAt,
      endsAtPrecision: seasonSlot.endsAtPrecision,
      status: seasonSlot.status,
      kickoffs: games.map((game) => gameKickoffWithPrecisionOf(game, game.match)),
    }));
  }

  async findEventLockRule(sportEventId: string): Promise<EventLockRule> {
    const { sportLeague } = await this.prisma.sportEvent.findUniqueOrThrow({
      where: { id: sportEventId },
      select: { sportLeague: { select: LOCK_RULE_SELECT } },
      // The event, its league and the league's profile in one joined statement.
      relationLoadStrategy: 'join',
    });
    return { timeZone: sportLeague.timeZone, profile: sportLeague.platformLockProfile };
  }

  async findEventLocks(sportEventIds: readonly string[]): Promise<EventLocks[]> {
    if (sportEventIds.length === 0) return [];
    return this.eventLocksWhere({ id: { in: [...sportEventIds] } });
  }

  async findSlotLocks(sportEventId: string, seasonSlotId: string): Promise<EventLocks | null> {
    return this.slotLocksWhere(sportEventId, { sportLeagueSeasonCompetitionSlotId: seasonSlotId });
  }

  async findGameSlotLocks(sportEventId: string, gameId: string): Promise<EventLocks | null> {
    return this.slotLocksWhere(sportEventId, { games: { some: { id: gameId, sportEventId } } });
  }

  /** The event with the one slot of it that `where` names. */
  private async slotLocksWhere(sportEventId: string, where: Prisma.SportEventSlotWhereInput): Promise<EventLocks | null> {
    const slot = await this.prisma.sportEventSlot.findFirst({
      where: { ...where, sportEventId },
      select: { ...SLOT_LOCKS_SELECT, sportEvent: { select: { sportLeague: { select: LOCK_RULE_SELECT } } } },
    });
    if (slot === null) return null;
    const { timeZone, platformLockProfile } = slot.sportEvent.sportLeague;
    return { sportEventId, timeZone, profile: platformLockProfile, slots: [toEventLockSlot(slot)] };
  }

  async findUnfinishedEventLocks(sportLeagueId: string): Promise<EventLocks[]> {
    return this.eventLocksWhere({ sportLeagueId, status: { in: [...NOT_OVER_SPORT_EVENT_STATUSES] } });
  }

  private async eventLocksWhere(where: Prisma.SportEventWhereInput): Promise<EventLocks[]> {
    const events = await this.prisma.sportEvent.findMany({
      where,
      select: {
        id: true,
        sportLeague: { select: LOCK_RULE_SELECT },
        slots: {
          select: SLOT_LOCKS_SELECT,
          orderBy: { id: 'asc' },
        },
      },
    });
    return events.map((event) => ({
      sportEventId: event.id,
      timeZone: event.sportLeague.timeZone,
      profile: event.sportLeague.platformLockProfile,
      slots: event.slots.map(toEventLockSlot),
    }));
  }

  async writeLocks(input: LockWrites): Promise<void> {
    if (input.slots.length === 0 && input.games.length === 0 && input.jobs.length === 0) return;
    // A lock that has passed is never rewritten, whoever asks (#3077).
    const notPassed = notLockedWhere(input.now);
    // Rows moving to the same lock are written together: the Games kicking off at one time, and a
    // test slot's first games started by hand (#3078), cost one update, not one each.
    await this.prisma.$transaction([
      // One update per distinct lock the event's slots move to
      ...sameLockGroups(input.slots, (slot) => slot.seasonSlotId).map(({ ids, lock }) => updateSeasonSlotsWhere(this.prisma, { id: { in: ids }, ...notPassed }, lock)),
      // One update per distinct lock the event's Games move to
      ...sameLockGroups(input.games, (game) => game.gameId).map(({ ids, lock }) => updateGamesWhere(this.prisma, { id: { in: ids }, ...notPassed }, lock)),
      ...(input.jobs.length === 0 ? [] : [backgroundJobsInsert(this.prisma, input.jobs)]),
    ]);
  }

  async recordSyncedSlots(input: SyncedSlotsRecord): Promise<SyncedSlotsWritten> {
    if (input.eventSlots.length === 0 && input.slotDates.length === 0 && input.confirmedWindows.length === 0 && input.startFills.effects.length === 0 && input.jobs.length === 0) return { skippedSeasonSlotIds: [] };
    // A new event slot gives its event Season seats, so the request's remembered seat seeds go.
    return forgettingReads(ReadMemoKey.sportEventSeatSeeds, () => this.prisma.$transaction(async (tx) => {
      // A slot that already has an event keeps it: the unique key on the Season slot skips it.
      if (input.eventSlots.length > 0) {
        await tx.sportEventSlot.createMany({
          data: input.eventSlots.map((row) => ({
            sportEventId: row.sportEventId,
            sportLeagueSeasonId: row.sportLeagueSeasonId,
            sportLeagueSeasonCompetitionSlotId: row.seasonSlotId,
          })),
          skipDuplicates: true,
        });
      }
      // One update per slot whose games moved, each to its own dates, and only while its start is
      // the one the writer read (#3909): a root admin's start entered since stands, as the two
      // writers rule asks (`architecture-rules.md` §5), and the next run decides the slot again.
      const skippedSeasonSlotIds: string[] = [];
      for (const change of input.slotDates) {
        const { count } = await updateSeasonSlotsWhere(tx, { id: change.seasonSlotId, startsAt: change.read.startsAt, startsAtPrecision: change.read.startsAtPrecision }, { startsAt: change.startsAt, startsAtPrecision: change.startsAtPrecision, endsAt: change.endsAt, endsAtPrecision: change.endsAtPrecision });
        if (count === 0) skippedSeasonSlotIds.push(change.seasonSlotId);
      }
      if (input.confirmedWindows.length > 0) await moveSlotWindowStatus(tx, input.confirmedWindows, CONFIRM_WINDOW);
      // A test event's play-in links join the slots it takes (#3693).
      await copyEventPlayInLinks(tx, input.eventSlots.map((row) => row.sportEventId));
      // The new starts change the standing start fills they reached in the same transaction (#3498);
      // a skipped slot's are not written, since its start did not move (#3909).
      const skipped = new Set(skippedSeasonSlotIds);
      await applyAdminOverrideSyncEffects(tx, input.startFills.effects.filter((effect) => !skipped.has(effect.seasonSlotId)), input.startFills.at);
      if (input.jobs.length > 0) await insertBackgroundJobs(tx, input.jobs);
      return { skippedSeasonSlotIds };
    }));
  }
}

/** The feed ids of a conference's teams this Season, or null for a competition with no conference. */
function conferenceTeamsOf(conference: { seasonTeams: Array<{ team: { providerMappings: Array<{ externalId: string }> } }> } | null): ReadonlySet<string> | null {
  return conference === null ? null : new Set(conference.seasonTeams.flatMap(({ team }) => team.providerMappings.map((mapping) => mapping.externalId)));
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
  tx: RepositoryTransactionClient,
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

/** Rows grouped by the lock each moves to (its time and source), with their ids: one write per group. */
function sameLockGroups<Row extends LockTime>(rows: readonly Row[], idOf: (row: Row) => string): Array<{ ids: string[]; lock: LockTime }> {
  const groups = new Map<string, { ids: string[]; lock: LockTime }>();
  for (const row of rows) {
    const key = `${String(row.locksAt.getTime())}:${row.lockSource}`;
    const group = groups.get(key) ?? { ids: [], lock: { locksAt: row.locksAt, lockSource: row.lockSource } };
    group.ids.push(idOf(row));
    groups.set(key, group);
  }
  return [...groups.values()];
}
