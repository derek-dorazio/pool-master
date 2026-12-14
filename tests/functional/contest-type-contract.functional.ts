import { randomUUID } from 'node:crypto';
import { listContestConfigTemplates } from '@poolmaster/shared/generated/hey-api';
import { ContestType } from '@poolmaster/shared/domain';
import { ContestConfigTemplateListResponseSchema } from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { seededSportLeagueId } from '../support/contest-setups';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';

// The selection type is the contest type (#2192): requests and responses name it `contestType`,
// and a request still sending the old `selectionType` is refused before it reaches the service.

const RUN = `contest-type-${Date.now()}`;

afterAll(async () => {
  await cleanupFunctionalData();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: the contest type is named contestType on the wire', () => {
  it('answers each template with its contestType and no selectionType, and refuses a create that sends selectionType instead of contestType with a 400', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Type Setter', leagueName: `Types ${RUN}` });
    const c = commissioner.client;
    // The seeded PGA Tour, which has active templates; a golf league another test made may sort first.
    const sportLeagueId = await seededSportLeagueId(getFunctionalPrisma(), 'GOLF', 'PGA TOUR');

    const listed = await listContestConfigTemplates({ throwOnError: false, client: c, query: { sportLeagueId } });
    expect(listed.response?.status).toBe(200);
    const templates = expectMatchesSchema(ContestConfigTemplateListResponseSchema, listed.data).templates;
    expect(templates.length).toBeGreaterThan(0);
    for (const template of templates) {
      expect(Object.values(ContestType)).toContain(template.contestType);
      expect(template).not.toHaveProperty('selectionType');
    }

    const template = expectDefined(templates[0]);
    const oldName = await c.post({
      throwOnError: false,
      url: '/api/v1/leagues/{id}/contests/',
      path: { id: league.id },
      body: { name: `Old name ${RUN}`, sportEventIds: [randomUUID()], selectionType: template.contestType, templateId: template.id },
      headers: { 'Content-Type': 'application/json' },
    });
    expectFunctionalError(oldName, { status: 400, code: 'FST_ERR_VALIDATION' });
  });
});
