import { jest } from '@jest/globals';
import {
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideLockScope,
  ParticipantStatus,
  ParticipantType,
  type SportLeagueParticipantProviderMapping,
  type AdminOverrideScope,
  type StandingAdminOverride,
} from '@poolmaster/shared/domain';
import type { AdminOverrideEntry, ParticipantFactsWrite } from '@poolmaster/shared/db';
import { AdminOverrideEntries } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry';
import { ParticipantFactEntries, ParticipantFactEntryError } from '../../../packages/core-api/src/modules/participants/participant-fact-entries';
import { buildParticipant } from '../../factories';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

// A root admin's correction of a participant's own facts (#3285): its name, nationality and status,
// each recorded as an override on the participant, under the participant row's lock, beside the
// write through the participants' one writer of them.

const AT = new Date('2027-01-10T12:00:00.000Z');
const ADMIN = { userId: 'admin-1', note: 'The tour\'s player page spells it so.' };
/** Participant 1 as the feed sent it: a name without its Danish letter, of Denmark, active. */
const FED = buildParticipant({ id: 'participant-1', name: 'Nicolai Hojgaard', firstName: 'Nicolai', lastName: 'Hojgaard', nationality: 'DEN', status: ParticipantStatus.ACTIVE });

/** The feed's id for participant 1, which makes it a participant a feed writes. */
const FEED_MAPPING: SportLeagueParticipantProviderMapping = { id: 'mapping-1', participantId: 'participant-1', sportLeagueId: 'league-1', participantType: ParticipantType.INDIVIDUAL, providerId: 'provider-1', providerName: 'BALLDONTLIE', externalId: '1001', mappedAt: AT, createdAt: AT, updatedAt: AT };

function setup(options: { standing?: StandingAdminOverride[]; stored?: typeof FED | null; byHand?: boolean } = {}) {
  const locked: AdminOverrideScope[] = [];
  const opened: AdminOverrideEntry[] = [];
  const closed = jest.fn(async (..._close: unknown[]) => true);
  const writeFacts = jest.fn(async (_write: ParticipantFactsWrite) => undefined);
  const standingOverridesOf = jest.fn(async (..._keys: unknown[]) => options.standing ?? []);
  const entries = new AdminOverrideEntries({
    years: OPEN_CHAMPIONSHIP_YEARS,
    overrides: {
      open: async (entry) => { opened.push(entry); return standingOverrideOn('unused'); },
      closeByAdmin: closed,
      openMany: async (many) => { opened.push(...many); },
      closeManyByAdmin: async () => [],
    },
    scopeLocks: { lock: async (scope) => { locked.push(scope); } },
  });
  const service = new ParticipantFactEntries({
    participants: { findById: jest.fn(async () => (options.stored === undefined ? FED : options.stored)), writeFacts },
    // The feed's mapping of the participant; none for one added by hand.
    mappings: { findByParticipant: jest.fn(async () => (options.byHand === true ? [] : [FEED_MAPPING])) },
    overrides: { standingOverridesOf },
    entries,
    domainEvents: { collect: async () => ({ jobs: [], queued: () => undefined }) },
    now: () => AT,
  });
  return { service, locked, opened, closed, writeFacts, standingOverridesOf };
}

/** An edit that sends only the participant's own facts. */
const ALONE = { sendsOtherFields: false };

describe('a root admin\'s entry of a participant\'s own facts', () => {
  it('locks the participant\'s row first, writes every fact sent in one write, a name part sent alone keeping the others, and records a correction of each with the admin\'s note', async () => {
    const { service, locked, opened, writeFacts } = setup();

    await service.enter('participant-1', { lastName: 'Højgaard', status: ParticipantStatus.INACTIVE }, ADMIN, ALONE);

    expect(locked).toEqual([{ kind: AdminOverrideLockScope.PARTICIPANT, participantIds: ['participant-1'] }]);
    expect(writeFacts.mock.calls.map(([write]) => [write.participantId, write.values, write.enterableFacts.source])).toEqual([
      ['participant-1', { name: 'Nicolai Hojgaard', firstName: 'Nicolai', lastName: 'Højgaard', status: ParticipantStatus.INACTIVE }, { kind: 'ADMIN', ...ADMIN }],
    ]);
    expect(opened.map(({ subject, kind, enteredByUserId, note }) => [subject, kind, enteredByUserId, note])).toEqual([
      [{ fact: AdminOverrideFact.PARTICIPANT_NAME, subjectId: 'participant-1' }, AdminOverrideKind.CORRECTION, 'admin-1', ADMIN.note],
      [{ fact: AdminOverrideFact.PARTICIPANT_STATUS, subjectId: 'participant-1' }, AdminOverrideKind.CORRECTION, 'admin-1', ADMIN.note],
    ]);
  });

  it('enters a nationality where the feed stated none as a fill, and closes the admin\'s standing name as superseded by a newer one', async () => {
    const standingName = { ...standingOverrideOn('participant-1', factAt(AdminOverrideFact.PARTICIPANT_NAME)), id: 'name-1', kind: AdminOverrideKind.CORRECTION };
    const { service, opened, closed } = setup({ standing: [standingName], stored: buildParticipant({ id: 'participant-1', name: FED.name, firstName: 'Nicolai', lastName: 'Hojgaard', status: ParticipantStatus.ACTIVE }) });

    await service.enter('participant-1', { name: 'Nicolai Højgaard', nationality: 'DEN' }, ADMIN, ALONE);

    expect(opened.map(({ subject, kind }) => [subject.fact, kind])).toEqual([[AdminOverrideFact.PARTICIPANT_NAME, AdminOverrideKind.CORRECTION], [AdminOverrideFact.PARTICIPANT_NATIONALITY, AdminOverrideKind.FILL]]);
    expect(closed.mock.calls).toEqual([['name-1', expect.objectContaining({ reason: AdminOverrideCloseReason.SUPERSEDED_BY_ADMIN, closedByUserId: 'admin-1', closedAt: AT })]]);
  });

  it('enters only the facts that differ, refusing with 409 when every fact sent is the one held, writing nothing', async () => {
    const { service, opened, writeFacts } = setup();

    await service.enter('participant-1', { nationality: 'DEN', status: ParticipantStatus.SUSPENDED }, ADMIN, ALONE);
    const refused = service.enter('participant-1', { name: FED.name, nationality: 'DEN' }, ADMIN, ALONE);

    await expect(refused).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_SAME_AS_FEED', statusCode: 409 });
    expect(opened.map(({ subject }) => subject.fact)).toEqual([AdminOverrideFact.PARTICIPANT_STATUS]);
    expect(writeFacts.mock.calls.map(([write]) => write.values)).toEqual([{ status: ParticipantStatus.SUSPENDED }]);
  });

  it('leaves out facts sent as held, with no note and no refusal, when the edit also changes another field such as the short name', async () => {
    const { service, opened, writeFacts } = setup();

    await service.enter('participant-1', { name: FED.name }, { userId: 'admin-1', note: null }, { sendsOtherFields: true });

    expect([opened, writeFacts.mock.calls]).toEqual([[], []]);
  });

  it('refuses an entry without a note with 422 and a missing participant with 404, and takes no lock for an edit of no fact', async () => {
    const { service, locked, writeFacts } = setup();
    const missing = setup({ stored: null });

    await service.enter('participant-1', {}, ADMIN, ALONE);
    const noNote = service.enter('participant-1', { nationality: 'SWE' }, { userId: 'admin-1', note: null }, ALONE);

    await expect(noNote).rejects.toBeInstanceOf(ParticipantFactEntryError);
    await expect(service.enter('participant-1', { nationality: 'SWE' }, { userId: 'admin-1', note: null }, ALONE)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });
    await expect(missing.service.enter('participant-gone', { nationality: 'SWE' }, ADMIN, ALONE)).rejects.toMatchObject({ code: 'PARTICIPANT_NOT_FOUND', statusCode: 404 });
    expect(locked).toHaveLength(2);
    expect(writeFacts).not.toHaveBeenCalled();
  });

  it('writes a participant added by hand as sent, with no note and no override, as the admin\'s own and not a correction', async () => {
    const { service, locked, opened, writeFacts } = setup({ byHand: true });

    await service.enter('participant-1', { name: 'Nicolai Højgaard', lastName: 'Højgaard', nationality: 'DEN' }, { userId: 'admin-1', note: null }, ALONE);

    expect(locked).toHaveLength(1);
    expect(writeFacts.mock.calls.map(([write]) => [write.values, write.enterableFacts.source])).toEqual([
      [{ name: 'Nicolai Højgaard', firstName: 'Nicolai', lastName: 'Højgaard' }, { kind: 'UNFED', userId: 'admin-1' }],
    ]);
    expect(opened).toEqual([]);
  });
});
