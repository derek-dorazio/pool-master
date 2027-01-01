import { expect } from '@jest/globals';
import type { ContestSetupRepository, EventPageRepository, EventPageRow, SportLeagueAddress } from '@poolmaster/shared/db';
import { ContestType, Sport, TemplateCoverageMode, type ContestConfigTemplate } from '@poolmaster/shared/domain';
import { EventPageReader } from '../../../packages/core-api/src/modules/event-pages/event-page-reader';
import { TEST_SCORING } from '../../support/scoring-fixtures';
import { withTypeDefinition } from '../../support/contest-type-definitions';

// The event pages joined to the leagues and contest setups they name (#3999). What each owner's
// read answers is asserted against Postgres in event-pages.integration and profile-uses.integration.

const NFL: SportLeagueAddress = { name: 'NFL', sport: Sport.FOOTBALL, sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl' };
const PGA: SportLeagueAddress = { name: 'PGA Tour', sport: Sport.GOLF, sportUrlSegment: 'golf', sportLeagueUrlSegment: 'pga' };

const SUPER_BOWL: EventPageRow = { id: 'sb', urlSegment: 'super-bowl', displayOrder: 1, isActive: true, redirectTo: null, sportLeagueId: 'league-nfl', sportLeagueCompetitionSlotId: 'slot-sb' };
const MASTERS: EventPageRow = { id: 'masters', urlSegment: 'the-masters', displayOrder: 1, isActive: true, redirectTo: null, sportLeagueId: 'league-pga', sportLeagueCompetitionSlotId: 'slot-masters' };

const STAMP = new Date('2027-01-01T00:00:00.000Z');

/** A squares setup with this id. */
function setup(id: string): ContestConfigTemplate {
  return withTypeDefinition({
    id, sportLeagueId: 'league-nfl', coverageMode: TemplateCoverageMode.ONE_SLOT, tiebreaker: null, scoring: TEST_SCORING, slots: [], contestType: ContestType.SQUARES, templateKey: id, name: id, description: id,
    sortOrder: 1, isDefault: true, active: true, rules: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }, maxEntriesPerSquad: null, createdAt: STAMP, updatedAt: STAMP,
  });
}

function build(rows: Partial<EventPageRepository>, leagues: Record<string, SportLeagueAddress> = { 'league-nfl': NFL, 'league-pga': PGA }) {
  const pages: EventPageRepository = { findByUrlSegments: async () => null, findActive: async () => [], findActiveOfEvents: async () => [], findOffers: async () => [], countOfSportLeague: async () => 0, ...rows };
  const findAddresses = jest.fn(async (ids: readonly string[]) => new Map(Object.entries(leagues).filter(([id]) => ids.includes(id))));
  const findByIds = jest.fn<ReturnType<ContestSetupRepository['findSetupsByIds']>, [readonly string[]]>(async (ids) => [...ids].reverse().map(setup));
  return { findAddresses, findByIds, reader: new EventPageReader({ pages, sportLeagues: { findAddresses }, templates: { findSetupsByIds: findByIds } }) };
}

describe('EventPageReader', () => {
  it('gives each active page its own league\'s address and name, in the order read, asking for the leagues once', async () => {
    const { reader, findAddresses } = build({ findActive: async () => [MASTERS, SUPER_BOWL] });

    const pages = await reader.findActive();

    expect(pages).toEqual([
      { id: 'masters', sport: 'GOLF', sportUrlSegment: 'golf', sportLeagueUrlSegment: 'pga', urlSegment: 'the-masters', displayOrder: 1, isActive: true, redirectTo: null, sportLeagueId: 'league-pga', sportLeagueName: 'PGA Tour', sportLeagueCompetitionSlotId: 'slot-masters' },
      { id: 'sb', sport: 'FOOTBALL', sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'super-bowl', displayOrder: 1, isActive: true, redirectTo: null, sportLeagueId: 'league-nfl', sportLeagueName: 'NFL', sportLeagueCompetitionSlotId: 'slot-sb' },
    ]);
    expect(findAddresses).toHaveBeenCalledTimes(1);
  });

  it('gives the pages of the events asked about their addresses, sending the events on as asked', async () => {
    const findActiveOfEvents = jest.fn<ReturnType<EventPageRepository['findActiveOfEvents']>, [readonly string[]]>(async () => [MASTERS]);
    const { reader } = build({ findActiveOfEvents });

    const pages = await reader.findActiveOfEvents(['event-masters']);

    expect(findActiveOfEvents).toHaveBeenCalledWith(['event-masters']);
    expect(pages).toMatchObject([{ id: 'masters', sportUrlSegment: 'golf', sportLeagueUrlSegment: 'pga', sportLeagueName: 'PGA Tour' }]);
  });

  it('gives a retired page the address of the page it redirects to, by that page\'s own league', async () => {
    const retired: EventPageRow = { ...SUPER_BOWL, isActive: false, redirectTo: { urlSegment: 'the-masters', sportLeagueId: 'league-pga' } };
    const { reader } = build({ findByUrlSegments: async () => retired });

    const page = await reader.findByUrlSegments({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'super-bowl' });

    expect(page).toMatchObject({ sportLeagueUrlSegment: 'nfl', redirectTo: { sport: 'GOLF', sportUrlSegment: 'golf', sportLeagueUrlSegment: 'pga', urlSegment: 'the-masters' } });
  });

  it('answers null for an address with no page, asking nothing of the leagues', async () => {
    const { reader, findAddresses } = build({});

    await expect(reader.findByUrlSegments({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'missing' })).resolves.toBeNull();
    expect(findAddresses).not.toHaveBeenCalled();
  });

  it('keeps the offers in the pages\' order, each with the setup it names, whatever order the setups come in', async () => {
    const offer = (id: string, templateId: string, sortOrder: number) => ({ id, eventPageId: 'sb', templateId, sortOrder, isPrimary: sortOrder === 1 });
    const { reader, findByIds } = build({ findOffers: async () => [offer('one', 'squares', 1), offer('two', 'bracket', 2)] });

    const offers = await reader.findOffers(['sb']);

    expect(offers.map(({ id, isPrimary, template }) => [id, isPrimary, template.id])).toEqual([['one', true, 'squares'], ['two', false, 'bracket']]);
    expect(findByIds).toHaveBeenCalledTimes(1);
  });

  it('fails, rather than show a page with no address, when the league a page names is not among the answers', async () => {
    const { reader } = build({ findActive: async () => [SUPER_BOWL] }, {});

    await expect(reader.findActive()).rejects.toThrow('The sport league league-nfl an event page names was not found.');
  });
});
