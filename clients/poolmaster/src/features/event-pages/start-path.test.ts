import { describe, expect, it } from 'vitest';
import { offerFixture } from './test/event-page-fixtures';
import { buildStartDestination, buildStartPath, parseStartRequest, parseStartReturnPath } from './start-path';

const REQUEST = { sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend', templateId: 'template-1' };

describe('Start paths', () => {
  it('reads back the page and setup a start path names, and nothing from a path missing its sport, league or page', () => {
    expect(parseStartRequest(buildStartPath(REQUEST).split('?')[1])).toEqual(REQUEST);
    expect(parseStartReturnPath(buildStartPath({ ...REQUEST, templateId: null }))).toEqual({ ...REQUEST, templateId: null });
    expect(parseStartRequest('sport=football&page=championship-weekend')).toEqual({ ...REQUEST, sportLeagueUrlSegment: null, templateId: null });
    expect(parseStartRequest('sport=football&league=&page=championship-weekend')).toBeNull();
    expect(parseStartRequest('sport=football')).toBeNull();
    expect(parseStartRequest('page=championship-weekend')).toBeNull();
    expect(parseStartReturnPath('/invite/ABC?sport=football&page=x')).toBeNull();
  });

  it('sends an open offer to Create contest on its next slot, naming both the slot and its event, and one not yet open to the league home', () => {
    const bracket = offerFixture('nfl-bracket', { nextSlot: { seasonSlotId: 'season-slot-9', sportEventId: 'event-9', name: 'NFL Playoffs', weekName: null, championshipYear: 2027, startDate: '2027-01-09T18:00:00.000Z', endDate: null, hasStarted: false } });

    expect(buildStartDestination('BIGDAWGS', REQUEST, bracket))
      .toBe(`/league/BIGDAWGS/admin/contests/new/event-9?template=${bracket.template.id}&slot=season-slot-9`);
    expect(buildStartDestination('BIGDAWGS', REQUEST, { ...bracket, state: 'NOT_YET', setUpRefusal: 'NOT_OPEN_YET' }))
      .toBe('/league/BIGDAWGS?sport=football&league=nfl&page=championship-weekend&template=template-1');
    expect(buildStartDestination('BIGDAWGS', { ...REQUEST, templateId: null }, null)).toBe('/league/BIGDAWGS');
  });
});
