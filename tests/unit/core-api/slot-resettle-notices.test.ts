/**
 * The root admins' word on an automatic Re-settle (#3060): every active root admin is told once
 * per Re-settle, in one write, with the event's and slot's names; an event or slot gone, or no
 * root admin, tells no one. The email service is the real one over an in-memory outbox.
 */
import { expect } from '@jest/globals';
import { EmailSubjectKind, ScoringFamily, SeasonSlotStatus, SeriesFormat, SlotKind, SlotPairing, type SportLeagueSeasonSlot, type User } from '@poolmaster/shared/domain';
import { SlotResettleNotices } from '../../../packages/core-api/src/modules/notifications/slot-resettle-notices';
import { buildSportEvent, buildUser } from '../../factories';
import { emailServiceInto } from '../../support/email-service';
import { fakeLogger } from '../../support/fake-logger';
import { inMemoryEmailMessages } from '../../support/in-memory-email-messages';

const EVENT = buildSportEvent({ id: 'event-1', name: 'NFL Regular Season', scoringFamily: ScoringFamily.HEAD_TO_HEAD });

function slot(overrides: Partial<SportLeagueSeasonSlot> = {}): SportLeagueSeasonSlot {
  return {
    id: 'slot-1', slotDefinitionId: 'def-1', key: 'WEEK_12', slotKind: SlotKind.WEEK, weekNumber: 12, name: null,
    startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null, locksAt: null, status: SeasonSlotStatus.COMPLETED, statusSetAt: null,
    seriesFormat: SeriesFormat.SINGLE_GAME, seriesGames: 1, pairing: SlotPairing.FIXED, isTestData: false, label: null, window: null,
    ...overrides,
  };
}

function setup({ rootAdmins = [buildUser({ firstName: 'Riley' }), buildUser({ firstName: 'Sam' })], event = EVENT, slots = [slot()] }: {
  rootAdmins?: User[];
  event?: typeof EVENT | null;
  slots?: SportLeagueSeasonSlot[];
} = {}) {
  const outbox = inMemoryEmailMessages();
  const logger = fakeLogger();
  const notices = new SlotResettleNotices({
    users: { findActiveRootAdmins: async () => rootAdmins },
    email: emailServiceInto(outbox),
    sportEvents: { findNoticeEvents: async (ids) => (event !== null && ids.includes(event.id) ? [{ ...event, sportLeagueName: 'PGA Tour' }] : []) },
    seasons: { findSlotNames: async (ids) => new Map(slots.filter((each) => ids.includes(each.id)).map((each) => [each.id, { name: each.label ?? each.name, slotKind: each.slotKind, weekNumber: each.weekNumber }])) },
    appBaseUrl: 'https://app.example.test',
    logger,
  });
  return { notices, outbox, logger };
}

const told = {
  seasonSlotId: 'slot-1',
  sportEventId: EVENT.id,
  outcome: 'RESETTLED' as const,
  contests: [{ contestName: 'Sunday Pick\'em', leagueName: 'Office League', state: 'RESETTLED' as const }],
  resultsRevision: 1,
};

describe('SlotResettleNotices.tellRootAdmins', () => {
  it('tells every active root admin once, about the slot and its results revision, naming the slot as the event\'s pages do', async () => {
    const { notices, outbox } = setup();

    await expect(notices.tellRootAdmins(told)).resolves.toBe(2);

    expect(outbox.rows.map((row) => row.templateKey)).toEqual(['SLOT_RESETTLED_AUTOMATICALLY', 'SLOT_RESETTLED_AUTOMATICALLY']);
    expect([...outbox.abouts.values()]).toEqual([
      { kind: EmailSubjectKind.SLOT_RESETTLE, seasonSlotId: 'slot-1', resultsRevision: 1 },
      { kind: EmailSubjectKind.SLOT_RESETTLE, seasonSlotId: 'slot-1', resultsRevision: 1 },
    ]);
    expect(outbox.rows[0]?.subject).toBe('Re-settled automatically: Week 12 of NFL Regular Season');
  });

  it('tells no one twice about one results revision of a slot, as a job closing again would, and tells each admin again of the next revision', async () => {
    const { notices, outbox } = setup();

    await notices.tellRootAdmins(told);
    await expect(notices.tellRootAdmins({ ...told, outcome: 'CONTESTS_NOT_RESETTLED' })).resolves.toBe(0);
    expect(outbox.rows).toHaveLength(2);

    await expect(notices.tellRootAdmins({ ...told, resultsRevision: 2 })).resolves.toBe(2);
    expect(outbox.rows).toHaveLength(4);
  });

  it('tells no one, and warns, when the event or the slot is gone; and tells no one when there is no root admin', async () => {
    const noEvent = setup({ event: null });
    await expect(noEvent.notices.tellRootAdmins(told)).resolves.toBe(0);
    expect(noEvent.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'email.slotResettled.skipped' }), expect.any(String));

    const noSlot = setup({ slots: [] });
    await expect(noSlot.notices.tellRootAdmins(told)).resolves.toBe(0);
    expect(noSlot.outbox.rows).toEqual([]);

    const nobody = setup({ rootAdmins: [] });
    await expect(nobody.notices.tellRootAdmins(told)).resolves.toBe(0);
    expect(nobody.outbox.rows).toEqual([]);
  });

  it('throws when the emails cannot be recorded, so the job that tells retries', async () => {
    const { notices, outbox } = setup();
    outbox.recordMany = () => Promise.reject(new Error('database unavailable'));

    await expect(notices.tellRootAdmins(told)).rejects.toThrow('database unavailable');
  });
});
