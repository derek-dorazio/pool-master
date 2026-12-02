import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { compareWithBaseline, findDuplicateClaims, findProblems, findStaleComments, parseSchema, sourceLineProblem } from './check-schema-docs.mjs';

const schema = (body) => body.join('\n');

const documented = schema([
  '/// One Season of a sport league.',
  '/// Definitive for: a sport league\'s Season.',
  'model SportLeagueSeason {',
  '  id            String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid',
  '  /// Source: FK (SportLeague). Write: ONCE.',
  '  sportLeagueId String   @map("sport_league_id") @db.Uuid',
  '  /// The year the Season is known by.',
  '  /// Source: MIGRATION. Write: ONCE.',
  '  year          Int',
  '  createdAt     DateTime @default(now())',
  '  updatedAt     DateTime @updatedAt',
  '',
  '  sportLeague SportLeague @relation(fields: [sportLeagueId], references: [id])',
  '',
  '  /// One Season per year.',
  '  @@unique([sportLeagueId, year])',
  '}',
  'model SportLeague {',
  '  id String @id',
  '}',
]);

describe('check-schema-docs', () => {
  it('passes a documented model and skips its relation fields and bookkeeping columns', () => {
    const problems = findProblems(parseSchema(documented));
    assert.deepEqual(problems, [{ model: 'SportLeague', problem: 'has no `Definitive for:` line' }]);
  });

  it('reports a model without a Definitive for line and each field without a source line', () => {
    const problems = findProblems(parseSchema(schema([
      '/// A league.',
      'model League {',
      '  id   String @id',
      '  /// What members call it.',
      '  name String',
      '  plan PrismaLeaguePlan',
      '}',
    ])));
    assert.deepEqual(problems.map(({ model, field }) => `${model}.${field ?? ''}`), ['League.', 'League.name', 'League.plan']);
  });

  it('accepts several sources split on top-level bars, with a period inside a detail', () => {
    assert.equal(sourceLineProblem(['Source: FEED (balldontlie game.home_team_score) | ADMIN (test slots only). Write: SYNCED.']), null);
  });

  it('refuses a source or a write outside the vocabulary, and a line with no write', () => {
    assert.match(sourceLineProblem(['Source: DERIVED. Write: ONCE.']), /does not start with one of/);
    assert.match(sourceLineProblem(['Source: FEED. Write: SOMETIMES.']), /not one of/);
    assert.match(sourceLineProblem(['Source: FEED.']), /no `\. Write:/);
    assert.match(sourceLineProblem(['What it means.']), /has no `Source:/);
  });

  it('fails a missing line not listed by name, even when a listed line of the same model was documented in the same diff, and asks to drop a listed line no longer missing', () => {
    const problems = [{ model: 'League', field: 'newThing', problem: 'has no `Source:` line' }];
    const { unlisted, fixed } = compareWithBaseline(problems, new Set(['League.name']));
    assert.deepEqual(unlisted.map(({ field }) => field), ['newThing']);
    assert.deepEqual(fixed, ['League.name']);
  });

  it('keeps a model comment separated from its model by a blank line', () => {
    const models = parseSchema(schema([
      '/// A league.',
      '/// Definitive for: a league.',
      '',
      'model League {',
      '  id String @id',
      '}',
    ]));
    assert.deepEqual(findProblems(models), []);
  });

  it('fails two models claiming the same concept, and allows any number of none lines', () => {
    const models = parseSchema(schema([
      '/// Definitive for: a Season, with its dates.',
      'model Season {',
      '  id String @id',
      '}',
      '/// Definitive for: a season.',
      'model SeasonCopy {',
      '  id String @id',
      '}',
      '/// Definitive for: none, a log of Season changes.',
      'model SeasonLog {',
      '  id String @id',
      '}',
      '/// Definitive for: none, a provider mapping of a Season.',
      'model SeasonMapping {',
      '  id String @id',
      '}',
    ]));
    assert.deepEqual(findDuplicateClaims(models), [{ concept: 'a season', models: ['Season', 'SeasonCopy'] }]);
  });

  it('fails a field whose definition changed while its comment stayed the same, and passes when both changed or only alignment did', () => {
    const base = parseSchema(documented);
    const typeChanged = parseSchema(documented.replace('  year          Int', '  year          Int?'));
    assert.deepEqual(findStaleComments(base, typeChanged).map(({ key }) => key), ['SportLeagueSeason.year']);

    const both = parseSchema(documented.replace('  year          Int', '  year          Int?').replace('/// The year the Season is known by.', '/// The year the Season is known by; null until named.'));
    assert.deepEqual(findStaleComments(base, both), []);

    const realigned = parseSchema(documented.replace('  year          Int', '  year Int'));
    assert.deepEqual(findStaleComments(base, realigned), []);
  });
});
