import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { compareWithBaseline, countPerModel, findProblems, findStaleComments, parseSchema, sourceLineProblem } from './check-schema-docs.mjs';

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

  it('fails a model lacking more lines than its baseline entry, and asks to lower an entry it no longer needs', () => {
    const { over, under } = compareWithBaseline({ League: 3, NewModel: 2 }, { League: 3, Squad: 4 });
    assert.deepEqual(over, [{ name: 'NewModel', now: 2, allowed: 0 }]);
    assert.deepEqual(under, [{ name: 'Squad', now: 0, allowed: 4 }]);
  });

  it('counts missing lines per model', () => {
    assert.deepEqual(countPerModel([{ model: 'A' }, { model: 'A', field: 'x' }, { model: 'B', field: 'y' }]), { A: 2, B: 1 });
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
