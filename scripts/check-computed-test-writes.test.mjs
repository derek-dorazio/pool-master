import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { findComputedWrites, readComputedColumns } from './check-computed-test-writes.mjs';

const schema = `
model SportEventRoundMatch {
  id String @id
  /// Source: COMPUTED (\`seeded-bracket.ts\`, from the bracket seats) | ADMIN (a test bracket). Write: ONCE.
  seedGroupId String?
  seedGroup SeedGroup? @relation(fields: [seedGroupId], references: [id])
  /// Source: ADMIN. Write: ONCE.
  label String
  games SportEventRoundMatchGame[]
}

model SportEventRoundMatchGame {
  id String @id
  /// Source: COMPUTED (\`gameOutcome\`). Write: UPDATED.
  outcome String?
}

model SeedGroup {
  id String @id
}
`;
const models = readComputedColumns(schema);

describe('readComputedColumns', () => {
  it('reads a column whose sources include COMPUTED, and the relation its foreign key backs', () => {
    assert.deepEqual([...models.get('sportEventRoundMatch').computed].sort(), ['seedGroup', 'seedGroupId']);
  });
});

describe('findComputedWrites', () => {
  it('finds a fixture that hand-sets a computed column, as the #2749 test data set the match conference', () => {
    const findings = findComputedWrites('await prisma.sportEventRoundMatch.create({ data: { label: "x", seedGroupId: afc.id } });', 't.ts', models);
    assert.deepEqual(findings.map((f) => f.field), ['seedGroupId']);
  });

  it('finds a computed column set through its relation, an upsert, or a nested create', () => {
    const code = `
      await db.sportEventRoundMatch.upsert({ where: { id }, create: { seedGroup: { connect: { id } } }, update: {} });
      await db.sportEventRoundMatch.create({ data: { label: "x", games: { create: [{ outcome: "WON" }] } } });`;
    assert.deepEqual(findComputedWrites(code, 't.ts', models).map((f) => f.field), ['seedGroup', 'outcome']);
  });

  it('leaves inputs alone: a fixture that sets only non-computed columns has no finding', () => {
    assert.deepEqual(findComputedWrites('await prisma.sportEventRoundMatch.create({ data: { label: "x" } });', 't.ts', models), []);
  });

  it('accepts a marked write with its reason, and flags a marker with none', () => {
    const marked = findComputedWrites('// poolmaster-allow-computed-write: the bracket code has no input for a test bracket\nawait prisma.sportEventRoundMatch.create({ data: {\nseedGroupId: g } });', 't.ts', models);
    assert.equal(marked[0].marked, false);
    const sameLine = findComputedWrites('await prisma.sportEventRoundMatch.create({ data: {\n// poolmaster-allow-computed-write: no input exists for a test bracket\nseedGroupId: g } });', 't.ts', models);
    assert.equal(sameLine[0].marked, true);
    const unreasoned = findComputedWrites('await prisma.sportEventRoundMatch.create({ data: {\n// poolmaster-allow-computed-write:\nseedGroupId: g } });', 't.ts', models);
    assert.equal(unreasoned[0].unreasoned, true);
  });
});
