import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { evaluateIdPathParameters } from './check-openapi-id-path-parameters.mjs';

const UUID = { type: 'string', format: 'uuid' };
const ME_OR_UUID = '^(me|[0-9a-f-]{36})$';
const exceptions = [{ parameter: 'userId', pattern: ME_OR_UUID, reason: 'Also takes `me`.' }];
const nonIds = [{ parameter: 'code', reason: 'An invite code.' }];

function spec(parameters) {
  return { paths: { '/api/v1/things/{id}': { get: { parameters: parameters.map(([name, schema]) => ({ in: 'path', name, required: true, schema })) } } } };
}

describe('OpenAPI id path parameters', () => {
  it('passes an id path parameter typed format uuid, and ignores parameters that are not ids', () => {
    assert.deepEqual(evaluateIdPathParameters(spec([['id', UUID], ['code', { type: 'string' }], ['year', { type: 'integer' }]]), [], nonIds), []);
  });

  it('flags an id path parameter typed a bare string, the shape that let a malformed id reach Prisma and answer 500', () => {
    const findings = evaluateIdPathParameters(spec([['id', UUID], ['squadId', { type: 'string' }]]), [], []);
    assert.equal(findings.length, 1);
    assert.match(findings[0].message, /`squadId` is not `format: uuid`/);
    assert.match(findings[0].location, /GET \/api\/v1\/things\/\{id\}$/);
  });

  it('passes a listed id parameter only while it carries the exact pattern its entry names', () => {
    assert.deepEqual(evaluateIdPathParameters(spec([['userId', { type: 'string', pattern: ME_OR_UUID }]]), exceptions, []), []);
    const loosened = evaluateIdPathParameters(spec([['userId', { type: 'string', pattern: '.*' }]]), exceptions, []);
    assert.ok(loosened.some((finding) => /does not carry the pattern/.test(finding.message)));
  });

  it('flags an exception that names no parameter in the API, or gives no reason', () => {
    const findings = evaluateIdPathParameters(spec([['id', UUID]]), [{ parameter: 'userId', pattern: ME_OR_UUID, reason: ' ' }], []);
    assert.deepEqual(findings.map((finding) => finding.message), [
      '`userId` gives no reason.',
      '`userId` names no path parameter carrying its pattern; remove the entry.',
    ]);
  });

  it('flags a bare string path parameter not named as an id and not listed, the way a user id named `uid` slipped past the naming rule', () => {
    const findings = evaluateIdPathParameters(spec([['id', UUID], ['uid', { type: 'string' }], ['code', { type: 'string' }], ['segment', { type: 'string', pattern: '^[a-z]+$' }]]), [], nonIds);
    assert.deepEqual(findings.map((finding) => finding.message.split('.')[0]), ['path parameter `uid` is a bare string']);
  });

  it('flags a listed non-id parameter that no bare string path parameter carries', () => {
    const findings = evaluateIdPathParameters(spec([['id', UUID]]), [], nonIds);
    assert.deepEqual(findings.map((finding) => finding.message), ['`code` names no bare string path parameter; remove the entry.']);
  });
});
