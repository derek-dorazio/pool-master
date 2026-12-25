import { jest } from '@jest/globals';
import {
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideLockScope,
  ParticipantStatus,
  ProviderCode,
} from '@poolmaster/shared/domain';
import { AutoWriteFlag } from '../../../packages/core-api/src/modules/admin-overrides/decide-auto-write';
import { ParticipantOverrides, participantFactsToWrite } from '../../../packages/core-api/src/modules/participants/participant-fact-overrides';
import { buildParticipant } from '../../factories';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';

// What a feed's write of a participant does against a root admin's corrections of its own facts
// (#3285): each fact decided on its own, a correction holding out a differing feed value and
// closing once the feed agrees, a fact the feed does not state left as it stands.

const HELD = { id: 'participant-1', name: 'Nicolai Højgaard', firstName: 'Nicolai', lastName: 'Højgaard', nationality: 'DEN', status: ParticipantStatus.ACTIVE };
const FED_NAME = { name: 'Nicolai Hojgaard', firstName: 'Nicolai', lastName: 'Hojgaard' };
const correction = (id: string, fact: typeof AdminOverrideFact.PARTICIPANT_NAME | typeof AdminOverrideFact.PARTICIPANT_NATIONALITY | typeof AdminOverrideFact.PARTICIPANT_STATUS) => ({
  ...standingOverrideOn('participant-1', factAt(fact)), id, kind: AdminOverrideKind.CORRECTION,
});

describe('a feed\'s write of a participant\'s own facts', () => {
  it('writes each fact the feed states that differs from the row, all three name parts together, where no correction stands', () => {
    const overrides = new ParticipantOverrides([], ProviderCode.BALLDONTLIE);

    const values = overrides.valuesOf(HELD, { name: FED_NAME, nationality: 'SWE', status: ParticipantStatus.INACTIVE }, 'ext-1');

    expect(values).toEqual({ ...FED_NAME, nationality: 'SWE', status: ParticipantStatus.INACTIVE });
    expect([overrides.effects, overrides.flags, overrides.rows]).toEqual([[], [], []]);
  });

  it('writes nothing the row already holds and nothing the feed leaves unstated', () => {
    const overrides = new ParticipantOverrides([], ProviderCode.BALLDONTLIE);

    expect(overrides.valuesOf(HELD, { name: { name: HELD.name, firstName: HELD.firstName, lastName: HELD.lastName }, nationality: null, status: null }, 'ext-1')).toEqual({});
    expect(overrides.valuesOf({ id: HELD.id, name: HELD.name, firstName: HELD.firstName, lastName: HELD.lastName, status: HELD.status }, { name: null, nationality: 'DEN', status: null }, 'ext-1')).toEqual({ nationality: 'DEN' });
  });

  it('holds out a differing feed name against the admin\'s correction, flagging it and keeping a change row, and closes a correction the feed now agrees with', () => {
    const overrides = new ParticipantOverrides([correction('name-1', AdminOverrideFact.PARTICIPANT_NAME), correction('status-1', AdminOverrideFact.PARTICIPANT_STATUS)], ProviderCode.BALLDONTLIE);

    const values = overrides.valuesOf(HELD, { name: FED_NAME, nationality: null, status: ParticipantStatus.ACTIVE }, 'ext-1');

    expect(values).toEqual({});
    expect(overrides.flags).toEqual([{ overrideId: 'name-1', flag: AutoWriteFlag.FEED_DISAGREES }]);
    expect(overrides.closedOverrideIds()).toEqual(['status-1']);
    expect(overrides.rows.map((row) => ['adminOverrideId' in row ? row.adminOverrideId : null, row.internalId, row.externalId, row.providerCode, row.after])).toEqual([
      ['name-1', 'participant-1', 'ext-1', ProviderCode.BALLDONTLIE, { [AdminOverrideFact.PARTICIPANT_NAME]: FED_NAME }],
      ['status-1', 'participant-1', 'ext-1', ProviderCode.BALLDONTLIE, { [AdminOverrideFact.PARTICIPANT_STATUS]: ParticipantStatus.ACTIVE }],
    ]);
  });

  it('reads the participants\' standing overrides under their rows\' lock and then their facts, and reads nothing for no participants', async () => {
    const standingOverridesToWrite = jest.fn(async (..._args: unknown[]) => [correction('name-1', AdminOverrideFact.PARTICIPANT_NAME)]);
    const findByIds = jest.fn(async (_ids: readonly string[]) => [buildParticipant(HELD)]);

    const none = await participantFactsToWrite({ adminOverrides: { standingOverridesToWrite }, participants: { findByIds } }, []);
    const read = await participantFactsToWrite({ adminOverrides: { standingOverridesToWrite }, participants: { findByIds } }, ['participant-1']);

    expect([none.standing, [...none.current.keys()]]).toEqual([[], []]);
    expect([read.standing.map(({ id }) => id), [...read.current.keys()]]).toEqual([['name-1'], ['participant-1']]);
    expect(standingOverridesToWrite.mock.calls).toEqual([[
      { kind: AdminOverrideLockScope.PARTICIPANT, participantIds: ['participant-1'] },
      [AdminOverrideFact.PARTICIPANT_NAME, AdminOverrideFact.PARTICIPANT_NATIONALITY, AdminOverrideFact.PARTICIPANT_STATUS],
    ]]);
  });
});
