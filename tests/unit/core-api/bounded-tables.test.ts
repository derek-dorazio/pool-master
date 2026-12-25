/**
 * The index check's bounded tables (#2825): read from each model's `/// Bounded:` line, by the
 * table the model maps to.
 */
import { boundedTablesOf } from '../../integration/bounded-tables';

const SCHEMA = `
/// One built sport.
/// Definitive for: a sport.
/// Bounded: one row a built sport.
model Sport {
  id String @id
  /// Bounded: a field's comment is not the model's.
  name String

  @@map("sports")
}

/// A member.
/// Definitive for: a member.

model User {
  id String @id

  @@map("users")
}

/// Bounded: a blank line keeps the block, as the schema docs read it.

model ChampionshipYear {
  id String @id
  @@map("championship_years")
}

/// Bounded: a model with no map is its own table name.
model Unmapped {
  id String @id
}
`;

describe('the tables a model declares bounded', () => {
  it('reads each model whose comment block has a Bounded line, by its mapped table, and no model without one', () => {
    expect([...boundedTablesOf(SCHEMA)].sort()).toEqual(['Unmapped', 'championship_years', 'sports']);
  });

  it('reads none from a schema with no Bounded line', () => {
    expect(boundedTablesOf('model Sport {\n  id String @id\n  @@map("sports")\n}\n').size).toBe(0);
  });
});
