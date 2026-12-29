/**
 * A form's text field and the API judge a typed value the same way (#3162 D3).
 *
 * The API trims and lower-cases some request strings before it checks them (`x-transform`,
 * applied by core-api's Ajv plugin); the generated form schemas cannot carry that rewrite. A
 * form therefore trims every text input through `formText` and submits the trimmed value. For
 * every field of every web-used request schema that the API rewrites, this table types the
 * value with spaces around it, as only spaces, and in mixed case, and asserts:
 * - the form accepts exactly what the API accepts, and
 * - what the form submits is stored exactly as the typed value would have been.
 */
import { expect } from '@jest/globals';
import { z } from 'zod';
import '../../../packages/shared/dto';
import { registeredSchemas } from '../../../packages/shared/dto/schema-registry';
import * as generated from '../../../packages/contract/generated/hey-api/zod.gen';
import { zodToJsonSchema } from '../../../packages/shared/dto/json-schema';
import { buildTestFastify } from '../../support/test-fastify';
import { formText } from '../../../clients/poolmaster/src/features/shared/ui/form-text';

/** Each web-used request schema the API rewrites a string of, by its published name, with its generated twin. */
const SCHEMAS = [
  ['RegisterRequest', generated.zRegisterRequest],
  ['LoginRequest', generated.zLoginRequest],
  ['PasswordResetRequest', generated.zPasswordResetRequest],
  ['UpdateLeagueDetailsRequest', generated.zUpdateLeagueDetailsRequest],
  ['UpdateLeagueChampionshipSettingsRequest', generated.zUpdateLeagueChampionshipSettingsRequest],
  ['UserPreferencesUpdateRequest', generated.zUserPreferencesUpdateRequest],
  ['UserProfileUpdateRequest', generated.zUserProfileUpdateRequest],
  ['UpdateContestEntryRequest', generated.zUpdateContestEntryRequest],
  ['PlatformTierProfileWriteRequest', generated.zPlatformTierProfileWriteRequest],
  ['PlatformPricingProfileWriteRequest', generated.zPlatformPricingProfileWriteRequest],
  ['EmailConfig', generated.zEmailConfig],
  ['EmailRecipientPattern', generated.zEmailRecipientPattern],
] as const;

/** A value each field takes, written in mixed case. */
const VALID: Readonly<Partial<Record<string, string>>> = {
  username: 'DerekD',
  email: 'Derek@Example.COM',
  identifier: 'DerekD',
  timezone: 'America/New_York',
  locale: 'en-US',
  name: 'Saturday Pool',
  description: 'Every Saturday',
  cupName: 'Club Cup',
  firstName: 'Derek',
  lastName: 'Dorazio',
  code: 'SIX_TIERS',
  allowedRecipients: '@Example.com',
  EmailRecipientPattern: 'Derek@Example.com',
};

type Schema = z.core.$ZodType;

/** The API's own schema published under this component name, as its routes validate with it. */
function apiSchema(name: string): Schema {
  const published = registeredSchemas().find((registered) => registered.name === name);
  if (published === undefined) throw new Error(`No schema is published as ${name}.`);
  return published.schema;
}
type Field = [label: string, api: z.ZodString, made: Schema];

/** Whether the API rewrites this string before checking it (a Zod overwrite step). */
function rewrites(field: z.ZodString): boolean {
  return (field._zod.def.checks ?? []).some((check) => check._zod.def.check === 'overwrite');
}

/** The schema under optional, nullable and array wrappers. */
function inner(schema: Schema): Schema {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) return inner(schema.unwrap());
  if (schema instanceof z.ZodArray) return inner(schema.element);
  return schema;
}

/** Every rewritten string field of a schema, beside its generated twin. */
function rewrittenFields(label: string, hand: Schema, made: Schema): Field[] {
  const api = inner(hand);
  const generatedTwin = inner(made);
  if (api instanceof z.ZodUnion && generatedTwin instanceof z.ZodUnion) {
    const twins: ReadonlyArray<Schema | undefined> = generatedTwin.options;
    return api.options.flatMap((option, index) => {
      const twin = twins[index];
      return twin === undefined ? [] : rewrittenFields(`${label}|${index}`, option, twin);
    });
  }
  if (api instanceof z.ZodObject && generatedTwin instanceof z.ZodObject) {
    const madeShape: Record<string, Schema | undefined> = generatedTwin.shape;
    const apiShape: Record<string, Schema> = api.shape;
    return Object.entries(apiShape).flatMap(([key, field]) => {
      const twin = madeShape[key];
      return twin === undefined ? [] : rewrittenFields(`${label}.${key}`, field, twin);
    });
  }
  return api instanceof z.ZodString && rewrites(api) ? [[label, api, generatedTwin]] : [];
}

/** The API's verdict on each value: a route validating the field as every route does, echoing what it stored. */
type Verdict = { accepted: boolean; stored: unknown };
async function apiJudges(field: z.ZodString, values: readonly string[]): Promise<Verdict[]> {
  const app = buildTestFastify();
  app.post('/echo', {
    schema: { body: { type: 'object', properties: { value: zodToJsonSchema(field) }, required: ['value'] } },
    handler: (request) => request.body,
  });
  const verdicts = [];
  for (const value of values) {
    const response = await app.inject({ method: 'POST', url: '/echo', payload: { value } });
    const echoed = z.object({ value: z.string() }).safeParse(response.json());
    verdicts.push({ accepted: response.statusCode === 200, stored: echoed.success ? echoed.data.value : null });
  }
  await app.close();
  return verdicts;
}

const FIELDS = SCHEMAS.flatMap(([label, made]) => rewrittenFields(label, apiSchema(label), made));
const ROWS = FIELDS.flatMap(([label, hand, made]) => {
  const key = label.split('.').at(-1) ?? label;
  const valid = VALID[key] ?? VALID[label] ?? 'no sample';
  return [
    { label, hand, made, typed: `  ${valid} ` },
    { label, hand, made, typed: '   ' },
    { label, hand, made, typed: valid },
    { label, hand, made, typed: valid.toUpperCase() },
  ];
});

describe('a form text field judges a typed value as the API does', () => {
  it('has a sample value for every rewritten field', () => {
    expect(FIELDS.map(([label]) => label).filter((label) => (VALID[label.split('.').at(-1) ?? label] ?? VALID[label]) === undefined)).toEqual([]);
  });

  it('finds a rewritten string in each of the 12 web-used request schemas the API rewrites', () => {
    const schemasWithRewrites = new Set(FIELDS.map(([label]) => label.split(/[.|]/)[0]));
    expect([...schemasWithRewrites].sort()).toEqual(SCHEMAS.map(([label]) => label).sort());
  });

  it.each(ROWS.map((row) => [row.label, JSON.stringify(row.typed), row] as const))(
    '%s typed as %s: the form accepts it exactly when the API does, and submits a value the API stores the same',
    async (_label, _typed, { hand, made, typed }) => {
      // What a form does: trim through formText, then judge with the generated field.
      const sent = formText().parse(typed);
      const form = z.safeParse(made, sent);
      const [raw, submitted] = await apiJudges(hand, [typed, sent]) as [Verdict, Verdict];

      expect(form.success).toBe(raw.accepted);
      if (form.success) expect(submitted).toEqual(raw);
    },
  );

  it('accepts an email recipient pattern typed in mixed case and stores it lower-cased', async () => {
    const pattern = apiSchema('EmailRecipientPattern');
    if (!(pattern instanceof z.ZodString)) throw new Error('EmailRecipientPattern is published as a string.');
    expect(await apiJudges(pattern, ['Derek@Example.COM', '@Example.Com'])).toEqual([
      { accepted: true, stored: 'derek@example.com' },
      { accepted: true, stored: '@example.com' },
    ]);
  });
});
