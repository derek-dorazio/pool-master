import { describe, expect, it } from 'vitest';
import type { ProviderSyncRunDetails } from './root-admin-sync-utils';
import {
  buildRunEvidenceRows,
  formatEventValue,
} from './sync-run-status';

describe('formatEventValue', () => {
  it('shows the event id as given', () => {
    expect(formatEventValue('golf-masters-2026')).toBe('golf-masters-2026');
  });

  it.each([null, undefined, '', '   '])('reads "No event" when the run has no event (%j)', (value) => {
    expect(formatEventValue(value)).toBe('No event');
  });
});

describe('buildRunEvidenceRows', () => {
  it.each([null, undefined, {}])('has no rows when the run wrote nothing (%j)', (details) => {
    expect(buildRunEvidenceRows(details)).toEqual([]);
  });

  it('names each written row by its internal id and keeps its before and after values', () => {
    const details: ProviderSyncRunDetails = {
      writeDiagnostics: {
        summary: { total: 1, unchanged: 0, created: 0, updated: 1, deleted: 0 },
        rows: [{
          position: 0,
          entityType: 'SportEventParticipant',
          disposition: 'UPDATED',
          providerCode: 'BALLDONTLIE',
          externalId: 'masters-2026',
          participantExternalId: 'golfer-1',
          internalId: 'event-participant-1',
          name: 'Jordan Example',
          before: { ranking: 6 },
          after: { ranking: 3 },
        }],
      },
    };

    expect(buildRunEvidenceRows(details)).toEqual([{
      position: 0,
      disposition: 'UPDATED',
      entityType: 'SportEventParticipant',
      identifier: 'event-participant-1',
      name: 'Jordan Example',
      providerCode: 'BALLDONTLIE',
      eventId: 'masters-2026',
      participantId: 'golfer-1',
      failureReason: null,
      detailsPayload: {
        disposition: 'UPDATED',
        entityType: 'SportEventParticipant',
        providerCode: 'BALLDONTLIE',
        externalId: 'masters-2026',
        participantExternalId: 'golfer-1',
        internalId: 'event-participant-1',
        name: 'Jordan Example',
        before: { ranking: 6 },
        after: { ranking: 3 },
      },
    }]);
  });

  it('falls back through external id and participant id, keeps each row\'s stated place in the run\'s list, and reads "No …" for missing values', () => {
    const details: ProviderSyncRunDetails = {
      writeDiagnostics: {
        summary: { total: 3, unchanged: 0, created: 3, updated: 0, deleted: 0 },
        rows: [
          { position: 4, entityType: 'SportEvent', disposition: 'CREATED', externalId: 'masters-2026' },
          { position: 7, entityType: 'SportLeagueParticipant', disposition: 'CREATED', participantExternalId: 'golfer-2' },
          { position: 9, entityType: 'SportLeagueParticipant', disposition: 'CREATED' },
        ],
      },
    };

    const rows = buildRunEvidenceRows(details);

    expect(rows.map((row) => row.identifier)).toEqual(['masters-2026', 'golfer-2', 'No id']);
    expect(rows.map((row) => row.position)).toEqual([4, 7, 9]);
    expect(rows[2]).toMatchObject({
      name: 'No name',
      providerCode: 'No provider',
      eventId: 'No event',
      participantId: 'No participant',
      detailsPayload: {
        providerCode: null,
        externalId: null,
        participantExternalId: null,
        internalId: null,
        name: null,
      },
    });
    expect(rows[2]?.detailsPayload).not.toHaveProperty('before');
    expect(rows[2]?.detailsPayload).not.toHaveProperty('after');
  });

  it('keeps why a row could not be used, and the error beside it in the row\'s details', () => {
    const details: ProviderSyncRunDetails = {
      writeDiagnostics: {
        summary: { total: 1, unchanged: 0, created: 0, updated: 0, deleted: 0 },
        rows: [{ position: 0, entityType: 'SportEventRoundMatchGame', disposition: 'FAILED', failureReason: 'ROUND_NOT_IN_SLOT', error: 'The game states round 3', externalId: 'g2' }],
      },
    };

    expect(buildRunEvidenceRows(details)).toEqual([expect.objectContaining({
      disposition: 'FAILED', identifier: 'g2', failureReason: 'ROUND_NOT_IN_SLOT',
      detailsPayload: expect.objectContaining({ failureReason: 'ROUND_NOT_IN_SLOT', error: 'The game states round 3' }) as unknown,
    })]);
  });
});
