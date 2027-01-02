/**
 * The sync findings repository's questions (#2979) against real Postgres: each named question
 * resolves, waives or escalates the OPEN findings of one kind about its own subject, and leaves
 * every other row as it was (another league's, another event's, another kind's, one already
 * resolved). Each case of a question that has more than one is named by its `Cases:` entry.
 * No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { createSlottedEvent } from '../../support/slotted-events';
import {
  LeaguePhase,
  ProviderCode,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  ProviderSyncKind,
  Sport,
  type ProviderRowRef,
  type ProviderSyncFindingRaise,
} from '@poolmaster/shared/domain';
import { cleanupTestData, eachCallAsWriteRoute, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { fixtureSeasonId, freshEventEdition } from '../../support/event-edition';
import { linkTestSlot } from '../../support/test-slots';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const NOW = new Date('2027-04-15T12:00:00.000Z');
const LATER = new Date(NOW.getTime() + 60_000);
const KIND = ProviderSyncFindingKind.NO_PROVIDER_PARTICIPANTS;
const OTHER_KIND = ProviderSyncFindingKind.COVERED_EVENT_UNLISTED;
const SEED_GROUP_KIND = ProviderSyncFindingKind.SEED_GROUP_UNMAPPED;
const { OPEN, RESOLVED } = ProviderSyncFindingStatus;

/** The repository, each write run as a write route runs it (#3697). */
const repository = () => eachCallAsWriteRoute(integrationOwners().ingestion.providerSyncFindings, [
  'raise', 'resolveOpenBelowError', 'resolveOpenOfCompetitionWithoutEventExceptValues', 'resolveOpenOfEvent', 'resolveOpenOfEventAtProviderExceptValues', 'resolveOpenOfEventValues', 'resolveOpenOfLeagueAtProvider', 'resolveOpenOfLeagueAtProviderNotSeenSince', 'resolveOpenOfLeagueExceptParticipants', 'resolveOpenOfLeagueExceptValues', 'resolveOpenOfLeagueSlots', 'resolveOpenOfLeagueValues', 'resolveOpenOfLeagueWithoutEventValues', 'resolveOpenOfLeaguesAtSyncKind', 'resolveOpenOfProviderEventsExceptSlots', 'resolveOpenOfProviderExceptLeagueSyncKinds', 'resolveOpenOfProviderExceptSeasons', 'resolveOpenOfProviderExceptSlots', 'resolveOpenOfProviderExceptValues', 'resolveOpenOfProviders', 'resolveOpenOfSeason', 'resolveOpenOfSeasonEventsExceptValues', 'resolveOpenOfSeasonSlots', 'resolveOpenOfSeasonSlotNotSeenSince', 'resolveOpenOfSeasonValueExceptSlots', 'resolveOpenOfSyncRun',
]);

async function golfLeague(): Promise<string> {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Questions Tour ${randomUUID().slice(0, 8)}` },
    select: { id: true },
  });
  return league.id;
}

/** A postseason competition of the league, for the seed group findings that name one (#3398). */
async function competitionIn(sportLeagueId: string, code: string): Promise<string> {
  const prisma = getPrisma();
  const phase = await prisma.sportLeaguePhase.upsert({
    where: { sportLeagueId_phase: { sportLeagueId, phase: LeaguePhase.POSTSEASON } },
    create: { sportLeagueId, phase: LeaguePhase.POSTSEASON, isSynced: true },
    update: {},
    select: { id: true, phase: true },
  });
  const orderIndex = 101 + await prisma.sportLeagueCompetition.count({ where: { sportLeaguePhaseId: phase.id } });
  const competition = await prisma.sportLeagueCompetition.create({
    data: { sportLeagueId, sportLeaguePhaseId: phase.id, leaguePhase: phase.phase, eventGrouping: 'ONE_EVENT', fieldSource: 'FEED', code, orderIndex },
    select: { id: true },
  });
  return competition.id;
}

async function providerRow(): Promise<ProviderRowRef> {
  return getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true, code: true } });
}

async function eventIn(sportLeagueId: string, championshipYear = 2027): Promise<{ id: string; sportLeagueId: string; sportLeagueSeasonId: string; startDate: Date }> {
  const prisma = getPrisma();
  // An event on a slot of its Season, dated by it; these findings questions never read its start.
  const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { championshipYear, sportLeagueId })), name: `Event ${randomUUID().slice(0, 8)}`, slots: [{ startsAt: NOW }] });
  return { id: event.id, sportLeagueId: event.sportLeagueId, sportLeagueSeasonId: event.sportLeagueSeasonId, startDate: event.startDate };
}

/** A finding's subject, naming its Provider by row as the questions do. */
type FindingSubject = Omit<Partial<ProviderSyncFindingRaise>, 'providerValueName' | 'providerId'> & { sportLeagueId: string; provider?: ProviderRowRef | null };

/** A finding labelled by its provider value name, which no question reads: each test names its rows by it. */
function labelled(label: string, subject: FindingSubject): ProviderSyncFindingRaise {
  const { provider, ...rest } = subject;
  return {
    kind: KIND,
    severity: ProviderSyncFindingSeverity.WARNING,
    sportEventId: null,
    providerValue: null,
    ...rest,
    providerId: provider?.id ?? null,
    providerValueName: label,
  };
}

/** Raises the findings (the ones labelled `resolved-*` then resolved by hand) and answers each label's status after `act`. */
async function statusesAfter(raises: readonly ProviderSyncFindingRaise[], act: () => Promise<number>): Promise<{ changed: number; statuses: Record<string, ProviderSyncFindingStatus> }> {
  const prisma = getPrisma();
  await repository().raise(raises, NOW);
  await prisma.providerSyncFinding.updateMany({ where: { providerValueName: { startsWith: 'resolved-' } }, data: { status: RESOLVED } });
  const changed = await act();
  const rows = await prisma.providerSyncFinding.findMany({
    where: { sportLeagueId: { in: [...new Set(raises.map((raise) => raise.sportLeagueId))] } },
    select: { providerValueName: true, status: true },
  });
  return { changed, statuses: Object.fromEntries(rows.map((row) => [row.providerValueName ?? '', row.status])) };
}

describe('PrismaProviderSyncFindingRepository.resolveOpenOfEvent', () => {
  it('[leaves-others] resolves the event\'s open findings of the kind at any Provider or none, leaving another event\'s, another kind\'s and a resolved one alone', async () => {
    const league = await golfLeague();
    const provider = await providerRow();
    const [event, other] = [await eventIn(league), await eventIn(league)];
    const at = { sportLeagueId: league, sportEventId: event.id };

    const { changed, statuses } = await statusesAfter([
      labelled('at-provider', { ...at, provider }),
      labelled('no-provider', at),
      labelled('other-event', { sportLeagueId: league, sportEventId: other.id }),
      labelled('other-kind', { ...at, kind: OTHER_KIND }),
      labelled('resolved-one', { ...at, providerValue: 'gone' }),
    ], () => repository().resolveOpenOfEvent({ kind: KIND, ...at }, LATER));

    expect(changed).toBe(2);
    expect(statuses).toEqual({ 'at-provider': RESOLVED, 'no-provider': RESOLVED, 'other-event': OPEN, 'other-kind': OPEN, 'resolved-one': RESOLVED });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfEventAtProviderExceptValues', () => {
  it('[leaves-others] resolves the event\'s open findings at the Provider but those about a value still found, and none naming no Provider', async () => {
    const league = await golfLeague();
    const provider = await providerRow();
    const event = await eventIn(league);
    const at = { sportLeagueId: league, sportEventId: event.id, provider };

    const { changed, statuses } = await statusesAfter([
      labelled('gone', { ...at, providerValue: 'team-1' }),
      labelled('still-found', { ...at, providerValue: 'team-2' }),
      labelled('no-value', at),
      labelled('no-provider', { sportLeagueId: league, sportEventId: event.id, providerValue: 'team-1' }),
    ], () => repository().resolveOpenOfEventAtProviderExceptValues({ kind: KIND, ...at, exceptProviderValues: ['team-2'] }, LATER));

    // A finding naming no value stays open while any value is still found: NOT IN matches no null.
    expect(changed).toBe(1);
    expect(statuses).toEqual({ gone: RESOLVED, 'still-found': OPEN, 'no-value': OPEN, 'no-provider': OPEN });
  });

  it('resolves every open finding of the kind on the event at the Provider naming a value, and keeps one naming no value open, when no value is still found', async () => {
    const league = await golfLeague();
    const provider = await providerRow();
    const event = await eventIn(league);
    const at = { sportLeagueId: league, sportEventId: event.id, provider };

    const { changed, statuses } = await statusesAfter([
      labelled('gone', { ...at, providerValue: 'team-1' }),
      labelled('no-value', at),
    ], () => repository().resolveOpenOfEventAtProviderExceptValues({ kind: KIND, ...at, exceptProviderValues: [] }, LATER));

    expect(changed).toBe(1);
    expect(statuses).toEqual({ gone: RESOLVED, 'no-value': OPEN });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfEventValues', () => {
  it('[leaves-others] resolves the event\'s open findings at the Provider about the values given, leaving another value\'s and another event\'s', async () => {
    const league = await golfLeague();
    const provider = await providerRow();
    const [event, other] = [await eventIn(league), await eventIn(league)];
    const at = { sportLeagueId: league, sportEventId: event.id, provider };

    const { changed, statuses } = await statusesAfter([
      labelled('fixed', { ...at, providerValue: 'g1' }),
      labelled('still-wrong', { ...at, providerValue: 'g2' }),
      labelled('other-event', { ...at, sportEventId: other.id, providerValue: 'g1' }),
    ], () => repository().resolveOpenOfEventValues({ kind: KIND, ...at, providerValues: ['g1'] }, LATER));

    expect(changed).toBe(1);
    expect(statuses).toEqual({ fixed: RESOLVED, 'still-wrong': OPEN, 'other-event': OPEN });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfSyncRun', () => {
  it('[leaves-others] resolves the failure of the one sync named, a league\'s events sync as the one with no event, leaving another sync kind\'s and an event\'s', async () => {
    const league = await golfLeague();
    const provider = await providerRow();
    const event = await eventIn(league);
    const sync = { sportLeagueId: league, provider };
    const failed = { ...sync, kind: ProviderSyncFindingKind.SYNC_FAILED };

    const { changed, statuses } = await statusesAfter([
      labelled('events-sync', { ...failed, syncKind: ProviderSyncKind.EVENTS }),
      labelled('field-sync', { ...failed, syncKind: ProviderSyncKind.FIELD }),
      labelled('event-sync', { ...failed, sportEventId: event.id, syncKind: ProviderSyncKind.EVENTS }),
    ], () => repository().resolveOpenOfSyncRun({ ...sync, kinds: [ProviderSyncFindingKind.SYNC_FAILED], sportEventId: null, syncKind: ProviderSyncKind.EVENTS }, LATER));

    expect(changed).toBe(1);
    expect(statuses).toEqual({ 'events-sync': RESOLVED, 'field-sync': OPEN, 'event-sync': OPEN });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfLeaguesAtSyncKind', () => {
  it('[leaves-others] resolves the open findings of the kind about the sync kind in the leagues given at the Provider, leaving another sync kind\'s, another league\'s, another kind\'s and one naming no Provider', async () => {
    const [loaded, alsoLoaded, other] = [await golfLeague(), await golfLeague(), await golfLeague()];
    const provider = await providerRow();
    const overdue = { kind: ProviderSyncFindingKind.PROVIDER_LOAD_OVERDUE, provider };

    const { changed, statuses } = await statusesAfter([
      labelled('scores', { ...overdue, sportLeagueId: loaded, syncKind: ProviderSyncKind.SCORES }),
      labelled('scores-second-league', { ...overdue, sportLeagueId: alsoLoaded, syncKind: ProviderSyncKind.SCORES }),
      labelled('field', { ...overdue, sportLeagueId: loaded, syncKind: ProviderSyncKind.FIELD }),
      labelled('other-league', { ...overdue, sportLeagueId: other, syncKind: ProviderSyncKind.SCORES }),
      labelled('other-kind', { ...overdue, kind: ProviderSyncFindingKind.SYNC_FAILED, sportLeagueId: loaded, syncKind: ProviderSyncKind.SCORES }),
      labelled('no-provider', { kind: overdue.kind, sportLeagueId: loaded, syncKind: ProviderSyncKind.SCORES }),
      labelled('resolved-scores', { ...overdue, sportLeagueId: loaded, syncKind: ProviderSyncKind.ROSTER }),
    ], () => repository().resolveOpenOfLeaguesAtSyncKind({ ...overdue, sportLeagueIds: [loaded, alsoLoaded], syncKind: ProviderSyncKind.SCORES }, LATER));

    expect(changed).toBe(2);
    expect(statuses).toEqual({ scores: RESOLVED, 'scores-second-league': RESOLVED, field: OPEN, 'other-league': OPEN, 'other-kind': OPEN, 'no-provider': OPEN, 'resolved-scores': RESOLVED });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfSeason', () => {
  it('[leaves-others] resolves the open finding of the kind about the Season, leaving another Season\'s and the league\'s of another kind', async () => {
    const league = await golfLeague();
    const [mine, other] = [await fixtureSeasonId(getPrisma(), league, 2026), await fixtureSeasonId(getPrisma(), league, 2027)];
    const incomplete = { kind: ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE, sportLeagueId: league };

    const { changed, statuses } = await statusesAfter([
      labelled('mine', { ...incomplete, sportLeagueSeasonId: mine }),
      labelled('other-season', { ...incomplete, sportLeagueSeasonId: other }),
      labelled('other-kind', { sportLeagueId: league }),
    ], () => repository().resolveOpenOfSeason({ kind: incomplete.kind, sportLeagueSeasonId: mine }, LATER));

    expect(changed).toBe(1);
    expect(statuses).toEqual({ mine: RESOLVED, 'other-season': OPEN, 'other-kind': OPEN });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfProviderEventsExceptSlots', () => {
  /** The event's one Season slot. */
  const slotOf = async (sportEventId: string) => (await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId }, select: { sportLeagueSeasonCompetitionSlotId: true } })).sportLeagueSeasonCompetitionSlotId;

  it('[leaves-others] resolves the Provider\'s open findings of the kind about the events read but those of an event and slot still held, leaving an event not read, another kind\'s and one naming no Provider', async () => {
    const league = await golfLeague();
    const provider = await providerRow();
    const [held, cleared, unread] = [await eventIn(league), await eventIn(league), await eventIn(league)];
    const notScored = { kind: ProviderSyncFindingKind.EVENT_ROUND_NOT_SCORED, sportLeagueId: league };
    const about = async (event: { id: string }) => ({ ...notScored, sportEventId: event.id, seasonSlotId: await slotOf(event.id) });

    const { changed, statuses } = await statusesAfter([
      labelled('held', { ...(await about(held)), provider }),
      labelled('cleared', { ...(await about(cleared)), provider }),
      labelled('not-read', { ...(await about(unread)), provider }),
      labelled('other-kind', { ...(await about(cleared)), kind: ProviderSyncFindingKind.SLOT_NOT_SETTLED, sportEventId: cleared.id, provider }),
      labelled('no-provider', await about(cleared)),
    ], async () => repository().resolveOpenOfProviderEventsExceptSlots({
      kind: notScored.kind, provider, sportEventIds: [held.id, cleared.id], except: [{ sportEventId: held.id, seasonSlotId: await slotOf(held.id) }],
    }, LATER));

    expect(changed).toBe(1);
    expect(statuses).toEqual({ held: OPEN, cleared: RESOLVED, 'not-read': OPEN, 'other-kind': OPEN, 'no-provider': OPEN });
  });

  it('resolves every open finding of the kind about the events read when none is still held, and nothing when no event was read', async () => {
    const league = await golfLeague();
    const provider = await providerRow();
    const event = await eventIn(league);
    const finding = { kind: ProviderSyncFindingKind.EVENT_ROUND_NOT_SCORED, sportLeagueId: league, sportEventId: event.id, seasonSlotId: await slotOf(event.id), provider };

    const none = await statusesAfter([labelled('read', finding)], () => repository().resolveOpenOfProviderEventsExceptSlots({ kind: finding.kind, provider, sportEventIds: [], except: [] }, LATER));
    expect(none).toEqual({ changed: 0, statuses: { read: OPEN } });
    const read = await repository().resolveOpenOfProviderEventsExceptSlots({ kind: finding.kind, provider, sportEventIds: [event.id], except: [] }, LATER);
    expect(read).toBe(1);
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfProviderExceptLeagueSyncKinds', () => {
  it('[leaves-others] resolves the Provider\'s open findings of the kind but those of a league and sync kind still held, leaving another kind\'s and one naming no Provider', async () => {
    const [held, other] = [await golfLeague(), await golfLeague()];
    const provider = await providerRow();
    const overdue = { kind: ProviderSyncFindingKind.PROVIDER_LOAD_OVERDUE, provider };

    const { changed, statuses } = await statusesAfter([
      labelled('held', { ...overdue, sportLeagueId: held, syncKind: ProviderSyncKind.SCORES }),
      labelled('same-league-other-sync-kind', { ...overdue, sportLeagueId: held, syncKind: ProviderSyncKind.FIELD }),
      labelled('other-league-same-sync-kind', { ...overdue, sportLeagueId: other, syncKind: ProviderSyncKind.SCORES }),
      labelled('other-kind', { ...overdue, kind: ProviderSyncFindingKind.SYNC_FAILED, sportLeagueId: other, syncKind: ProviderSyncKind.SCORES }),
      labelled('no-provider', { kind: overdue.kind, sportLeagueId: other, syncKind: ProviderSyncKind.SCORES }),
    ], () => repository().resolveOpenOfProviderExceptLeagueSyncKinds({ ...overdue, except: [{ sportLeagueId: held, syncKind: ProviderSyncKind.SCORES }] }, LATER));

    expect(changed).toBe(2);
    expect(statuses).toEqual({ held: OPEN, 'same-league-other-sync-kind': RESOLVED, 'other-league-same-sync-kind': RESOLVED, 'other-kind': OPEN, 'no-provider': OPEN });
  });

  it('resolves every open finding of the kind at the Provider when no league and sync kind is still held', async () => {
    const league = await golfLeague();
    const provider = await providerRow();
    const overdue = { kind: ProviderSyncFindingKind.PROVIDER_LOAD_OVERDUE, provider, sportLeagueId: league };

    const { changed, statuses } = await statusesAfter([
      labelled('scores', { ...overdue, syncKind: ProviderSyncKind.SCORES }),
      labelled('field', { ...overdue, syncKind: ProviderSyncKind.FIELD }),
    ], () => repository().resolveOpenOfProviderExceptLeagueSyncKinds({ kind: overdue.kind, provider, except: [] }, LATER));

    expect(changed).toBe(2);
    expect(statuses).toEqual({ scores: RESOLVED, field: RESOLVED });
  });

  it('keeps a finding of a kind that names no sync kind open, with no league and sync kind held', async () => {
    const league = await golfLeague();
    const provider = await providerRow();

    const { changed, statuses } = await statusesAfter(
      [labelled('no-sync-kind', { sportLeagueId: league, provider })],
      () => repository().resolveOpenOfProviderExceptLeagueSyncKinds({ kind: KIND, provider, except: [] }, LATER),
    );

    expect(changed).toBe(0);
    expect(statuses).toEqual({ 'no-sync-kind': OPEN });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfProviders', () => {
  it('[leaves-others] [every-league] resolves the Provider\'s open findings of the kind in every league, leaving those naming no Provider and another kind\'s', async () => {
    const [first, second] = [await golfLeague(), await golfLeague()];
    const provider = await providerRow();

    const { changed, statuses } = await statusesAfter([
      labelled('first', { sportLeagueId: first, provider }),
      labelled('second', { sportLeagueId: second, provider }),
      labelled('no-provider', { sportLeagueId: first }),
      labelled('other-kind', { sportLeagueId: first, provider, kind: OTHER_KIND }),
    ], () => repository().resolveOpenOfProviders({ kind: KIND, providers: [{ provider }] }, LATER));

    expect(changed).toBe(2);
    expect(statuses).toEqual({ first: RESOLVED, second: RESOLVED, 'no-provider': OPEN, 'other-kind': OPEN });
  });

  it('[except-leagues] resolves the Provider\'s open findings of the kind but those of the leagues it still syncs', async () => {
    const [dropped, synced] = [await golfLeague(), await golfLeague()];
    const provider = await providerRow();

    const { changed, statuses } = await statusesAfter([
      labelled('dropped', { sportLeagueId: dropped, provider }),
      labelled('synced', { sportLeagueId: synced, provider }),
    ], () => repository().resolveOpenOfProviders({ kind: KIND, providers: [{ provider, exceptSportLeagueIds: [synced] }] }, LATER));

    expect(changed).toBe(1);
    expect(statuses).toEqual({ dropped: RESOLVED, synced: OPEN });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfProviderExceptValues', () => {
  it('[leaves-others] resolves the Provider\'s open findings of the kind in every league but those about a Game that still holds one', async () => {
    const [first, second] = [await golfLeague(), await golfLeague()];
    const provider = await providerRow();

    const { changed, statuses } = await statusesAfter([
      labelled('cleared', { sportLeagueId: first, provider, providerValue: 'game-1' }),
      labelled('cleared-elsewhere', { sportLeagueId: second, provider, providerValue: 'game-2' }),
      labelled('held', { sportLeagueId: first, provider, providerValue: 'game-3' }),
    ], () => repository().resolveOpenOfProviderExceptValues({ kind: KIND, provider, exceptProviderValues: ['game-3'] }, LATER));

    expect(changed).toBe(2);
    expect(statuses).toEqual({ cleared: RESOLVED, 'cleared-elsewhere': RESOLVED, held: OPEN });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfProviderExceptSlots', () => {
  it('[leaves-others] resolves the Provider\'s open slot findings of the kind but those of the slots that still hold one', async () => {
    const league = await golfLeague();
    const provider = await providerRow();
    const event = await eventIn(league);
    const [cleared, held] = [await linkTestSlot(getPrisma(), event), await linkTestSlot(getPrisma(), event)];
    const slotFinding = { kind: ProviderSyncFindingKind.SLOT_HAS_NO_GAMES, sportLeagueId: league, provider };

    const { changed, statuses } = await statusesAfter([
      labelled('cleared', { ...slotFinding, seasonSlotId: cleared }),
      labelled('held', { ...slotFinding, seasonSlotId: held }),
    ], () => repository().resolveOpenOfProviderExceptSlots({ kind: ProviderSyncFindingKind.SLOT_HAS_NO_GAMES, provider, exceptSeasonSlotIds: [held] }, LATER));

    expect(changed).toBe(1);
    expect(statuses).toEqual({ cleared: RESOLVED, held: OPEN });
  });
});

describe('a Season\'s schedule not stated complete finding (#2644)', () => {
  const seasonFinding = (sportLeagueId: string, sportLeagueSeasonId: string, provider: ProviderRowRef) => ({ kind: ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE, sportLeagueId, sportLeagueSeasonId, provider });

  it('[leaves-others] PrismaProviderSyncFindingRepository.resolveOpenOfProviderExceptSeasons resolves the Provider\'s open Season findings of the kind but those of the Seasons that still hold one, leaving another kind', async () => {
    const [first, second] = [await golfLeague(), await golfLeague()];
    const provider = await providerRow();
    const [cleared, held] = [await eventIn(first), await eventIn(second)];

    const { changed, statuses } = await statusesAfter([
      labelled('cleared', seasonFinding(first, cleared.sportLeagueSeasonId, provider)),
      labelled('held', seasonFinding(second, held.sportLeagueSeasonId, provider)),
      labelled('other-kind', { sportLeagueId: first, provider }),
    ], () => repository().resolveOpenOfProviderExceptSeasons({ kind: ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE, provider, exceptSportLeagueSeasonIds: [held.sportLeagueSeasonId] }, LATER));

    expect(changed).toBe(1);
    expect(statuses).toEqual({ cleared: RESOLVED, held: OPEN, 'other-kind': OPEN });
  });

  it('keeps one open finding per Season however often it is raised, and refuses the kind with no Season and a Season on another kind', async () => {
    const league = await golfLeague();
    const provider = await providerRow();
    const { sportLeagueSeasonId } = await eventIn(league);

    await repository().raise([labelled('first', seasonFinding(league, sportLeagueSeasonId, provider))], NOW);
    await repository().raise([labelled('again', seasonFinding(league, sportLeagueSeasonId, provider))], LATER);

    expect(await getPrisma().providerSyncFinding.count({ where: { sportLeagueSeasonId } })).toBe(1);
    await expect(repository().raise([labelled('no-season', { kind: ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE, sportLeagueId: league, provider })], NOW)).rejects.toThrow('provider_sync_findings_season_check');
    await expect(repository().raise([labelled('season-elsewhere', { sportLeagueId: league, sportLeagueSeasonId, provider })], NOW)).rejects.toThrow('provider_sync_findings_season_check');
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfSeasonSlots', () => {
  async function threeSlots() {
    const league = await golfLeague();
    const event = await eventIn(league);
    return { league, slots: [await linkTestSlot(getPrisma(), event), await linkTestSlot(getPrisma(), event), await linkTestSlot(getPrisma(), event)] };
  }

  it('[leaves-others] resolves the open findings of the kind naming any of the slots, leaving another slot\'s and another kind\'s', async () => {
    const { league, slots: [first, second, other] } = await threeSlots();
    const changedSlot = (seasonSlotId: string) => ({ kind: ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED, sportLeagueId: league, seasonSlotId });

    const { changed, statuses } = await statusesAfter([
      labelled('first', changedSlot(first)),
      labelled('second', changedSlot(second)),
      labelled('other-slot', changedSlot(other)),
      labelled('other-kind', { ...changedSlot(first), kind: ProviderSyncFindingKind.CHAMPION_UNDETERMINED }),
    ], () => repository().resolveOpenOfSeasonSlots({ kind: ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED, seasonSlotIds: [first, second] }, LATER));

    expect(changed).toBe(2);
    expect(statuses).toEqual({ first: RESOLVED, second: RESOLVED, 'other-slot': OPEN, 'other-kind': OPEN });
  });

  it('[leaves-others] resolveOpenOfSeasonSlotNotSeenSince resolves only the slot\'s findings last seen before the moment, and keeps one raised again since', async () => {
    const { league, slots: [asked, other] } = await threeSlots();
    const changedSlot = (seasonSlotId: string, providerValue: string) => ({ kind: ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED, sportLeagueId: league, seasonSlotId, providerValue });
    await repository().raise([labelled('before', changedSlot(asked, 'a')), labelled('since', changedSlot(asked, 'b')), labelled('other-slot', changedSlot(other, 'a'))], NOW);
    await repository().raise([labelled('since', changedSlot(asked, 'b'))], new Date(LATER.getTime() + 60_000));

    const changed = await repository().resolveOpenOfSeasonSlotNotSeenSince({ kind: ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED, seasonSlotId: asked, lastSeenBefore: LATER }, LATER);

    expect(changed).toBe(1);
    expect(await statusesOf(league)).toEqual({ before: RESOLVED, since: OPEN, 'other-slot': OPEN });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfLeagueExceptParticipants', () => {
  it('[leaves-others] resolves the league\'s open findings of the kind but those naming a participant still found, and keeps one naming no participant open while any is', async () => {
    const prisma = getPrisma();
    const league = await golfLeague();
    const [kept, cleared] = await Promise.all(['Kept Team', 'Cleared Team'].map((name) => prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league, name, participantType: 'TEAM' }, select: { id: true } })));
    const missing = { kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING, sportLeagueId: league };

    const { changed, statuses } = await statusesAfter([
      labelled('kept', { ...missing, participantId: kept.id }),
      labelled('cleared', { ...missing, participantId: cleared.id }),
      labelled('no-participant', missing),
    ], () => repository().resolveOpenOfLeagueExceptParticipants({ ...missing, exceptParticipantIds: [kept.id] }, LATER));

    // NOT IN matches no null, so the finding naming no participant is left open.
    expect(changed).toBe(1);
    expect(statuses).toEqual({ kept: OPEN, cleared: RESOLVED, 'no-participant': OPEN });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfLeagueAtProvider', () => {
  it('[leaves-others] resolves the league\'s open findings of the kind at the Provider on any event or none, leaving another league\'s and those naming no Provider', async () => {
    const [league, other] = [await golfLeague(), await golfLeague()];
    const provider = await providerRow();
    const event = await eventIn(league);

    const { changed, statuses } = await statusesAfter([
      labelled('no-event', { sportLeagueId: league, provider }),
      labelled('on-event', { sportLeagueId: league, sportEventId: event.id, provider }),
      labelled('no-provider', { sportLeagueId: league }),
      labelled('other-league', { sportLeagueId: other, provider }),
    ], () => repository().resolveOpenOfLeagueAtProvider({ kind: KIND, sportLeagueId: league, provider }, LATER));

    expect(changed).toBe(2);
    expect(statuses).toEqual({ 'no-event': RESOLVED, 'on-event': RESOLVED, 'no-provider': OPEN, 'other-league': OPEN });
  });

  it('[leaves-others] resolveOpenOfLeagueAtProviderNotSeenSince resolves only the league\'s findings the run did not raise again, keeping one raised since it started', async () => {
    const league = await golfLeague();
    const provider = await providerRow();
    const at = { sportLeagueId: league, provider };
    await repository().raise([labelled('not-again', { ...at, providerValue: 'a' }), labelled('again', { ...at, providerValue: 'b' })], NOW);
    await repository().raise([labelled('again', { ...at, providerValue: 'b' })], new Date(LATER.getTime() + 60_000));

    const changed = await repository().resolveOpenOfLeagueAtProviderNotSeenSince({ kind: KIND, ...at, lastSeenBefore: LATER }, LATER);

    expect(changed).toBe(1);
    expect(await statusesOf(league)).toEqual({ 'not-again': RESOLVED, again: OPEN });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfLeagueValues', () => {
  it('[leaves-others] resolves the league\'s open findings at the Provider about the values given, on any event or none, leaving another value\'s and another league\'s', async () => {
    const [league, other] = [await golfLeague(), await golfLeague()];
    const provider = await providerRow();
    const event = await eventIn(league);
    const at = { sportLeagueId: league, provider };
    const question = { sportLeagueId: league, providers: [provider] };

    const { changed, statuses } = await statusesAfter([
      labelled('no-event', { ...at, providerValue: 'p-1' }),
      labelled('on-event', { ...at, sportEventId: event.id, providerValue: 'p-1' }),
      labelled('other-value', { ...at, providerValue: 'p-2' }),
      labelled('other-league', { ...at, sportLeagueId: other, providerValue: 'p-1' }),
    ], () => repository().resolveOpenOfLeagueValues({ kind: KIND, ...question, providerValues: ['p-1'] }, LATER));

    expect(changed).toBe(2);
    expect(statuses).toEqual({ 'no-event': RESOLVED, 'on-event': RESOLVED, 'other-value': OPEN, 'other-league': OPEN });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfLeagueExceptValues', () => {
  it('[leaves-others] resolves the league\'s open findings at the Provider but those about a value still found, on any event or none', async () => {
    const league = await golfLeague();
    const provider = await providerRow();
    const event = await eventIn(league);
    const at = { sportLeagueId: league, provider };

    const { changed, statuses } = await statusesAfter([
      labelled('no-event', { ...at, providerValue: 'p-1' }),
      labelled('on-event', { ...at, sportEventId: event.id, providerValue: 'p-1' }),
      labelled('still-found', { ...at, providerValue: 'p-2' }),
    ], () => repository().resolveOpenOfLeagueExceptValues({ kind: KIND, ...at, exceptProviderValues: ['p-2'] }, LATER));

    expect(changed).toBe(2);
    expect(statuses).toEqual({ 'no-event': RESOLVED, 'on-event': RESOLVED, 'still-found': OPEN });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfLeagueWithoutEventValues', () => {
  it('[leaves-others] resolves the league\'s open findings about no event at the Provider about the values given, leaving one on an event', async () => {
    const league = await golfLeague();
    const provider = await providerRow();
    const event = await eventIn(league);
    const at = { sportLeagueId: league, provider };

    const { changed, statuses } = await statusesAfter([
      labelled('no-event', { ...at, providerValue: 'AFC' }),
      labelled('on-event', { ...at, sportEventId: event.id, providerValue: 'AFC' }),
      labelled('other-value', { ...at, providerValue: 'NFC' }),
    ], () => repository().resolveOpenOfLeagueWithoutEventValues({ kind: KIND, ...at, providerValues: ['AFC'] }, LATER));

    expect(changed).toBe(1);
    expect(statuses).toEqual({ 'no-event': RESOLVED, 'on-event': OPEN, 'other-value': OPEN });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfCompetitionWithoutEventExceptValues', () => {
  it('[leaves-others] resolves the competition\'s open unmapped-group findings about no event at the Provider but those about a value still found, leaving another competition\'s about the same value', async () => {
    const league = await golfLeague();
    const provider = await providerRow();
    const [east, west] = [await competitionIn(league, 'EAST_CUP'), await competitionIn(league, 'WEST_CUP')];
    const group = (label: string, sportLeagueCompetitionId: string, providerValue: string) => labelled(label, { kind: SEED_GROUP_KIND, sportLeagueId: league, provider, sportLeagueCompetitionId, providerValue });

    const { changed, statuses } = await statusesAfter([
      group('gone', east, 'group-a'),
      group('still-found', east, 'group-b'),
      group('other-competition', west, 'group-a'),
    ], () => repository().resolveOpenOfCompetitionWithoutEventExceptValues({ kind: SEED_GROUP_KIND, sportLeagueId: league, provider, sportLeagueCompetitionId: east, exceptProviderValues: ['group-b'] }, LATER));

    expect(changed).toBe(1);
    expect(statuses).toEqual({ gone: RESOLVED, 'still-found': OPEN, 'other-competition': OPEN });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfLeagueSlots', () => {
  it('[leaves-others] resolves the league\'s open findings at the Provider naming the slots given, leaving another slot\'s and one naming no Provider', async () => {
    const league = await golfLeague();
    const provider = await providerRow();
    const event = await eventIn(league);
    const [passing, failing] = [await linkTestSlot(getPrisma(), event), await linkTestSlot(getPrisma(), event)];
    const at = { kind: ProviderSyncFindingKind.SLOT_HAS_NO_GAMES, sportLeagueId: league, provider };

    const { changed, statuses } = await statusesAfter([
      labelled('passing', { ...at, seasonSlotId: passing }),
      labelled('failing', { ...at, seasonSlotId: failing }),
      labelled('no-provider', { ...at, provider: null, seasonSlotId: passing }),
    ], () => repository().resolveOpenOfLeagueSlots({ ...at, seasonSlotIds: [passing] }, LATER));

    expect(changed).toBe(1);
    expect(statuses).toEqual({ passing: RESOLVED, failing: OPEN, 'no-provider': OPEN });
  });
});

describe('PrismaProviderSyncFindingRepository.resolveOpenOfSeasonEventsExceptValues', () => {
  it('[leaves-others] resolves the league\'s open findings at the Provider about an event of the Season but those still unlisted, leaving another Season\'s', async () => {
    const league = await golfLeague();
    const provider = await providerRow();
    const [listed, unlisted, nextYear] = [await eventIn(league, 2027), await eventIn(league, 2027), await eventIn(league, 2028)];
    const at = { kind: OTHER_KIND, sportLeagueId: league, provider };

    const { changed, statuses } = await statusesAfter([
      labelled('listed', { ...at, sportEventId: listed.id, providerValue: 'listed' }),
      labelled('unlisted', { ...at, sportEventId: unlisted.id, providerValue: 'unlisted' }),
      labelled('next-year', { ...at, sportEventId: nextYear.id, providerValue: 'next' }),
    ], async () => repository().resolveOpenOfSeasonEventsExceptValues({ ...at, sportLeagueSeasonId: await fixtureSeasonId(getPrisma(), league, 2027), exceptProviderValues: ['unlisted'] }, LATER));

    expect(changed).toBe(1);
    expect(statuses).toEqual({ listed: RESOLVED, unlisted: OPEN, 'next-year': OPEN });
  });
});

/** Each label's status in the league. */
async function statusesOf(sportLeagueId: string): Promise<Record<string, ProviderSyncFindingStatus>> {
  const rows = await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId }, select: { providerValueName: true, status: true } });
  return Object.fromEntries(rows.map((row) => [row.providerValueName ?? '', row.status]));
}

describe('PrismaProviderSyncFindingRepository.resolveOpenBelowError', () => {
  it('[leaves-others] resolves the league\'s open WARNING and INFO findings at the Providers asked, leaving an ERROR, one naming no Provider (as every finding about a root admin\'s override does, #3349, so a provider switch leaves those open) and another league\'s open', async () => {
    const [league, otherLeague] = [await golfLeague(), await golfLeague()];
    const provider = await providerRow();
    const at = { sportLeagueId: league, provider };

    const { changed, statuses } = await statusesAfter([
      labelled('warning', at),
      labelled('info', { ...at, kind: OTHER_KIND, severity: ProviderSyncFindingSeverity.INFO }),
      labelled('error', { ...at, providerValue: 'error', severity: ProviderSyncFindingSeverity.ERROR }),
      labelled('no-provider', { sportLeagueId: league }),
      labelled('other-league', { sportLeagueId: otherLeague, provider }),
    ], () => repository().resolveOpenBelowError({ sportLeagueId: league, providers: [provider] }, LATER));

    expect(changed).toBe(2);
    expect(statuses).toEqual({ warning: RESOLVED, info: RESOLVED, error: OPEN, 'no-provider': OPEN, 'other-league': OPEN });
  });
});

/**
 * #2997: an "every subject but these" question never resolves a finding that names no subject,
 * whether its list of subjects still found is empty or not. Missing data never closes a finding
 * by itself; an admin dismisses it.
 */
describe('The "every subject but these" questions keep a finding naming no subject open', () => {
  type MissingSubjectCase = {
    /** The finding naming a subject, which resolves, and the one naming none, which stays open. */
    rows: (named: string) => Promise<{ named: ProviderSyncFindingRaise; missing: ProviderSyncFindingRaise }>;
    /** Asks the question, with `stillFound` as its subjects still found. */
    act: (stillFound: readonly string[]) => Promise<number>;
  };
  let context: { league: string; provider: ProviderRowRef; event: Awaited<ReturnType<typeof eventIn>> };
  beforeEach(async () => {
    const league = await golfLeague();
    context = { league, provider: await providerRow(), event: await eventIn(league) };
  });
  const atEvent = () => ({ sportLeagueId: context.league, sportEventId: context.event.id, provider: context.provider });
  const atLeague = () => ({ sportLeagueId: context.league, provider: context.provider });
  const valueRows = (subject: () => FindingSubject) => async (named: string) => ({
    named: labelled('named', { ...subject(), providerValue: named }),
    missing: labelled('missing', subject()),
  });
  const slotRows = (subject: () => FindingSubject) => async () => ({
    named: labelled('named', { ...subject(), seasonSlotId: await linkTestSlot(getPrisma(), context.event) }),
    missing: labelled('missing', subject()),
  });
  const slotKind = ProviderSyncFindingKind.SLOT_HAS_NO_GAMES;

  const cases: Record<string, MissingSubjectCase> = {
    resolveOpenOfEventAtProviderExceptValues: {
      rows: valueRows(atEvent),
      act: (stillFound) => repository().resolveOpenOfEventAtProviderExceptValues({ kind: KIND, ...atEvent(), exceptProviderValues: stillFound }, LATER),
    },
    resolveOpenOfProviderExceptValues: {
      rows: valueRows(atLeague),
      act: (stillFound) => repository().resolveOpenOfProviderExceptValues({ kind: KIND, provider: context.provider, exceptProviderValues: stillFound }, LATER),
    },
    resolveOpenOfProviderExceptSlots: {
      rows: slotRows(() => ({ ...atLeague(), kind: slotKind })),
      act: (stillFound) => repository().resolveOpenOfProviderExceptSlots({ kind: slotKind, provider: context.provider, exceptSeasonSlotIds: stillFound }, LATER),
    },
    resolveOpenOfLeagueExceptParticipants: {
      rows: async () => {
        const participant = await getPrisma().sportLeagueParticipant.create({ data: { sportLeagueId: context.league, name: 'Named Team', participantType: 'TEAM' }, select: { id: true } });
        return { named: labelled('named', { sportLeagueId: context.league, participantId: participant.id }), missing: labelled('missing', { sportLeagueId: context.league }) };
      },
      act: (stillFound) => repository().resolveOpenOfLeagueExceptParticipants({ kind: KIND, sportLeagueId: context.league, exceptParticipantIds: stillFound }, LATER),
    },
    resolveOpenOfLeagueExceptValues: {
      rows: valueRows(atLeague),
      act: (stillFound) => repository().resolveOpenOfLeagueExceptValues({ kind: KIND, ...atLeague(), exceptProviderValues: stillFound }, LATER),
    },
    resolveOpenOfCompetitionWithoutEventExceptValues: (() => {
      let competition = '';
      return {
        rows: async (named: string) => {
          competition = await competitionIn(context.league, 'EAST_CUP');
          return valueRows(() => ({ ...atLeague(), kind: SEED_GROUP_KIND, sportLeagueCompetitionId: competition }))(named);
        },
        act: (stillFound: readonly string[]) => repository().resolveOpenOfCompetitionWithoutEventExceptValues({ kind: SEED_GROUP_KIND, ...atLeague(), sportLeagueCompetitionId: competition, exceptProviderValues: stillFound }, LATER),
      };
    })(),
    resolveOpenOfSeasonValueExceptSlots: {
      rows: slotRows(() => ({ ...atLeague(), providerValue: 'season-value' })),
      act: (stillFound) => repository().resolveOpenOfSeasonValueExceptSlots({ kind: KIND, ...atLeague(), providerValue: 'season-value', exceptSeasonSlotIds: stillFound }, LATER),
    },
    resolveOpenOfSeasonEventsExceptValues: {
      rows: valueRows(atEvent),
      act: (stillFound) => repository().resolveOpenOfSeasonEventsExceptValues(
        { kind: KIND, ...atLeague(), sportLeagueSeasonId: context.event.sportLeagueSeasonId, exceptProviderValues: stillFound }, LATER),
    },
  };

  describe.each(Object.entries(cases))('PrismaProviderSyncFindingRepository.%s', (_question, { rows, act }) => {
    it('keeps the finding naming no subject open when no subject is still found, and resolves the one naming a subject', async () => {
      const { named, missing } = await rows('gone-value');
      const { changed, statuses } = await statusesAfter([named, missing], () => act([]));
      expect(changed).toBe(1);
      expect(statuses).toEqual({ named: RESOLVED, missing: OPEN });
    });

    it('keeps the finding naming no subject open while another subject is still found, and resolves the one naming a subject', async () => {
      const { named, missing } = await rows('gone-value');
      const { changed, statuses } = await statusesAfter([named, missing], () => act([randomUUID()]));
      expect(changed).toBe(1);
      expect(statuses).toEqual({ named: RESOLVED, missing: OPEN });
    });
  });
});
