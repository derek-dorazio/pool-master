import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import ts from 'typescript';

import { answerUsesReport, collectAnswerUses, showAnswerUses, summarizeAnswerUses } from './answer-uses.mjs';
import { findFirstWithoutOrder } from './find-first.mjs';
import { findForeignJoins, foreignJoinsReport, modelsWithNoOwner, readModelOwners, readRelations } from './foreign-joins.mjs';
import { findMultiWrites, WRITE_VERB } from './multi-writes.mjs';
import { collectPortCalls, portCallsReport, summarize } from './port-calls.mjs';
import { isTestPath } from './program.mjs';
import { collectPurposeNotes, purposeNotesReport, sameAnswerGroups } from './purpose-notes.mjs';

/** A program of virtual files under `/repo`, with the standard library. */
function programOf(files) {
  const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, noEmit: true };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version) => (name in files ? ts.createSourceFile(name, files[name], version, true) : getSourceFile(name, version));
  host.fileExists = ((exists) => (name) => name in files || exists(name))(host.fileExists.bind(host));
  host.readFile = ((read) => (name) => files[name] ?? read(name))(host.readFile.bind(host));
  host.directoryExists = ((exists) => (name) => name.startsWith('/repo') || (exists ? exists(name) : false))(host.directoryExists?.bind(host));
  return ts.createProgram(Object.keys(files), options, host);
}

const PORT = '/repo/packages/shared/db/thing-ports.ts';
const ADAPTER = '/repo/packages/core-api/src/adapters/prisma-thing-repository.ts';
const SERVICE = '/repo/packages/core-api/src/modules/things/service.ts';
const TEST = '/repo/tests/integration/thing.integration.ts';

const files = {
  [PORT]: `export interface ThingRepository {
    findThings(leagueId: string, filter?: { status?: string; since?: Date }): Promise<string[]>;
    findOnlyForTests(id: string): Promise<string | null>;
    rename(id: string, name: string): Promise<void>;
    markSeen(id: string): Promise<void>;
  }`,
  [ADAPTER]: `import type { ThingRepository } from '../../../shared/db/thing-ports';
  export class PrismaThingRepository implements ThingRepository {
    async findThings(): Promise<string[]> { return []; }
    async findOnlyForTests(): Promise<string | null> { return null; }
    async rename(): Promise<void> {}
    async markSeen(): Promise<void> {}
  }`,
  [SERVICE]: `import type { ThingRepository } from '../../../../shared/db/thing-ports';
  declare function writesCommitOneByOne<T>(reason: string, work: () => T): T;
  export async function renameAndSee(things: ThingRepository, id: string, status?: string) {
    await things.findThings('l1', { status });
    await things.findThings('l1');
    await things.rename(id, 'x');
    await things.markSeen(id);
  }
  export async function seeOneByOne(things: ThingRepository, id: string) {
    await writesCommitOneByOne('reason', () => things.rename(id, 'y'));
    await writesCommitOneByOne('reason', () => things.markSeen(id));
  }
  export async function renameOnce(things: ThingRepository, id: string) {
    await things.rename(id, 'z');
  }`,
  [TEST]: `import { PrismaThingRepository } from '../../packages/core-api/src/adapters/prisma-thing-repository';
  const repo = new PrismaThingRepository();
  void repo.findOnlyForTests('t');
  void repo.findThings('l1', { since: new Date() });`,
};

describe('data-access scan', () => {
  const program = programOf(files);

  it('lists each port method with its optional inputs and tells production calls from test ones', () => {
    const methods = collectPortCalls(program, { root: '/repo' });
    const findThings = methods.find((method) => method.key === 'ThingRepository.findThings');
    assert.deepEqual(findThings.optional, ['filter?', 'filter.status?', 'filter.since?']);
    assert.deepEqual(findThings.calls.map((call) => call.kind).sort(), ['prod', 'prod', 'test']);
    const summary = summarize(methods);
    assert.deepEqual(summary.find((method) => method.key === 'ThingRepository.findThings').prodShapes, ['<"l1">', '<"l1"> {status~}']);
    assert.equal(summary.find((method) => method.key === 'ThingRepository.findOnlyForTests').prodCalls, 0);
  });

  it('reports the methods only tests call and the forked methods by their production shapes', () => {
    const report = portCallsReport(summarize(collectPortCalls(program, { root: '/repo' })));
    assert.match(report, /Called by no production code \(1\)\n\n- `ThingRepository\.findOnlyForTests`/);
    assert.match(report, /\| `ThingRepository\.findThings` \| filter\?, filter\.status\?, filter\.since\? \| 2 \| 2:/);
  });

  it('lists functions with two or more repository writes and marks those that commit one by one', () => {
    const found = findMultiWrites(program, { root: '/repo' });
    assert.deepEqual(found.map((item) => [item.name, item.writes, item.ownCommit]), [
      ['renameAndSee', ['rename', 'markSeen'], []],
      ['seeOneByOne', ['rename', 'markSeen'], ['writesCommitOneByOne']],
    ]);
  });

  it('reads a write by its verb and leaves a find out', () => {
    assert.ok(WRITE_VERB.test('markSeen'));
    assert.ok(WRITE_VERB.test('revokePending'));
    assert.ok(!WRITE_VERB.test('findThings'));
  });

  it('keeps a findFirst with no orderBy and leaves an ordered one and other operations out', () => {
    const source = ts.createSourceFile('x.ts', 'db.a.findFirst({ where: { id } }); db.a.findFirst({ where: { id }, orderBy: { at: "desc" } }); db.a.findMany({});', ts.ScriptTarget.Latest, true);
    const calls = [];
    const visit = (node) => {
      if (ts.isCallExpression(node)) calls.push(node);
      ts.forEachChild(node, visit);
    };
    visit(source);
    const sites = calls.map((call) => ({ operation: call.expression.name.text, call }));
    assert.equal(findFirstWithoutOrder(sites).length, 1);
    assert.equal(findFirstWithoutOrder(sites)[0].call, calls[0]);
  });

  describe('what callers read of an answer, and purpose notes', () => {
    const READS_PORT = '/repo/packages/shared/db/game-ports.ts';
    const READS_SERVICE = '/repo/packages/core-api/src/modules/games/service.ts';
    const READS_TEST = '/repo/tests/unit/games.test.ts';
    const readsProgram = programOf({
      [READS_PORT]: `export interface Game { id: string; kickoff: Date; scores: { points: number }[]; slotIds: string[]; venue: { name: string } }
      export interface GameRepository {
        /** The event's Games with their scores, for settling. Don't use for: kickoff times (\`findTimes\`). */
        findByEvent(eventId: string): Promise<Game[]>;
        findTimes(eventId: string): Promise<Game[]>;
        /** One Game by its id. */
        findById(id: string): Promise<Game | null>;
      }`,
      [READS_SERVICE]: `import type { Game, GameRepository } from '../../../../shared/db/game-ports';
      const kickoffOf = (game: Game) => game.kickoff;
      export class GameService {
        constructor(private readonly games: GameRepository) {}
        /** The event's total score. */
        async total(eventId: string) {
          const games = await this.games.findByEvent(eventId);
          return games.flatMap((game) => game.scores);
        }
        async firstKickoff(eventId: string) {
          const games = await this.games.findByEvent(eventId);
          return kickoffOf(games[0]);
        }
        async hasGames(eventId: string) {
          return (await this.games.findByEvent(eventId)).length > 0;
        }
        private async hidden() {}
      }`,
      [READS_TEST]: `import type { GameRepository } from '../../packages/shared/db/game-ports';
      declare const games: GameRepository;
      void games.findByEvent('e').then((rows) => rows[0].venue);`,
    });

    it('records what each production caller reads of an answer, through a helper it is handed to, and leaves test callers out', () => {
      const findByEvent = collectAnswerUses(readsProgram, { root: '/repo' }).find((item) => item.key === 'GameRepository.findByEvent');
      assert.deepEqual(findByEvent.calls.map((call) => [call.caller, call.reads]), [
        ['GameService.total', ['scores']],
        ['GameService.firstKickoff', ['#picked', 'kickoff']],
        ['GameService.hasGames', ['#length']],
      ]);
    });

    it('reports a list a caller picks one row from, an answer only counted, and the relations no caller reads apart from the columns', () => {
      const summary = summarizeAnswerUses(collectAnswerUses(readsProgram, { root: '/repo' }));
      const findByEvent = summary.find((item) => item.key === 'GameRepository.findByEvent');
      assert.deepEqual(findByEvent.answer.relations, ['scores', 'venue']);
      assert.deepEqual(findByEvent.relationsNeverReadDirectly, ['venue']);
      assert.deepEqual(findByEvent.columnsNeverReadDirectly, ['id', 'slotIds']);
      assert.deepEqual(findByEvent.pickedFromList.map((call) => call.caller), ['GameService.firstKickoff']);
      assert.deepEqual(findByEvent.onlyCountedOrTested.map((call) => call.caller), ['GameService.hasGames']);
      assert.match(answerUsesReport(summary), /A list a caller picks one row from \(1\)\n\n- `GameRepository\.findByEvent`/);
      assert.match(showAnswerUses(summary, 'findByEvent'), /GameService\.total \(packages\/core-api\/src\/modules\/games\/service\.ts:\d+\): scores/);
    });

    it('lists the port and public service methods with no doc comment and leaves private ones out', () => {
      const notes = collectPurposeNotes(readsProgram, { root: '/repo' });
      assert.deepEqual(notes.filter((method) => !method.hasDoc).map((method) => method.key), ['GameRepository.findTimes', 'GameService.firstKickoff', 'GameService.hasGames']);
    });

    it('groups reads of one port that answer the same rows when a member has no Don\'t use for line', () => {
      const groups = sameAnswerGroups(collectPurposeNotes(readsProgram, { root: '/repo' }));
      assert.deepEqual(groups.map((group) => [group.id, group.members.map((member) => [member.key, member.hasDontUseFor])]), [
        ['GameRepository -> Game', [['GameRepository.findByEvent', true], ['GameRepository.findTimes', false], ['GameRepository.findById', false]]],
      ]);
      assert.match(purposeNotesReport(collectPurposeNotes(readsProgram, { root: '/repo' })), /Port methods with no doc comment \(1\)/);
    });
  });

  describe('queries that reach another owner\'s tables', () => {
    const owners = readModelOwners(`type ModelOwners = EveryModelOnce<{ Game: 'events'; Side: 'events'; Team: 'sportCatalog'; Contest: 'contests'; }>;`);
    const relations = readRelations(`model Game {\n  id String @id\n  sides Side[]\n  contests Contest[]\n  kickoff DateTime\n}\n\nmodel Side {\n  id String @id\n  team Team @relation(fields: [teamId], references: [id])\n  teamId String\n}\n\nmodel Team {\n  id String @id\n}\n\nmodel Contest {\n  id String @id\n}\n`);
    const source = ts.createSourceFile('/repo/adapter.ts', `const SIDES = { include: { team: true } } as const;
      db.game.findMany({ where: { contests: { some: {} } }, include: { sides: SIDES, _count: { select: { contests: true } } } });
      db.game.findMany({ select: { id: true, sides: true } });
      db.game.findMany({ include: buildInclude() });`, ts.ScriptTarget.Latest, true);
    const calls = [];
    const visit = (node) => {
      if (ts.isCallExpression(node) && node.expression.getText().startsWith('db.')) calls.push(node);
      ts.forEachChild(node, visit);
    };
    visit(source);
    const checker = { getSymbolAtLocation: (node) => (node.text === 'SIDES' ? { flags: 0, declarations: [source.statements[0].declarationList.declarations[0]] } : undefined) };
    const sites = calls.map((call, index) => ({ key: `k${index}`, file: 'packages/core-api/src/adapters/prisma-game-repository.ts', line: index + 1, enclosing: `PrismaGameRepository.read${index}`, model: 'game', call }));
    const joins = findForeignJoins(checker, sites, owners, relations);

    it('reads each model\'s owner from the ModelOwners table and each relation from the schema', () => {
      assert.equal(owners.get('Team'), 'sportCatalog');
      assert.deepEqual([...relations.get('Game')], [['sides', 'Side'], ['contests', 'Contest']]);
    });

    it('lists a relation followed into another owner\'s model, through a shared include and a count, and leaves a where filter out', () => {
      assert.deepEqual(joins[0].foreign, [
        { path: 'sides.team', model: 'Team', owner: 'sportCatalog' },
        { path: '_count.contests', model: 'Contest', owner: 'contests' },
      ]);
    });

    it('lists nothing for a query that stays inside its owner\'s models, and counts an include it could not read', () => {
      assert.deepEqual(joins[1].foreign, []);
      assert.equal(joins[2].notFollowed, 1);
      assert.match(foreignJoinsReport(joins), /could not read \(1\)\n\n- `PrismaGameRepository\.read2`/);
    });
  });

  it('says first that the owner table could not be read when the table\'s type is renamed, and says nothing when every model has an owner', () => {
    const relations = readRelations('model Game {\n  id String @id\n}\n\nmodel Team {\n  id String @id\n}\n');
    const renamed = readModelOwners(`type OwnersOfModels = EveryModelOnce<{ Game: 'events'; Team: 'sportCatalog'; }>;`);
    assert.deepEqual(modelsWithNoOwner(renamed, relations), ['Game', 'Team']);
    assert.match(foreignJoinsReport([], modelsWithNoOwner(renamed, relations)), /tables\n\n.*\n\n### The owner table could not be read in full: 2 model\(s\)[\s\S]*Game, Team/);
    const read = readModelOwners(`type ModelOwners = EveryModelOnce<{ Game: 'events'; Team: 'sportCatalog'; }>;`);
    assert.deepEqual(modelsWithNoOwner(read, relations), []);
    assert.doesNotMatch(foreignJoinsReport([], []), /could not be read in full/);
  });

  it('counts tests/, *.test.ts and __tests__ as test code', () => {
    assert.ok(isTestPath('tests/unit/a.test.ts'));
    assert.ok(isTestPath('packages/core-api/src/__tests__/a.ts'));
    assert.ok(!isTestPath('packages/core-api/src/modules/a.ts'));
  });
});
