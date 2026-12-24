import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

  it('prefers a section whose heading names the model over a shorter one that names it only in passing (#2859)', () => {
    const doc = [
      '### Contest',
      '',
      'A league\'s game on one or more events: who may enter, how it is scored and when it settles. Its entries are its squads\' picks, and its status moves through one owner.',
      '',
      '### Words that mean more than one thing',
      '',
      '- **Field**: a `Contest`\'s pickable rows.',
    ].join('\n');
    const text = conceptsFor(doc, 'Contest');
    assert.match(text, /^\*Contest\*:\nA league's game/);
    assert.doesNotMatch(text, /Words that mean more than one thing/);
  });

  it('falls back to the smallest section that names the model in passing when none is about it', () => {
    const doc = [
      '### Entries and picks',
      '',
      'What a squad picks.',
      '',
      '- A pick is in one `Contest`, and this section runs on a little longer than the other one does.',
      '',
      '### Squads',
      '',
      'A league member\'s team.',
      '',
      '- It enters a `Contest`.',
    ].join('\n');
    const text = conceptsFor(doc, 'Contest');
    assert.match(text, /^\*Squads\*:/);
    assert.doesNotMatch(text, /Entries and picks/);
  });

  it('cuts a text past the cap at the end of a whole paragraph or bullet, never mid-sentence (#2859)', () => {
    const paragraph = (n) => `Paragraph ${String(n)} about the \`Contest\` model, written out at length so that several of them run past the cap. ${'More words. '.repeat(12)}`;
    const doc = ['### Contest', '', ...Array.from({ length: 12 }, (_unused, n) => [paragraph(n + 1), '']).flat()].join('\n');
    const text = conceptsFor(doc, 'Contest');
    const [kept, note] = text.split('\n… (cut; read ');
    assert.ok(note?.startsWith('rules/domain-model-concepts.md *Contest*'));
    assert.ok(kept.length <= 1800);
    assert.match(kept, /More words\.$/);
    assert.doesNotMatch(kept, /Paragraph 12/);
  });

  it("ends every schema model's concepts text from the real doc on a whole sentence or row, with the named section's heading shown (#2859)", () => {
    const repoFile = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
    const realConcepts = repoFile('rules/domain-model-concepts.md');
    const modelNames = [...parseSchema(repoFile('packages/core-api/prisma/schema.prisma')).keys()];
    const broken = [];
    for (const modelName of modelNames) {
      const text = conceptsFor(realConcepts, modelName);
      const cut = text.match(/\n… \(cut; read \S+ \*(.+)\*\)$/);
      if (!cut) continue;
      const kept = text.slice(0, cut.index).trimEnd();
      if (cut[1] !== 'Vocabulary' && !kept.includes(`*${cut[1]}*:`)) broken.push(`${modelName}: section *${cut[1]}* not shown`);
      if (!/[.|:)!?]$/.test(kept)) broken.push(`${modelName}: ends mid-sentence "${kept.slice(-30)}"`);
    }
    assert.ok(modelNames.length > 100);
    assert.deepEqual(broken, []);
  });

  it('cuts rows alone past the cap at the end of a whole row (#2859)', () => {
    const row = (n) => `| \`Contest\` row ${String(n)} | ${'a long cell that runs on '.repeat(6)}|`;
    const doc = ['## Vocabulary', '', ...Array.from({ length: 20 }, (_unused, n) => row(n + 1))].join('\n');
    const [kept] = conceptsFor(doc, 'Contest').split('\n… (cut; read ');
    assert.ok(kept.length <= 1800);
    assert.match(kept, /\|$/);
    assert.doesNotMatch(kept, /row 20 /);
  });

  it('keeps the chosen section\'s heading and opening when the rows alone would fill the cap (#2859)', () => {
    const row = (n) => `| \`Contest\` row ${String(n)} | ${'a long cell that runs on '.repeat(6)}|`;
    const doc = ['## Vocabulary', '', ...Array.from({ length: 20 }, (_unused, n) => row(n + 1)), '', '### Contest', '', `A \`Contest\` is one game a league runs. ${'It has more to say. '.repeat(60)}`].join('\n');
    const [kept, note] = conceptsFor(doc, 'Contest').split('\n… (cut; read ');
    assert.ok(note?.startsWith('rules/domain-model-concepts.md *Contest*'));
    assert.ok(kept.length <= 1800);
    assert.match(kept, /\*Contest\*:\nA `Contest` is one game a league runs\./);
    assert.match(kept, /say\.$/);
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
