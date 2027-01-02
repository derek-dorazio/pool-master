import { ProviderCode, Sport, SportEventParticipantStatus, SyncWriteDisposition, SyncWriteSubject } from '@poolmaster/shared/domain';
import { EventDetailWrite, type EventDetailWriteDeps } from '../../../packages/core-api/src/modules/ingestion/persistence/event-detail-write';
import { emptySyncWriteDiagnostics } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import { unreadGameOf } from '../../support/feed-rows';
import { mockFn } from '../../support/mock-fn';
import { passThroughUnitOfWork } from '../../support/unit-of-work';

/** A field sync's one unit of work in a championship year that has begun to close (#4017); what it writes while the year is open is the integration suites' subject. */

type Detail = Parameters<EventDetailWrite['write']>[0];

const SCOPE = { sportEventId: 'event-1', providerRowId: 'provider-bdl' };
const DETAIL: Detail = {
  providerCode: ProviderCode.BALLDONTLIE,
  idKind: 'EVENT',
  providerLeagueCode: 'nfl',
  externalId: 'evt-ext-1',
  name: 'Week 1',
  startDate: new Date('2026-09-10T00:00:00.000Z'),
  providerSlots: [],
  sport: Sport.FOOTBALL,
  participants: [{ providerCode: ProviderCode.BALLDONTLIE, externalId: '12', sport: Sport.FOOTBALL, name: 'Chiefs', status: SportEventParticipantStatus.ACTIVE }],
  failedRows: [], unreadGames: [],
};

type SyncGames = EventDetailWriteDeps['providerGames']['syncGames'];
const noGames = mockFn<SyncGames>(async () => { throw new Error('This detail lists no games.'); });

function harness(frozen: boolean, syncGames: SyncGames = noGames) {
  const calls: string[] = [];
  const persistEventDetailWithDiagnostics = mockFn<EventDetailWriteDeps['persistence']['persistEventDetailWithDiagnostics']>(async ({ games }) => {
    calls.push('field');
    return { count: 1, ...(games !== undefined && { games }), value: { eventsPersisted: 1, participantsPersisted: 1, sportEventParticipantsPersisted: 1 }, writeDiagnostics: emptySyncWriteDiagnostics() };
  });
  const write = new EventDetailWrite({
    unitOfWork: passThroughUnitOfWork,
    eventRows: { lockForWrite: async (ids) => { calls.push(`lock ${ids.join(',')}`); } },
    years: { isFrozen: async () => { calls.push('year'); return frozen; } },
    persistence: { persistEventDetailWithDiagnostics },
    providerGames: { syncGames },
  });
  return { write, calls };
}

describe('EventDetailWrite', () => {
  it('writes neither the field nor the games once the event\'s championship year has begun to close, naming each participant the provider sent in a YEAR_CLOSED row', async () => {
    const { write, calls } = harness(true);

    const written = await write.write(DETAIL, SCOPE);

    expect(calls).toEqual(['lock event-1', 'year']);
    expect(written).toMatchObject({
      value: { eventsPersisted: 0, participantsPersisted: 0, sportEventParticipantsPersisted: 0 },
      writeDiagnostics: { rows: [{ entityType: SyncWriteSubject.SPORT_EVENT_PARTICIPANT, disposition: SyncWriteDisposition.YEAR_CLOSED, externalId: '12', name: 'Chiefs' }] },
    });
  });

  it('asks whether the year is open under the event\'s lock, then writes the field', async () => {
    const { write, calls } = harness(false);

    await write.write(DETAIL, SCOPE);

    expect(calls).toEqual(['lock event-1', 'year', 'field']);
  });

  it('keeps a game that could not be read as a FAILED row of the run beside what the rest wrote, handing it to the games\' write, and writes nothing when no row read (#4602)', async () => {
    const unread = unreadGameOf('g9');
    const syncGames = mockFn<SyncGames>(async () => ({ outcome: 'UNCHANGED', sportEventId: 'event-1', writeDiagnostics: emptySyncWriteDiagnostics(), failedRows: [], gamesSetAside: 0 }));
    const { write, calls } = harness(false, syncGames);

    const some = await write.write({ ...DETAIL, games: [], unreadGames: [unread] }, SCOPE);
    const before = calls.length;
    const none = await write.write({ ...DETAIL, participants: [], unreadGames: [unread] }, SCOPE);

    expect(syncGames).toHaveBeenCalledWith(expect.objectContaining({ unreadGames: [unread] }));
    expect([some.usedRows, some.writeDiagnostics.rows]).toEqual([1, [unread.failedRow]]);
    expect([none.usedRows, none.writeDiagnostics.rows]).toEqual([0, [unread.failedRow]]);
    expect(calls.slice(before)).toEqual(['lock event-1', 'year']);
  });
});
