import { describe, expect, it } from 'vitest';
import {
  formatSportEventStatus,
} from './sport-admin-utils';

// plans/124 §6.3/§6.4 — pure helpers backing the golf admin keystone screens (pool-master-3dg).

describe('pool-master-3dg sport-admin-utils: status formatting', () => {
  it('an event status reads its display string, sentence case like every other status', () => {
    expect(formatSportEventStatus('IN_PROGRESS')).toBe('In progress');
    expect(formatSportEventStatus('SCHEDULED')).toBe('Scheduled');
  });
});
