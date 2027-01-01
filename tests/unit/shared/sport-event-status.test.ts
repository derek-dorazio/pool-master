/**
 * The one home for what an event's status says (#1929): started, finished, not over, and whether
 * the event is past its contest cutoff. The server and the web both read these.
 */
import { describe, expect, it } from '@jest/globals';
import {
  CURRENT_SPORT_EVENT_STATUSES,
  FINISHED_SPORT_EVENT_STATUSES,
  hasSportEventStarted,
  isEventStanding,
  isSportEventRelease,
  isSportEventStatusFinished,
  NOT_OVER_SPORT_EVENT_STATUSES,
  slotsDueFirstByLeague,
  StartPrecision,
  SportEventStatus,
} from '@poolmaster/shared/domain';

const ALL = Object.values(SportEventStatus);

describe('sport event status sets', () => {
  it('counts an event under way, completed or cancelled as started, and a draft, scheduled or postponed one as not', () => {
    const startAhead = { startDate: new Date('2026-04-10T12:00:00.000Z') };
    const now = new Date('2026-04-01T12:00:00.000Z');
    expect(ALL.filter((status) => hasSportEventStarted({ status, ...startAhead }, now)).sort()).toEqual(['CANCELLED', 'COMPLETED', 'IN_PROGRESS']);
  });

  it('counts only completed and cancelled as finished', () => {
    expect(ALL.filter(isSportEventStatusFinished).sort()).toEqual(['CANCELLED', 'COMPLETED']);
    expect([...FINISHED_SPORT_EVENT_STATUSES].sort()).toEqual(['CANCELLED', 'COMPLETED']);
  });

  it('counts every status but completed and cancelled as not over, so the two sets split every status between them', () => {
    expect([...NOT_OVER_SPORT_EVENT_STATUSES].sort()).toEqual(['DRAFT', 'IN_PROGRESS', 'SCHEDULED']);
    expect([...NOT_OVER_SPORT_EVENT_STATUSES, ...FINISHED_SPORT_EVENT_STATUSES].sort()).toEqual([...ALL].sort());
  });
});

describe('released sport events', () => {
  it('counts only a scheduled event and one under way as current, so a draft and a finished event are neither built sets for nor summed as active', () => {
    expect([...CURRENT_SPORT_EVENT_STATUSES].sort()).toEqual(['IN_PROGRESS', 'SCHEDULED']);
  });

  it('counts a released event as standing while it is to play, under way or completed, and never a draft or a cancelled one, whose contests go live for nothing', () => {
    expect(ALL.filter((status) => isEventStanding({ status })).sort()).toEqual(['COMPLETED', 'IN_PROGRESS', 'SCHEDULED']);
  });

  it('calls only the move from draft to scheduled a release, not a draft cancelled or an event started', () => {
    const releases = ALL.flatMap((from) => ALL.filter((to) => isSportEventRelease({ from, to })).map((to) => [from, to]));
    expect(releases).toEqual([['DRAFT', 'SCHEDULED']]);
  });
});

describe('hasSportEventStarted', () => {
  const now = new Date('2026-04-01T12:00:00.000Z');
  const beforeStart = new Date('2026-04-10T12:00:00.000Z');

  it('is false for a draft or scheduled event whose start is still ahead', () => {
    expect(hasSportEventStarted({ status: 'SCHEDULED', startDate: beforeStart }, now)).toBe(false);
    expect(hasSportEventStarted({ status: 'DRAFT', startDate: beforeStart }, now)).toBe(false);
  });

  it('is true at the start time, and for an event in progress, completed or cancelled whatever its start', () => {
    expect(hasSportEventStarted({ status: 'SCHEDULED', startDate: now }, now)).toBe(true);
    expect(hasSportEventStarted({ status: 'IN_PROGRESS', startDate: beforeStart }, now)).toBe(true);
    expect(hasSportEventStarted({ status: 'COMPLETED', startDate: beforeStart }, now)).toBe(true);
    expect(hasSportEventStarted({ status: 'CANCELLED', startDate: beforeStart }, now)).toBe(true);
  });

  it('reads an ISO start date the way the web gets it the same as a Date', () => {
    expect(hasSportEventStarted({ status: 'SCHEDULED', startDate: '2026-04-01T11:59:00.000Z' }, now)).toBe(true);
    expect(hasSportEventStarted({ status: 'SCHEDULED', startDate: '2026-04-01T12:01:00.000Z' }, now)).toBe(false);
  });
});

describe('the Season slots due first in each league', () => {
  const NEW_YORK = 'America/New_York';
  const zoneOf = () => NEW_YORK;
  const timed = (sportLeagueId: string, startsAt: string) => ({ sportLeagueId, startsAt: new Date(startsAt), startsAtPrecision: StartPrecision.DATE_TIME });
  const dayOnly = (sportLeagueId: string, day: string) => ({ sportLeagueId, startsAt: new Date(`${day}T00:00:00Z`), startsAtPrecision: StartPrecision.DATE });

  it("puts a timed slot at 02:00 UTC ahead of a New York day-only slot that day, which is due at its local midnight, 04:00 UTC (#3537)", () => {
    const first = timed('L', '2027-05-03T02:00:00Z');

    expect(slotsDueFirstByLeague([dayOnly('L', '2027-05-03'), first], zoneOf)).toEqual([first]);
  });

  it('puts a New York day-only slot first when its local midnight comes before the next timed slot', () => {
    const first = dayOnly('L', '2027-05-03');

    expect(slotsDueFirstByLeague([timed('L', '2027-05-03T06:00:00Z'), first], zoneOf)).toEqual([first]);
  });

  it('keeps every slot due at the same first moment, and answers each league apart', () => {
    const tied = [timed('L', '2027-05-03T04:00:00Z'), dayOnly('L', '2027-05-03')];
    const other = timed('M', '2027-06-01T00:00:00Z');

    expect(slotsDueFirstByLeague([...tied, other, timed('M', '2027-06-02T00:00:00Z')], zoneOf)).toEqual([...tied, other]);
  });

  it('never puts first a slot with no posted start', () => {
    expect(slotsDueFirstByLeague([{ sportLeagueId: 'L', startsAt: null, startsAtPrecision: null }], zoneOf)).toEqual([]);
  });
});
