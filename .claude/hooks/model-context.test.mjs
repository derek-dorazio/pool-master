import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { conceptsFor, contextFor, modelsUsedBy, parseSchema } from './model-context.mjs';

const schema = `
/// A real event.
/// Definitive for: a sport event.
model SportEvent {
  id        String @id
  /// Null for a week event: its name is worked out when read.
  name      String?
  slots     SportEventSlot[]
  league    SportLeague @relation(fields: [leagueId], references: [id])
  leagueId  String
  @@map("sport_events")
}

/// One Season slot an event covers.
/// Definitive for: which Season slot an event covers.
model SportEventSlot {
  id      String @id
  event   SportEvent @relation(fields: [eventId], references: [id])
  eventId String
}

/// Definitive for: a real-world sport league.
model SportLeague {
  id     String @id
  events SportEvent[]
}
`;

const concepts = `# Concepts

## 1. The Entity Chain

### Seasons, phases and slots

An event covers one or more slots; a \`SportEvent\` is played in one Season.

### A league is a tenant

Nothing here names the model.

## 2. Vocabulary

| \`SportEvent\` | tournament | A real-world event in one Season | \`Contest\` |
| \`Contest\` | contest | One league's game | |

### Words that mean more than one thing

- **Event**: a \`SportEvent\`, which can cover several slots, and an event page, which is a
  curated public page; this section is longer than the one above, so it is not the one shown.
`;

describe('model context hook', () => {
  it('reads each model comment, its field comments and its links to other models from the schema', () => {
    const models = parseSchema(schema);
    const event = models.get('SportEvent');
    assert.deepEqual(event.doc, ['/// A real event.', '/// Definitive for: a sport event.']);
    assert.deepEqual(event.fields, [{ name: 'name', doc: ['/// Null for a week event: its name is worked out when read.'] }]);
    assert.deepEqual(event.relations.sort(), ['SportEventSlot', 'SportLeague']);
  });

  it('finds the models a file uses through any Prisma delegate call, most used first, and ignores other dotted calls', () => {
    const source = `
      await this.db.sportEventSlot.findMany({});
      await tx.sportEvent.update({});
      await prisma.sportEvent.findUnique({});
      list.sportEvent.push(1);
      await prisma.notAModel.findMany({});
    `;
    assert.deepEqual(modelsUsedBy(source, parseSchema(schema)), ['SportEvent', 'SportEventSlot']);
  });

  it("shows the model's vocabulary rows and only the smallest concepts section that names it, never the whole doc", () => {
    const text = conceptsFor(concepts, 'SportEvent');
    assert.match(text, /\| `SportEvent` \| tournament/);
    assert.match(text, /\*Seasons, phases and slots\*/);
    assert.doesNotMatch(text, /Words that mean more than one thing/);
    assert.doesNotMatch(text, /A league is a tenant/);
  });

  it("gives a used model's full comments and a linked model's Definitive for line, and quotes the Model-question rule", () => {
    const { text, shown } = contextFor({ sourceText: 'await prisma.sportEvent.findMany({})', schemaText: schema, conceptsText: concepts });
    assert.deepEqual(shown, ['SportEvent']);
    assert.match(text, /## SportEvent\n\/\/\/ A real event\./);
    assert.match(text, /name: Null for a week event/);
    assert.match(text, /SportLeague: Definitive for: a real-world sport league\./);
    assert.match(text, /Name the kind of every question/);
  });

  it('shows nothing for a file that uses no model, or whose models this session has already seen', () => {
    assert.equal(contextFor({ sourceText: 'const x = 1;', schemaText: schema, conceptsText: concepts }).text, '');
    const again = contextFor({ sourceText: 'await prisma.sportEvent.findMany({})', schemaText: schema, conceptsText: concepts, seen: new Set(['SportEvent']) });
    assert.equal(again.text, '');
  });
});
