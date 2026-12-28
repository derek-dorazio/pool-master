/**
 * A root admin's entry of an event's own name and venue (#3285; rules/domain-model-conventions-rules.md
 * §17 *A fed value and an admin's override*): a correction of what the feed writes, recorded with
 * its note; a name only where the feed sets it; a test event's written as sent.
 */
import { expect } from '@jest/globals';
import type { EventNameShape, HandEntryState, SportEvent } from '@poolmaster/shared/domain';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { RecordingDomainEvents } from '../../support/recording-domain-events';
import { calledVia, viaAdmin, viaJobHandler } from '../../support/in-memory-background-jobs';
import { AdminOverrideFact, AdminOverrideKind, EventGrouping, EventNameSetBy, ProviderSyncKind, SlotKind } from '@poolmaster/shared/domain';
import { eventOwnFacts } from '../../support/in-memory-sport-events';
import { sportEventRowOf } from '../../support/sport-event-reads';

const EVENT_ID = 'event-1';
const ADMIN = { userId: 'admin-1', note: 'The feed still has last year\'s course.' };
/** An edit that sends only the event's own facts. */
const ALONE = { sendsOtherFields: false };
const SYNCED: HandEntryState = { testEvent: false, fedKinds: [ProviderSyncKind.EVENTS] };
const FEED_NAMED: EventNameShape = { handEntry: SYNCED, eventGrouping: EventGrouping.ONE_EVENT, competitionName: null };

function setup(shape: EventNameShape | null = FEED_NAMED, venue: string | null = 'Royal Troon') {
  const event = { id: EVENT_ID, name: 'The Open', venue: venue ?? undefined } as SportEvent;
  const writes: unknown[] = [];
  const writtenJobs: BackgroundJobType[][] = [];
  /** The events each write gave a new schedule version (#3914). */
  const scheduleRaised: string[][] = [];
  const domainEvents = new RecordingDomainEvents();
  const sportEvents = {
    findRowById: async (id: string) => (id === EVENT_ID ? sportEventRowOf(event) : null),
    findNameShape: async (id: string) => (id === EVENT_ID ? shape : null),
    writeFacts: async (write: { sportEventId: string; values: { name?: string; venue?: string | null; location?: string | null }; enterableFacts: { source: unknown }; jobs: readonly BackgroundJobRequest[] }) => {
      writes.push([write.sportEventId, write.values, write.enterableFacts.source]);
      writtenJobs.push(write.jobs.map((job) => job.type));
      if (write.values.name !== undefined) event.name = write.values.name;
      if (write.values.venue !== undefined) event.venue = write.values.venue ?? undefined;
      if (write.values.location !== undefined) event.location = write.values.location ?? undefined;
    },
    markScheduleChanged: async (ids: readonly string[]) => { scheduleRaised.push([...ids]); },
  };
  const own = eventOwnFacts(sportEvents, domainEvents);
  // A root admin's event edit enters them in the app (#3152); a feed's sync writes its own.
  const eventFacts = calledVia(own.eventFacts, viaAdmin(), { writeFedFacts: viaJobHandler });
  return { event, eventFacts, opened: own.opened, writes, writtenJobs, domainEvents, scheduleRaised };
}

describe('a root admin\'s entry of an event\'s own name and venue (#3285)', () => {
  it('gives the event a new schedule version with a new name, which a board shows, and none with a venue alone, which no board shows (#3914)', async () => {
    const { eventFacts, scheduleRaised } = setup();

    await eventFacts.enter(EVENT_ID, { venue: 'Royal Portrush' }, ADMIN, ALONE);
    const afterVenue = [...scheduleRaised];
    await eventFacts.enter(EVENT_ID, { name: 'The 153rd Open' }, ADMIN, ALONE);

    expect(afterVenue).toEqual([]);
    expect(scheduleRaised).toEqual([[EVENT_ID]]);
  });

  it('corrects a fed name and venue as one write in the admin\'s name, and records a correction of each with the note', async () => {
    const { eventFacts, opened, writes } = setup();

    await eventFacts.enter(EVENT_ID, { name: 'The 153rd Open', venue: 'Royal Portrush' }, ADMIN, ALONE);

    expect(writes).toEqual([[EVENT_ID, { name: 'The 153rd Open', venue: 'Royal Portrush' }, { kind: 'ADMIN', ...ADMIN }]]);
    expect(opened.map(({ fact, kind, subjectId, note }) => ({ fact, kind, subjectId, note }))).toEqual([
      { fact: AdminOverrideFact.EVENT_NAME, kind: AdminOverrideKind.CORRECTION, subjectId: EVENT_ID, note: ADMIN.note },
      { fact: AdminOverrideFact.EVENT_VENUE, kind: AdminOverrideKind.CORRECTION, subjectId: EVENT_ID, note: ADMIN.note },
    ]);
  });

  it('says the event\'s details changed with each write that changes one, an admin\'s or a feed\'s, which clears the event pages once it commits, and says nothing for a write with no value (#3884)', async () => {
    const { eventFacts, writtenJobs, domainEvents } = setup();

    await eventFacts.enter(EVENT_ID, { name: 'The 153rd Open' }, ADMIN, ALONE);
    await eventFacts.writeFedFacts(EVENT_ID, { venue: 'Royal Portrush' }, { source: { kind: 'FEED', providerCode: 'BALLDONTLIE' }, at: new Date(), overrideEffects: [] });
    await eventFacts.writeFedFacts(EVENT_ID, {}, { source: { kind: 'FEED', providerCode: 'BALLDONTLIE' }, at: new Date(), overrideEffects: [] });

    expect(domainEvents.collected).toEqual([
      { type: DomainEventType.SPORT_EVENT_DETAILS_CHANGED, sportEventId: EVENT_ID },
      { type: DomainEventType.SPORT_EVENT_DETAILS_CHANGED, sportEventId: EVENT_ID },
    ]);
    expect(writtenJobs).toEqual([[BackgroundJobType.CLEAR_EVENT_PAGES], [BackgroundJobType.CLEAR_EVENT_PAGES], []]);
  });

  it('fills an event the feed gives no venue as a fill, not a correction', async () => {
    const { eventFacts, opened } = setup(FEED_NAMED, null);

    await eventFacts.enter(EVENT_ID, { venue: 'Royal Troon' }, ADMIN, ALONE);

    expect(opened.map(({ fact, kind }) => ({ fact, kind }))).toEqual([{ fact: AdminOverrideFact.EVENT_VENUE, kind: AdminOverrideKind.FILL }]);
  });

  it('refuses a name and venue sent as the fed event holds them with 409 ADMIN_OVERRIDE_SAME_AS_FEED, writing nothing', async () => {
    const { eventFacts, opened, writes } = setup();

    await expect(eventFacts.enter(EVENT_ID, { name: 'The Open', venue: 'Royal Troon' }, ADMIN, ALONE)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_SAME_AS_FEED', statusCode: 409 });

    expect([writes, opened]).toEqual([[], []]);
  });

  it('leaves out a name and venue sent as held, with no note and no refusal, when the edit also changes another field', async () => {
    const { eventFacts, opened, writes } = setup();

    await eventFacts.enter(EVENT_ID, { name: 'The Open', venue: 'Royal Troon' }, { userId: 'admin-1', note: null }, { sendsOtherFields: true });

    expect([writes, opened]).toEqual([[], []]);
  });

  it('enters only the changed fact, with its note, when the other is sent as the event holds it', async () => {
    const { eventFacts, opened, writes } = setup();

    await eventFacts.enter(EVENT_ID, { name: 'The Open', venue: 'Royal Portrush' }, ADMIN, ALONE);

    expect(writes).toEqual([[EVENT_ID, { venue: 'Royal Portrush' }, { kind: 'ADMIN', ...ADMIN }]]);
    expect(opened.map(({ fact }) => fact)).toEqual([AdminOverrideFact.EVENT_VENUE]);
  });

  it('refuses a changed fed name or venue without a note with 422, and a cleared venue with 409 asking for the override\'s removal', async () => {
    const { eventFacts, writes } = setup();

    await expect(eventFacts.enter(EVENT_ID, { venue: 'Royal Portrush' }, { userId: 'admin-1', note: null }, ALONE)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });
    await expect(eventFacts.enter(EVENT_ID, { venue: null }, ADMIN, ALONE)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_REMOVE_TO_CLEAR', statusCode: 409 });
    expect(writes).toEqual([]);
  });

  it('refuses a name its competition, its slot definition or its week sets with 409 naming that owner, and still takes the venue alone', async () => {
    const competition = setup({ handEntry: SYNCED, eventGrouping: EventGrouping.ONE_EVENT, competitionName: 'Ryder Cup' });
    const bowl = setup({ handEntry: SYNCED, eventGrouping: EventGrouping.EVENT_PER_SLOT, slotKind: SlotKind.FINAL, slotName: 'Rose Bowl' });
    const week = setup({ handEntry: SYNCED, eventGrouping: EventGrouping.EVENT_PER_SLOT, slotKind: SlotKind.WEEK, slotName: null });

    await expect(competition.eventFacts.enter(EVENT_ID, { name: 'Ryder Cup 2027' }, ADMIN, ALONE)).rejects.toMatchObject({ code: 'EVENT_NAME_SET_BY_COMPETITION', statusCode: 409 });
    await expect(bowl.eventFacts.enter(EVENT_ID, { name: 'Granddaddy Bowl' }, ADMIN, ALONE)).rejects.toMatchObject({ code: 'EVENT_NAME_SET_BY_SLOT_DEFINITION', statusCode: 409 });
    await expect(week.eventFacts.enter(EVENT_ID, { name: 'Week 5 Special' }, ADMIN, ALONE)).rejects.toMatchObject({ code: 'EVENT_NAME_SET_BY_SLOT_DEFINITION', statusCode: 409 });
    await week.eventFacts.enter(EVENT_ID, { venue: 'Lambeau Field' }, ADMIN, ALONE);

    expect([competition.writes, bowl.writes, week.writes]).toEqual([[], [], [[EVENT_ID, { venue: 'Lambeau Field' }, { kind: 'ADMIN', ...ADMIN }]]]);
    await expect(week.eventFacts.nameSourceOf(EVENT_ID)).resolves.toEqual({ setBy: EventNameSetBy.SLOT_DEFINITION, name: null });
  });

  it('takes a test event a provider feeds by its events sync as any fed event: its name and venue are corrections with the note, and a change with no note is refused with 422 (#3870)', async () => {
    const loaded = { handEntry: { testEvent: true, fedKinds: [ProviderSyncKind.EVENTS] }, eventGrouping: EventGrouping.ONE_EVENT, competitionName: null } as const;
    const { eventFacts, opened } = setup(loaded);

    await expect(eventFacts.enter(EVENT_ID, { venue: 'Royal Portrush' }, { userId: 'admin-1', note: null }, ALONE)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });
    await eventFacts.enter(EVENT_ID, { name: 'The 153rd Open', venue: 'Royal Portrush' }, ADMIN, ALONE);

    expect(opened.map(({ fact, kind, note }) => ({ fact, kind, note }))).toEqual([
      { fact: AdminOverrideFact.EVENT_NAME, kind: AdminOverrideKind.CORRECTION, note: ADMIN.note },
      { fact: AdminOverrideFact.EVENT_VENUE, kind: AdminOverrideKind.CORRECTION, note: ADMIN.note },
    ]);
  });

  it('writes the name and a cleared venue of a test event no provider feeds as sent, the admin owning them (`ownedByAdmin`), with no note and no override', async () => {
    const { eventFacts, opened, writes } = setup({ handEntry: { testEvent: true, fedKinds: [] }, eventGrouping: EventGrouping.ONE_EVENT, competitionName: 'Ryder Cup' });

    await eventFacts.enter(EVENT_ID, { name: 'Test Open', venue: null }, { userId: 'admin-1', note: null }, ALONE);

    expect([writes, opened]).toEqual([[[EVENT_ID, { name: 'Test Open', venue: null }, { kind: 'UNFED', userId: 'admin-1' }]], []]);
  });

  it('corrects a fed location with its note, fills one the feed gives none, refuses a cleared one with 409, and writes a test event\'s as sent (#3710)', async () => {
    const fed = setup();
    fed.event.location = 'Troon, Scotland';
    await fed.eventFacts.enter(EVENT_ID, { location: 'Portrush, Northern Ireland' }, ADMIN, ALONE);
    const unstated = setup();
    await unstated.eventFacts.enter(EVENT_ID, { location: 'Portrush, Northern Ireland' }, ADMIN, ALONE);
    const test = setup({ handEntry: { testEvent: true, fedKinds: [] }, eventGrouping: EventGrouping.ONE_EVENT, competitionName: null });
    await test.eventFacts.enter(EVENT_ID, { location: 'Testshire' }, { userId: 'admin-1', note: null }, ALONE);

    expect(fed.writes).toEqual([[EVENT_ID, { location: 'Portrush, Northern Ireland' }, { kind: 'ADMIN', ...ADMIN }]]);
    expect([...fed.opened, ...unstated.opened].map(({ fact, kind }) => ({ fact, kind }))).toEqual([
      { fact: AdminOverrideFact.EVENT_LOCATION, kind: AdminOverrideKind.CORRECTION },
      { fact: AdminOverrideFact.EVENT_LOCATION, kind: AdminOverrideKind.FILL },
    ]);
    await expect(fed.eventFacts.enter(EVENT_ID, { location: null }, ADMIN, ALONE)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_REMOVE_TO_CLEAR', statusCode: 409 });
    expect([test.writes, test.opened]).toEqual([[[EVENT_ID, { location: 'Testshire' }, { kind: 'UNFED', userId: 'admin-1' }]], []]);
  });

  it('404s an event that does not exist', async () => {
    const { eventFacts } = setup();

    await expect(eventFacts.enter('no-such-event', { venue: 'Anywhere' }, ADMIN, ALONE)).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
  });
});
