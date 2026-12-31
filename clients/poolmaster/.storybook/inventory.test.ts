import { buildCompositions, buildInventory, compositionsText, inventoryText, narrowInventory, type Composition, type InventoryEntry, type StoryModule } from './inventory';

const Tile = () => null;
const LinkTile = () => null;
const Card = () => null;

const SHARED = '../src/features/shared/ui';

function story(title: string, inventory?: readonly InventoryEntry[]): StoryModule {
  return { default: { title, ...(inventory ? { parameters: { inventory } } : {}) } };
}

const tileEntry: InventoryEntry = {
  piece: { Tile },
  kind: 'primitive',
  job: 'A bordered box.',
  useWhen: 'A card that is not a section.',
  notWhen: [{ when: 'the whole tile is a link', use: { LinkTile } }],
};

const linkTileEntry: InventoryEntry = {
  piece: { LinkTile },
  kind: 'composite',
  job: 'A tile that is one link.',
  useWhen: 'A whole card goes to one place.',
  notWhen: [{ when: 'it holds a button', use: { Tile } }],
  builtFrom: [{ Tile }],
};

const modules = {
  [`${SHARED}/tile.stories.tsx`]: story('Content/Tile', [tileEntry]),
  [`${SHARED}/link-tile.stories.tsx`]: story('Content/LinkTile', [linkTileEntry]),
};

describe('buildInventory', () => {
  it('lists each entry by its name, with the names it points at and its place in the gallery', () => {
    expect(buildInventory(modules)).toEqual([
      {
        name: 'LinkTile',
        kind: 'composite',
        job: 'A tile that is one link.',
        useWhen: 'A whole card goes to one place.',
        notWhen: [{ when: 'it holds a button', use: 'Tile' }],
        builtFrom: ['Tile'],
        group: 'Content',
        galleryPath: '/docs/content-linktile--docs',
        file: 'src/features/shared/ui/link-tile.stories.tsx',
      },
      expect.objectContaining({ name: 'Tile', notWhen: [{ when: 'the whole tile is a link', use: 'LinkTile' }], builtFrom: [] }),
    ]);
  });

  it('gives a title with spaces and commas the gallery page Storybook gives it', () => {
    const rows = buildInventory({ ...modules, [`${SHARED}/layout.stories.tsx`]: story('Layout/Stack, Row, Grid, InlinePair', [{ ...tileEntry, piece: { Card } }]) });
    expect(rows.find((row) => row.name === 'Card')?.galleryPath).toBe('/docs/layout-stack-row-grid-inlinepair--docs');
  });

  it('refuses a shared story file that has no entry, and names the file', () => {
    expect(() => buildInventory({ ...modules, [`${SHARED}/card.stories.tsx`]: story('Content/Card') })).toThrow(
      'src/features/shared/ui/card.stories.tsx has no inventory entry',
    );
  });

  it('leaves out a product piece story with no entry without refusing', () => {
    const rows = buildInventory({ ...modules, '../src/features/contests/bracket-view.stories.tsx': story('Contests/BracketView') });
    expect(rows.map((row) => row.name)).toEqual(['LinkTile', 'Tile']);
  });

  it('refuses a "not when" that names a piece with no entry of its own', () => {
    const entry: InventoryEntry = { ...tileEntry, notWhen: [{ when: 'it has a title', use: { Card } }] };
    expect(() => buildInventory({ [`${SHARED}/tile.stories.tsx`]: story('Content/Tile', [entry]) })).toThrow(
      'Tile\'s "not when" names Card, which has no inventory entry',
    );
  });

  it('refuses a "not when" that gives another piece an inventoried name', () => {
    const entry: InventoryEntry = { ...tileEntry, notWhen: [{ when: 'the whole tile is a link', use: { LinkTile: Card } }] };
    expect(() => buildInventory({ ...modules, [`${SHARED}/tile.stories.tsx`]: story('Content/Tile', [entry]) })).toThrow(
      'calls something else LinkTile',
    );
  });

  it('refuses a piece that sends the reader back to itself', () => {
    const entry: InventoryEntry = { ...tileEntry, notWhen: [{ when: 'never', use: { Tile } }] };
    expect(() => buildInventory({ [`${SHARED}/tile.stories.tsx`]: story('Content/Tile', [entry]) })).toThrow('names itself');
  });

  it('refuses two entries for one piece, an empty line, and a reference naming two pieces, all in one message', () => {
    const twice = story('Content/Other', [{ ...tileEntry, job: ' ', notWhen: [{ when: 'x', use: { LinkTile, Card } }] }]);
    const build = () => buildInventory({ ...modules, [`${SHARED}/other.stories.tsx`]: twice });
    expect(build).toThrow('Tile already has an entry in another story file');
    expect(build).toThrow('Tile has an empty job');
    expect(build).toThrow('must name exactly one piece');
  });
});

describe('narrowInventory', () => {
  const rows = buildInventory(modules);

  it('keeps one kind', () => {
    expect(narrowInventory(rows, 'composite', '').map((row) => row.name)).toEqual(['LinkTile']);
  });

  it('finds a word in a job or in the guidance, whatever its case', () => {
    expect(narrowInventory(rows, 'all', 'BORDERED').map((row) => row.name)).toEqual(['Tile']);
    expect(narrowInventory(rows, 'all', 'holds a button').map((row) => row.name)).toEqual(['LinkTile']);
  });
});

describe('inventoryText', () => {
  it('prints the count, then each piece with its job, when to use it, what to use instead and its story file', () => {
    expect(inventoryText(buildInventory(modules))).toBe(
      [
        '2 shared pieces',
        '',
        'LinkTile (composite, Content)',
        '  Job: A tile that is one link.',
        '  Use when: A whole card goes to one place.',
        '  Not when it holds a button: use Tile',
        '  Built from: Tile',
        '  Stories: clients/poolmaster/src/features/shared/ui/link-tile.stories.tsx',
        '',
        'Tile (primitive, Content)',
        '  Job: A bordered box.',
        '  Use when: A card that is not a section.',
        '  Not when the whole tile is a link: use LinkTile',
        '  Stories: clients/poolmaster/src/features/shared/ui/tile.stories.tsx',
      ].join('\n'),
    );
  });
});

describe('buildCompositions', () => {
  const task: Composition = {
    task: 'Open an event',
    pieces: [{ element: 'One event', use: { LinkTile } }],
    stillOwed: 'the countdown',
  };

  it('prints a task as each element and the piece that draws it, then what is still drawn by hand', () => {
    const rows = buildCompositions([task, { task: 'Frame a list', pieces: [{ element: 'The frame', use: { Tile } }] }], modules);
    expect(compositionsText(rows)).toBe(
      ['Open an event', '  One event: LinkTile', '  Still drawn by hand: the countdown', '', 'Frame a list', '  The frame: Tile'].join('\n'),
    );
  });

  it('refuses a task that names a piece the inventory does not hold', () => {
    expect(() => buildCompositions([{ ...task, pieces: [{ element: 'One event', use: { Card } }] }], modules)).toThrow(
      'The task "Open an event" draws One event with Card, which has no inventory entry under that name',
    );
  });
});
