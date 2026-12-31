import { describe, expect, it } from 'vitest';
import { formatEventStartsIn, getContestReadinessChecks } from './contest-readiness';
import { buildSportEvent } from './test/contest-admin-fixtures';

const NOW = new Date('2026-04-03T12:00:00.000Z');
const AS_OF = { answeredAt: NOW.toISOString(), receivedAt: 0 };

describe('contest readiness', () => {
  it('says when an event starts in whole days', () => {
    expect(formatEventStartsIn('2026-04-09T12:00:00.000Z', NOW)).toBe('in 6 days');
    expect(formatEventStartsIn('2026-04-04T09:00:00.000Z', NOW)).toBe('tomorrow');
  });

  const CAN_OPEN = { openBlockedBy: null, locksAt: '2026-04-09T12:00:00.000Z' } as const;

  it('passes every check for a contest the API says can open: its field and tiers, and entries closing at the contest\'s own lock', () => {
    const checks = getContestReadinessChecks(buildSportEvent({ startDate: '2026-04-01T12:00:00.000Z' }), CAN_OPEN, AS_OF);
    expect(checks.every((check) => check.isMet)).toBe(true);
    expect(checks.map(({ label, until }) => ({ label, until }))).toEqual([
      { label: '89 golfers in 6 tiers', until: undefined },
      { label: 'Entries close', until: { at: CAN_OPEN.locksAt, asOf: AS_OF } },
    ]);
  });

  it('leaves out when entries close until the read its days count from has answered, never a line with no time', () => {
    expect(getContestReadinessChecks(buildSportEvent(), CAN_OPEN, null).map((check) => check.id)).toEqual(['field']);
  });

  it('fails the can-open check with the API\'s reason, and does not judge the lock time itself', () => {
    const event = buildSportEvent();
    expect(getContestReadinessChecks(event, { openBlockedBy: 'EVENT_STARTED', locksAt: '2026-04-09T12:00:00.000Z' }, AS_OF).find((check) => check.id === 'can-open'))
      .toEqual({ id: 'can-open', isMet: false, label: 'Already started' });
    expect(getContestReadinessChecks(event, { openBlockedBy: 'FIELD_NOT_DECIDED', locksAt: '2026-04-09T12:00:00.000Z' }, AS_OF).find((check) => check.id === 'can-open'))
      .toEqual({ id: 'can-open', isMet: false, label: 'Waiting for the games before it to decide its teams' });
    // A lock already past with nothing holding Open back is the API's call, not the page's.
    expect(getContestReadinessChecks(event, { openBlockedBy: null, locksAt: '2026-04-02T12:00:00.000Z' }, AS_OF).find((check) => check.id === 'can-open')?.isMet).toBe(true);
  });

  it.each([
    ['PICKS_NOT_TIERED', 'Waiting for every tier to be filled'],
    ['RULES_DO_NOT_FIT_TIERS', 'Picks per tier or scores that count are too high for the tiers. Edit the contest first.'],
  ] as const)('fails the can-open check and says why while the API answers %s, naming neither players nor teams', (openBlockedBy, label) => {
    expect(getContestReadinessChecks(buildSportEvent(), { openBlockedBy, locksAt: '2026-04-09T12:00:00.000Z' }, AS_OF).find((check) => check.id === 'can-open'))
      .toEqual({ id: 'can-open', isMet: false, label });
  });

  it('says the contest opens once the game time is set when the API gives it no lock yet', () => {
    expect(getContestReadinessChecks(buildSportEvent(), { openBlockedBy: null, locksAt: null }, AS_OF).find((check) => check.id === 'can-open'))
      .toEqual({ id: 'can-open', isMet: true, label: 'Opens once the game time is set' });
  });

  it.each([
    ['EVENT_NOT_RELEASED', 'Waiting for the event to be released'],
    ['FIELD_NOT_LOADED', 'Waiting for the field'],
  ] as const)('shows only the API\'s reason %s while it waits on the event or its field, judging neither from the event itself', (openBlockedBy, label) => {
    // The event read still says it is ready: the page goes by the API's openBlockedBy alone.
    const checks = getContestReadinessChecks(buildSportEvent(), { openBlockedBy, locksAt: '2026-04-09T12:00:00.000Z' }, AS_OF);
    expect(checks).toEqual([{ id: 'can-open', isMet: false, label }]);
  });

  it('names no tiers on a field not yet tiered', () => {
    const ready = getContestReadinessChecks(buildSportEvent({ tierCount: 0 }), CAN_OPEN, AS_OF);
    expect(ready.find((check) => check.id === 'field')).toMatchObject({ isMet: true, label: '89 golfers' });
  });

  it('counts the field the API counted in the sport\'s own word, one team in the singular', () => {
    const basketball = getContestReadinessChecks(buildSportEvent({ sport: 'BASKETBALL', participantCount: 1, tierCount: 0 }), CAN_OPEN, AS_OF);
    expect(basketball.find((check) => check.id === 'field')).toMatchObject({ isMet: true, label: '1 team' });
  });
});
