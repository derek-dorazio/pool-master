/**
 * Prisma adapter for AdminOverrideRepository, and the one writer of an override's status and
 * close fields (#3281; rules/domain-model-conventions-rules.md §17 *A fed value and an admin's
 * override*). The status moves only here, by a declared move of `ADMIN_OVERRIDE_STATUS_MOVES`,
 * guarded by the statuses it moves from. A sync's effect on an override is written by
 * `PrismaAdminOverrideSyncEffectWriter`, which the fact's own sync write calls in its unit of
 * work, so the value and the override change together or not at all.
 */

import { Prisma } from '@prisma/client';
import type { RowLocks } from './row-locks';
import type { ClientFor } from '../composition/model-owners';
import type { AdminOverrideAdminClose, AdminOverrideEntry, AdminOverrideHeldKeep, AdminOverrideKeep, AdminOverrideRepository, AdminOverrideSyncEffectWriter, EnteredStandingAdminOverride, ListedStandingAdminOverride, StandingTierPlacement, SubjectAdminOverride, AdminOverrideFieldRowDelete, AdminOverrideOfValuation } from '@poolmaster/shared/db';
import {
  ADMIN_OVERRIDE_FACT_SUBJECTS,
  ADMIN_OVERRIDE_STATUS_MOVES,
  adminOverrideSubjectColumnOf,
  adminOverrideSubjectKeyOf,
  AdminOverrideSubject,
  AdminOverrideStatus,
  ProviderSyncFindingStatus,
  STANDING_ADMIN_OVERRIDE_STATUSES,
  statusMoveTo,
  AdminOverrideFact,
  type AdminOverrideFactAt,
  type AdminOverrideRecord,
  type AdminOverrideStatusMove,
  type AdminOverrideStoredValue,
  type AdminOverrideKey,
  type AdminOverrideLocationOf,
  AdminOverrideLockScope,
  type AdminOverrideScope,
  type AdminOverrideSyncEffect,
  type StandingAdminOverride,
  type AdminOverrideSubjectRef,
  AdminOverrideCloseReason,
  ProviderSyncFindingKind,
} from '@poolmaster/shared/domain';
import { toJsonValue } from './prisma-json-value';

/** Each subject's key and where it reads its location from: a new subject does not compile without one. */
const SUBJECT_SELECTS = {
  [AdminOverrideSubject.GAME]: { game: { select: { sportEventId: true } } },
  [AdminOverrideSubject.GAME_SIDE]: { sideResult: { select: { sportEventRoundMatchGameId: true, side: { select: { sideNumber: true } }, game: { select: { sportEventId: true } } } } },
  [AdminOverrideSubject.GAME_PLAYER_STAT]: { playerStat: { select: { sportEventRoundMatchGameId: true, participantId: true, stat: true, game: { select: { sportEventId: true } } } } },
  [AdminOverrideSubject.FIELD_ROW]: { fieldRow: { select: { sportEventId: true } } },
  [AdminOverrideSubject.SEASON]: { sportLeagueSeason: { select: { sportLeagueId: true } } },
  [AdminOverrideSubject.SEASON_SLOT]: { seasonSlot: { select: { sportLeagueId: true, sportLeagueSeasonId: true } } },
  [AdminOverrideSubject.PARTICIPANT]: { participant: { select: { sportLeagueId: true } } },
  [AdminOverrideSubject.SLOT_VALUATION]: { valuation: { select: { sportEventId: true, sportEventParticipantId: true, slot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } } },
  [AdminOverrideSubject.EVENT]: { sportEvent: { select: { sportLeagueId: true } } },
} as const satisfies { readonly [Subject in AdminOverrideSubject]: Prisma.AdminOverrideSelect };

const STANDING_SELECT = {
  id: true,
  fact: true,
  kind: true,
  status: true,
  sportEventRoundMatchGameId: true,
  sportEventRoundMatchGameSideResultId: true,
  sportEventRoundMatchGamePlayerStatId: true,
  sportEventParticipantId: true,
  sportLeagueSeasonId: true,
  seasonSlotId: true,
  participantId: true,
  sportEventSlotParticipantValuationId: true,
  sportEventId: true,
  enteredByUserId: true,
  enteredAt: true,
  note: true,
  keptAgainstFeedValue: true,
  heldFeedValue: true,
  heldFeedValueAt: true,
  // Where its value is, through each subject's key: each subject's event, Season or league, and a side's Game and number.
  ...SUBJECT_SELECTS[AdminOverrideSubject.GAME],
  ...SUBJECT_SELECTS[AdminOverrideSubject.GAME_SIDE],
  ...SUBJECT_SELECTS[AdminOverrideSubject.GAME_PLAYER_STAT],
  ...SUBJECT_SELECTS[AdminOverrideSubject.FIELD_ROW],
  ...SUBJECT_SELECTS[AdminOverrideSubject.SEASON],
  ...SUBJECT_SELECTS[AdminOverrideSubject.SEASON_SLOT],
  ...SUBJECT_SELECTS[AdminOverrideSubject.PARTICIPANT],
  ...SUBJECT_SELECTS[AdminOverrideSubject.SLOT_VALUATION],
  ...SUBJECT_SELECTS[AdminOverrideSubject.EVENT],
} as const satisfies Prisma.AdminOverrideSelect;

type StandingRow = Prisma.AdminOverrideGetPayload<{ select: typeof STANDING_SELECT }>;

const RECORD_SELECT = {
  ...STANDING_SELECT,
  closeReason: true,
  closedValue: true,
  enteredBy: { select: { id: true, firstName: true, lastName: true, username: true, email: true } },
} as const satisfies Prisma.AdminOverrideSelect;

type RecordRow = Prisma.AdminOverrideGetPayload<{ select: typeof RECORD_SELECT }>;

const STANDING = { status: { in: [...STANDING_ADMIN_OVERRIDE_STATUSES] } } as const satisfies Prisma.AdminOverrideWhereInput;

const CLOSE = statusMoveTo(ADMIN_OVERRIDE_STATUS_MOVES, AdminOverrideStatus.CLOSED);
const KEEP = statusMoveTo(ADMIN_OVERRIDE_STATUS_MOVES, AdminOverrideStatus.KEPT_OVER_FEED);
/** A kept override goes back to OPEN when the feed sends a value the admin never ruled on. */
const REOPEN_KEPT = statusMoveTo(ADMIN_OVERRIDE_STATUS_MOVES, AdminOverrideStatus.OPEN);

/**
 * The findings about an override, latest raised first: one per kind of finding an override can
 * have (its subject is the override), so a handful at most.
 */
const OVERRIDE_FINDINGS = { select: { id: true, status: true, syncRunId: true }, orderBy: [{ lastSeenAt: 'desc' }, { id: 'asc' }] } as const satisfies Prisma.AdminOverride$findingsArgs;

const ENTERED_SELECT = { ...STANDING_SELECT, enteredBy: RECORD_SELECT.enteredBy } as const satisfies Prisma.AdminOverrideSelect;

const LISTED_SELECT = {
  ...ENTERED_SELECT,
  findings: OVERRIDE_FINDINGS,
} as const satisfies Prisma.AdminOverrideSelect;

export class PrismaAdminOverrideRepository implements AdminOverrideRepository {
  constructor(private readonly prisma: ClientFor<'adminOverrides'>, private readonly locks: Pick<RowLocks, 'sportEvent' | 'sportLeagueSeason' | 'participantsForOverrides'>) {}

  /** Each kind of scope's row lock: a new kind does not compile without its case. */
  async lockScope(scope: AdminOverrideScope): Promise<void> {
    switch (scope.kind) {
      case AdminOverrideLockScope.SPORT_EVENT:
        await this.locks.sportEvent(scope.sportEventId);
        return;
      case AdminOverrideLockScope.SEASON:
        await this.locks.sportLeagueSeason(scope.sportLeagueSeasonId);
        return;
      case AdminOverrideLockScope.PARTICIPANT:
        // A participants' scope names its rows already (#3285): taken in id order in one statement.
        await this.locks.participantsForOverrides(scope.participantIds);
        return;
    }
  }

  /**
   * Cases, each read under the scope's lock:
   * - a kickoff's override: its Game is in the event
   * - a side's override: its side result's Game is in the event
   * - a field row's override: its field row is in the event
   * - a Season's own override (#2644): keyed by the Season
   * - a Season slot's override (#3498): its slot is in the Season
   * - a participant's own override (#3285): keyed by one of the participants
   * - a tier's or price's override: its valuation is in the event
   * - an event's own override (#3285): keyed by the event
   * - no facts: the lock taken, no read
   */
  async standingOverridesToWrite(scope: AdminOverrideScope, facts: readonly AdminOverrideFact[]): Promise<StandingAdminOverride[]> {
    // The scope's lock first (#3555): no read of them here is unlocked.
    await this.lockScope(scope);
    const subjectsInScope = subjectsInScopeOf(scope);
    // One read per subject the facts are kept on, each by its own index: an OR across the subject
    // joins reads the table whole (as #3500 found). A subject none of the facts is kept on, or that
    // is not in the scope, is not read.
    const readOf = async (subject: AdminOverrideSubject) => {
      const asked = facts.filter((fact) => ADMIN_OVERRIDE_FACT_SUBJECTS[fact] === subject);
      const inScope = subjectsInScope[subject];
      if (asked.length === 0 || inScope === null) return [];
      return this.prisma.adminOverride.findMany({
        where: { ...STANDING, fact: { in: asked }, ...inScope },
        select: STANDING_SELECT,
        orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }],
        relationLoadStrategy: 'join',
      });
    };
    // Every subject's read, keyed by subject: a new subject does not compile without one.
    const bySubject = {
      [AdminOverrideSubject.GAME]: readOf(AdminOverrideSubject.GAME),
      [AdminOverrideSubject.GAME_SIDE]: readOf(AdminOverrideSubject.GAME_SIDE),
      [AdminOverrideSubject.GAME_PLAYER_STAT]: readOf(AdminOverrideSubject.GAME_PLAYER_STAT),
      [AdminOverrideSubject.FIELD_ROW]: readOf(AdminOverrideSubject.FIELD_ROW),
      [AdminOverrideSubject.SEASON]: readOf(AdminOverrideSubject.SEASON),
      [AdminOverrideSubject.SEASON_SLOT]: readOf(AdminOverrideSubject.SEASON_SLOT),
      [AdminOverrideSubject.PARTICIPANT]: readOf(AdminOverrideSubject.PARTICIPANT),
      [AdminOverrideSubject.SLOT_VALUATION]: readOf(AdminOverrideSubject.SLOT_VALUATION),
      [AdminOverrideSubject.EVENT]: readOf(AdminOverrideSubject.EVENT),
    } as const satisfies { readonly [Subject in AdminOverrideSubject]: Promise<unknown> };
    const rows = (await Promise.all(Object.values(bySubject))).flat();
    return rows
      .sort((left, right) => left.enteredAt.getTime() - right.enteredAt.getTime() || left.id.localeCompare(right.id))
      .map(toStanding);
  }

  /**
   * Cases:
   * - a kickoff's override: keyed by one of the Games
   * - a side's period scores' override: keyed by a side result of one of the Games
   */
  async standingOverridesForGames(gameIds: readonly string[], facts: readonly AdminOverrideFact[]): Promise<StandingAdminOverride[]> {
    if (gameIds.length === 0 || facts.length === 0) return [];
    const rows = await this.prisma.adminOverride.findMany({
      where: {
        ...STANDING,
        fact: { in: [...facts] },
        OR: [
          { sportEventRoundMatchGameId: { in: [...gameIds] } },
          { sideResult: { sportEventRoundMatchGameId: { in: [...gameIds] } } },
        ],
      },
      select: STANDING_SELECT,
      orderBy: { enteredAt: 'asc' },
      relationLoadStrategy: 'join',
    });
    return rows.map(toStanding);
  }

  /** Cases: a field row's ranking, seed, odds or status override, keyed by one of the rows. */
  async standingOverridesForFieldRows(sportEventParticipantIds: readonly string[], facts: readonly AdminOverrideFact[]): Promise<StandingAdminOverride[]> {
    if (sportEventParticipantIds.length === 0 || facts.length === 0) return [];
    const rows = await this.prisma.adminOverride.findMany({
      where: { ...STANDING, fact: { in: [...facts] }, sportEventParticipantId: { in: [...sportEventParticipantIds] } },
      select: STANDING_SELECT,
      orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }],
      relationLoadStrategy: 'join',
    });
    return rows.map(toStanding);
  }

  /** Cases: a tier's or a price's override, keyed by a valuation of one of the field rows. */
  async standingOverridesOnValuationsOf(sportEventId: string, sportEventParticipantIds: readonly string[]): Promise<StandingAdminOverride[]> {
    if (sportEventParticipantIds.length === 0) return [];
    const rows = await this.prisma.adminOverride.findMany({
      where: { ...STANDING, valuation: { sportEventId, sportEventParticipantId: { in: [...sportEventParticipantIds] } } },
      select: STANDING_SELECT,
      orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }],
      relationLoadStrategy: 'join',
    });
    return rows.map(toStanding);
  }

  /**
   * Cases: a standing tier override of a valuation in a tier of the slot's set, with its row and the
   * tier's key; leaves-others: one of a valuation in no tier, a closed one, and one
   * of another slot's set are left out.
   */
  async standingTierPlacementsIn(sportEventId: string, sportEventSlotId: string): Promise<StandingTierPlacement[]> {
    const rows = await this.prisma.adminOverride.findMany({
      // The event as well as the slot, so the read takes the valuations' event index.
      where: { ...STANDING, fact: AdminOverrideFact.SLOT_VALUATION_TIER, valuation: { sportEventId, sportEventSlotId, tier: { isNot: null } } },
      select: { id: true, valuation: { select: { sportEventParticipantId: true, tier: { select: { tierKey: true } } } } },
      orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }],
      relationLoadStrategy: 'join',
    });
    return rows.flatMap(({ id, valuation }) => (valuation?.tier == null ? [] : [{ overrideId: id, sportEventParticipantId: valuation.sportEventParticipantId, tierKey: valuation.tier.tierKey }]));
  }

  /** Cases: an override of any fact keyed to one of the rows, of the kind named. */
  async standingOverridesOn(subject: AdminOverrideSubject, subjectIds: readonly string[]): Promise<StandingAdminOverride[]> {
    if (subjectIds.length === 0) return [];
    const rows = await this.prisma.adminOverride.findMany({
      where: { ...STANDING, [adminOverrideSubjectColumnOf(subject)]: { in: [...subjectIds] } },
      select: STANDING_SELECT,
      orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }],
      relationLoadStrategy: 'join',
    });
    return rows.map(toStanding);
  }

  /**
   * Cases:
   * - an override of a Game: answered whatever its status
   * - an override of a side of a Game: answered through its side result's Game
   * - an override of a player's stat in a Game (#3284): answered through its stat row's Game
   * - no Games: no read
   */
  async overridesOnGames(gameIds: readonly string[]): Promise<AdminOverrideRecord[]> {
    if (gameIds.length === 0) return [];
    // Three reads, each by its own index: an OR across the side result and stat row joins reads the table whole.
    const read = (where: Prisma.AdminOverrideWhereInput) => this.prisma.adminOverride.findMany({ where, select: RECORD_SELECT, orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }], relationLoadStrategy: 'join' });
    const [onGames, onSides, onPlayerStats] = await Promise.all([
      read({ sportEventRoundMatchGameId: { in: [...gameIds] } }),
      read({ sideResult: { sportEventRoundMatchGameId: { in: [...gameIds] } } }),
      read({ playerStat: { sportEventRoundMatchGameId: { in: [...gameIds] } } }),
    ]);
    return [...onGames, ...onSides, ...onPlayerStats].sort((a, b) => a.enteredAt.getTime() - b.enteredAt.getTime() || a.id.localeCompare(b.id)).map(toRecord);
  }

  /**
   * Cases:
   * - a kickoff's override: its Game is in an event of the league
   * - a side's period scores' override: its side result's Game is in an event of the league
   * - a field row's override: its field row is in an event of the league
   * - a Season's own override (#2644): the Season is the league's
   * - a Season slot's override (#3498): the slot is the league's
   * - a participant's own override (#3285): the participant is the league's
   * - a tier's or price's override: its valuation's slot is in an event of the league
   * - an event's own override (#3285): the event is the league's
   */
  async standingOverridesOfLeague(sportLeagueId: string, facts: readonly AdminOverrideFact[]): Promise<StandingAdminOverride[]> {
    if (facts.length === 0) return [];
    const ofLeague = { eventSlot: { sportEvent: { sportLeagueId } } } as const satisfies Prisma.SportEventRoundMatchGameWhereInput;
    // Each subject's way to its league: a new subject does not compile without one.
    const subjectsOfLeague = {
      [AdminOverrideSubject.GAME]: { game: ofLeague },
      [AdminOverrideSubject.GAME_SIDE]: { sideResult: { game: ofLeague } },
      [AdminOverrideSubject.GAME_PLAYER_STAT]: { playerStat: { game: ofLeague } },
      [AdminOverrideSubject.FIELD_ROW]: { fieldRow: { sportEvent: { sportLeagueId } } },
      [AdminOverrideSubject.SEASON]: { sportLeagueSeason: { sportLeagueId } },
      [AdminOverrideSubject.SEASON_SLOT]: { seasonSlot: { sportLeagueId } },
      [AdminOverrideSubject.PARTICIPANT]: { participant: { sportLeagueId } },
      [AdminOverrideSubject.SLOT_VALUATION]: { valuation: { slot: { sportEvent: { sportLeagueId } } } },
      [AdminOverrideSubject.EVENT]: { sportEvent: { sportLeagueId } },
    } as const satisfies { readonly [Subject in AdminOverrideSubject]: Prisma.AdminOverrideWhereInput };
    const rows = await this.prisma.adminOverride.findMany({
      where: { ...STANDING, fact: { in: [...facts] }, OR: Object.values(subjectsOfLeague) },
      select: STANDING_SELECT,
      orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toStanding);
  }

  async standingKickoffsOfSeasons(sportLeagueId: string, sportLeagueSeasonIds: readonly string[]): Promise<Array<{ id: string; gameId: string }>> {
    if (sportLeagueSeasonIds.length === 0) return [];
    const rows = await this.prisma.adminOverride.findMany({
      where: { ...STANDING, fact: AdminOverrideFact.GAME_KICKOFF, game: { match: { sportEvent: { sportLeagueId, sportLeagueSeasonId: { in: [...sportLeagueSeasonIds] } } } } },
      select: { id: true, sportEventRoundMatchGameId: true },
      orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }],
    });
    return rows.flatMap(({ id, sportEventRoundMatchGameId: gameId }) => (gameId === null ? [] : [{ id, gameId }]));
  }

  /**
   * Cases:
   * - the run that last met it: the latest raised of its findings, open or not; null with none
   * - its open finding: null when none is open
   */
  async standingOverrides(): Promise<ListedStandingAdminOverride[]> {
    // One joined statement (#2544): each row reaches its location through its own kind of subject.
    const rows = await this.prisma.adminOverride.findMany({
      relationLoadStrategy: 'join',
      where: STANDING,
      select: LISTED_SELECT,
      orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => ({
      ...toStanding(row),
      enteredBy: row.enteredBy,
      lastSyncRunId: row.findings.find((finding) => finding.syncRunId !== null)?.syncRunId ?? null,
      openFindingId: row.findings.find((finding) => finding.status === ProviderSyncFindingStatus.OPEN)?.id ?? null,
    }));
  }

  async standingOverridesOfResults(gameIds: readonly string[]): Promise<EnteredStandingAdminOverride[]> {
    if (gameIds.length === 0) return [];
    // Two reads, each by its own index: an OR across the side result join reads the table whole.
    const read = (where: Prisma.AdminOverrideWhereInput) => this.prisma.adminOverride.findMany({ relationLoadStrategy: 'join', where: { ...STANDING, ...where }, select: ENTERED_SELECT, orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }] });
    const [onGames, onSides] = await Promise.all([
      read({ sportEventRoundMatchGameId: { in: [...gameIds] } }),
      read({ sideResult: { sportEventRoundMatchGameId: { in: [...gameIds] } } }),
    ]);
    return [...onGames, ...onSides].map((row) => ({ ...toStanding(row), enteredBy: row.enteredBy }));
  }

  async standingOverride(subject: AdminOverrideKey): Promise<StandingAdminOverride | null> {
    const row = await this.prisma.adminOverride.findFirst({
      where: { ...STANDING, fact: subject.fact, [adminOverrideSubjectKeyOf(subject.fact)]: subject.subjectId },
      select: STANDING_SELECT,
    });
    return row === null ? null : toStanding(row);
  }

  /**
   * Cases:
   * - a subject of each fact: its standing override, by the fact's own key column
   * - leaves-others: a closed override of the subject, and a standing one of another subject, are left out
   */
  async standingOverridesOf(subjects: readonly AdminOverrideKey[]): Promise<StandingAdminOverride[]> {
    if (subjects.length === 0) return [];
    const rows = await this.prisma.adminOverride.findMany({
      where: { ...STANDING, OR: subjects.map((subject) => ({ fact: subject.fact, [adminOverrideSubjectKeyOf(subject.fact)]: subject.subjectId })) },
      select: STANDING_SELECT,
    });
    return rows.map(toStanding);
  }

  /**
   * Cases:
   * - a row's standing override of each of its facts, oldest entry first, each with its open finding
   * - a replaced fill of the row while its ADMIN_FILL_REPLACED finding is open
   * - leaves-others: a closed override of the row with no open finding, and another row's standing override, are left out
   */
  async subjectOverrides(row: AdminOverrideSubjectRef): Promise<SubjectAdminOverride[]> {
    const rows = await this.prisma.adminOverride.findMany({
      where: {
        [adminOverrideSubjectColumnOf(row.subject)]: row.subjectId,
        OR: [STANDING, { status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_STATED, findings: { some: { kind: ProviderSyncFindingKind.ADMIN_FILL_REPLACED, status: ProviderSyncFindingStatus.OPEN } } }],
      },
      select: { ...RECORD_SELECT, findings: { where: { status: ProviderSyncFindingStatus.OPEN }, select: { id: true }, orderBy: [{ lastSeenAt: 'desc' }, { id: 'asc' }] } },
      orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(({ findings, ...record }) => ({ override: toRecord(record), openFindingId: findings[0]?.id ?? null }));
  }

  async findByIds(overrideIds: readonly string[]): Promise<AdminOverrideRecord[]> {
    if (overrideIds.length === 0) return [];
    const rows = await this.prisma.adminOverride.findMany({ where: { id: { in: [...overrideIds] } }, select: RECORD_SELECT });
    return rows.map(toRecord);
  }

  async find(overrideId: string): Promise<AdminOverrideRecord | null> {
    const row = await this.prisma.adminOverride.findUnique({ where: { id: overrideId }, select: RECORD_SELECT });
    return row === null ? null : toRecord(row);
  }

  /** Standing OPEN is the column's default. */
  async open(entry: AdminOverrideEntry): Promise<StandingAdminOverride> {
    return toStanding(await this.prisma.adminOverride.create({ data: entryRow(entry), select: STANDING_SELECT }));
  }

  async openMany(entries: readonly AdminOverrideEntry[]): Promise<void> {
    if (entries.length === 0) return;
    await this.prisma.adminOverride.createMany({ data: entries.map(entryRow) });
  }

  async closeByAdmin(overrideId: string, close: AdminOverrideAdminClose): Promise<boolean> {
    return closeOneByAdmin(this.prisma, overrideId, close);
  }

  async closeManyByAdmin(closes: ReadonlyArray<{ overrideId: string; close: AdminOverrideAdminClose }>): Promise<string[]> {
    const closed: string[] = [];
    // One guarded write per override, each its own closed value (waits on #2834, as
    // `applyAdminOverrideSyncEffects`): a row's facts or a save's superseded hand placements, a few at most.
    for (const { overrideId, close } of closes) if (await closeOneByAdmin(this.prisma, overrideId, close)) closed.push(overrideId);
    return closed;
  }

  async keepEachOverFeed(keeps: readonly AdminOverrideHeldKeep[], keep: Omit<AdminOverrideKeep, 'keptAgainstFeedValue'>): Promise<string[]> {
    const kept: string[] = [];
    // One guarded write per correction, each kept against its own feed value: a row's, four at most (waits on #2834).
    for (const { overrideId, keptAgainstFeedValue } of keeps) {
      if (await moveStatus(this.prisma, overrideId, KEEP, { ...keep, keptAgainstFeedValue: toJsonValue(keptAgainstFeedValue) })) kept.push(overrideId);
    }
    return kept;
  }

  async deleteOfParticipant(participantId: string): Promise<void> {
    await this.prisma.adminOverride.deleteMany({ where: { participantId } });
    // Its box score stats' overrides (#3284): their key refuses the cascade to its stat rows.
    await this.prisma.adminOverride.deleteMany({ where: { playerStat: { player: { id: participantId } } } });
  }

  async deleteOfSportLeague(sportLeagueId: string): Promise<void> {
    // Two statements, each through its own key's index: one filter over both reads the table whole.
    await this.prisma.adminOverride.deleteMany({ where: { seasonSlot: { sportLeagueId } } });
    await this.prisma.adminOverride.deleteMany({ where: { sportLeagueSeason: { sportLeagueId } } });
  }

  async deleteOfSportEvent(sportEventId: string): Promise<void> {
    // One delete per subject, each by its own index: an OR across the joins reads the table whole.
    await this.prisma.adminOverride.deleteMany({ where: { game: { sportEventId } } });
    await this.prisma.adminOverride.deleteMany({ where: { sideResult: { game: { sportEventId } } } });
    await this.prisma.adminOverride.deleteMany({ where: { playerStat: { game: { sportEventId } } } });
    await this.prisma.adminOverride.deleteMany({ where: { fieldRow: { sportEventId } } });
    await this.prisma.adminOverride.deleteMany({ where: { valuation: { sportEventId } } });
    await this.prisma.adminOverride.deleteMany({ where: { sportEventId } });
  }

  async deleteOfFieldRows({ sportEventIds, sportEventParticipantIds, sportEventRoundMatchIds }: AdminOverrideFieldRowDelete): Promise<void> {
    if (sportEventParticipantIds.length === 0) return;
    const ofRows = { sportEventParticipantId: { in: [...sportEventParticipantIds] } };
    await this.prisma.adminOverride.deleteMany({ where: ofRows });
    // By the valuations' (event, field row) index.
    if (sportEventIds.length > 0) await this.prisma.adminOverride.deleteMany({ where: { valuation: { sportEventId: { in: [...sportEventIds] }, ...ofRows } } });
    // A round result an admin entered in a match that goes with the row: the side result's key refuses the cascade while one stands.
    if (sportEventRoundMatchIds.length > 0) await this.prisma.adminOverride.deleteMany({ where: { sideResult: { sportEventRoundMatchId: { in: [...sportEventRoundMatchIds] }, side: ofRows } } });
  }

  async deleteOfDroppedMatches(overrideIds: readonly string[]): Promise<void> {
    if (overrideIds.length > 0) await this.prisma.adminOverride.deleteMany({ where: { id: { in: [...overrideIds] } } });
  }

  async findStandingOfValuations(valuationIds: readonly string[]): Promise<ReadonlyMap<string, readonly AdminOverrideOfValuation[]>> {
    if (valuationIds.length === 0) return new Map();
    const rows = await this.prisma.adminOverride.findMany({
      where: { valuation: { id: { in: [...valuationIds] } }, status: { in: [...STANDING_ADMIN_OVERRIDE_STATUSES] } },
      select: { id: true, fact: true, valuation: { select: { id: true } } },
    });
    const byValuation = new Map<string, AdminOverrideOfValuation[]>();
    for (const { id, fact, valuation } of rows) {
      if (valuation !== null) byValuation.set(valuation.id, [...(byValuation.get(valuation.id) ?? []), { id, fact }]);
    }
    return byValuation;
  }
}

/**
 * The override table's delegate as a status move needs it, its one guarded UPDATE: the owner's own
 * client has it, and so does the transaction a fact writer still calls
 * `applyAdminOverrideSyncEffects` with.
 */
interface AdminOverrideUpdateDelegate {
  updateMany(args: { where: Prisma.AdminOverrideWhereInput; data: MoveRiders & { status?: AdminOverrideStatus } }): PromiseLike<{ count: number }>;
}
interface AdminOverrideUpdates {
  readonly adminOverride: AdminOverrideUpdateDelegate;
}

/** Closes one standing override in a root admin's name: false when it no longer stood. */
function closeOneByAdmin(db: AdminOverrideUpdates, overrideId: string, { reason, closedByUserId, closedAt, closedValue }: AdminOverrideAdminClose): Promise<boolean> {
  return moveStatus(db, overrideId, CLOSE, { closeReason: reason, closedByUserId, closedAt, closedValue: storedOrNull(closedValue) });
}

/**
 * Where each kind of subject is found in a scope, by the scope's kind (#2644): a subject that is
 * never in a scope of that kind is null there, and is not read. A new subject or scope does not
 * compile without its row.
 */
function subjectsInScopeOf(scope: AdminOverrideScope): { readonly [Subject in AdminOverrideSubject]: Prisma.AdminOverrideWhereInput | null } {
  switch (scope.kind) {
    case AdminOverrideLockScope.SPORT_EVENT: {
      const ofEvent = { sportEventId: scope.sportEventId } as const satisfies Prisma.SportEventRoundMatchGameWhereInput;
      return {
        [AdminOverrideSubject.GAME]: { game: ofEvent },
        [AdminOverrideSubject.GAME_SIDE]: { sideResult: { game: ofEvent } },
        [AdminOverrideSubject.GAME_PLAYER_STAT]: { playerStat: { game: ofEvent } },
        [AdminOverrideSubject.FIELD_ROW]: { fieldRow: { sportEventId: scope.sportEventId } },
        [AdminOverrideSubject.SEASON]: null,
        [AdminOverrideSubject.SEASON_SLOT]: null,
        [AdminOverrideSubject.PARTICIPANT]: null,
        [AdminOverrideSubject.SLOT_VALUATION]: { valuation: { sportEventId: scope.sportEventId } },
        [AdminOverrideSubject.EVENT]: { sportEventId: scope.sportEventId },
      };
    }
    case AdminOverrideLockScope.SEASON:
      return {
        [AdminOverrideSubject.GAME]: null,
        [AdminOverrideSubject.GAME_SIDE]: null,
        [AdminOverrideSubject.GAME_PLAYER_STAT]: null,
        [AdminOverrideSubject.FIELD_ROW]: null,
        [AdminOverrideSubject.SEASON]: { sportLeagueSeasonId: scope.sportLeagueSeasonId },
        [AdminOverrideSubject.SEASON_SLOT]: { seasonSlot: { sportLeagueSeasonId: scope.sportLeagueSeasonId } },
        [AdminOverrideSubject.PARTICIPANT]: null,
        [AdminOverrideSubject.SLOT_VALUATION]: null,
        [AdminOverrideSubject.EVENT]: null,
      };
    case AdminOverrideLockScope.PARTICIPANT:
      return {
        [AdminOverrideSubject.GAME]: null,
        [AdminOverrideSubject.GAME_SIDE]: null,
        [AdminOverrideSubject.GAME_PLAYER_STAT]: null,
        [AdminOverrideSubject.FIELD_ROW]: null,
        [AdminOverrideSubject.SEASON]: null,
        [AdminOverrideSubject.SEASON_SLOT]: null,
        [AdminOverrideSubject.PARTICIPANT]: { participantId: { in: [...scope.participantIds] } },
        [AdminOverrideSubject.SLOT_VALUATION]: null,
        [AdminOverrideSubject.EVENT]: null,
      };
  }
}

/** An entry's new row, keyed by its fact's own subject column. */
function entryRow({ subject, kind, enteredByUserId, enteredAt, note }: AdminOverrideEntry): Prisma.AdminOverrideCreateManyInput {
  return { fact: subject.fact, [adminOverrideSubjectKeyOf(subject.fact)]: subject.subjectId, kind, enteredByUserId, enteredAt, note };
}

/** The columns that ride a status move: the kept fields with a keep, the close fields with a close, the held value with a reopen. */
type MoveRiders = Pick<Prisma.AdminOverrideUncheckedUpdateManyInput,
  'keptByUserId' | 'keptAt' | 'keptNote' | 'keptAgainstFeedValue' | 'heldFeedValue' | 'heldFeedValueAt' | 'closeReason' | 'closedByUserId' | 'closedAt' | 'closedValue'>;

/** The one write of an override's status: a declared move, only while the row is still in a status it starts from. */
async function moveStatus(db: AdminOverrideUpdates, overrideId: string, move: AdminOverrideStatusMove, riders: MoveRiders): Promise<boolean> {
  const moved = await db.adminOverride.updateMany({
    where: { id: overrideId, status: { in: [...move.from] } },
    data: { ...riders, status: move.to },
  });
  return moved.count === 1;
}

/**
 * Writes what one sync did to the standing overrides of the values it reached, in that sync's
 * transaction (or its unit of work). An override that closed meanwhile is left as it closed.
 *
 * Cases:
 * - held: the feed's differing value is recorded on a standing override, whose status stays
 * - held against a kept override: the same, and the override goes back to OPEN
 * - closed: the feed's value now stands, and the override closes with its reason
 */
async function applyAdminOverrideSyncEffects(tx: AdminOverrideUpdates, effects: readonly AdminOverrideSyncEffect[], at: Date): Promise<void> {
  // The overrides one sync reached, each row its own value (waits on #2834). A standing override
  // is rare, and a held value is written only when it changes, so a run has few of these or none.
  for (const effect of effects) await applySyncEffect(tx, effect, at);
}

/**
 * The admin overrides owner's write of a sync's effects, as a port (#3975): what the composition
 * root hands a fact writer built for another owner, whose client has no override table. It writes
 * through the owner's client, which joins the unit of work the fact's write is in.
 */
export class PrismaAdminOverrideSyncEffectWriter implements AdminOverrideSyncEffectWriter {
  constructor(private readonly prisma: ClientFor<'adminOverrides'>) {}

  applySyncEffects(effects: readonly AdminOverrideSyncEffect[], at: Date): Promise<void> {
    return applyAdminOverrideSyncEffects(this.prisma, effects, at);
  }
}

function applySyncEffect(tx: AdminOverrideUpdates, effect: AdminOverrideSyncEffect, at: Date): Promise<boolean> {
  if (effect.effect === 'CLOSE') return moveStatus(tx, effect.overrideId, CLOSE, { closeReason: effect.reason, closedAt: at, closedValue: storedOrNull(effect.closedValue) });
  const held = { heldFeedValue: toJsonValue(effect.heldFeedValue), heldFeedValueAt: at };
  return effect.reopens ? moveStatus(tx, effect.overrideId, REOPEN_KEPT, held) : writeHeldFeedValue(tx, effect.overrideId, held);
}

/** Records the feed's held-out value on an override that still stands, its status as it is. */
async function writeHeldFeedValue(tx: AdminOverrideUpdates, overrideId: string, held: Pick<MoveRiders, 'heldFeedValue' | 'heldFeedValueAt'>): Promise<boolean> {
  const written = await tx.adminOverride.updateMany({ where: { id: overrideId, ...STANDING }, data: held });
  return written.count === 1;
}

function storedOrNull(value: AdminOverrideStoredValue | null): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value === null ? Prisma.DbNull : toJsonValue(value);
}

function toStanding(row: StandingRow): StandingAdminOverride {
  if (row.status === AdminOverrideStatus.CLOSED) throw new Error(`Override ${row.id} is closed, and was read as standing.`);
  return { ...fieldsOf(row), ...factAtOf(row), status: row.status };
}

function toRecord(row: RecordRow): AdminOverrideRecord {
  return { ...fieldsOf(row), ...factAtOf(row), status: row.status, enteredBy: row.enteredBy, closeReason: row.closeReason, closedValue: row.closedValue };
}

/**
 * Each subject's key on a row and its location, read through that subject's own key: the table is
 * exhaustive over the subjects, so a new subject does not compile without one. A row whose fact's
 * subject key is empty is a broken row (the database pairs each fact with its key), never a skip.
 */
const SUBJECT_LOCATIONS: { readonly [Subject in AdminOverrideSubject]: (row: StandingRow) => { subjectId: string; where: AdminOverrideLocationOf<Subject> } | null } = {
  [AdminOverrideSubject.GAME]: (row) => (row.game === null || row.sportEventRoundMatchGameId === null ? null : {
    subjectId: row.sportEventRoundMatchGameId,
    where: { subject: AdminOverrideSubject.GAME, sportEventId: row.game.sportEventId, gameId: row.sportEventRoundMatchGameId },
  }),
  [AdminOverrideSubject.GAME_SIDE]: (row) => (row.sideResult === null || row.sportEventRoundMatchGameSideResultId === null ? null : {
    subjectId: row.sportEventRoundMatchGameSideResultId,
    where: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: row.sideResult.game.sportEventId, gameId: row.sideResult.sportEventRoundMatchGameId, sideNumber: row.sideResult.side.sideNumber },
  }),
  [AdminOverrideSubject.GAME_PLAYER_STAT]: (row) => (row.playerStat === null || row.sportEventRoundMatchGamePlayerStatId === null ? null : {
    subjectId: row.sportEventRoundMatchGamePlayerStatId,
    where: { subject: AdminOverrideSubject.GAME_PLAYER_STAT, sportEventId: row.playerStat.game.sportEventId, gameId: row.playerStat.sportEventRoundMatchGameId, participantId: row.playerStat.participantId, stat: row.playerStat.stat },
  }),
  [AdminOverrideSubject.FIELD_ROW]: (row) => (row.fieldRow === null || row.sportEventParticipantId === null ? null : {
    subjectId: row.sportEventParticipantId,
    where: { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: row.fieldRow.sportEventId, sportEventParticipantId: row.sportEventParticipantId },
  }),
  [AdminOverrideSubject.SEASON]: (row) => (row.sportLeagueSeason === null || row.sportLeagueSeasonId === null ? null : {
    subjectId: row.sportLeagueSeasonId,
    where: { subject: AdminOverrideSubject.SEASON, sportLeagueId: row.sportLeagueSeason.sportLeagueId, sportLeagueSeasonId: row.sportLeagueSeasonId },
  }),
  [AdminOverrideSubject.SEASON_SLOT]: (row) => (row.seasonSlot === null || row.seasonSlotId === null ? null : {
    subjectId: row.seasonSlotId,
    where: { subject: AdminOverrideSubject.SEASON_SLOT, sportLeagueId: row.seasonSlot.sportLeagueId, sportLeagueSeasonId: row.seasonSlot.sportLeagueSeasonId, seasonSlotId: row.seasonSlotId },
  }),
  [AdminOverrideSubject.PARTICIPANT]: (row) => (row.participant === null || row.participantId === null ? null : {
    subjectId: row.participantId,
    where: { subject: AdminOverrideSubject.PARTICIPANT, sportLeagueId: row.participant.sportLeagueId, participantId: row.participantId },
  }),
  [AdminOverrideSubject.SLOT_VALUATION]: (row) => (row.valuation === null || row.sportEventSlotParticipantValuationId === null ? null : {
    subjectId: row.sportEventSlotParticipantValuationId,
    where: {
      subject: AdminOverrideSubject.SLOT_VALUATION,
      sportEventId: row.valuation.sportEventId,
      sportEventParticipantId: row.valuation.sportEventParticipantId,
      seasonSlotId: row.valuation.slot.sportLeagueSeasonCompetitionSlotId,
      valuationId: row.sportEventSlotParticipantValuationId,
    },
  }),
  [AdminOverrideSubject.EVENT]: (row) => (row.sportEvent === null || row.sportEventId === null ? null : {
    subjectId: row.sportEventId,
    where: { subject: AdminOverrideSubject.EVENT, sportEventId: row.sportEventId, sportLeagueId: row.sportEvent.sportLeagueId },
  }),
};

/** An override's subject key and location of one kind of subject, with its fact: one fact's pairing. */
function located<Fact extends AdminOverrideFact, Subject extends AdminOverrideSubject>(row: StandingRow, fact: Fact, subject: Subject): { subjectId: string; fact: Fact; where: AdminOverrideLocationOf<Subject> } {
  const at = SUBJECT_LOCATIONS[subject](row);
  if (at === null) throw new Error(`Override ${row.id} of ${row.fact} has no ${subject} key.`);
  return { subjectId: at.subjectId, fact, where: at.where };
}

/**
 * The override's fact, keyed by its own subject (#3492): one case per fact, each typed by the
 * fact's subject, so a fact read at another kind of location does not compile.
 */
function factAtOf(row: StandingRow): { subjectId: string } & AdminOverrideFactAt {
  const fact = row.fact;
  switch (fact) {
    case AdminOverrideFact.GAME_KICKOFF: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.GAME_PERIOD_SCORES: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.GAME_SIDE_SCORE: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.STROKE_PLAY_ROUND: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.RACE_RESULT: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.GAME_PLAYER_STAT: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.FIELD_ROW_RANKING: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.FIELD_ROW_SEED: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.FIELD_ROW_STATUS: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.FIELD_ROW_PLACE: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.SEASON_SCHEDULE_STATE: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.SEASON_SLOT_START: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.WEEK_POLL: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.PARTICIPANT_NAME: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.PARTICIPANT_NATIONALITY: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.PARTICIPANT_STATUS: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.SLOT_VALUATION_TIER: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.EVENT_NAME: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.EVENT_VENUE: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.EVENT_LOCATION: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.GAME_STATUS: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
  }
}

/** The override's fields as the domain reads them, but its status. */
function fieldsOf(row: StandingRow) {
  return {
    id: row.id,
    kind: row.kind,
    enteredByUserId: row.enteredByUserId,
    enteredAt: row.enteredAt,
    note: row.note,
    keptAgainstFeedValue: row.keptAgainstFeedValue,
    heldFeedValue: row.heldFeedValue,
    heldFeedValueAt: row.heldFeedValueAt,
  };
}
