/**
 * The sender (#3290): loads a document set into a running PoolMaster through its API as a root
 * admin, and nothing else. It sets the league up the way the docs page's set-up table does
 * (docs/PROVIDER-DOCUMENT-LOADING.md), moves each document's dates by one offset, and loads the
 * documents in order. It never changes a provider a league's sync already selects: a league whose
 * sync of a kind reads another provider takes none of that kind, and the run says so.
 *
 * Runs are repeatable. The offset is chosen once, at the first load of the set's EVENTS document,
 * and read back from that loaded document on every later run; a document equal to the one last
 * loaded for its sync is not sent again; a SCORES document waits until its moment has passed.
 *
 * Each event lands on a test slot of its own (#3290; the 12-17 decision on #3260 that test slots
 * stay): a committed document names its place by the slot definition's key, and the sender makes a
 * test slot of that definition in the current Season, labelled by the event's id, and names it by
 * that slot's id instead. A later run finds the slot by its label.
 *
 * A set of real events as played (its documents name the PoolMaster provider, `DocumentSet.provider`)
 * is neither moved nor put on test slots: its dates are the real ones, and its places name the
 * slot definitions' keys, which the identity mappings map to the Season's real slots. Its provider
 * league is made under the PoolMaster provider, and the rest of the run is the same.
 */
import {
  addSportLeagueSeasonProviderId,
  createProviderLeague,
  createTestDataProvider,
  createTestSlot,
  getEvent,
  getNewestProviderDocument,
  getSportLeagueStructure,
  listActivity,
  listProviders,
  listSportLeagues,
  listSportLeagueEventOverviews,
  listSportLeagueSeasons,
  loadProviderDocument,
  releaseEvent,
  selectSyncProviders,
  updateSportLeague,
  writeSportLeagueProviderIdentityMappings,
  type Client,
} from '@poolmaster/contract/sdk';
import { SportEventStatus } from '@poolmaster/contract';
import { refuseOtherPollSize, SetProvider, type DocumentSet } from './document-set';
import { seatEvent, type SeatingRow } from './seats';
import type { DocumentKind, DocumentOf, TestDataDocument } from './documents';
import { offsetBetween, shiftedDocument, WEEK_MS, weeksFrom, type WeekOffset } from './shift';
import { supersedingDocument } from './superseding-document';

export const SendOutcome = {
  /** Loaded through the load route. */
  LOADED: 'LOADED',
  /** Equal to the document last loaded for its sync: not sent. */
  UNCHANGED: 'UNCHANGED',
  /** Its moment has not passed yet. */
  NOT_DUE: 'NOT_DUE',
  /**
   * A later document of the same sync and event is due too, with no due document of another sync
   * between them: it restates everything this one states, so only the later one is sent, and a run
   * never sends an event's scores backwards (`supersedingDocument`).
   */
  SUPERSEDED: 'SUPERSEDED',
  /** The API took no sync of it now (a draft event takes no scores until it is released), so it stored nothing; a later run sends it again. */
  NOT_TAKEN_NOW: 'NOT_TAKEN_NOW',
  /** The league's sync of the kind reads another provider, which the sender never changes. */
  OTHER_PROVIDER: 'OTHER_PROVIDER',
  /** The event this FIELD document is for was a draft, and the run released it for contests (`release`). */
  RELEASED: 'RELEASED',
} as const;
export type SendOutcome = (typeof SendOutcome)[keyof typeof SendOutcome];

export type SendRow = { readonly file: string; readonly kind: DocumentKind; readonly outcome: SendOutcome; readonly detail: string };

export type SendOptions = {
  readonly client: Client;
  /** The moment the due checks and the first load's move are worked out from. */
  readonly now: () => Date;
  /** How far ahead of now the set's first event starts on its first load. */
  readonly firstStartAfterMs: number;
  /** How long to wait for the jobs a load queued before the next load. */
  readonly jobsTimeoutMs?: number;
  /**
   * Release each event for contests once its field is in, as a root admin does on its Release
   * button: an event already released is left alone. Its tiers and prices are the field sync's.
   * Off unless asked: a site's root admin may want to release by hand.
   */
  readonly release?: boolean;
};

type Kinds = ReadonlySet<DocumentKind>;

/** Sends the set; answers one row per document. A refused load stops the run with the API's answer. */
export async function sendDocumentSet(set: DocumentSet, options: SendOptions): Promise<SendRow[]> {
  const { client } = options;
  const { manifest } = set;
  const league = await sportLeagueAt(client, manifest.sportLeagueUrlSegment);
  const { providerId, providerLeagueId } = await setProviderLeague(client, set, league.sport);
  // Real events as played keep their own dates and their Season's real slots.
  const asPlayed = set.provider !== SetProvider.TEST_DATA;
  const kinds: Kinds = new Set(set.documents.map(({ document }) => document.kind));
  const taken = new Set<DocumentKind>();
  const others = new Map<DocumentKind, string>();
  for (const kind of kinds) {
    const selected = league.syncProviders.find((row) => row.syncKind === kind)?.mapping;
    if (selected === undefined) continue;
    if (selected.providerLeagueId === providerLeagueId) taken.add(kind);
    else others.set(kind, selected.providerLeagueName);
  }
  const unselected = [...kinds].filter((kind) => !taken.has(kind) && !others.has(kind));
  // The events sync goes first and alone: a kind such as the roster is offered only once the
  // identity mappings name the league's positions at the provider league, and those are written
  // only for a league one of whose syncs already reads it (#3290).
  const first = unselected.includes('EVENTS') ? ['EVENTS' as const] : unselected;
  for (const syncKinds of [first, unselected.filter((kind) => !first.includes(kind))]) {
    if (syncKinds.length === 0) continue;
    await must(selectSyncProviders({ client, path: { sportLeagueId: league.id }, body: { providerLeagueId, syncKinds } }), `Sync ${league.name}'s ${syncKinds.join(', ')} from ${manifest.providerLeague.code}`);
    await must(writeSportLeagueProviderIdentityMappings({ client, path: { sportLeagueId: league.id } }), `Write ${league.name}'s identity mappings`);
  }
  const events = set.documents.find(({ document }) => document.kind === 'EVENTS')?.document as DocumentOf<'EVENTS'> | undefined;
  const seasonId = events === undefined || others.has('EVENTS') ? null : await currentSeasonProviderId(client, league, providerLeagueId, events.providerSeasonId);
  if (!league.isActive && !others.has('EVENTS')) {
    await must(updateSportLeague({ client, path: { sportLeagueId: league.id }, body: { isActive: true } }), `Switch ${league.name} on`);
  }
  const offset = asPlayed ? AS_PLAYED : await offsetOf(client, league.id, events, options);
  const movedEvents = events === undefined || others.has('EVENTS') ? null : shiftedDocument(events, offset);
  if (movedEvents !== null && movedEvents.kind !== 'EVENTS') throw new Error('A moved EVENTS document is still one');
  const testSlots = movedEvents === null || asPlayed ? null : await testSlotsOf(client, league, movedEvents);

  const movedDueAt = (dueAt: string | null) => (dueAt === null ? null : Date.parse(dueAt) + offset.weeks * WEEK_MS);
  const isDue = (dueAt: string | null) => { const at = movedDueAt(dueAt); return at === null || at <= options.now().getTime(); };
  const rows: SendRow[] = [];
  const leagueEvents = leagueEventsOf(client, league.id);
  let seated = set.seats.length === 0;
  // What the API last took for each document's sync, read once a document's event can exist.
  const loadedStates = new Map<number, LoadedState>();
  const loadedStateOf = async (index: number): Promise<LoadedState> => {
    const known = loadedStates.get(index);
    if (known !== undefined) return known;
    const committed = set.documents[index]?.document;
    if (committed === undefined) throw new Error(`The set has no document ${String(index)}`);
    const document = forLeague(shiftedDocument(committed, offset), seasonId, testSlots);
    const event = await eventOf(leagueEvents, document, set.provider);
    // An event's document whose event is not made yet has nothing loaded before it.
    const newest = 'eventReadId' in document && event === undefined ? null : await newestLoaded(client, league.id, committed.kind, event?.id);
    const state = { document, sent: newest !== null && sameDocument(newest, document) };
    loadedStates.set(index, state);
    return state;
  };
  // The last document an earlier run sent: the latest due one the API holds as its sync's newest.
  let sentThrough = -1;
  for (let index = set.documents.length - 1; index >= 0; index -= 1) {
    const entry = set.documents[index];
    if (entry === undefined || !isDue(entry.dueAt) || others.has(entry.document.kind)) continue;
    if ((await loadedStateOf(index)).sent) {
      sentThrough = index;
      break;
    }
  }
  for (const [index, { file, dueAt, document: committed }] of set.documents.entries()) {
    const { kind } = committed;
    if (!seated && kind !== 'EVENTS' && kind !== 'ROSTER') {
      // Seats go in once the EVENTS document has made the events, before any field or score loads.
      for (const seating of await seatEvents(client, leagueEvents, league.id, set, providerId, offset)) {
        rows.push({ file: 'seats.json', kind: 'FIELD', outcome: seating.seatsWritten + seating.namesWritten > 0 || seating.linksWritten ? SendOutcome.LOADED : SendOutcome.UNCHANGED, detail: `${seating.event}: ${String(seating.seatsWritten)} seats, ${String(seating.namesWritten)} group names written` });
      }
      seated = true;
    }
    const other = others.get(kind);
    if (other !== undefined) {
      rows.push({ file, kind, outcome: SendOutcome.OTHER_PROVIDER, detail: `${league.name}'s ${kind} sync reads ${other}; the sender changes no provider a league already selects` });
      continue;
    }
    if (!isDue(dueAt)) {
      rows.push({ file, kind, outcome: SendOutcome.NOT_DUE, detail: `due ${new Date(movedDueAt(dueAt) ?? 0).toISOString()}` });
      continue;
    }
    const later = supersedingDocument(set.documents, index, isDue, sentThrough);
    if (later !== null) {
      rows.push({ file, kind, outcome: SendOutcome.SUPERSEDED, detail: `${later.file} is due too and states all of it` });
      continue;
    }
    const { document, sent } = await loadedStateOf(index);
    if (sent) {
      rows.push({ file, kind, outcome: SendOutcome.UNCHANGED, detail: 'equal to the document last loaded for its sync' });
      // A run that loaded the field without releasing leaves its event to a later run that releases.
      if (options.release === true && document.kind === 'FIELD') rows.push(...await released(client, leagueEvents, file, document, set.provider));
      continue;
    }
    // Activity is read by the clock the jobs run on, whatever moment the run's due checks take as now.
    const since = new Date(Date.now() - CLOCK_SKEW_MARGIN_MS);
    const answer = await loadProviderDocument({ client, throwOnError: false, body: document });
    // Whether an event takes a sync of the kind now is the API's to say (a draft takes no scores
    // until it is released): a load it refuses for that stores nothing, and the run sends it again later.
    const refused = answer.data === undefined ? errorOf(answer.error) : null;
    if (refused?.code === 'PROVIDER_DOCUMENT_NOTHING_TO_SYNC') {
      rows.push({ file, kind, outcome: SendOutcome.NOT_TAKEN_NOW, detail: refused.message });
      continue;
    }
    const loaded = await must(Promise.resolve(answer), `Load ${file}`);
    // A load changes what the API last took (and can make events), so later states are read again.
    loadedStates.clear();
    await awaitJobsIdle(client, league.id, since, options.jobsTimeoutMs ?? 300_000);
    rows.push({ file, kind, outcome: SendOutcome.LOADED, detail: `${String(loaded.syncsQueued)} syncs queued` });
    if (options.release === true && document.kind === 'FIELD') rows.push(...await released(client, leagueEvents, file, document, set.provider));
  }
  return rows;
}

/** Releases the event a FIELD document is read for while it is a draft; answers the row for it, or none. */
async function released(client: Client, leagueEvents: LeagueEvents, file: string, document: DocumentOf<'FIELD'>, provider: SetProvider): Promise<SendRow[]> {
  const { eventReadId } = document;
  const event = await eventOf(leagueEvents, document, provider);
  if (event === undefined) throw new Error(`${file}: no event of the league is read by "${eventReadId}"`);
  if (event.status !== SportEventStatus.DRAFT) return [];
  const { consequence } = await must(releaseEvent({ client, path: { eventId: event.id } }), `Release the event read as "${eventReadId}"`);
  return [{ file, kind: 'FIELD', outcome: SendOutcome.RELEASED, detail: `The event read as "${eventReadId}" was released: it becomes ${consequence.eventBecomes}` }];
}

/** Seats each event the set states seats for; its event must exist, made by the EVENTS document. */
async function seatEvents(client: Client, leagueEvents: LeagueEvents, sportLeagueId: string, set: DocumentSet, providerId: string, offset: WeekOffset): Promise<SeatingRow[]> {
  const rows: SeatingRow[] = [];
  for (const seats of set.seats) {
    const event = await leagueEvents(set.provider, seats.eventExternalId);
    if (event === undefined) throw new Error(`seats.json: no event of the league is read by "${seats.eventExternalId}"; its EVENTS document makes it`);
    const teamsSetAt = seats.teamsSetAt === undefined ? undefined : new Date(Date.parse(seats.teamsSetAt) + offset.weeks * WEEK_MS).toISOString();
    rows.push(await seatEvent(client, { sportEventId: event.id, sportLeagueId, seats, providerId, ...(teamsSetAt !== undefined && { teamsSetAt }) }));
  }
  return rows;
}

/** How far the loader reads Activity back from its own clock, for a server whose clock runs behind it. */
const CLOCK_SKEW_MARGIN_MS = 60_000;

type League = Awaited<ReturnType<typeof sportLeagueAt>>;

async function sportLeagueAt(client: Client, urlSegment: string) {
  const { sportLeagues } = await must(listSportLeagues({ client }), 'List the sport leagues');
  const league = sportLeagues.find((each) => each.urlSegment === urlSegment);
  if (league === undefined) throw new Error(`No sport league has the URL segment "${urlSegment}"`);
  return league;
}

/** No move: a set of real events as played loads with its own dates. */
const AS_PLAYED: WeekOffset = { weeks: 0 };

/**
 * The provider league the set names, under the set's provider, made where it is missing. The test
 * data provider is made where the site takes test data (its route refuses elsewhere, and the run
 * stops there); the PoolMaster provider is every site's, from its reference data.
 */
async function setProviderLeague(client: Client, set: DocumentSet, sport: League['sport']): Promise<{ providerId: string; providerLeagueId: string }> {
  const { manifest } = set;
  const madeId = set.provider === SetProvider.TEST_DATA ? (await must(createTestDataProvider({ client }), 'Make the test data provider')).providerId : null;
  const { providers } = await must(listProviders({ client }), 'List the providers');
  const settings = providers.find((each) => (madeId === null ? each.providerCode === set.provider : each.settings.id === madeId))?.settings;
  if (settings === undefined) throw new Error(`The site has no ${set.provider} provider`);
  const providerId = settings.id;
  const existing = settings.leagues.find((each) => each.code === manifest.providerLeague.code);
  if (existing !== undefined) {
    refuseOtherPollSize(existing, manifest.providerLeague);
    return { providerId, providerLeagueId: existing.id };
  }
  const { league } = await must(createProviderLeague({ client, path: { providerId }, body: { ...manifest.providerLeague, sport } }), `Make the ${set.provider} provider's league ${manifest.providerLeague.code}`);
  return { providerId, providerLeagueId: league.id };
}

/**
 * The id the league's current Season has at the provider league: the documents' own, given to it
 * where it has none yet. A provider that names our keys may already name the Season by its own
 * id (selecting the provider gives it one), and the documents then load under that id.
 */
async function currentSeasonProviderId(client: Client, league: League, providerLeagueId: string, providerSeasonId: string): Promise<string> {
  if (league.currentSeasonId === null) throw new Error(`${league.name} has no current Season to load the documents into`);
  const { seasons } = await must(listSportLeagueSeasons({ client, path: { sportLeagueId: league.id } }), `List ${league.name}'s Seasons`);
  const named = seasons.find((each) => each.id === league.currentSeasonId)?.providerMappings.find((each) => each.providerLeagueId === providerLeagueId);
  if (named !== undefined) return named.providerSeasonId;
  await must(addSportLeagueSeasonProviderId({ client, path: { sportLeagueId: league.id, sportLeagueSeasonId: league.currentSeasonId }, body: { providerLeagueId, providerSeasonId } }), `Give ${league.name}'s current Season the id ${providerSeasonId}`);
  return providerSeasonId;
}

/** Each event's test slot, by the event's id and then by the slot definition key its document names its place by. */
type TestSlots = ReadonlyMap<string, ReadonlyMap<string, string>>;

/**
 * The test slot each event of the set is placed on, in the league's current Season: found by its
 * label, the event's id, on the league's slot definition its place names, or made through the root admin's route
 * with the dates the moved document gives it.
 */
async function testSlotsOf(client: Client, league: League, events: DocumentOf<'EVENTS'>): Promise<TestSlots> {
  const [{ seasons }, structure] = await Promise.all([
    must(listSportLeagueSeasons({ client, path: { sportLeagueId: league.id } }), `List ${league.name}'s Seasons`),
    must(getSportLeagueStructure({ client, path: { sportLeagueId: league.id } }), `Read ${league.name}'s slot definitions`),
  ]);
  const slots = seasons.find((each) => each.id === league.currentSeasonId)?.phases.flatMap((phase) => phase.competitions.flatMap((competition) => competition.slots)) ?? [];
  // The league's slot definitions, whether or not its Season holds a synced slot of each yet: a
  // tournament league's Season slots come from its feed, so a fresh site has none (#3290).
  const definitions = structure.phases.flatMap((phase) => phase.competitions.flatMap((competition) => competition.slots));
  const bySlot = new Map<string, Map<string, string>>();
  for (const event of events.events) {
    const ofEvent = new Map<string, string>();
    for (const play of event.providerSlots) {
      if (play.place?.matchType !== 'PROVIDER_CODE') throw new Error(`${event.externalId}: a test data event names its place by its slot definition's key`);
      const { code } = play.place;
      const definition = definitions.find((slot) => slot.key === code);
      if (definition === undefined) throw new Error(`${event.externalId}: ${league.name} has no slot definition "${code}"`);
      const found = slots.find((slot) => slot.isTestData && slot.slotDefinitionId === definition.id && slot.label === event.externalId);
      const made = found ?? (await must(createTestSlot({ client, path: { sportLeagueId: league.id }, body: { slotDefinitionId: definition.id, label: event.externalId, start: { at: play.startsAt, precision: play.startsAtPrecision }, end: { at: play.endsAt, precision: play.endsAtPrecision } } }), `Make ${event.externalId}'s test slot`)).slot;
      ofEvent.set(code, made.id);
    }
    bySlot.set(event.externalId, ofEvent);
  }
  return bySlot;
}

/**
 * The document for the league's current Season and its test slots: a Season-wide document names
 * the Season by its id at the provider league, and each event's place, and each week's poll's (#2165), by its test slot's id.
 */
function forLeague(document: TestDataDocument, providerSeasonId: string | null, testSlots: TestSlots | null): TestDataDocument {
  const onTestSlots = <Event extends { externalId: string; providerSlots: DocumentOf<'EVENTS'>['events'][number]['providerSlots'] }>(event: Event): Event => {
    if (testSlots === null) return event;
    const ofEvent = testSlots.get(event.externalId);
    if (ofEvent === undefined) throw new Error(`${event.externalId} is not an event of the set's EVENTS document`);
    return {
      ...event,
      providerSlots: event.providerSlots.map((play) => {
        if (play.place?.matchType !== 'PROVIDER_CODE') return play;
        const seasonSlotId = ofEvent.get(play.place.code);
        if (seasonSlotId === undefined) throw new Error(`${event.externalId} names a place its EVENTS document does not: "${play.place.code}"`);
        return { ...play, place: { ...play.place, code: seasonSlotId } };
      }),
    };
  };
  // A week's poll names its week as the week's games do (#2165): by the test slot of each event placed in that week.
  const onTestSlotPolls = (polls: NonNullable<DocumentOf<'EVENTS'>['weekPolls']>): NonNullable<DocumentOf<'EVENTS'>['weekPolls']> => {
    if (testSlots === null) return polls;
    return polls.flatMap((poll) => {
      if (poll.place.matchType !== 'PROVIDER_CODE') return [poll];
      const { code } = poll.place;
      const seasonSlotIds = [...testSlots.values()].flatMap((ofEvent) => { const id = ofEvent.get(code); return id === undefined ? [] : [id]; });
      if (seasonSlotIds.length === 0) throw new Error(`A week's poll names a place no event of the EVENTS document is placed in: "${code}"`);
      return seasonSlotIds.map((seasonSlotId) => ({ ...poll, place: { ...poll.place, code: seasonSlotId } }));
    });
  };
  switch (document.kind) {
    case 'EVENTS':
      return { ...document, ...(providerSeasonId !== null && { providerSeasonId }), events: document.events.map(onTestSlots), ...(document.weekPolls !== undefined && { weekPolls: onTestSlotPolls(document.weekPolls) }) };
    case 'FIELD':
      return { ...document, event: onTestSlots(document.event) };
    case 'ROSTER':
    case 'SCORES':
    case 'BOX_SCORES':
      return providerSeasonId !== null && 'providerSeasonId' in document ? { ...document, providerSeasonId } : document;
  }
}

/**
 * The move the set's first load chose, read back from the EVENTS document loaded for its league:
 * what turns one of the set's own instants into the instant it was loaded at. A set never loaded
 * has none.
 */
export async function loadedOffsetOf(client: Client, set: DocumentSet): Promise<WeekOffset> {
  const league = await sportLeagueAt(client, set.manifest.sportLeagueUrlSegment);
  const events = set.documents.find(({ document }) => document.kind === 'EVENTS')?.document as DocumentOf<'EVENTS'> | undefined;
  const offset = await offsetReadBack(client, league.id, firstEventOf(events));
  if (offset === null) throw new Error(`${league.name} has not loaded the set's EVENTS document yet`);
  return offset;
}

/**
 * The set's offset: read back from its EVENTS document as last loaded, or, on the first load,
 * the whole weeks that start its first event `firstStartAfterMs` from now.
 */
async function offsetOf(client: Client, sportLeagueId: string, events: DocumentOf<'EVENTS'> | undefined, options: SendOptions): Promise<WeekOffset> {
  const first = firstEventOf(events);
  return await offsetReadBack(client, sportLeagueId, first) ?? weeksFrom(new Date(first.startDate), new Date(options.now().getTime() + options.firstStartAfterMs));
}

type SetEvent = DocumentOf<'EVENTS'>['events'][number];

/** The set's first event by start, from its EVENTS document. */
function firstEventOf(events: DocumentOf<'EVENTS'> | undefined): SetEvent {
  if (events === undefined) throw new Error('A document set starts with its EVENTS document');
  const [first] = [...events.events].sort((a, b) => Date.parse(a.startDate) - Date.parse(b.startDate));
  if (first === undefined) throw new Error('The set\'s EVENTS document has no event');
  return first;
}

/** The move between the set's first event and the same event in the league's newest EVENTS load; none while it is not loaded. */
async function offsetReadBack(client: Client, sportLeagueId: string, first: SetEvent): Promise<WeekOffset | null> {
  const loaded = await newestLoaded(client, sportLeagueId, 'EVENTS', undefined);
  const same = loaded?.kind === 'EVENTS' ? loaded.events.find((each) => each.externalId === first.externalId) : undefined;
  return same === undefined ? null : offsetBetween(first.startDate, same.startDate);
}

/** The event a FIELD, SCORES or BOX_SCORES document is read for, found by the set's provider's id for it. */
async function eventOf(leagueEvents: LeagueEvents, document: TestDataDocument, provider: SetProvider): Promise<LeagueEvent | undefined> {
  if (!('eventReadId' in document)) return undefined;
  return leagueEvents(provider, document.eventReadId);
}

/** One of the league's events as the run reads it: its id, and its status as it stands now. */
interface LeagueEvent {
  id: string;
  status: SportEventStatus;
}

/** The league's event the set's provider names `externalId`, or none while no load has made it. */
type LeagueEvents = (provider: SetProvider, externalId: string) => Promise<LeagueEvent | undefined>;

/**
 * Finds one sport league's events by the set's provider's id for them (#3974), through the routes
 * the root admin's screens use: the sport league page's list of its events
 * (`listSportLeagueEventOverviews`) for their ids and statuses as they stand, and each event's own
 * read (`getEvent`) once for its provider ids, which never change. Each find reads the list again,
 * since a load can make events and a release moves a status, and reads only the events new since.
 *
 * Don't use for: anything but finding an event by its provider id in one sender run.
 */
function leagueEventsOf(client: Client, sportLeagueId: string): LeagueEvents {
  const providerIdsOf = new Map<string, ReadonlyArray<{ providerCode: string; externalId: string }>>();
  return async (provider, externalId) => {
    const { events } = await must(listSportLeagueEventOverviews({ client, path: { sportLeagueId } }), 'List the league\'s events');
    const unread = events.filter(({ id }) => !providerIdsOf.has(id));
    const reads = await Promise.all(unread.map(({ id }) => must(getEvent({ client, path: { eventId: id } }), 'Read one of the league\'s events')));
    for (const { event } of reads) providerIdsOf.set(event.id, event.providerMappings);
    const found = events.find(({ id }) => providerIdsOf.get(id)?.some((mapping) => mapping.providerCode === provider && mapping.externalId === externalId) === true);
    return found === undefined ? undefined : { id: found.id, status: found.status };
  };
}

/** The document last loaded for the league's sync of `kind`, of the event given for a document read for an event. */
async function newestLoaded(client: Client, sportLeagueId: string, kind: DocumentKind, sportEventId: string | undefined): Promise<TestDataDocument | null> {
  const { data, response } = await getNewestProviderDocument({ client, throwOnError: false, query: { sportLeagueId, kind, ...(sportEventId !== undefined && { sportEventId }) } });
  if (response?.status === 404) return null;
  if (data === undefined) throw new Error(`Read the last loaded ${kind} document: HTTP ${String(response?.status)}`);
  return data;
}

/** A document as this run sends it, and whether it is what the API last took for its sync. */
interface LoadedState {
  document: TestDataDocument;
  sent: boolean;
}

/** Equal as the API stores them: the same keys and values, whatever their order. */
function sameDocument(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    return `{${Object.entries(value).filter(([, each]) => each !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, each]) => `${JSON.stringify(key)}:${canonical(each)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Waits until the league's jobs since `since` have run: its own and its events', never another league's. */
async function awaitJobsIdle(client: Client, sportLeagueId: string, since: Date, timeoutMs: number): Promise<void> {
  const started = Date.now();
  for (;;) {
    const { jobs } = await must(listActivity({ client, query: { sportLeagueId, from: since.toISOString(), view: 'ALL' } }), 'Read the league\'s Activity');
    const failed = jobs.filter((job) => job.status === 'FAILED');
    if (failed.length > 0) throw new Error(`Background jobs failed: ${failed.map((job) => `${job.type} ${job.id}`).join(', ')}`);
    const waiting = jobs.filter((job) => job.status === 'RUNNING' || (job.status === 'QUEUED' && Date.parse(job.runAt) <= Date.now()));
    if (waiting.length === 0) return;
    if (Date.now() - started > timeoutMs) throw new Error(`Background jobs still waiting: ${waiting.map((job) => `${job.type} (${job.status})`).join(', ')}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** The API's error code and message, where its answer is one. */
function errorOf(error: unknown): { code: string; message: string } | null {
  if (typeof error !== 'object' || error === null || !('error' in error)) return null;
  const inner = error.error;
  if (typeof inner !== 'object' || inner === null || !('code' in inner) || typeof inner.code !== 'string') return null;
  return { code: inner.code, message: 'message' in inner && typeof inner.message === 'string' ? inner.message : inner.code };
}

/** The answer's data, or an error naming what was asked and the API's answer. */
async function must<T>(call: Promise<{ data?: T; error?: unknown; response?: Response }>, what: string): Promise<T> {
  const { data, error, response } = await call;
  if (data === undefined) throw new Error(`${what}: HTTP ${String(response?.status)} ${JSON.stringify(error)}`);
  return data;
}
