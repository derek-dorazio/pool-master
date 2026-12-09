/**
 * #2863 — every id in a route path is checked before the route runs. A path parameter named `id`
 * or `…Id` that is not a UUID answers 400 FST_ERR_VALIDATION naming that parameter, never a
 * Prisma "Error creating UUID" 500 from the first query that reads it.
 *
 * The table is built from the generated API (`packages/shared/generated/openapi.json`), so a route
 * added later is covered without being listed. Each id is tried alone, with every other path
 * parameter valid, so one route's checked id cannot hide another's unchecked one. The caller is a
 * root admin, whom no access gate stops before validation.
 */
import { randomUUID } from 'node:crypto';
import { cleanupTestData, createTestUser, getApp, setupIntegrationTests, teardownIntegrationTests, withoutJsonBodyHeaders, type TestUserResult } from '../helpers';
import { isIdPathParameter } from '../../../packages/core-api/src/plugins/id-path-parameters';
import { HTTP_METHODS, readOpenApiDocument, type OpenApiParameter as Parameter } from '../../support/openapi-document';

// No mocks.

const METHODS = HTTP_METHODS;

/** A value the parameter's own schema accepts, for the path parameters that are not ids. */
function validValue(parameter: Parameter): string {
  const schema = parameter.schema ?? {};
  if (schema.enum !== undefined && schema.enum.length > 0) return String(schema.enum[0]);
  if (schema.type === 'integer' || schema.type === 'number') return String(schema.minimum ?? 1);
  return 'sample';
}

type Case = { name: string; method: Uppercase<(typeof METHODS)[number]>; url: string; parameter: string };

function idCases(): Case[] {
  const { paths } = readOpenApiDocument();
  return Object.entries(paths).flatMap(([path, operations]) => METHODS.flatMap((method) => {
    const operation = operations[method];
    const pathParameters = (operation?.parameters ?? []).filter((parameter) => parameter.in === 'path');
    return pathParameters.filter((parameter) => isIdPathParameter(parameter.name)).map((malformed) => {
      const url = pathParameters.reduce((built, parameter) => built.replace(`{${parameter.name}}`, encodeURIComponent(
        parameter === malformed ? 'not-a-uuid' : isIdPathParameter(parameter.name) ? randomUUID() : validValue(parameter),
      )), path);
      return {
        name: `${method.toUpperCase()} ${path} (${operation?.operationId ?? '?'}) with ${malformed.name}=not-a-uuid`,
        method: method.toUpperCase() as Case['method'],
        url,
        parameter: malformed.name,
      };
    });
  }));
}

const CASES = idCases();
let rootAdmin: TestUserResult;

beforeAll(async () => {
  await setupIntegrationTests();
  await cleanupTestData();
  rootAdmin = await createTestUser({ isRootAdmin: true });
}, 120_000);

afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('route path ids: a malformed id is refused before the route runs', () => {
  test('the table holds every id path parameter in the API', () => {
    expect(CASES.length).toBeGreaterThanOrEqual(250);
  });

  test.each(CASES)('$name answers 400 FST_ERR_VALIDATION naming the id', async ({ method, url, parameter }) => {
    const response = await getApp().inject({ method, url, headers: withoutJsonBodyHeaders(rootAdmin.headers) });

    const body = response.json<{ error?: { code?: unknown; details?: readonly { instancePath?: string }[] } }>();
    expect({
      status: response.statusCode,
      code: body.error?.code,
      refused: (body.error?.details ?? []).map((detail) => detail.instancePath),
    }).toEqual({ status: 400, code: 'FST_ERR_VALIDATION', refused: [`/${parameter}`] });
  });
});
