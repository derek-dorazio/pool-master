import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  evaluateContractVerification,
  findCheckedSchemas,
  readResponseSchemaNames,
} from './check-contract-verification.mjs';

const dtoFile = `
export const SportEventScheduleResponseSchema = z.object({ matches: z.array(MatchSchema) });
export const SportEventRoundMatchResponseSchema = z.object({ match: MatchSchema });
export const LoadSportEventBracketRequestSchema = z.object({ matches: z.array(MatchSchema) });
const InternalResponseSchema = z.object({});
`;

const schemas = readResponseSchemaNames(dtoFile).map((name) => ({ name, file: 'packages/shared/dto/bracket.dto.ts' }));

describe('check-contract-verification', () => {
  it('reads only the exported response schemas, not request or unexported ones', () => {
    assert.deepEqual(schemas.map((schema) => schema.name), ['SportEventScheduleResponseSchema', 'SportEventRoundMatchResponseSchema']);
  });

  it('counts a safeParse, a parse or an expectMatchesSchema call as a check, and an import alone as none', () => {
    const names = ['SportEventScheduleResponseSchema', 'SportEventRoundMatchResponseSchema'];
    assert.deepEqual([...findCheckedSchemas(names, ['expect(SportEventScheduleResponseSchema.safeParse(res.json()).success).toBe(true);'])], ['SportEventScheduleResponseSchema']);
    assert.deepEqual([...findCheckedSchemas(names, ['const board = SportEventRoundMatchResponseSchema.parse(body);'])], ['SportEventRoundMatchResponseSchema']);
    assert.deepEqual([...findCheckedSchemas(names, ['expectMatchesSchema(\n  SportEventRoundMatchResponseSchema,\n  moved.data)'])], ['SportEventRoundMatchResponseSchema']);
    assert.deepEqual([...findCheckedSchemas(names, ["import { SportEventScheduleResponseSchema } from '@poolmaster/shared/dto';"])], []);
  });

  it('does not count a check of a schema whose name merely ends the same way', () => {
    assert.deepEqual([...findCheckedSchemas(['MatchResponseSchema'], ['SportEventRoundMatchResponseSchema.safeParse(body)'])], []);
  });

  it('fails a response schema that no test checks', () => {
    const findings = evaluateContractVerification({ schemas, checked: new Set(['SportEventScheduleResponseSchema']) });
    assert.equal(findings.length, 1);
    assert.match(findings[0].message, /SportEventRoundMatchResponseSchema is never checked/);
  });

  it('passes when every schema is checked', () => {
    const findings = evaluateContractVerification({ schemas, checked: new Set(['SportEventScheduleResponseSchema', 'SportEventRoundMatchResponseSchema']) });
    assert.deepEqual(findings, []);
  });

  it('counts a 200 body parsed by okBody as the schema\'s check', () => {
    assert.deepEqual([...findCheckedSchemas(['LeagueMembersResponseSchema'], ['okBody(response, LeagueMembersResponseSchema).members'])], ['LeagueMembersResponseSchema']);
  });
});
