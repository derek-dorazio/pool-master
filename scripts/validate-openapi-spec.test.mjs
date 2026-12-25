import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { findIncompleteOperations, successResponseGaps } from './validate-openapi-spec.mjs';

const json = { content: { 'application/json': { schema: { $ref: '#/components/schemas/Thing' } } } };

describe('validate-openapi-spec: success responses', () => {
  it('refuses an operation that answers only errors, naming the missing success response', () => {
    assert.deepEqual(successResponseGaps({ 401: json, 404: json }), ['a success (2xx) response']);
  });

  it('refuses an operation with no responses at all', () => {
    assert.deepEqual(successResponseGaps(undefined), ['a success (2xx) response']);
  });

  it('refuses a 200 that publishes no JSON content', () => {
    assert.deepEqual(successResponseGaps({ 200: { description: 'ok' } }), ['JSON content on its 200 response']);
  });

  it('passes a 204 with no content', () => {
    assert.deepEqual(successResponseGaps({ 204: { description: 'gone' }, 404: json }), []);
  });

  it('passes a 201 with JSON content', () => {
    assert.deepEqual(successResponseGaps({ 201: json, 422: json }), []);
  });
});

describe('validate-openapi-spec: operations', () => {
  it('names each operation that misses an id, a summary, tags or a success response, and passes a complete one', () => {
    const spec = {
      paths: {
        '/health': { get: { responses: { 429: json } } },
        '/things': { post: { operationId: 'createThing', summary: 'Create a thing', tags: ['Things'], responses: { 201: json } } },
      },
    };
    assert.deepEqual(findIncompleteOperations(spec), [
      { operation: 'GET /health', missing: ['operationId', 'summary', 'tags', 'a success (2xx) response'] },
    ]);
  });
});
