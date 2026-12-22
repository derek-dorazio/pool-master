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
  ADMIN_OVERRIDE_FACT_SUBJECTS,
  ADMIN_OVERRIDE_STATUS_MOVES,
  adminOverrideSubjectColumnOf,
  adminOverrideSubjectKeyOf,
  AdminOverrideLockScope,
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
  type AdminOverrideScope,
  type AdminOverrideSyncEffect,
  type StandingAdminOverride,
} from '@poolmaster/shared/domain';
import { toJsonValue } from './prisma-json-value';
import type { RowLocks } from './row-locks';
import { eventNameIn, eventNamesOf } from './event-names';

/** Each subject's key and where it reads its location from: a new subject does not compile without one. */
const SUBJECT_SELECTS = {
  [AdminOverrideSubject.GAME]: { game: { select: { sportEventId: true } } },
  [AdminOverrideSubject.GAME_SIDE]: { sideResult: { select: { sportEventRoundMatchGameId: true, side: { select: { sideNumber: true } }, game: { select: { sportEventId: true } } } } },
  [AdminOverrideSubject.FIELD_ROW]: { fieldRow: { select: { sportEventId: true } } },
  [AdminOverrideSubject.SLOT_VALUATION]: { valuation: { select: { sportEventId: true, sportEventParticipantId: true, slot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } } },
} as const satisfies { readonly [Subject in AdminOverrideSubject]: Prisma.AdminOverrideSelect };

const STANDING_SELECT = {
  id: true,
  fact: true,
  kind: true,
  status: true,
  sportEventRoundMatchGameId: true,
  sportEventRoundMatchGameSideResultId: true,
  sportEventParticipantId: true,
  sportEventSlotParticipantValuationId: true,
  enteredByUserId: true,
  enteredAt: true,
  note: true,
  keptAgainstFeedValue: true,
  heldFeedValue: true,
  heldFeedValueAt: true,
  // Where its value is, through each subject's key: each subject's event, and a side's Game and number.
  ...SUBJECT_SELECTS[AdminOverrideSubject.GAME],
  ...SUBJECT_SELECTS[AdminOverrideSubject.GAME_SIDE],
  ...SUBJECT_SELECTS[AdminOverrideSubject.FIELD_ROW],
  ...SUBJECT_SELECTS[AdminOverrideSubject.SLOT_VALUATION],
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

/** An override's event, as its shown name is read from it (#2314). */
const EVENT_NAME_SELECT = { id: true, name: true } as const satisfies Prisma.SportEventSelect;

/** An event's shown name and its league, as the list of every standing override reads them. */
const LISTED_EVENT_SELECT = {
  ...EVENT_NAME_SELECT,
  sportLeague: { select: { id: true, name: true, sport: { select: { sport: true, urlSegment: true } } } },
} as const satisfies Prisma.SportEventSelect;

/** A Game's event, as the list of every standing override reads it. */
const LISTED_GAME_SELECT = {
  sportEventId: true,
  eventSlot: { select: { sportEvent: { select: LISTED_EVENT_SELECT } } },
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
  fieldRow: { select: { sportEventId: true, sportEvent: { select: LISTED_EVENT_SELECT } } },
  valuation: { select: { ...STANDING_SELECT.valuation.select, slot: { select: { ...STANDING_SELECT.valuation.select.slot.select, sportEvent: { select: LISTED_EVENT_SELECT } } } } },
  findings: OVERRIDE_FINDINGS,
} as const satisfies Prisma.AdminOverrideSelect;

type ListedRow = Prisma.AdminOverrideGetPayload<{ select: typeof LISTED_SELECT }>;

/** The event a listed override's subject is in, read by the subject's own relation: one case per kind of subject. */
type ListedEvent = NonNullable<ListedRow['fieldRow']>['sportEvent'];
const LISTED_EVENT_OF: { readonly [Subject in AdminOverrideSubject]: (row: ListedRow) => ListedEvent | null } = {
  [AdminOverrideSubject.GAME]: (row) => row.game?.eventSlot.sportEvent ?? null,
  [AdminOverrideSubject.GAME_SIDE]: (row) => row.sideResult?.game.eventSlot.sportEvent ?? null,
  [AdminOverrideSubject.FIELD_ROW]: (row) => row.fieldRow?.sportEvent ?? null,
  [AdminOverrideSubject.SLOT_VALUATION]: (row) => row.valuation?.slot.sportEvent ?? null,
};

export class PrismaAdminOverrideRepository implements AdminOverrideRepository {
  constructor(private readonly prisma: RepositoryClient, private readonly locks: Pick<RowLocks, 'sportEvent'>) {}

  /** Each kind of scope's lock: a new kind does not compile without one. */
  private readonly lockOf: { readonly [Scope in AdminOverrideLockScope]: (scope: Extract<AdminOverrideScope, { kind: Scope }>) => Promise<unknown> } = {
    [AdminOverrideLockScope.SPORT_EVENT]: (scope) => this.locks.sportEvent(scope.sportEventId),
  };

  /**
   * Cases:
   * - an event's scope: its row locked (`RowLocks.sportEvent`) until the unit of work ends
   * - an event that is gone: nothing locked, and no refusal
   */
  async lockScope(scope: AdminOverrideScope): Promise<void> {
    await this.lockOf[scope.kind](scope);
  }

  /**
   * Cases, each read under the scope's lock:
   * - a kickoff's override: its Game is in the event
   * - a side's override: its side result's Game is in the event
   * - a field row's override: its field row is in the event
   * - a tier's or price's override: its valuation is in the event
   * - no facts: the lock taken, no read
   */
  async standingOverridesToWrite(scope: AdminOverrideScope, facts: readonly AdminOverrideFact[]): Promise<StandingAdminOverride[]> {
    await this.lockScope(scope);
    const { sportEventId } = scope;
    const ofEvent = { sportEventId } as const satisfies Prisma.SportEventRoundMatchGameWhereInput;
    // Each subject's way to its event: a new subject does not compile without one.
    const subjectsOfEvent = {
      [AdminOverrideSubject.GAME]: { game: ofEvent },
      [AdminOverrideSubject.GAME_SIDE]: { sideResult: { game: ofEvent } },
      [AdminOverrideSubject.FIELD_ROW]: { fieldRow: { sportEventId } },
      [AdminOverrideSubject.SLOT_VALUATION]: { valuation: { sportEventId } },
    } as const satisfies { readonly [Subject in AdminOverrideSubject]: Prisma.AdminOverrideWhereInput };
    // One read per subject the facts are kept on, each by its own index: an OR across the subject
    // joins reads the table whole (as #3500 found). A subject none of the facts is kept on is not read.
    const readOf = async (subject: AdminOverrideSubject) => {
      const asked = facts.filter((fact) => ADMIN_OVERRIDE_FACT_SUBJECTS[fact] === subject);
      if (asked.length === 0) return [];
      return this.prisma.adminOverride.findMany({
        where: { ...STANDING, fact: { in: asked }, ...subjectsOfEvent[subject] },
        select: STANDING_SELECT,
        orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }],
        relationLoadStrategy: 'join',
      });
    };
    // Every subject's read, keyed by subject: a new subject does not compile without one.
    const bySubject = {
      [AdminOverrideSubject.GAME]: readOf(AdminOverrideSubject.GAME),
      [AdminOverrideSubject.GAME_SIDE]: readOf(AdminOverrideSubject.GAME_SIDE),
      [AdminOverrideSubject.FIELD_ROW]: readOf(AdminOverrideSubject.FIELD_ROW),
      [AdminOverrideSubject.SLOT_VALUATION]: readOf(AdminOverrideSubject.SLOT_VALUATION),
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
   * Cases:
   * - an override of a Game: answered whatever its status
   * - an override of a side of a Game: answered through its side result's Game
   * - no Games: no read
   */
  async overridesOnGames(gameIds: readonly string[]): Promise<AdminOverrideRecord[]> {
    if (gameIds.length === 0) return [];
    // Two reads, each by its own index: an OR across the side result join reads the table whole.
    const read = (where: Prisma.AdminOverrideWhereInput) => this.prisma.adminOverride.findMany({ where, select: RECORD_SELECT, orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }], relationLoadStrategy: 'join' });
    const [onGames, onSides] = await Promise.all([
      read({ sportEventRoundMatchGameId: { in: [...gameIds] } }),
      read({ sideResult: { sportEventRoundMatchGameId: { in: [...gameIds] } } }),
    ]);
    return [...onGames, ...onSides].sort((a, b) => a.enteredAt.getTime() - b.enteredAt.getTime() || a.id.localeCompare(b.id)).map(toRecord);
  }

  /**
   * Cases:
   * - a kickoff's override: its Game is in an event of the league
   * - a side's period scores' override: its side result's Game is in an event of the league
   * - a field row's override: its field row is in an event of the league
   * - a tier's or price's override: its valuation's slot is in an event of the league
   */
  async standingOverridesOfLeague(sportLeagueId: string, facts: readonly AdminOverrideFact[]): Promise<StandingAdminOverrideOfEvent[]> {
    if (facts.length === 0) return [];
    const ofLeague = { eventSlot: { sportEvent: { sportLeagueId } } } as const satisfies Prisma.SportEventRoundMatchGameWhereInput;
    // Each subject's way to its league: a new subject does not compile without one.
    const subjectsOfLeague = {
      [AdminOverrideSubject.GAME]: { game: ofLeague },
      [AdminOverrideSubject.GAME_SIDE]: { sideResult: { game: ofLeague } },
      [AdminOverrideSubject.FIELD_ROW]: { fieldRow: { sportEvent: { sportLeagueId } } },
      [AdminOverrideSubject.SLOT_VALUATION]: { valuation: { slot: { sportEvent: { sportLeagueId } } } },
    } as const satisfies { readonly [Subject in AdminOverrideSubject]: Prisma.AdminOverrideWhereInput };
    const rows = await this.prisma.adminOverride.findMany({
      where: { ...STANDING, fact: { in: [...facts] }, OR: Object.values(subjectsOfLeague) },
      select: STANDING_SELECT,
      orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }],
    });
    const standing = rows.map(toStanding);
    const eventIds = [...new Set(standing.map(({ where }) => where.sportEventId))];
    const events = eventIds.length === 0 ? [] : await this.prisma.sportEvent.findMany({ where: { id: { in: eventIds } }, select: EVENT_NAME_SELECT });
    const names = await eventNamesOf(this.prisma, events);
    return standing.map((override) => ({ ...override, sportEventName: eventNameIn(names, override.where.sportEventId) }));
  }

  /**
   * Cases:
   * - a kickoff's override: its event and league read through its Game
   * - a side's period scores' override: read through its side result's Game
   * - a field row's override: read through its field row
   * - a tier's or price's override: read through its valuation's slot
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
      const subject = ADMIN_OVERRIDE_FACT_SUBJECTS[row.fact];
      const event = LISTED_EVENT_OF[subject](row);
      if (event === null) throw new Error(`Override ${row.id} of ${row.fact} has no ${subject} key.`);
      return { row, event };
    });
    const names = await eventNamesOf(this.prisma, withEvents.map(({ event }) => event));
    return withEvents.map(({ row, event }) => ({
      ...toStanding(row),
      sportEventName: eventNameIn(names, event.id),
      sportLeague: { id: event.sportLeague.id, name: event.sportLeague.name, sport: event.sportLeague.sport.sport, sportUrlSegment: event.sportLeague.sport.urlSegment },
      enteredBy: row.enteredBy,
      lastSyncRunId: row.findings.find((finding) => finding.syncRunId !== null)?.syncRunId ?? null,
      openFindingId: row.findings.find((finding) => finding.status === ProviderSyncFindingStatus.OPEN)?.id ?? null,
    }));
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

  async openMany(entries: readonly AdminOverrideEntry[]): Promise<void> {
    if (entries.length === 0) return;
    await this.prisma.adminOverride.createMany({ data: entries.map(entryRow) });
  }

  async keepOverFeed(overrideId: string, keep: AdminOverrideKeep): Promise<boolean> {
    return moveStatus(this.prisma, overrideId, KEEP, { ...keep, keptAgainstFeedValue: toJsonValue(keep.keptAgainstFeedValue) });
  }

  async closeByAdmin(overrideId: string, close: AdminOverrideAdminClose): Promise<boolean> {
    return closeOneByAdmin(this.prisma, overrideId, close);
  }

  async closeManyByAdmin(closes: ReadonlyArray<{ overrideId: string; close: AdminOverrideAdminClose }>): Promise<void> {
    // Each row its own closed value (waits on #2834, as `applyAdminOverrideSyncEffects`): a save
    // supersedes only the hand placements it moves again, so a few at most.
    for (const { overrideId, close } of closes) await closeOneByAdmin(this.prisma, overrideId, close);
  }
}

/** Closes one standing override in a root admin's name: false when it no longer stood. */
function closeOneByAdmin(db: RepositoryClient | RepositoryTransactionClient, overrideId: string, { reason, closedByUserId, closedAt, closedValue }: AdminOverrideAdminClose): Promise<boolean> {
  return moveStatus(db, overrideId, CLOSE, { closeReason: reason, closedByUserId, closedAt, closedValue: storedOrNull(closedValue) });
}

/** Opens a new override, standing OPEN (the column's default): the database refuses a second standing one. */
function openAdminOverride(db: RepositoryClient | RepositoryTransactionClient, entry: AdminOverrideEntry): Promise<StandingRow> {
  const { subject, kind, enteredByUserId, enteredAt, note } = entry;
  return db.adminOverride.create({ data: { fact: subject.fact, [adminOverrideSubjectKeyOf(subject.fact)]: subject.subjectId, kind, enteredByUserId, enteredAt, note }, select: STANDING_SELECT });
}

/** An entry's new row, keyed by its fact's own subject column. */
function entryRow({ subject, kind, enteredByUserId, enteredAt, note }: AdminOverrideEntry): Prisma.AdminOverrideUncheckedCreateInput {
  return { fact: subject.fact, [adminOverrideSubjectKeyOf(subject.fact)]: subject.subjectId, kind, enteredByUserId, enteredAt, note };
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
 * transaction (or its unit of work). An override that closed meanwhile is left as it closed.
 *
 * Cases:
 * - held: the feed's differing value is recorded on a standing override, whose status stays
 * - held against a kept override: the same, and the override goes back to OPEN
 * - closed: the feed's value now stands, and the override closes with its reason
 */
export async function applyAdminOverrideSyncEffects(tx: RepositoryClient | RepositoryTransactionClient, effects: readonly AdminOverrideSyncEffect[], at: Date): Promise<void> {
  // The overrides one sync reached, each row its own value (waits on #2834). A standing override
  // is rare, and a held value is written only when it changes, so a run has few of these or none.
  for (const effect of effects) await applySyncEffect(tx, effect, at);
}

function applySyncEffect(tx: RepositoryClient | RepositoryTransactionClient, effect: AdminOverrideSyncEffect, at: Date): Promise<boolean> {
  if (effect.effect === 'CLOSE') return moveStatus(tx, effect.overrideId, CLOSE, { closeReason: effect.reason, closedAt: at, closedValue: storedOrNull(effect.closedValue) });
  const held = { heldFeedValue: toJsonValue(effect.heldFeedValue), heldFeedValueAt: at };
  return effect.reopens ? moveStatus(tx, effect.overrideId, REOPEN_KEPT, held) : writeHeldFeedValue(tx, effect.overrideId, held);
}

/** Records the feed's held-out value on an override that still stands, its status as it is. */
async function writeHeldFeedValue(tx: RepositoryClient | RepositoryTransactionClient, overrideId: string, held: Pick<MoveRiders, 'heldFeedValue' | 'heldFeedValueAt'>): Promise<boolean> {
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
  [AdminOverrideSubject.FIELD_ROW]: (row) => (row.fieldRow === null || row.sportEventParticipantId === null ? null : {
    subjectId: row.sportEventParticipantId,
    where: { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: row.fieldRow.sportEventId, sportEventParticipantId: row.sportEventParticipantId },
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
    case AdminOverrideFact.FIELD_ROW_RANKING: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.FIELD_ROW_SEED: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.FIELD_ROW_STATUS: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.SLOT_VALUATION_TIER: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
    case AdminOverrideFact.SLOT_VALUATION_PRICE: return located(row, fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]);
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
