import { describe, expect, it } from '@jest/globals';
import { ParticipantStatus } from '@poolmaster/shared/domain';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events/domain-event';
import { participantNamesChangedOf } from '../../../packages/core-api/src/modules/participants/participant-names-changed';

describe('participantNamesChangedOf', () => {
  it('says the names changed once for each participant whose write changes a fact a board shows', () => {
    expect(participantNamesChangedOf([
      { participantId: 'p1', values: { name: 'New Name' } },
      { participantId: 'p1', values: { shortName: 'NN' } },
      { participantId: 'p2', values: { nationality: null } },
      { participantId: 'p3', values: { abbreviation: 'ABC' } },
    ])).toEqual({ type: DomainEventType.PARTICIPANT_NAMES_CHANGED, participantIds: ['p1', 'p2', 'p3'] });
  });

  it('says nothing when the writes change only a status, which no board shows, or change nothing', () => {
    expect(participantNamesChangedOf([
      { participantId: 'p1', values: { status: ParticipantStatus.RETIRED } },
      { participantId: 'p2', values: {} },
    ])).toBeNull();
    expect(participantNamesChangedOf([])).toBeNull();
  });
});
