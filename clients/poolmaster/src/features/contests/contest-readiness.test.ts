import { describe, expect, it } from 'vitest';
import { formatEventStartsIn, formatTimeUntil, getContestReadinessChecks } from './contest-readiness';
import { buildSportEvent } from './test/contest-admin-fixtures';

const NOW = new Date('2026-04-03T12:00:00.000Z');

describe('contest readiness', () => {
  it('counts down to entry close in days and hours, then hours and minutes', () => {
    expect(formatTimeUntil('2026-04-06T02:30:00.000Z', NOW)).toBe('2d 14h');
    expect(formatTimeUntil('2026-04-03T17:20:00.000Z', NOW)).toBe('5h 20m');
    expect(formatTimeUntil('2026-04-03T12:12:00.000Z', NOW)).toBe('12m');
    expect(formatTimeUntil('2026-04-03T11:00:00.000Z', NOW)).toBe('Closed');
  });

  it('says when an event starts in whole days', () => {
    expect(formatEventStartsIn('2026-04-09T12:00:00.000Z', NOW)).toBe('in 6 days');
    expect(formatEventStartsIn('2026-04-04T09:00:00.000Z', NOW)).toBe('tomorrow');
  });

  const CAN_OPEN = { openBlockedBy: null, startsAt: '2026-04-09T12:00:00.000Z' } as const;

  it('passes every check for a released event with golfers and tiers whose contest can open, closing entries at the contest\'s own start', () => {
    const checks = getContestReadinessChecks(buildSportEvent({ startDate: '2026-04-01T12:00:00.000Z' }), CAN_OPEN, NOW);
    expect(checks.every((check) => check.isMet)).toBe(true);
    expect(checks.map((check) => check.label)).toEqual([
      'Event released',
      '89 golfers in 6 tiers',
      'Entries close in 6 days',
    ]);
  });

  it('fails the can-open check with the API\'s reason, and does not judge the start time itself', () => {
    const event = buildSportEvent();
    expect(getContestReadinessChecks(event, { openBlockedBy: 'EVENT_STARTED', startsAt: '2026-04-09T12:00:00.000Z' }, NOW).find((check) => check.id === 'can-open'))
      .toEqual({ id: 'can-open', isMet: false, label: 'Already started' });
    expect(getContestReadinessChecks(event, { openBlockedBy: 'FIELD_NOT_DECIDED', startsAt: '2026-04-09T12:00:00.000Z' }, NOW).find((check) => check.id === 'can-open'))
      .toEqual({ id: 'can-open', isMet: false, label: 'Waiting for the games before it to decide its teams' });
    // A start already past with nothing holding Open back is the API's call, not the page's.
    expect(getContestReadinessChecks(event, { openBlockedBy: null, startsAt: '2026-04-02T12:00:00.000Z' }, NOW).find((check) => check.id === 'can-open')?.isMet).toBe(true);
  });

  it('says entries close at the first game when the contest has no start yet', () => {
    expect(getContestReadinessChecks(buildSportEvent(), { openBlockedBy: null, startsAt: null }, NOW).find((check) => check.id === 'can-open'))
      .toEqual({ id: 'can-open', isMet: true, label: 'Entries close at its first game' });
  });

  it('fails the release and field checks exactly when the API gives those reasons, and names no tiers on a field not yet tiered', () => {
    const notReady = getContestReadinessChecks(buildSportEvent({
      participantCount: 0,
      readinessStatus: 'NOT_RELEASED',
      readinessReasons: ['EVENT_NOT_RELEASED', 'FIELD_NOT_LOADED'],
      contestEligible: false,
    }), CAN_OPEN, NOW);
    expect(notReady.find((check) => check.id === 'released')).toEqual({ id: 'released', isMet: false, label: 'Event not released yet' });
    expect(notReady.find((check) => check.id === 'field')).toMatchObject({ isMet: false, label: 'No golfers loaded yet' });
    const ready = getContestReadinessChecks(buildSportEvent({ tierCount: 0 }), CAN_OPEN, NOW);
    expect(ready.find((check) => check.id === 'field')).toMatchObject({ isMet: true, label: '89 golfers' });
  });

  it('counts the field the API counted in the sport\'s own word, one team in the singular', () => {
    const basketball = getContestReadinessChecks(buildSportEvent({ sport: 'BASKETBALL', participantCount: 1, tierCount: 0 }), CAN_OPEN, NOW);
    expect(basketball.find((check) => check.id === 'field')).toMatchObject({ isMet: true, label: '1 team' });
  });
});
