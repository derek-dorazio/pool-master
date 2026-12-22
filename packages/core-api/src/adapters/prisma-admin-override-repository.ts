/**
 * Prisma adapter for AdminOverrideRepository, and the one writer of an override's status and
 * close fields (#3281; rules/domain-model-conventions-rules.md §17 *A fed value and an admin's
 * override*). The status moves only here, by a declared move of `ADMIN_OVERRIDE_STATUS_MOVES`,
 * guarded by the statuses it moves from. A sync's effect on an override is written by
 * `applyAdminOverrideSyncEffects`, which the fact's own sync write calls in its transaction, so
 * the value and the override change together or not at all.
 */

import { Prisma } from '@prisma/client';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';
import type { AdminOverrideAdminClose, AdminOverrideEntry, AdminOverrideKeep, AdminOverrideRepository, ListedStandingAdminOverride, StandingAdminOverrideOfEvent } from '@poolmaster/shared/db';
import {
  ADMIN_OVERRIDE_STATUS_MOVES,
  ADMIN_OVERRIDE_SUBJECT_KEYS,
  AdminOverrideStatus,
  ProviderSyncFindingStatus,
  STANDING_ADMIN_OVERRIDE_STATUSES,
  statusMoveTo,
  type AdminOverrideFact,
  type AdminOverrideRecord,
  type AdminOverrideStatusMove,
  type AdminOverrideStoredValue,
  type AdminOverrideSubject,
  type AdminOverrideSyncEffect,
  type StandingAdminOverride,
} from '@poolmaster/shared/domain';
import { toJsonValue } from './prisma-json-value';
import { eventNameIn, eventNamesOf } from './event-names';

const STANDING_SELECT = {
  id: true,
  fact: true,
  kind: true,
  status: true,
  sportEventRoundMatchGameId: true,
  sportEventRoundMatchGameSideResultId: true,
  enteredByUserId: true,
  enteredAt: true,
  note: true,
  keptAgainstFeedValue: true,
  heldFeedValue: true,
  heldFeedValueAt: true,
  sideResult: { select: { sportEventRoundMatchGameId: true, side: { select: { sideNumber: true } } } },
} as const satisfies Prisma.AdminOverrideSelect;

type StandingRow = Prisma.AdminOverrideGetPayload<{ select: typeof STANDING_SELECT }>;

const RECORD_SELECT = {
  ...STANDING_SELECT,
  closeReason: true,
  closedValue: true,
  enteredBy: { select: { id: true, firstName: true, lastName: true, username: true, email: true } },
  game: { select: { sportEventId: true } },
  sideResult: { select: { sportEventRoundMatchGameId: true, side: { select: { sideNumber: true } }, game: { select: { sportEventId: true } } } },
} as const satisfies Prisma.AdminOverrideSelect;

type RecordRow = Prisma.AdminOverrideGetPayload<{ select: typeof RECORD_SELECT }>;

const STANDING = { status: { in: [...STANDING_ADMIN_OVERRIDE_STATUSES] } } as const satisfies Prisma.AdminOverrideWhereInput;

const CLOSE = statusMoveTo(ADMIN_OVERRIDE_STATUS_MOVES, AdminOverrideStatus.CLOSED);
const KEEP = statusMoveTo(ADMIN_OVERRIDE_STATUS_MOVES, AdminOverrideStatus.KEPT_OVER_FEED);
/** A kept override goes back to OPEN when the feed sends a value the admin never ruled on. */
const REOPEN_KEPT = statusMoveTo(ADMIN_OVERRIDE_STATUS_MOVES, AdminOverrideStatus.OPEN);

/** An override's event, as its shown name is read from it (#2314). */
const EVENT_NAME_SELECT = { id: true, name: true } as const satisfies Prisma.SportEventSelect;

/** A Game's event, its shown name and its league, as the list of every standing override reads them. */
const LISTED_GAME_SELECT = {
  eventSlot: { select: { sportEvent: { select: { ...EVENT_NAME_SELECT, sportLeague: { select: { id: true, name: true, sport: { select: { sport: true, urlSegment: true } } } } } } } },
} as const satisfies Prisma.SportEventRoundMatchGameSelect;

/**
 * The findings about an override, latest raised first: one per kind of finding an override can
 * have (its subject is the override), so a handful at most.
 */
const OVERRIDE_FINDINGS = { select: { id: true, status: true, syncRunId: true }, orderBy: [{ lastSeenAt: 'desc' }, { id: 'asc' }] } as const satisfies Prisma.AdminOverride$findingsArgs;

const LISTED_SELECT = {
  ...STANDING_SELECT,
  enteredBy: RECORD_SELECT.enteredBy,
  game: { select: LISTED_GAME_SELECT },
  sideResult: { select: { ...STANDING_SELECT.sideResult.select, game: { select: LISTED_GAME_SELECT } } },
  findings: OVERRIDE_FINDINGS,
} as const satisfies Prisma.AdminOverrideSelect;

export class PrismaAdminOverrideRepository implements AdminOverrideRepository {
  constructor(private readonly prisma: RepositoryClient) {}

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
    });
    return rows.map(toStanding);
  }

  /**
   * Cases:
   * - a kickoff's override: its Game is in an event of the league
   * - a side's period scores' override: its side result's Game is in an event of the league
   */
  async standingOverridesOfLeague(sportLeagueId: string, facts: readonly AdminOverrideFact[]): Promise<StandingAdminOverrideOfEvent[]> {
    if (facts.length === 0) return [];
    const ofLeague = { eventSlot: { sportEvent: { sportLeagueId } } } as const satisfies Prisma.SportEventRoundMatchGameWhereInput;
    const rows = await this.prisma.adminOverride.findMany({
      where: { ...STANDING, fact: { in: [...facts] }, OR: [{ game: ofLeague }, { sideResult: { game: ofLeague } }] },
      select: { ...STANDING_SELECT, game: { select: { sportEventId: true } }, sideResult: { select: { ...STANDING_SELECT.sideResult.select, game: { select: { sportEventId: true } } } } },
      orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }],
    });
    const withEvents = rows.map((row) => {
      const sportEventId = row.game?.sportEventId ?? row.sideResult?.game.sportEventId;
      if (sportEventId === undefined) throw new Error(`Override ${row.id} names no subject.`);
      return { row, sportEventId };
    });
    const eventIds = [...new Set(withEvents.map(({ sportEventId }) => sportEventId))];
    const events = eventIds.length === 0 ? [] : await this.prisma.sportEvent.findMany({ where: { id: { in: eventIds } }, select: EVENT_NAME_SELECT });
    const names = await eventNamesOf(this.prisma, events);
    return withEvents.map(({ row, sportEventId }) => ({ ...toStanding(row), sportEventId, sportEventName: eventNameIn(names, sportEventId) }));
  }

  /**
   * Cases:
   * - a kickoff's override: its event and league read through its Game
   * - a side's period scores' override: read through its side result's Game
   * - the run that last met it: the latest raised of its findings, open or not; null with none
   * - its open finding: null when none is open
   */
  async standingOverrides(): Promise<ListedStandingAdminOverride[]> {
    // One joined statement (#2544): each row reaches its event and league through two kinds of subject.
    const rows = await this.prisma.adminOverride.findMany({
      relationLoadStrategy: 'join',
      where: STANDING,
      select: LISTED_SELECT,
      orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }],
    });
    const withEvents = rows.map((row) => {
      const event = (row.game ?? row.sideResult?.game)?.eventSlot.sportEvent;
      if (event === undefined) throw new Error(`Override ${row.id} names no subject.`);
      return { row, event };
    });
    const names = await eventNamesOf(this.prisma, withEvents.map(({ event }) => event));
    return withEvents.map(({ row, event }) => ({
      ...toStanding(row),
      sportEventId: event.id,
      sportEventName: eventNameIn(names, event.id),
      sportLeague: { id: event.sportLeague.id, name: event.sportLeague.name, sport: event.sportLeague.sport.sport, sportUrlSegment: event.sportLeague.sport.urlSegment },
      enteredBy: row.enteredBy,
      lastSyncRunId: row.findings.find((finding) => finding.syncRunId !== null)?.syncRunId ?? null,
      openFindingId: row.findings.find((finding) => finding.status === ProviderSyncFindingStatus.OPEN)?.id ?? null,
    }));
  }

  async standingOverride(subject: AdminOverrideSubject): Promise<StandingAdminOverride | null> {
    const row = await this.prisma.adminOverride.findFirst({
      where: { ...STANDING, fact: subject.fact, [ADMIN_OVERRIDE_SUBJECT_KEYS[subject.fact]]: subject.subjectId },
      select: STANDING_SELECT,
    });
    return row === null ? null : toStanding(row);
  }

  /**
   * Cases:
   * - a subject of each fact: its standing override, by the fact's own key column
   * - leaves-others: a closed override of the subject, and a standing one of another subject, are left out
   */
  async standingOverridesOf(subjects: readonly AdminOverrideSubject[]): Promise<StandingAdminOverride[]> {
    if (subjects.length === 0) return [];
    const rows = await this.prisma.adminOverride.findMany({
      where: { ...STANDING, OR: subjects.map((subject) => ({ fact: subject.fact, [ADMIN_OVERRIDE_SUBJECT_KEYS[subject.fact]]: subject.subjectId })) },
      select: STANDING_SELECT,
    });
    return rows.map(toStanding);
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

  async open(entry: AdminOverrideEntry): Promise<StandingAdminOverride> {
    return toStanding(await openAdminOverride(this.prisma, entry));
  }

  async keepOverFeed(overrideId: string, keep: AdminOverrideKeep): Promise<boolean> {
    return moveStatus(this.prisma, overrideId, KEEP, { ...keep, keptAgainstFeedValue: toJsonValue(keep.keptAgainstFeedValue) });
  }

  async closeByAdmin(overrideId: string, { reason, closedByUserId, closedAt, closedValue }: AdminOverrideAdminClose): Promise<boolean> {
    return moveStatus(this.prisma, overrideId, CLOSE, { closeReason: reason, closedByUserId, closedAt, closedValue: storedOrNull(closedValue) });
  }
}

/** Opens a new override, standing OPEN (the column's default): the database refuses a second standing one. */
function openAdminOverride(db: RepositoryClient | RepositoryTransactionClient, { subject, kind, enteredByUserId, enteredAt, note }: AdminOverrideEntry): Promise<StandingRow> {
  return db.adminOverride.create({
    data: { fact: subject.fact, [ADMIN_OVERRIDE_SUBJECT_KEYS[subject.fact]]: subject.subjectId, kind, enteredByUserId, enteredAt, note },
    select: STANDING_SELECT,
  });
}

/** The columns that ride a status move: the kept fields with a keep, the close fields with a close, the held value with a reopen. */
type MoveRiders = Pick<Prisma.AdminOverrideUncheckedUpdateManyInput,
  'keptByUserId' | 'keptAt' | 'keptNote' | 'keptAgainstFeedValue' | 'heldFeedValue' | 'heldFeedValueAt' | 'closeReason' | 'closedByUserId' | 'closedAt' | 'closedValue'>;

/** The one write of an override's status: a declared move, only while the row is still in a status it starts from. */
async function moveStatus(db: RepositoryClient | RepositoryTransactionClient, overrideId: string, move: AdminOverrideStatusMove, riders: MoveRiders): Promise<boolean> {
  const moved = await db.adminOverride.updateMany({
    where: { id: overrideId, status: { in: [...move.from] } },
    data: { ...riders, status: move.to },
  });
  return moved.count === 1;
}

/**
 * Writes what one sync did to the standing overrides of the values it reached, in that sync's
 * transaction. An override that closed meanwhile is left as it closed.
 *
 * Cases:
 * - held: the feed's differing value is recorded on a standing override, whose status stays
 * - held against a kept override: the same, and the override goes back to OPEN
 * - closed: the feed's value now stands, and the override closes with its reason
 */
export async function applyAdminOverrideSyncEffects(tx: RepositoryTransactionClient, effects: readonly AdminOverrideSyncEffect[], at: Date): Promise<void> {
  // The overrides one sync reached, each row its own value (waits on #2834). A standing override
  // is rare, and a held value is written only when it changes, so a run has few of these or none.
  for (const effect of effects) await applySyncEffect(tx, effect, at);
}

function applySyncEffect(tx: RepositoryTransactionClient, effect: AdminOverrideSyncEffect, at: Date): Promise<boolean> {
  if (effect.effect === 'CLOSE') return moveStatus(tx, effect.overrideId, CLOSE, { closeReason: effect.reason, closedAt: at, closedValue: storedOrNull(effect.closedValue) });
  const held = { heldFeedValue: toJsonValue(effect.heldFeedValue), heldFeedValueAt: at };
  return effect.reopens ? moveStatus(tx, effect.overrideId, REOPEN_KEPT, held) : writeHeldFeedValue(tx, effect.overrideId, held);
}

/** Records the feed's held-out value on an override that still stands, its status as it is. */
async function writeHeldFeedValue(tx: RepositoryTransactionClient, overrideId: string, held: Pick<MoveRiders, 'heldFeedValue' | 'heldFeedValueAt'>): Promise<boolean> {
  const written = await tx.adminOverride.updateMany({ where: { id: overrideId, ...STANDING }, data: held });
  return written.count === 1;
}

function storedOrNull(value: AdminOverrideStoredValue | null): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value === null ? Prisma.DbNull : toJsonValue(value);
}

function toStanding(row: StandingRow): StandingAdminOverride {
  if (row.status === AdminOverrideStatus.CLOSED) throw new Error(`Override ${row.id} is closed, and was read as standing.`);
  return { ...subjectFieldsOf(row), status: row.status };
}

function toRecord(row: RecordRow): AdminOverrideRecord {
  const sportEventId = row.game?.sportEventId ?? row.sideResult?.game.sportEventId;
  if (sportEventId === undefined) throw new Error(`Override ${row.id} names no subject.`);
  return { ...subjectFieldsOf(row), status: row.status, enteredBy: row.enteredBy, sportEventId, closeReason: row.closeReason, closedValue: row.closedValue };
}

function subjectFieldsOf(row: StandingRow): Omit<StandingAdminOverride, 'status'> {
  const subjectId = row.sportEventRoundMatchGameId ?? row.sportEventRoundMatchGameSideResultId;
  const gameId = row.sportEventRoundMatchGameId ?? row.sideResult?.sportEventRoundMatchGameId;
  if (subjectId === null || gameId === undefined) throw new Error(`Override ${row.id} names no subject.`);
  return {
    id: row.id,
    fact: row.fact,
    kind: row.kind,
    subjectId,
    gameId,
    sideNumber: row.sideResult?.side.sideNumber ?? null,
    enteredByUserId: row.enteredByUserId,
    enteredAt: row.enteredAt,
    note: row.note,
    keptAgainstFeedValue: row.keptAgainstFeedValue,
    heldFeedValue: row.heldFeedValue,
    heldFeedValueAt: row.heldFeedValueAt,
  };
}
