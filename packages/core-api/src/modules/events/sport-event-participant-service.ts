/**
 * SportEventParticipantService — an event's field: who is competing, each field row's
 * event-scoped state, and what the event screens show of it (plans/124 §4.7, #236), each
 * screen's question its own read (#3985): `adminField`, `slotField`, `fieldTeams`,
 * `bracketTeams` and one row's `getEventParticipant`.
 *
 * `addParticipants` adds anyone to the field (a LIV golfer at a PGA event): a field is never
 * constrained to its sport league's roster.
 *
 * A field's rankings, seeds, odds and withdrawals come from the feed (#2008); a root admin's edit
 * goes through `updateParticipants`, the grid save, and a row's status through `setStatus`. On an
 * event a feed syncs, each is a root admin's override of a fed value (#3286; rules/
 * domain-model-conventions-rules.md §17 *A fed value and an admin's override*): ranking, seed and
 * odds are fills where the feed states none, and a status is a correction, each recorded as an
 * `AdminOverride` on the field row in the same unit of work, with the admin's note.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type {
  AdminOverrideRepository,
  ContestRepository,
  SportLeagueParticipantRepository,
  SportEventParticipantPatch,
  SportEventParticipantRepository,
  BracketTeam,
  FieldTeam,
  SportEventParticipantView,
  SportEventSlotParticipantValuationRepository,
  SportEventRepository,
  SportEventSlotTierRepository,
  ScopeLocks,
  SportEventWithMatchFormats,
} from '@poolmaster/shared/db';
import type { EventGamesReads } from './event-games-reader';
import {
  AdminOverrideFact,
  AdminOverrideSubject,
  areEventSeedsLocked,
  type FieldRowEntryOffer,
  type AdminFactEntryRefusalCode,
  type FactSource,
  type FieldRowEntryOffers,
  type FieldRowStatusConsequence,
  SPORT_EVENT_PARTICIPANT_STATUS_MOVES,
  SPORT_EVENT_PARTICIPANT_UNSTATED_STATUS,
  type SportEventParticipantStatus,
  SportEventStatus,
  tierSetSlotOf,
  type SportEventTierSlot,
  type SportEventParticipant,
  TierSetKind,
  onlyOne,
  unheldFactsWriteOf,
  AdminOverrideLockScope,
  type AdminFactSource,
  type StandingAdminOverride,
  ContestStatus,
  isInField,
} from '@poolmaster/shared/domain';
import { EventFieldVersions, type EventDerivations } from './event-derivations';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { NO_JOBS_FOR_WRITE, type JobsForWrite } from '../background-jobs/background-job-queue';
import { notInFieldError, notOnFieldError, SportEventError } from './errors';
import type { EventFieldCache } from './event-field-cache';
import { fieldReadEventOf } from './event-field-reader';
import { assertTierSetEditable, requireTierSetSlot } from './sport-event-tier-service';
import { AdminEntryRefusal, decideAdminEntry, entryOfferOf, refusalError, type AdminEntryDecision, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../admin-overrides/fact-policies';
import { FIELD_ROW_FACTS, FIELD_ROW_NUMBER_COLUMNS, FIELD_ROW_NUMBER_FACTS, type FieldRowNumberColumn } from './field-row-facts';
import { HAND_ENTRY_NOTE_REQUIRED, handFactSourceOf } from './admin-entry-source';
import { VALUATION_FACTS } from './valuation-overrides';
import { fieldRowsHeldByOverrides } from '../admin-overrides/held-rows';
import { AutoWriteFlag } from '../admin-overrides/decide-auto-write';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { requireYearOpen, type ChampionshipYearFrozenRead } from '../championship/year-open';

/** The statuses in which a contest's board shows its event's field (#3114). */
const BOARDS_SHOWN_IN = [ContestStatus.ACTIVE, ContestStatus.COMPLETED] as const;

export interface AddFieldResult {
  added: number;
  skipped: number;
  total: number;
}

/**
 * One row of a root admin's field grid save. A row's status is not in it: it moves one row at a
 * time through `setStatus`, which answers what the move does (#3300).
 */
export interface FieldEntryUpdate extends Omit<SportEventParticipantPatch, 'status'> {
  sportEventParticipantId: string;
  price?: number | null;
  /** A manual move into this tier, placed last in it. */
  tierKey?: string;
}

/** The root admin making a field edit, and why: the note is required on an event a feed syncs (#3286). */
export interface FieldRowAdmin {
  userId: string;
  note: string | null;
}

/** One value a grid save changes on one row: the fact it is, what the row holds and what was entered. */
interface FieldValueEntry {
  rowId: string;
  column: FieldRowNumberColumn;
  stored: number | null;
  entered: number | null;
}

/** The value of one number column of a field row; none is null. */
function columnValueOf(entry: SportEventParticipant, column: FieldRowNumberColumn): number | null {
  return entry[column] ?? null;
}

/** The values of `patch` that differ from the field row's, so a value sent unchanged is not written again. */
function changedEntries(entry: SportEventParticipant, patch: Omit<SportEventParticipantPatch, 'status'>): FieldValueEntry[] {
  return FIELD_ROW_NUMBER_COLUMNS.flatMap((column) => {
    const entered = patch[column];
    const stored = columnValueOf(entry, column);
    return entered === undefined || entered === stored ? [] : [{ rowId: entry.id, column, stored, entered }];
  });
}

/** The patch that writes these values on a row. */
function patchOf(entries: readonly Pick<FieldValueEntry, 'column' | 'entered'>[]): SportEventParticipantPatch {
  const patch: SportEventParticipantPatch = {};
  for (const { column, entered } of entries) patch[column] = entered;
  return patch;
}

const STATUS = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_STATUS];

export interface SportEventParticipantServiceDeps {
  /** Whether the row's championship year takes no change any more (#4017): each root admin write here is refused then (`requireYearOpen`). */
  years: ChampionshipYearFrozenRead;
  sportEvents: SportEventRepository;
  /** The standing overrides of the field rows an edit changes, read once per edit (#3286). */
  overrides: Pick<AdminOverrideRepository, 'standingOverridesForFieldRows' | 'standingOverride' | 'standingOverridesOn' | 'standingOverridesOnValuationsOf'>;
  /** Raises the warning on an override whose field row the seats drop and the field keeps (#3499). */
  findings: Pick<ProviderSyncFindingService, 'raiseOverrideFlags'>;
  /** Records the override of each value an edit enters on a synced event, in the edit's unit of work. */
  entries: Pick<AdminOverrideEntries, 'record' | 'recordMany' | 'lockFor'>;
  field: SportEventParticipantRepository;
  participants: SportLeagueParticipantRepository;
  /** The event's games, which say which field rows are seated in its bracket. */
  eventGames: Pick<EventGamesReads, 'seatedFieldRows'>;
  /**
   * The event's tier-set slot, whose set a price or tier in a save goes into (#2044), and that set's
   * tiers and valuations, read when a save moves a participant into another tier.
   */
  tiers: Pick<SportEventSlotTierRepository, 'findTierSlots' | 'findByKeys'>;
  valuations: Pick<SportEventSlotParticipantValuationRepository, 'findLastPlaces' | 'findOfRows' | 'findIdsOfRows'>;
  /** The fields read lately: the app's one cache, which every field write forgets. */
  fieldCache: EventFieldCache;
  /** The contests on an event whose boards a field row's status move changes, for its consequence (#3300). */
  contests: Pick<ContestRepository, 'countOnEvent'>;
  /** The new results version of an event a field write changes, with what follows it (#3113). */
  derivations: Pick<EventDerivations, 'afterResults'>;
  /** The event's row, taken before a field write's first write (#3113). */
  scopeLocks: Pick<ScopeLocks, 'lock'>;
  /** What follows a field row changing, written with the change (#3895): an event page's offer reads the field. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  /**
   * A draft's player rows from its Season's roster (#2025): the field sync's one writer, which a
   * root admin's field write runs too (#2031), so a test event's pick list is built as a synced
   * event's is. It writes nothing in a league with no active player-pick template.
   */
  playerFieldRows: (input: { sportEventId: string; sportLeagueId: string; sportLeagueSeasonId: string }) => Promise<unknown>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** Where a tier move in a field save lands in the slot's set. */
type TierMove = { sportEventSlotTierId: string; tierOrderIndex: number };

/** A price or tier a grid save changes on one row (#3287): what the row held, and what was entered. */
type ValuationChange =
  | { fact: typeof AdminOverrideFact.SLOT_VALUATION_PRICE; rowId: string; valuationId: string | null; stored: number | null; entered: number | null }
  | { fact: typeof AdminOverrideFact.SLOT_VALUATION_TIER; rowId: string; valuationId: string | null; stored: string | null; entered: string };

/** A row's valuation the save just wrote: a miss is a broken write. */
function missingValuation(rowId: string): never {
  throw new Error(`Field row ${rowId} has no valuation after its price or tier was written.`);
}

/**
 * Owns an event's field: what the event screens show of it, each through its own read, and a root
 * admin's field edits. A contest's scoring, settlement and emails read a field through
 * `EventFieldReader`.
 */
export class SportEventParticipantService {
  /** The field step (#3688): a save that writes a price or tier by hand moves the event's field version. */
  private readonly fieldVersions: EventFieldVersions;

  constructor(private readonly deps: SportEventParticipantServiceDeps) {
    this.fieldVersions = new EventFieldVersions({ sportEvents: deps.sportEvents });
  }

  /**
   * The event's whole field for the root admin's field tab, in seed order, each row valued in the event's tier-set slot. Answered from this container's copy
   * while nothing the field shows has changed (#3688: the event's results and field versions and its
   * participants' versions, one statement), else read now and kept. 404 EVENT_NOT_FOUND for an unknown
   * event.
   *
   * Don't use for: a member's screen that names teams (use `fieldTeams`), labelling the event's
   * matches (use `bracketTeams`), a slot's pick page (use `slotField`), or any score (use `EventFieldReader.scoringField`).
   */
  async adminField(sportEventId: string): Promise<SportEventParticipantView[]> {
    const key = await this.deps.sportEvents.findFieldKey(sportEventId);
    // An unknown event is refused by the read itself, and nothing is kept for it.
    if (key === null) return this.adminFieldNow(sportEventId);
    const version = `${key.resultsVersion}:${key.fieldVersion}:${key.participantVersions}`;
    return this.deps.fieldCache.get(sportEventId, version, () => this.adminFieldNow(sportEventId));
  }

  /** The root admin's field read from the database, never from the copy kept: what a field save answers with. */
  private async adminFieldNow(sportEventId: string): Promise<SportEventParticipantView[]> {
    return this.deps.field.findFieldForEvent(fieldReadEventOf(await this.requireEvent(sportEventId)));
  }

  /**
   * The event's field as the pick page of one slot shows it (#2044), and what a write to that slot's
   * tiers or prices answers with: the whole rows in seed order, valued in that slot's set. 404
   * EVENT_NOT_FOUND for an unknown event.
   *
   * Don't use for: the root admin's field, asked about no slot (use `adminField`).
   */
  async slotField(sportEventId: string, seasonSlotId: string): Promise<SportEventParticipantView[]> {
    return this.deps.field.findSlotField(fieldReadEventOf(await this.requireEvent(sportEventId)), seasonSlotId);
  }

  /**
   * Who is on the event's field, by name: for a member's screen that
   * names an event's teams (the survivor pick, the squares game choices). 404 EVENT_NOT_FOUND for an
   * unknown event.
   *
   * Don't use for: a price, tier or result (use `slotField` for a pick page, `adminField` for the root
   * admin), or a root admin's match labels, which show seeds (use `bracketTeams`).
   */
  async fieldTeams(sportEventId: string): Promise<FieldTeam[]> {
    const teams = await this.deps.field.findFieldTeams(sportEventId);
    if (teams === null) throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    return teams;
  }

  /**
   * The teams of the event's matches with their seeds, in seed order: what the root admin's matches
   * card and slot dialog label each match with. 404 EVENT_NOT_FOUND for an unknown event.
   *
   * Don't use for: scoring a bracket's picks (use `EventFieldReader.bracketTeams`), the field with its
   * prices and results (use `adminField`), or a member's screen (use `fieldTeams`).
   */
  async bracketTeams(sportEventId: string): Promise<BracketTeam[]> {
    const teams = await this.deps.field.findBracketTeams([sportEventId]);
    // An event with no teams yet answers none; only an unknown one is refused.
    if (teams.length === 0) await this.requireEvent(sportEventId);
    return teams;
  }

  /**
   * One field row, read as the field reads each (#1163): what a write to one row answers with.
   * 404 EVENT_NOT_FOUND for an unknown event, EVENT_PARTICIPANT_NOT_FOUND for a row not on it.
   */
  async getEventParticipant(sportEventId: string, sportEventParticipantId: string): Promise<SportEventParticipantView> {
    const event = await this.requireEvent(sportEventId);
    const row = await this.deps.field.findFieldRow(fieldReadEventOf(event), sportEventParticipantId);
    if (!row) {
      throw new SportEventError(
        `Field row ${sportEventParticipantId} is not on sport event ${sportEventId}.`,
        'EVENT_PARTICIPANT_NOT_FOUND',
        404,
      );
    }
    return row;
  }

  /**
   * One save of the field grid: every patched row and its manual price, all or none; a price or a
   * tier move goes into the event's tier-set slot's set (#2044). Rank, odds, seed and withdrawals
   * stay editable after release; a price does not (409
   * SPORT_EVENT_TIERS_LOCKED, #431), and neither does a seed on an event played as a bracket,
   * whose upset bonus reads the seeds as they stood at release (409 SPORT_EVENT_SEEDS_LOCKED,
   * #698). A seated event's seeds come only from its Season seats (409 SPORT_EVENT_SEEDS_FROM_SEATS,
   * 10h.2c.5). A value sent unchanged is not a change.
   *
   * On an event a feed syncs, a ranking, seed or odds entered is a fill (#3286): allowed only where
   * the feed states none (409 FIELD_ROW_VALUE_FROM_FEED otherwise), with the admin's note (422
   * ADMIN_OVERRIDE_NOTE_REQUIRED without one), and an `AdminOverride` on the row records it; the
   * feed's first value replaces it. An entered value is cleared by removing its override, not by
   * saving an empty one (409 ADMIN_OVERRIDE_REMOVE_TO_CLEAR).
   */
  async updateParticipants(sportEventId: string, updates: readonly FieldEntryUpdate[], admin: FieldRowAdmin): Promise<SportEventParticipantView[]> {
    // The event's lock first, before any row is read (#3501): the field sync's write waits for the save, or the save for it.
    const lock = await this.deps.entries.lockFor([...Object.values(FIELD_ROW_NUMBER_FACTS), ...VALUATION_FACTS], { sportEventId });
    const event = await this.requireEvent(sportEventId);
    const valued = await this.valuedSlot(event, updates);
    const field = await this.deps.field.findBySportEvent(sportEventId);
    const seedById = new Map(field.map((entry) => [entry.id, entry.seedNumber ?? null]));
    const reseeded = updates.filter((update) => update.seedNumber !== undefined
      && seedById.has(update.sportEventParticipantId)
      && update.seedNumber !== seedById.get(update.sportEventParticipantId));
    // A seated event's seeds live only on its Season seats (10h.2c.5): a test event seats its teams
    // through the Season seat PUT too. A released bracket's seeds are locked.
    const seedRefusal = reseeded.length === 0 ? null : await this.seedRefusalOf(event);
    if (seedRefusal !== null) {
      this.deps.logger?.warn({ sportEventId, status: event.status, reseeded: reseeded.length, refusal: seedRefusal }, 'Refused a seed change the event takes from elsewhere');
      throw SEED_REFUSAL_ERRORS[seedRefusal](sportEventId);
    }
    const onField = new Set(field.map((entry) => entry.id));
    const notOnField = updates.filter((update) => !onField.has(update.sportEventParticipantId));
    if (notOnField.length > 0) {
      throw new SportEventError(
        `Not on sport event ${sportEventId}'s field: ${notOnField.map((update) => update.sportEventParticipantId).join(', ')}.`,
        'EVENT_PARTICIPANT_NOT_FOUND',
        404,
      );
    }
    // Only the values that change are written, so a grid saved with most rows untouched writes
    // little: the adapter writes one statement per distinct new value (#1252).
    const entryById = new Map(field.map((entry) => [entry.id, entry]));
    const changedOf = new Map(updates.map(({ sportEventParticipantId, price: _price, tierKey: _tierKey, ...patch }) => {
      const entry = entryById.get(sportEventParticipantId);
      return [sportEventParticipantId, entry === undefined ? [] : changedEntries(entry, patch)] as const;
    }));
    const changed = [...changedOf.values()].flat();
    // Every value is checked before anything is written: the save stands or falls whole.
    const valuationChanges = valued === null ? [] : await this.valuationChanges(valued, updates);
    // A row out of the field keeps the tier and price it held when it left; it is placed by no one (#3708).
    const placedOut = [...new Set(valuationChanges.map((change) => change.rowId))].filter((rowId) => {
      const entry = entryById.get(rowId);
      return entry !== undefined && !isInField(entry);
    });
    if (placedOut.length > 0) throw notInFieldError(sportEventId, placedOut);
    const source = changed.length === 0 && valuationChanges.length === 0 ? null : await this.handSourceOf(sportEventId, admin);
    const entered = source === null ? [] : await this.decideEntries(changed);
    const enteredValuations = source === null ? [] : await this.decideValuationEntries(valuationChanges);
    const tierMoves = valued === null ? new Map<string, TierMove>() : await this.tierMoves(sportEventId, valued, updates);
    await this.lockEvent(sportEventId);
    const at = this.deps.now();
    const valuationOf = (sportEventParticipantId: string, price: number | null | undefined) => {
      const tier = tierMoves.get(sportEventParticipantId);
      return valued !== null && (price !== undefined || tier !== undefined) ? { valuation: { slot: valued, price, tier } } : {};
    };
    // A save that changes a value or writes a price or tier changes a field row (#3895).
    const fieldChanged = changed.length > 0 || valued !== null ? await this.fieldChanged(sportEventId) : NO_JOBS_FOR_WRITE;
    if (source === null) {
      await this.deps.field.updateMany({ enterableFacts: null, entries: updates.map(({ sportEventParticipantId, price }) => ({ id: sportEventParticipantId, updates: {}, ...valuationOf(sportEventParticipantId, price) })) }, fieldChanged.jobs);
    } else {
      await this.deps.field.updateMany({
        enterableFacts: unheldFactsWriteOf(source, at),
        entries: updates.map(({ sportEventParticipantId, price }) => ({ id: sportEventParticipantId, updates: patchOf(changedOf.get(sportEventParticipantId) ?? []), ...valuationOf(sportEventParticipantId, price) })),
      }, fieldChanged.jobs);
    }
    fieldChanged.queued();
    // A save that changes no value and writes no price or tier changes no board (#3113).
    if (changed.length > 0 || valued !== null) await this.resultsChanged(sportEventId);
    // A price or tier written by hand (its override opened with it) is a new version of the field's valuation (#3688).
    if (valued !== null) await this.fieldVersions.record([sportEventId]);
    if (source !== null) {
      // One save's fills open together, however many rows it enters (#3830).
      if (entered.length > 0) await this.deps.entries.recordMany(lock, entered.map(({ entry, decision }) => ({ subject: { fact: FIELD_ROW_NUMBER_FACTS[entry.column], subjectId: entry.rowId }, decision })), source, at);
      if (valued !== null && enteredValuations.length > 0) {
        // A row valued for the first time has its valuation only now: its overrides are keyed by it.
        const valuationIdOf = await this.deps.valuations.findIdsOfRows(valued.id, TierSetKind.FIELD, enteredValuations.map(({ change }) => change.rowId));
        await this.deps.entries.recordMany(lock, enteredValuations.map(({ change, decision }) => ({ subject: { fact: change.fact, subjectId: valuationIdOf.get(change.rowId) ?? missingValuation(change.rowId) }, decision })), source, at);
      }
      this.deps.logger?.info({ sportEventId, entered: entered.length, valuationsHeldByHand: enteredValuations.length }, 'A root admin entered field values: fills the feed\'s first values replace, and tiers and prices held against the calculation');
    }
    return this.adminFieldNow(sportEventId);
  }

  /**
   * Who writes a hand edit of the event's field: the root admin with their note (422
   * ADMIN_OVERRIDE_NOTE_REQUIRED without one), on every event (#3870).
   */
  private async handSourceOf(sportEventId: string, admin: FieldRowAdmin): Promise<AdminFactSource> {
    return handFactSourceOf(this.deps.sportEvents, sportEventId, admin, 'A field value a root admin enters needs a note saying why.');
  }

  /**
   * Each price and tier the save changes in the slot's set (#3287): a price that differs from the
   * row's, a move to another tier. A value sent unchanged is not a change.
   */
  private async valuationChanges(slot: SportEventTierSlot, updates: readonly FieldEntryUpdate[]): Promise<ValuationChange[]> {
    const valuations = await this.deps.valuations.findOfRows(slot.id, TierSetKind.FIELD, updates.map((update) => update.sportEventParticipantId));
    const storedOf = new Map(valuations.map((valuation) => [valuation.sportEventParticipantId, valuation]));
    return updates.flatMap(({ sportEventParticipantId: rowId, price, tierKey }): ValuationChange[] => {
      const stored = storedOf.get(rowId);
      const storedKey = stored?.tierKey ?? null;
      return [
        ...(price === undefined || price === (stored?.price ?? null) ? [] : [{ fact: AdminOverrideFact.SLOT_VALUATION_PRICE, rowId, valuationId: stored?.id ?? null, stored: stored?.price ?? null, entered: price } as const]),
        ...(tierKey === undefined || tierKey === storedKey ? [] : [{ fact: AdminOverrideFact.SLOT_VALUATION_TIER, rowId, valuationId: stored?.id ?? null, stored: storedKey, entered: tierKey } as const]),
      ];
    });
  }

  /**
   * Each price and tier change of a grid save, decided as an admin's entry against the override
   * that stands on it (#3287). A price is cleared by removing its override, not by saving none (409
   * ADMIN_OVERRIDE_REMOVE_TO_CLEAR).
   */
  private async decideValuationEntries(changes: readonly ValuationChange[]): Promise<Array<{ change: ValuationChange; decision: Extract<AdminEntryDecision, { refused: null }> }>> {
    const valuationIds = changes.flatMap(({ valuationId }) => (valuationId === null ? [] : [valuationId]));
    const standing = valuationIds.length === 0 ? [] : await this.deps.overrides.standingOverridesOn(AdminOverrideSubject.SLOT_VALUATION, valuationIds);
    return changes.map((change) => {
      const held = standing.find((override) => override.fact === change.fact && override.subjectId === change.valuationId) ?? null;
      if (change.fact === AdminOverrideFact.SLOT_VALUATION_PRICE && change.entered === null) {
        throw new SportEventError(`Field row ${change.rowId}'s price is calculated or entered: remove its override to clear it.`, 'ADMIN_OVERRIDE_REMOVE_TO_CLEAR', 409);
      }
      const decision = change.fact === AdminOverrideFact.SLOT_VALUATION_PRICE
        ? decideAdminEntry(ADMIN_OVERRIDE_FACT_POLICIES[change.fact], held, change.stored, change.entered as number, null)
        : decideAdminEntry(ADMIN_OVERRIDE_FACT_POLICIES[change.fact], held, change.stored, change.entered, null);
      // The save enters only values that change, and an admin may always set a tier or a price.
      if (decision.refused !== null) throw new Error(`Field row ${change.rowId}'s ${change.fact} was refused as ${decision.refused}.`);
      return { change, decision };
    });
  }

  /**
   * Each value of a grid save on a synced event, decided as an admin's entry (#3286): a fill where
   * the feed states none, or a newer entry on one an admin already holds. The rows' standing
   * overrides are read once for the save.
   */
  private async decideEntries(changed: readonly FieldValueEntry[]): Promise<Array<{ entry: FieldValueEntry & { entered: number }; decision: Extract<AdminEntryDecision, { refused: null }> }>> {
    const standing = await this.deps.overrides.standingOverridesForFieldRows([...new Set(changed.map((entry) => entry.rowId))], Object.values(FIELD_ROW_NUMBER_FACTS));
    return changed.map((entry) => {
      const fact = FIELD_ROW_NUMBER_FACTS[entry.column];
      const { entered } = entry;
      // FIELD_ROW_VALUE_CLEARABLE states this refusal for the offers: a clearing entry would need an
      // empty fill, which no field row fact has.
      if (entered === null) throw new SportEventError(`Field row ${entry.rowId}'s ${entry.column} is the feed's or an entered value: remove its override to clear it.`, 'ADMIN_OVERRIDE_REMOVE_TO_CLEAR', 409);
      // A ranking, seed or odds can be empty, so it has no unstated value.
      const decision = decideAdminEntry(ADMIN_OVERRIDE_FACT_POLICIES[fact], standing.find((override) => override.fact === fact && override.subjectId === entry.rowId) ?? null, entry.stored, entered, null);
      if (decision.refused !== null) {
        throw refusalError(decision.refused, {
          [AdminEntryRefusal.FEED_STATES_IT]: () => new SportEventError(`Field row ${entry.rowId}'s ${entry.column} comes from its feed.`, FIELD_ROW_FEED_REFUSAL, 409),
          [AdminEntryRefusal.REMOVE_TO_RESTORE]: () => removeToRestore(`Field row ${entry.rowId}'s ${entry.column}`),
          // The save writes only values that change, so an entry is never the value the row holds.
          [AdminEntryRefusal.SAME_VALUE]: () => new Error(`Field row ${entry.rowId}'s ${entry.column} was entered unchanged.`),
        });
      }
      return { entry: { ...entry, entered }, decision };
    });
  }

  /**
   * The status moves a root admin may make of one field row, each with what it will do (#3300):
   * one per status its status may move to (`SPORT_EVENT_PARTICIPANT_STATUS_MOVES`), worked out by
   * the one function `setStatus` answers with; and what an entry of each of its ranking, seed and
   * odds may do (#3894), decided as the save decides it. 404 EVENT_PARTICIPANT_NOT_FOUND for a row
   * not on the event's field, an unknown event included: the row is checked against the event id
   * before the event is read. Neither is offered once the event's championship year is closing or
   * settled (#4017): no moves, and each entry refused CHAMPIONSHIP_YEAR_CLOSED.
   */
  async adminActions(sportEventId: string, sportEventParticipantId: string): Promise<{ noteRequired: boolean; moves: FieldRowStatusConsequence[]; entries: FieldRowEntryOffers }> {
    const row = await this.requireFieldRow(sportEventId, sportEventParticipantId);
    if (await this.deps.years.isFrozen({ sportEventId })) {
      const closed: FieldRowEntryOffer = { refusal: 'CHAMPIONSHIP_YEAR_CLOSED', clearable: false };
      return { noteRequired: HAND_ENTRY_NOTE_REQUIRED, moves: [], entries: { ranking: closed, seedNumber: closed, oddsToWin: closed } };
    }
    // The row's standing overrides of every fact, in one read: its status's and its number columns'.
    const standing = await this.deps.overrides.standingOverridesForFieldRows([row.id], FIELD_ROW_FACTS);
    const standingOf = (fact: AdminOverrideFact) => standing.find((override) => override.fact === fact) ?? null;
    // A move the entry would refuse is not offered: the move back to the status removing the row's
    // standing override writes is that removal's (#3510), decided by the entry's own decision.
    const offered = SPORT_EVENT_PARTICIPANT_STATUS_MOVES[row.status].filter((toStatus) => statusDecision(standingOf(AdminOverrideFact.FIELD_ROW_STATUS), row.status, toStatus).refused === null);
    const seedRefusal = await this.seedRefusalOf(await this.requireEvent(sportEventId));
    // Each number column's entry as the save decides it (#3894): the event's seed refusal first, as
    // the save checks it, then the entry's own offer from the fact's standing override and value.
    const entryOf = (column: FieldRowNumberColumn): FieldRowEntryOffer => {
      const fact = FIELD_ROW_NUMBER_FACTS[column];
      const offer = entryOfferOf(ADMIN_OVERRIDE_FACT_POLICIES[fact], standingOf(fact), columnValueOf(row, column));
      const refusal = column === 'seedNumber' && seedRefusal !== null ? seedRefusal : offer.refused === null ? null : FIELD_ROW_FEED_REFUSAL;
      return { refusal, clearable: FIELD_ROW_VALUE_CLEARABLE };
    };
    // Every root admin's move says why (#3510, #3870), answered so the confirm never works it out.
    return {
      noteRequired: HAND_ENTRY_NOTE_REQUIRED,
      moves: await this.consequencesOf(sportEventId, offered),
      entries: { ranking: entryOf('ranking'), seedNumber: entryOf('seedNumber'), oddsToWin: entryOf('oddsToWin') },
    };
  }

  /**
   * Moves one field row to a status by hand (#3300), through the field rows' one writer, with the
   * event's results version moved, so its boards show it from their next read; a team withdrawn or back takes its players with it on a draft.
   * Answers what the move did, as `adminActions` offered it, or null when the row already has the
   * status, which writes nothing. Any status may follow any (`SPORT_EVENT_PARTICIPANT_STATUS_MOVES`).
   * On an event a feed syncs the move is a correction of the fed status (#3286), with the admin's
   * note (422 ADMIN_OVERRIDE_NOTE_REQUIRED without one): an `AdminOverride` on the row holds the
   * feed's differing status out until the feed agrees or the admin removes it.
   */
  async setStatus(sportEventId: string, sportEventParticipantId: string, toStatus: SportEventParticipantStatus, admin: FieldRowAdmin): Promise<FieldRowStatusConsequence | null> {
    // The event's lock first, before the row is read (#3501): the field sync's write waits for the move, or the move for it.
    const lock = await this.deps.entries.lockFor([AdminOverrideFact.FIELD_ROW_STATUS], { sportEventId });
    const fromStatus = await this.deps.field.findFieldRowStatus(sportEventId, sportEventParticipantId);
    if (fromStatus === null) throw notOnFieldError(sportEventId, sportEventParticipantId);
    if (fromStatus === toStatus) return null;
    const event = await this.requireEvent(sportEventId);
    const source = await this.handSourceOf(sportEventId, admin);
    const subject = { fact: AdminOverrideFact.FIELD_ROW_STATUS, subjectId: sportEventParticipantId } as const;
    const decision = statusDecision(await this.deps.overrides.standingOverride(subject), fromStatus, toStatus);
    if (decision.refused !== null) {
      throw refusalError(decision.refused, {
        // A move back to what removing the standing correction writes is that removal's (#3510).
        [AdminEntryRefusal.REMOVE_TO_RESTORE]: () => removeToRestore(`Field row ${sportEventParticipantId}'s status`),
        // A move to the row's own status returned above, and a status may always be corrected.
        [AdminEntryRefusal.SAME_VALUE]: () => new Error(`Field row ${sportEventParticipantId}'s status move to ${toStatus} was refused as the same value.`),
        [AdminEntryRefusal.FEED_STATES_IT]: () => new Error(`Field row ${sportEventParticipantId}'s status move to ${toStatus} was refused as fed in full.`),
      });
    }
    const consequence = onlyOne(await this.consequencesOf(sportEventId, [toStatus]), 'field row status consequence');
    const at = this.deps.now();
    await this.writeStatus(event, sportEventParticipantId, toStatus, source, at);
    await this.deps.entries.record(lock, subject, decision, source, at);
    this.deps.logger?.info({ action: 'events.fieldRow.statusSet', data: { sportEventId, sportEventParticipantId, fromStatus, toStatus } }, 'A root admin moved a field row\'s status');
    return consequence;
  }

  /**
   * Writes a field row's status by hand through the field rows' one writer, moving the event's results
   * version so its boards show it; a draft's players follow their team. What `setStatus` and an override's actions
   * write a status with (#3286).
   */
  async writeStatus(event: SportEventWithMatchFormats, rowId: string, toStatus: SportEventParticipantStatus, source: FactSource, at: Date): Promise<void> {
    await this.lockEvent(event.id);
    const fieldChanged = await this.fieldChanged(event.id);
    await this.deps.field.updateMany({ enterableFacts: unheldFactsWriteOf(source, at), entries: [{ id: rowId, updates: { status: toStatus } }] }, fieldChanged.jobs);
    fieldChanged.queued();
    await this.resultsChanged(event.id);
    await this.followRoster(event);
  }

  /**
   * Writes one number value of a field row by hand, null clearing it, through the grid save's one
   * writer, moving the event's results version so its boards show it: what an override's actions write a ranking,
   * seed or odds with (#3286; a removed fill clears its value). The override is the caller's.
   */
  async writeNumberValue(sportEventId: string, rowId: string, column: FieldRowNumberColumn, value: number | null, source: Extract<FactSource, { kind: 'ADMIN' }>, at: Date): Promise<void> {
    await this.lockEvent(sportEventId);
    const fieldChanged = await this.fieldChanged(sportEventId);
    await this.deps.field.updateMany({ enterableFacts: unheldFactsWriteOf(source, at), entries: [{ id: rowId, updates: patchOf([{ column, entered: value }]) }] }, fieldChanged.jobs);
    fieldChanged.queued();
    await this.resultsChanged(sportEventId);
  }

  /**
   * What moving a row of the event's field to each status does (#3300): the read offering the
   * moves and the move itself both answer from here. The boards showing it are the same for
   * every move, so they are counted once. Every move can be taken back: the move back to the row's
   * status is in the same table, and rewrites the same columns and boards.
   */
  private async consequencesOf(sportEventId: string, toStatuses: readonly SportEventParticipantStatus[]): Promise<FieldRowStatusConsequence[]> {
    // The boards shown: a live or final contest's (#3114); a draft's or an open one's shows no picks yet.
    const boardsShowingIt = await this.deps.contests.countOnEvent(sportEventId, BOARDS_SHOWN_IN);
    return toStatuses.map((toStatus) => ({ toStatus, boardsShowingIt, undoable: true }));
  }

  /**
   * Why the event takes no seed by hand, the code a save that changes one refuses with, null where
   * it takes one: a seated event's seeds come only from its Season seats (10h.2c.5), and a released
   * bracket's are locked, its upset bonus reading them as they stood at release (#698). What the
   * save checks and what the row's entry offers read (#3894).
   */
  private async seedRefusalOf(event: SportEventWithMatchFormats): Promise<SeedRefusal | null> {
    if (await this.deps.field.isSeated(event.id)) return 'SPORT_EVENT_SEEDS_FROM_SEATS';
    if (areEventSeedsLocked(event)) return 'SPORT_EVENT_SEEDS_LOCKED';
    return null;
  }

  /**
   * The row, on the event's field (404 EVENT_PARTICIPANT_NOT_FOUND otherwise, a missing event
   * included). A player row (#2025) is not on the field: its status follows its team row and the
   * roster, so it is no fact a root admin enters (#3286).
   */
  private async requireFieldRow(sportEventId: string, sportEventParticipantId: string): Promise<SportEventParticipant> {
    const row = await this.deps.field.findOnField(sportEventId, sportEventParticipantId);
    if (row === null) throw notOnFieldError(sportEventId, sportEventParticipantId);
    return row;
  }

  /**
   * The event's tier-set slot (#2044), when the save sets a price or moves a tier: the set they go
   * into, checked editable (409 SPORT_EVENT_TIERS_LOCKED, 409 SPORT_EVENT_HAS_NO_SLOT). Null for a
   * save that touches neither, which reads nothing.
   */
  private async valuedSlot(event: SportEventWithMatchFormats, updates: readonly FieldEntryUpdate[]): Promise<SportEventTierSlot | null> {
    if (!updates.some((update) => update.price !== undefined || update.tierKey !== undefined)) return null;
    const slot = requireTierSetSlot(event.id, tierSetSlotOf((await this.deps.tiers.findTierSlots([event.id])).get(event.id) ?? []));
    try {
      assertTierSetEditable(event, slot, this.deps.now());
    } catch (error) {
      this.deps.logger?.warn({ sportEventId: event.id, sportEventSlotId: slot.id, status: event.status }, 'Refused a tier or price change on a locked tier set');
      throw error;
    }
    return slot;
  }

  /**
   * Where each tier move in a save lands: last in its new tier of the slot's set, after the
   * highest place already held there, so a tier with gaps in its order never gets a place twice.
   * Nothing is read when the save moves no one. 422 UNKNOWN_TIER_KEY for a key the set has no
   * tier for.
   */
  private async tierMoves(
    sportEventId: string,
    slot: SportEventTierSlot,
    updates: readonly FieldEntryUpdate[],
  ): Promise<Map<string, TierMove>> {
    const moves = updates.filter((update): update is FieldEntryUpdate & { tierKey: string } => update.tierKey !== undefined);
    if (moves.length === 0) return new Map();
    const tierKeys = [...new Set(moves.map((move) => move.tierKey))];
    const tierIdByKey = new Map((await this.deps.tiers.findByKeys(slot.id, TierSetKind.FIELD, tierKeys)).map((tier) => [tier.tierKey, tier.id]));
    const unknownKeys = tierKeys.filter((key) => !tierIdByKey.has(key));
    if (unknownKeys.length > 0) {
      this.deps.logger?.warn({ sportEventId, unknownKeys }, 'Refused a move into a tier the event does not have');
      throw new SportEventError(`Unknown tier key(s): ${unknownKeys.join(', ')}.`, 'UNKNOWN_TIER_KEY', 422);
    }
    const lastPlaces = await this.deps.valuations.findLastPlaces([...tierIdByKey.values()], moves.map((move) => move.sportEventParticipantId));
    const nextPlace = new Map([...lastPlaces].map(([tierId, place]) => [tierId, place + 1]));
    const placed = new Map<string, TierMove>();
    for (const move of moves) {
      const sportEventSlotTierId = tierIdByKey.get(move.tierKey) as string;
      const tierOrderIndex = nextPlace.get(sportEventSlotTierId) ?? 0;
      nextPlace.set(sportEventSlotTierId, tierOrderIndex + 1);
      placed.set(move.sportEventParticipantId, { sportEventSlotTierId, tierOrderIndex });
    }
    return placed;
  }

  /**
   * Removes a field row. Refused (409) once any contest entry has picked it — withdraw instead —
   * and while a bracket match names it (#698). 409 CHAMPIONSHIP_YEAR_CLOSED once its championship year is closing or settled (#4017).
   */
  async removeParticipant(sportEventId: string, sportEventParticipantId: string): Promise<void> {
    // The event's lock before the row, its picks and the bracket the removal is decided on are read (#3113).
    await this.lockEvent(sportEventId);
    await requireYearOpen(this.deps.years, { sportEventId });
    const entry = await this.deps.field.findById(sportEventParticipantId);
    if (!entry || entry.sportEventId !== sportEventId) {
      throw new SportEventError(
        `Field row ${sportEventParticipantId} is not on sport event ${sportEventId}.`,
        'EVENT_PARTICIPANT_NOT_FOUND',
        404,
      );
    }
    const picks = await this.deps.field.countPicks(sportEventParticipantId);
    if (picks > 0) {
      throw new SportEventError(
        `Field row ${sportEventParticipantId} has ${picks} contest entry pick(s) and cannot be removed — withdraw it instead.`,
        'EVENT_PARTICIPANT_HAS_PICKS',
        409,
      );
    }
    const inBracket = (await this.deps.eventGames.seatedFieldRows(sportEventId, [sportEventParticipantId])).has(sportEventParticipantId);
    if (inBracket) {
      throw new SportEventError(
        `Field row ${sportEventParticipantId} is in the event's bracket and cannot be removed — take it out of its match first.`,
        'EVENT_PARTICIPANT_IN_BRACKET',
        409,
      );
    }
    const fieldChanged = await this.fieldChanged(sportEventId);
    await this.deps.field.delete(sportEventParticipantId, fieldChanged.jobs);
    fieldChanged.queued();
    await this.resultsChanged(sportEventId);
  }

  /**
   * Keeps a draft's field to its seated teams (#2182, 10h.2d), for an event whose competition takes
   * its field from seats: each seated team not on the field is added, and a row whose team no seat
   * holds is removed once nothing holds it (no pick, and on no match side: a bracket built from the
   * old seats keeps its row until the next field sync rebuilds the bracket from the new ones).
   * `removable` limits the removals to those teams (a seat write's unseated teams), so one Season
   * slot's write never takes off the teams another slot's seats are still to take; omitted, any
   * unseated row goes (the field sync, once every seat is set). A row a root admin's override
   * holds is kept too, and the override's FEED_DISAGREES_WITH_OVERRIDE warning raised on it
   * (#3499): a writer never deletes a row an override holds. One write each way, with the
   * field's follow-up jobs. The adds and removes commit with the caller's unit of work (#3005), under
   * the event's lock (#3501), so no admin's override lands between the read and the writes; it reads
   * the field and its picks first, so a pick that lands between the read and the writes is not seen.
   */
  async followSeats(sportEventId: string, seatedParticipantIds: ReadonlySet<string>, removable?: ReadonlySet<string>): Promise<{ added: number; removed: number; kept: number }> {
    // The event's lock first (#3501): no root admin's entry on a field row comes between the read of
    // the overrides holding rows below and the removals, so an override is never met by its row's delete.
    await this.deps.entries.lockFor(FIELD_ROW_FACTS, { sportEventId });
    const field = await this.deps.field.findBySportEvent(sportEventId);
    const onField = new Set(field.map((entry) => entry.participantId));
    const toAdd = [...seatedParticipantIds].filter((participantId) => !onField.has(participantId));
    const unseated = field.filter((entry) => !seatedParticipantIds.has(entry.participantId) && (removable === undefined || removable.has(entry.participantId)));
    const unseatedIds = unseated.map((entry) => entry.id);
    const held = unseated.length === 0 ? new Set<string>() : await this.heldRows(sportEventId, unseatedIds);
    // Every unseated row's overrides, a row a pick or a match side also holds among them, so the admin
    // hears the seats dropped a team they overrode whatever else keeps the row. Read in the unit of
    // work that writes the removals, so an override entered after it is never deleted with its row.
    const byOverrides = await fieldRowsHeldByOverrides(this.deps.overrides, sportEventId, unseatedIds);
    const toRemove = unseated.filter((entry) => !held.has(entry.id) && !byOverrides.held.has(entry.id));
    // The event, read once for whichever step below needs it.
    let event: SportEventWithMatchFormats | null = null;
    const eventOf = async (): Promise<SportEventWithMatchFormats> => (event ??= await this.requireEvent(sportEventId));
    if (toAdd.length > 0 || toRemove.length > 0) {
      await this.lockEvent(sportEventId);
      const fieldChanged = await this.fieldChanged(sportEventId);
      if (toAdd.length > 0) await this.deps.field.createMany(sportEventId, toAdd.map((participantId) => ({ participantId })), toRemove.length > 0 ? [] : fieldChanged.jobs);
      if (toRemove.length > 0) await this.deps.field.deleteMany(toRemove.map((entry) => entry.id), fieldChanged.jobs);
      fieldChanged.queued();
      await this.resultsChanged(sportEventId);
      await this.followRoster(await eventOf());
    }
    if (byOverrides.overrides.length > 0) {
      const { sportLeagueId } = await eventOf();
      await this.deps.findings.raiseOverrideFlags({ sportLeagueId, sportEventId, flags: byOverrides.overrides.map((override) => ({ overrideId: override.id, flag: AutoWriteFlag.FEED_DISAGREES })) });
      this.deps.logger?.warn({ sportEventId, fieldRowIds: [...byOverrides.held] }, 'Kept unseated field rows a root admin\'s override holds');
    }
    const kept = new Set([...held, ...byOverrides.held]).size;
    this.deps.logger?.info({ sportEventId, added: toAdd.length, removed: toRemove.length, kept }, 'Set a seated field to its seated teams');
    return { added: toAdd.length, removed: toRemove.length, kept };
  }

  /** Which of these field rows something holds: a contest entry's pick, or a side of one of the event's matches. */
  private async heldRows(sportEventId: string, ids: readonly string[]): Promise<Set<string>> {
    const [picked, seated] = await Promise.all([this.deps.field.findPicked(ids), this.deps.eventGames.seatedFieldRows(sportEventId, ids)]);
    return new Set([...picked, ...seated]);
  }

  /**
   * A draft's player rows follow its teams (#2025, #2031), from its Season's roster, as the field
   * sync's do; a released event keeps its rows, as for teams.
   */
  private async followRoster(event: SportEventWithMatchFormats): Promise<void> {
    if (event.status !== SportEventStatus.DRAFT) return;
    await this.deps.playerFieldRows({ sportEventId: event.id, sportLeagueId: event.sportLeagueId, sportLeagueSeasonId: event.sportLeagueSeasonId });
  }

  /**
   * The event's row, before a field write's first write (#3113): the write ends by moving the
   * event's results version, and the event sits above its field rows in the lock order.
   */
  /** A field row's change, said with its write (#3895): what an event page's offer reads of the field. */
  private fieldChanged(sportEventId: string): Promise<JobsForWrite> {
    return this.deps.domainEvents.collect({ type: DomainEventType.SPORT_EVENT_FIELD_CHANGED, sportEventId });
  }

  private async lockEvent(sportEventId: string): Promise<void> {
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
  }

  /** A field write changed what the event's boards read (#3113): a new results version, with what follows it. */
  private async resultsChanged(sportEventId: string): Promise<void> {
    await this.deps.derivations.afterResults([{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId }]);
  }

  /**
   * The event a field write names, or 404 EVENT_NOT_FOUND: for this service's own edits, and for a
   * root admin's override of a field row's status.
   * Don't use for: a read or action outside the field. Use `SportEventService.requireEvent`.
   */
  async requireEvent(sportEventId: string): Promise<SportEventWithMatchFormats> {
    const event = await this.deps.sportEvents.findWithMatchFormats(sportEventId);
    if (!event) {
      throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    }
    return event;
  }
}

/** 409 ADMIN_OVERRIDE_REMOVE_TO_RESTORE: the value entered is the one removing the standing override writes (#3510). */
/** A field row's status move decided as an admin's entry against the override standing on the row: the one decision `adminActions` offers by and `setStatus` takes by. */
function statusDecision(standing: StandingAdminOverride | null, fromStatus: SportEventParticipantStatus, toStatus: SportEventParticipantStatus): AdminEntryDecision {
  return decideAdminEntry(STATUS, standing, fromStatus, toStatus, SPORT_EVENT_PARTICIPANT_UNSTATED_STATUS);
}

function removeToRestore(what: string): SportEventError {
  return new SportEventError(`${what} entered is what removing its standing override writes: remove the override instead.`, 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE', 409);
}

/** The code a field row's entry of a value its feed states is refused with: what the save answers and the row's entry offer names. */
const FIELD_ROW_FEED_REFUSAL = 'FIELD_ROW_VALUE_FROM_FEED' satisfies AdminFactEntryRefusalCode;

/**
 * Whether a field row's ranking, seed or odds may be cleared by an entry: never, on any event. The
 * value is the feed's or an entered one, and an entered one is cleared by removing its override
 * (409 ADMIN_OVERRIDE_REMOVE_TO_CLEAR). What the save refuses by and the row's entry offer answers.
 */
const FIELD_ROW_VALUE_CLEARABLE = false as const;

/** Why an event takes no seed by hand (`seedRefusalOf`). */
type SeedRefusal = Extract<AdminFactEntryRefusalCode, 'SPORT_EVENT_SEEDS_FROM_SEATS' | 'SPORT_EVENT_SEEDS_LOCKED'>;

/** The error a save that changes a seed answers, by why the event takes none. */
const SEED_REFUSAL_ERRORS: { readonly [Refusal in SeedRefusal]: (sportEventId: string) => SportEventError } = {
  SPORT_EVENT_SEEDS_FROM_SEATS: (sportEventId) => new SportEventError(`Sport event ${sportEventId} takes its seeds from its Season bracket seats; set them there.`, 'SPORT_EVENT_SEEDS_FROM_SEATS', 409),
  SPORT_EVENT_SEEDS_LOCKED: (sportEventId) => new SportEventError(`Sport event ${sportEventId} has been released for contests, so its seeds are locked.`, 'SPORT_EVENT_SEEDS_LOCKED', 409),
};
