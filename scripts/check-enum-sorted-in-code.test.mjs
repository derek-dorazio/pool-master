import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { findSqlOrderingOnSortedInCodeEnums, readSchema } from './check-enum-sorted-in-code.mjs';

const SCHEMA = `
enum PrismaParticipantStatus {
  ACTIVE
  WITHDRAWN
}

enum PrismaSportEventStatus {
  DRAFT
  SCHEDULED
}

model SportEventParticipant {
  id          String                  @id
  status      PrismaParticipantStatus @default(ACTIVE)
  seedNumber  Int?
  sportEvent  SportEvent              @relation(fields: [sportEventId], references: [id])
  sportEventId String
}

model SportEvent {
  id           String                  @id
  status       PrismaSportEventStatus
  startDate    DateTime
  participants SportEventParticipant[]
}
`;

const schema = readSchema(SCHEMA, ['PrismaParticipantStatus']);

function findings(source) {
  return findSqlOrderingOnSortedInCodeEnums([{ path: 'repo.ts', text: source }], schema).map(({ line, model, field }) => ({ line, model, field }));
}

describe('check-enum-sorted-in-code (#1846)', () => {
  it('flags an orderBy on a column whose enum is listed as sorted in code', () => {
    const source = "const rows = await db.sportEventParticipant.findMany({\n  orderBy: { status: 'asc' },\n});";
    assert.deepEqual(findings(source), [{ line: 2, model: 'SportEventParticipant', field: 'status' }]);
  });

  it('flags the listed column inside an orderBy array and inside a nested include of the related model', () => {
    const inArray = "await db.sportEventParticipant.findMany({ orderBy: [{ seedNumber: 'asc' }, { status: 'desc' }] });";
    assert.equal(findings(inArray).length, 1);
    const nested = "await db.sportEvent.findMany({ include: { participants: { orderBy: { status: 'asc' } } } });";
    assert.deepEqual(findings(nested), [{ line: 1, model: 'SportEventParticipant', field: 'status' }]);
  });

  it('flags the listed column reached through a relation inside orderBy', () => {
    const source = "await prisma.sportEvent.findMany({ orderBy: { participants: { _count: 'asc' } } });\nawait prisma.sportEventParticipant.findMany({ orderBy: { sportEvent: { status: 'asc' } } });";
    assert.deepEqual(findings(source), []);
    const throughRelation = "await prisma.someThing.findMany({ orderBy: { participant: { status: 'asc' } } });";
    assert.equal(findings(throughRelation).length, 1, 'an unknown model is checked against every listed column name');
  });

  it('reads an order declared as a constant, whether its type names the model or the call does', () => {
    const typed = "const ORDER: Prisma.SportEventParticipantOrderByWithRelationInput[] = [{ status: 'asc' }];\nfunction read() { return 1; }";
    assert.deepEqual(findings(typed), [{ line: 1, model: 'SportEventParticipant', field: 'status' }]);
    const used = "const ORDER = [{ status: 'asc' as const }];\nawait db.sportEventParticipant.findMany({ orderBy: ORDER });";
    assert.deepEqual(findings(used), [{ line: 2, model: 'SportEventParticipant', field: 'status' }]);
    const spread = "const ORDER = [{ status: 'asc' as const }];\nawait db.sportEventParticipant.findMany({ orderBy: [{ id: 'asc' }, ...ORDER] });";
    assert.deepEqual(findings(spread), [{ line: 2, model: 'SportEventParticipant', field: 'status' }]);
  });

  it('passes an orderBy on a column that is not an enum, and on an enum whose database order matches', () => {
    assert.deepEqual(findings("await db.sportEventParticipant.findMany({ orderBy: [{ seedNumber: 'asc' }, { id: 'asc' }] });"), []);
    assert.deepEqual(findings("await db.sportEvent.findMany({ orderBy: { status: 'asc' } });"), []);
  });

  it('passes a column of the same name on a model whose enum is not listed, even when the call names that model', () => {
    const source = "const ORDER: Prisma.SportEventOrderByWithRelationInput = { status: 'asc' };";
    assert.deepEqual(findings(source), []);
  });

  it('refuses an order it cannot read, so a query never escapes the check', () => {
    const source = "await db.sportEventParticipant.findMany({ orderBy: orderFromSomewhere() });";
    assert.deepEqual(findings(source), [{ line: 1, model: 'SportEventParticipant', field: '(unreadable order)' }]);
  });
});
