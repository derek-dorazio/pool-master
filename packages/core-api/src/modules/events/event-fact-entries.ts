/**
 * A root admin's entry of an event's own name, venue and location (#3285, #3710; rules/domain-model-conventions-rules.md
 * §17 *A fed value and an admin's override*): on an event its league's events sync keeps, each a
 * correction of what the feed writes (a fill where the feed states none), recorded as an
 * `AdminOverride` on the event with the admin's note, the feed's differing value held out until it
 * agrees or the admin removes the override. The name is entered only where the feed sets it
 * (`eventNameSourceOf`): a name its competition or slot definition gives is refused, since an
 * override of it would make a second owner. Where no feed states the event's facts
 * (`ownedByAdmin`, a hand-made test event), its name, venue and location are its admin's
 * alone, written as sent. The event edit's one path for these facts, and the one writer the
 * override actions write through.
 */
import type { AdminOverrideRepository, SportEventFactValues, SportEventRepository, SportEventRow } from '@poolmaster/shared/db';
import { CodedError, AdminOverrideFact, EventNameSetBy, eventNameSourceOf, unheldFactsWriteOf, type AdminFactEntryOffer, type AdminFactEntryRefusalCode, type EnterableFactsWrite, type EventFactEntryOffers, type EventNameSource, type FactSource } from '@poolmaster/shared/domain';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { decideAdminEntry, editChangesNothing, requireNoteRecorded, type AdminEditBeside, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../admin-overrides/fact-policies';
import type { Clock } from '../../core/clock';

/** The facts one edit sets: each given one is entered, an omitted one kept. Null clears a test event's venue. */
export interface EventFactEntry {
  name?: string;
  venue?: string | null;
  /** Null clears a test event's location. */
  location?: string | null;
}

/** The root admin entering, and why: the note is needed only when a fed event's name or venue changes. */
export interface EventFactAdmin {
  userId: string;
  note: string | null;
}

export interface EventFactEntriesDeps {
  sportEvents: Pick<SportEventRepository, 'findRowById' | 'findNameShape' | 'writeFacts' | 'markScheduleChanged'>;
  overrides: Pick<AdminOverrideRepository, 'standingOverridesOf'>;
  entries: Pick<AdminOverrideEntries, 'lockFor' | 'record'>;
  /** What follows the facts changing (#3884): an event page shows the event's name. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  now: Clock;
}

type EventFact = typeof AdminOverrideFact.EVENT_NAME | typeof AdminOverrideFact.EVENT_VENUE | typeof AdminOverrideFact.EVENT_LOCATION;

/** One fact an edit changes, with what the event held. */
interface Entered {
  fact: EventFact;
  entered: string;
  stored: string | null;
}

export class EventFactEntries {
  constructor(private readonly deps: EventFactEntriesDeps) {}

  /**
   * Who sets the event's own name (`eventNameSourceOf`, the one answer): what the root admin's
   * event read offers the name's edit by. Null for an event that covers no slot.
   */
  async nameSourceOf(sportEventId: string): Promise<EventNameSource | null> {
    const shape = await this.deps.sportEvents.findNameShape(sportEventId);
    return shape === null ? null : eventNameSourceOf(shape);
  }

  /**
   * Enters the name, venue and location the admin sent, in the caller's unit of work. The event's row is
   * locked first, before what it holds or which override stands on it is read: the events sync's
   * write of the event waits for the entry, or the entry for it. A fact sent as it stands is not
   * entered, and needs no note. 404 EVENT_NOT_FOUND; on an event the sync keeps, 409
   * ADMIN_OVERRIDE_SAME_AS_FEED when every fact sent is the one the event holds and the edit sends
   * nothing else (`editChangesNothing`, as a participant's entry refuses it), 409
   * EVENT_NAME_SET_BY_COMPETITION or EVENT_NAME_SET_BY_SLOT_DEFINITION for a changed name the
   * feed does not set, 422 ADMIN_OVERRIDE_REMOVE_TO_CLEAR for a cleared venue or location, and 422
   * ADMIN_OVERRIDE_NOTE_REQUIRED for a change without a note.
   */
  async enter(sportEventId: string, entry: EventFactEntry, admin: EventFactAdmin, beside: AdminEditBeside): Promise<void> {
    // An edit of neither fact takes no lock and enters nothing.
    if (entry.name === undefined && entry.venue === undefined && entry.location === undefined) {
      requireNoteRecorded(admin.note, 0);
      return;
    }
    const lock = await this.deps.entries.lockFor([AdminOverrideFact.EVENT_NAME, AdminOverrideFact.EVENT_VENUE, AdminOverrideFact.EVENT_LOCATION], { sportEventId });
    const event = await this.deps.sportEvents.findRowById(sportEventId);
    if (event === null) throw new CodedError('EVENT_NOT_FOUND', `Sport event ${sportEventId} was not found.`);
    const nameSource = await this.nameSourceOf(sportEventId);
    if (nameSource === null) throw new Error(`Sport event ${sportEventId} covers no slot, so who sets its name is unknown.`);
    const at = this.deps.now();
    if (nameSource.setBy === EventNameSetBy.ADMIN) {
      // A test event is no feed's: its name and venue are the admin's alone, written as sent, with
      // no note and no override, which nothing could ever close.
      requireNoteRecorded(admin.note, 0);
      const values = changedValuesOf(event, entry);
      if (Object.keys(values).length > 0) await this.writeFacts(sportEventId, values, { kind: 'UNFED', userId: admin.userId }, at);
      return;
    }
    // The entry's lock refused an event whose championship year is closed.
    const offers = eventFactEntryOffersOf(nameSource, { yearClosed: false });
    const sent = enteredOf(sportEventId, event, entry, nameSource, offers);
    if (editChangesNothing(sent.length, beside)) throw new CodedError('ADMIN_OVERRIDE_SAME_AS_FEED', `Sport event ${sportEventId} already holds every name, venue and location sent.`);
    if (sent.length === 0) {
      requireNoteRecorded(admin.note, 0);
      return;
    }
    if (admin.note === null) {
      // Each fact a fed event's edit changes is a correction, which says why (`eventFactEntryOffersOf`).
      if (sent.some(({ fact }) => offers[OFFER_OF[fact]].noteRequired)) throw new CodedError('ADMIN_OVERRIDE_NOTE_REQUIRED', 'A correction of an event\'s name, venue or location needs a note saying why.', { field: 'note' });
      // Not reached: a fed event's offers all need a note (noteRequired is !owned, and an owned
      // event returned above). An asserted invariant, not a live 500.
      throw new Error(`Sport event ${sportEventId}'s correction is recorded with a note, and none was sent.`);
    }
    const source = { kind: 'ADMIN', userId: admin.userId, note: admin.note } as const;
    const standing = await this.deps.overrides.standingOverridesOf(sent.map(({ fact }) => ({ fact, subjectId: sportEventId })));
    const decided = sent.map((each) => {
      const decision = decideAdminEntry(ADMIN_OVERRIDE_FACT_POLICIES[each.fact], standing.find((override) => override.fact === each.fact) ?? null, each.stored, each.entered, null);
      // Each fact sent differs from what the event holds, and an event's facts are corrections, so no entry is refused.
      if (decision.refused !== null) throw new Error(`Sport event ${sportEventId}'s ${each.fact} entry was refused as ${decision.refused}.`);
      return { each, decision };
    });
    await this.writeFacts(sportEventId, Object.fromEntries(sent.map(({ fact, entered }) => [columnOf(fact), entered])), source, at);
    for (const { each, decision } of decided) await this.deps.entries.record(lock, { fact: each.fact, subjectId: sportEventId }, decision, source, at);
  }

  /**
   * Writes an event's own name, venue and location in a root admin's name, or as the feed's held value
   * written back, through the one event write of them: what an entry writes and what the override
   * actions write through (`createAdminOverrideFactAccesses`).
   */
  async writeFacts(sportEventId: string, values: SportEventFactValues, source: FactSource, at: Date): Promise<void> {
    // An entry's own override is recorded after the write, and a feed's value written back meets
    // none: the removal closed it first. So the write itself changes no override.
    await this.write(sportEventId, values, unheldFactsWriteOf(source, at));
  }

  /**
   * Writes the facts the events sync decided against the overrides on them (`decideEventFact`),
   * with what that did to those overrides, in one write: the feed's half of the one writer.
   */
  async writeFedFacts(sportEventId: string, values: SportEventFactValues, enterableFacts: EnterableFactsWrite): Promise<void> {
    await this.write(sportEventId, values, enterableFacts);
  }

  /**
   * The one write of an event's own facts. Each caller writes only the facts it changes, so a write
   * with any value is a change: SPORT_EVENT_DETAILS_CHANGED is said with it (#3884). One that only
   * closes or flags an override writes no value and says nothing. A new name is one a board shows
   * (a week called by its event's name), so it gives the event a new schedule version in the same
   * unit (#3914), on the row the write already holds; a venue or location shows on no board.
   */
  private async write(sportEventId: string, values: SportEventFactValues, enterableFacts: EnterableFactsWrite): Promise<void> {
    const followUps = Object.keys(values).length === 0 ? null : await this.deps.domainEvents.collect({ type: DomainEventType.SPORT_EVENT_DETAILS_CHANGED, sportEventId });
    await this.deps.sportEvents.writeFacts({ sportEventId, values, enterableFacts, jobs: followUps?.jobs ?? [] });
    if (values.name !== undefined) await this.deps.sportEvents.markScheduleChanged([sportEventId]);
    followUps?.queued();
  }
}

/** The facts an edit changes, as sent: a fact sent as the event holds it is left out. */
function changedValuesOf(event: Pick<SportEventRow, 'name' | 'venue' | 'location'>, entry: EventFactEntry): SportEventFactValues {
  return {
    // Each fact's one equality (its policy's), never a comparison of its own.
    ...(entry.name !== undefined && !(event.name !== null && ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.EVENT_NAME].equal(entry.name, event.name)) && { name: entry.name }),
    ...(entry.venue !== undefined && !sameText(AdminOverrideFact.EVENT_VENUE, entry.venue, event.venue) && { venue: entry.venue }),
    ...(entry.location !== undefined && !sameText(AdminOverrideFact.EVENT_LOCATION, entry.location, event.location) && { location: entry.location }),
  };
}

/** Whether a venue or location sent is the one the event holds: both none, or equal by the fact's one equality. */
function sameText(fact: typeof AdminOverrideFact.EVENT_VENUE | typeof AdminOverrideFact.EVENT_LOCATION, sent: string | null, stored: string | null): boolean {
  if (sent === null || stored === null) return sent === stored;
  return ADMIN_OVERRIDE_FACT_POLICIES[fact].equal(sent, stored);
}

/**
 * What a root admin's entry of each of the event's own facts may do (#3894), by who sets its name:
 * the rule `enter` applies, read before any value. Where no feed states the event's facts
 * (ADMIN), each is the admin's alone: no note, and a venue or location may be cleared. Elsewhere
 * each is a correction of the feed's: a note, no clear (Remove clears an entered value), and the
 * name refused where the model names the event. A name is never cleared. In a championship year
 * that is closing or settled every one is refused (#4017).
 */
export function eventFactEntryOffersOf(nameSource: EventNameSource, { yearClosed }: { yearClosed: boolean }): EventFactEntryOffers {
  const owned = nameSource.setBy === EventNameSetBy.ADMIN;
  const offer = { refusal: yearClosed ? 'CHAMPIONSHIP_YEAR_CLOSED' as const : null, noteRequired: !owned, clearable: owned && !yearClosed };
  return { name: { ...offer, refusal: offer.refusal ?? nameRefusalOf(nameSource), clearable: false }, venue: offer, location: offer };
}

/** Each event fact's member of its entry offers. */
const OFFER_OF = {
  [AdminOverrideFact.EVENT_NAME]: 'name',
  [AdminOverrideFact.EVENT_VENUE]: 'venue',
  [AdminOverrideFact.EVENT_LOCATION]: 'location',
} as const satisfies { readonly [Fact in EventFact]: keyof EventFactEntryOffers };

/** The facts an edit of an event the sync keeps changes, each with what the event holds; a change its entry offers refuse throws. */
function enteredOf(sportEventId: string, event: Pick<SportEventRow, 'name' | 'venue' | 'location'>, entry: EventFactEntry, nameSource: EventNameSource, offers: EventFactEntryOffers): Entered[] {
  const changed = changedValuesOf(event, entry);
  const nameRefusal = nameRefusalOf(nameSource);
  if (changed.name !== undefined && nameRefusal !== null) throw nameRefusalError(sportEventId, nameRefusal);
  // A fed event's venue or location is cleared by removing its override (`eventFactEntryOffersOf`).
  if (changed.venue === null) throw clearRefused(sportEventId, 'venue', offers.venue);
  if (changed.location === null) throw clearRefused(sportEventId, 'location', offers.location);
  return [
    ...(changed.name !== undefined ? [{ fact: AdminOverrideFact.EVENT_NAME, entered: changed.name, stored: event.name }] : []),
    ...(changed.venue !== undefined ? [{ fact: AdminOverrideFact.EVENT_VENUE, entered: changed.venue, stored: event.venue }] : []),
    ...(changed.location !== undefined ? [{ fact: AdminOverrideFact.EVENT_LOCATION, entered: changed.location, stored: event.location }] : []),
  ];
}

/** The error a fed event's cleared venue or location answers: where it may not be cleared, Remove clears it. */
function clearRefused(sportEventId: string, column: 'venue' | 'location', offer: AdminFactEntryOffer): Error {
  // Not reached: only an owned event's offers are clearable, and an owned event's edit returns before
  // this is asked. An asserted invariant, not a live 500.
  if (offer.clearable) return new Error(`Sport event ${sportEventId}'s ${column} is clearable only where no feed states it, and this event's is fed.`);
  return new CodedError('ADMIN_OVERRIDE_REMOVE_TO_CLEAR', `Sport event ${sportEventId}'s ${column} is the feed's or an entered value: remove its override to clear it.`);
}

/** Why the event's name takes no entry: where the model names it (#3285), changed there. */
function nameRefusalOf(nameSource: EventNameSource): EventNameRefusal | null {
  switch (nameSource.setBy) {
    case EventNameSetBy.FEED:
    case EventNameSetBy.ADMIN:
      return null;
    case EventNameSetBy.COMPETITION:
      return 'EVENT_NAME_SET_BY_COMPETITION';
    case EventNameSetBy.SLOT_DEFINITION:
      return 'EVENT_NAME_SET_BY_SLOT_DEFINITION';
  }
}

type EventNameRefusal = Extract<AdminFactEntryRefusalCode, 'EVENT_NAME_SET_BY_COMPETITION' | 'EVENT_NAME_SET_BY_SLOT_DEFINITION'>;

/** The error a refused name answers, naming where the event's name is set. */
function nameRefusalError(sportEventId: string, refusal: EventNameRefusal): CodedError {
  switch (refusal) {
    case 'EVENT_NAME_SET_BY_COMPETITION':
      return new CodedError(refusal, `Sport event ${sportEventId} is named by its competition: change the competition's name.`);
    case 'EVENT_NAME_SET_BY_SLOT_DEFINITION':
      return new CodedError(refusal, `Sport event ${sportEventId} is named by its slot definition: change the slot's name.`);
  }
}

/** The event's column an entered fact writes. */
function columnOf(fact: EventFact): keyof SportEventFactValues {
  switch (fact) {
    case AdminOverrideFact.EVENT_NAME: return 'name';
    case AdminOverrideFact.EVENT_VENUE: return 'venue';
    case AdminOverrideFact.EVENT_LOCATION: return 'location';
  }
}
