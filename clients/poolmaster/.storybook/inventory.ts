import type { Meta } from '@storybook/react-vite';

/**
 * The component inventory (#4253, epic #4236): each shared piece, and each product
 * piece in a feature's `components/` folder, describes itself once, in an
 * entry beside its gallery stories, and the inventory is built from those entries. Nobody writes
 * the inventory by hand, nothing built from it is committed, and no gate reads it.
 *
 * One builder, two outputs: the gallery's first page (`inventory.stories.tsx`) for a person, and
 * `npm run gallery:inventory` for an agent, which prints the same rows as text.
 *
 * The words in an entry are developer documentation in code, not display strings.
 */

/** Anything a page can be told to use: a component, or a function such as a formatter. */
type Piece = object;

/**
 * One piece, named by the code itself: `{ LinkTile }`. The key is the name the inventory prints
 * and the value is the piece, so a renamed or deleted piece stops the file compiling until every
 * entry that names it is fixed. Exactly one key.
 */
export type NamedPiece = Readonly<Record<string, Piece>>;

/** When this piece is the wrong one, and the piece to use instead. "Not here" always names where. */
export type NotWhen = {
  /** The situation, as a clause that reads after "Not when": "the tile only shows something". */
  when: string;
  /** The piece to use instead: `{ Tile }`. It must have an inventory entry of its own. */
  use: NamedPiece;
};

export type InventoryEntry = {
  /** The piece this entry describes: `{ LinkTile }`. */
  piece: NamedPiece;
  /**
   * `primitive`: one control or one look (a button, a tile, a heading).
   * `composite`: a repeated shape made of primitives, which owns behaviour a page would otherwise
   * repeat (a form, a section that draws its reads' states, a confirm question).
   */
  kind: 'primitive' | 'composite';
  /** What it does, in one line a planner can match a screen element against. */
  job: string;
  /** The situation that calls for it. */
  useWhen: string;
  /** At least one: where a builder might reach for this piece wrongly, and what to use there. */
  notWhen: readonly [NotWhen, ...NotWhen[]];
  /** A composite's own parts, for a reader deciding between it and its primitives. */
  builtFrom?: readonly NamedPiece[];
};

export type InventoryEntries = readonly [InventoryEntry, ...InventoryEntry[]];

/**
 * The type of a gallery story file's `meta`: Storybook's own, plus the inventory entries of the
 * pieces the file shows. `satisfies GalleryMeta<typeof LinkTile>` on a meta without entries does
 * not compile. A file that shows several pieces of one family (a card and its parts worth
 * choosing between, a badge and a chip) gives each an entry.
 */
export type GalleryMeta<TComponent> = Meta<TComponent> & {
  parameters: { inventory: InventoryEntries };
};

/** One row of the built inventory: an entry with its names read out and its place in the gallery. */
export type InventoryRow = {
  name: string;
  kind: InventoryEntry['kind'];
  job: string;
  useWhen: string;
  notWhen: readonly { when: string; use: string }[];
  builtFrom: readonly string[];
  /** The gallery heading the piece is filed under: the first part of its stories' title. */
  group: string;
  /** The gallery page that shows the piece, as Storybook's `path`: `/docs/content-linktile--docs`. */
  galleryPath: string;
  /** The story file the entry is written in, from the app's root. */
  file: string;
};

/** What the builder reads of a story file: its default export, as Storybook's CSF defines it. */
export type StoryModule = {
  default?: { title?: string; parameters?: { inventory?: readonly InventoryEntry[] } };
};

/**
 * The product pieces: every file a feature keeps in its `components/` folder, and each such
 * folder's index, keyed by path from the app's root and read as what each exports.
 */
export type ProductPieces = {
  files: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  indexes: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
};

const SHARED_UI = '/src/features/shared/ui/';

/** A component as a file exports it: a function, or what `memo` and `forwardRef` return. A hook or a helper starts lower case. */
function isComponent(name: string, value: unknown): value is Piece {
  if (name !== 'default' && !/^[A-Z]/.test(name)) return false;
  return typeof value === 'function' || (typeof value === 'object' && value !== null && '$$typeof' in value);
}

/** What a product piece still lacks: an entry beside its story, or its place on its folder's index. */
function productPieceProblems({ files, indexes }: ProductPieces, described: ReadonlySet<Piece | undefined>): string[] {
  const problems: string[] = [];
  for (const [path, exported] of Object.entries(files)) {
    const file = path.replace(/^\.\.\//, '');
    const index = path.replace(/\/components\/.*$/, '/components/index.ts');
    const onIndex = new Set(Object.values(indexes[index] ?? {}));
    for (const [name, value] of Object.entries(exported)) {
      if (!isComponent(name, value)) continue;
      if (!described.has(value)) {
        problems.push(`${file} exports ${name}, which has no story with an inventory entry. A product piece has both, as a shared one does (rules/react-ui-rules.md §5).`);
      }
      if (!onIndex.has(value)) {
        problems.push(`${file} exports ${name}, which ${index.replace(/^\.\.\//, '')} does not. Pages import a product piece from there, and only what it exports is held to take no class or style.`);
      }
    }
  }
  return problems;
}

/** Storybook's id for a title: lower case, every other character a hyphen, none doubled or at an end. */
function galleryId(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function readName(named: NamedPiece, where: string, problems: string[]): { name: string; piece: Piece | undefined } {
  const keys = Object.keys(named);
  if (keys.length !== 1) {
    problems.push(`${where} must name exactly one piece, as { LinkTile }; it holds ${keys.length === 0 ? 'none' : keys.join(', ')}.`);
  }
  const name = keys[0] ?? '';
  return { name, piece: named[name] };
}

/**
 * Builds the inventory from the gallery's story files, keyed by path from the app's root, and
 * refuses with every problem at once when:
 * - a story file in `features/shared/ui` has no entry (a story elsewhere in a feature folder may
 *   have one, and is listed when it does);
 * - a file in a feature's `components/` folder exports a component that has no entry, or that the
 *   folder's index leaves out: raw elements are allowed there, so a page's own markup cannot hide
 *   in it unseen;
 * - two entries name the same piece, or an entry leaves a line empty;
 * - a "not when" or a "built from" names something that has no entry of its own under that
 *   name, so every "use this instead" leads to a row a reader can open.
 */
export function buildInventory(
  modules: Readonly<Record<string, StoryModule>>,
  productPieces: ProductPieces = { files: {}, indexes: {} },
): InventoryRow[] {
  const problems: string[] = [];
  const pieces = new Map<string, Piece | undefined>();
  const pending: { row: InventoryRow; entry: InventoryEntry }[] = [];

  for (const [path, storyModule] of Object.entries(modules).sort(([a], [b]) => a.localeCompare(b))) {
    const file = path.replace(/^\.\.\//, '/').replace(/^\//, '');
    const { title, parameters } = storyModule.default ?? {};
    const entries = parameters?.inventory ?? [];
    if (entries.length === 0) {
      if (path.includes(SHARED_UI)) {
        problems.push(`${file} has no inventory entry. Give its meta \`parameters: { inventory: [...] }\` and \`satisfies GalleryMeta<...>\` (.storybook/inventory.ts).`);
      }
      continue;
    }
    if (title === undefined) {
      problems.push(`${file} has inventory entries and no title.`);
      continue;
    }
    for (const entry of entries) {
      const { name, piece } = readName(entry.piece, `${file}: an entry's piece`, problems);
      if (pieces.has(name)) problems.push(`${file}: ${name} already has an entry in another story file.`);
      pieces.set(name, piece);
      for (const line of ['job', 'useWhen'] as const) {
        if (entry[line].trim() === '') problems.push(`${file}: ${name} has an empty ${line}.`);
      }
      if (entry.notWhen.length === 0) {
        problems.push(`${file}: ${name} has no "not when". Say where a builder might reach for it wrongly, and the piece to use there.`);
      }
      pending.push({
        entry,
        row: {
          name,
          kind: entry.kind,
          job: entry.job,
          useWhen: entry.useWhen,
          notWhen: [],
          builtFrom: [],
          group: title.split('/')[0] ?? title,
          galleryPath: `/docs/${galleryId(title)}--docs`,
          file,
        },
      });
    }
  }

  const rows = pending.map(({ entry, row }) => {
    const named = (reference: NamedPiece, what: string): string => {
      const { name, piece } = readName(reference, `${row.file}: ${row.name}'s ${what}`, problems);
      if (!pieces.has(name)) {
        problems.push(`${row.file}: ${row.name}'s ${what} names ${name}, which has no inventory entry.`);
      } else if (pieces.get(name) !== piece) {
        problems.push(`${row.file}: ${row.name}'s ${what} calls something else ${name}; write it as { ${name} }.`);
      } else if (name === row.name) {
        problems.push(`${row.file}: ${row.name}'s ${what} names itself.`);
      }
      return name;
    };
    return {
      ...row,
      notWhen: entry.notWhen.map((not) => {
        if (not.when.trim() === '') problems.push(`${row.file}: ${row.name} has an empty "not when".`);
        return { when: not.when, use: named(not.use, '"not when"') };
      }),
      builtFrom: (entry.builtFrom ?? []).map((part) => named(part, '"built from"')),
    };
  });

  problems.push(...productPieceProblems(productPieces, new Set(pieces.values())));
  if (problems.length > 0) {
    throw new Error(`The component inventory cannot be built:\n- ${problems.join('\n- ')}`);
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/** The rows a reader asked for: a kind, or any text in a row's name, job or guidance. */
export function narrowInventory(rows: readonly InventoryRow[], kind: InventoryRow['kind'] | 'all', search: string): InventoryRow[] {
  const term = search.trim().toLowerCase();
  return rows.filter((row) => {
    if (kind !== 'all' && row.kind !== kind) return false;
    if (term === '') return true;
    const text = [row.name, row.group, row.job, row.useWhen, ...row.notWhen.flatMap((not) => [not.when, not.use]), ...row.builtFrom];
    return text.some((part) => part.toLowerCase().includes(term));
  });
}

/** One "not when" as a sentence: "the tile only shows something: use Tile". */
export function notWhenLine(not: InventoryRow['notWhen'][number]): string {
  return `${not.when}: use ${not.use}`;
}

/** The inventory as text, one block per piece, for an agent planning or building a screen. */
export function inventoryText(rows: readonly InventoryRow[]): string {
  const blocks = rows.map((row) =>
    [
      `${row.name} (${row.kind}, ${row.group})`,
      `  Job: ${row.job}`,
      `  Use when: ${row.useWhen}`,
      ...row.notWhen.map((not) => `  Not when ${notWhenLine(not)}`),
      ...(row.builtFrom.length > 0 ? [`  Built from: ${row.builtFrom.join(', ')}`] : []),
      `  Stories: clients/poolmaster/${row.file}`,
    ].join('\n'),
  );
  const count = `${rows.length} ${rows.length === 1 ? 'piece' : 'pieces'}`;
  return [count, ...blocks].join('\n\n');
}

/**
 * A real task written as the shared pieces that draw it, because a planner maps a screen, not a
 * component. Each line names what is on the screen and the piece that draws it, as a UI ticket's
 * component table does.
 */
export type Composition = {
  /** The task as a person would say it: "Invite people". */
  task: string;
  pieces: readonly [CompositionLine, ...CompositionLine[]];
  /** What the task still draws by hand until its piece is built, in words. Left out when nothing is. */
  stillOwed?: string;
};

export type CompositionLine = {
  /** The element on the screen. */
  element: string;
  /** The piece that draws it: `{ DataGrid }`. It must have an inventory entry. */
  use: NamedPiece;
};

export type CompositionRow = { task: string; pieces: readonly { element: string; use: string }[]; stillOwed: string | null };

/** The compositions with their names read out. Refuses when a line names a piece the inventory does not hold. */
export function buildCompositions(compositions: readonly Composition[], modules: Readonly<Record<string, StoryModule>>): CompositionRow[] {
  const problems: string[] = [];
  const pieces = new Map<string, Piece | undefined>();
  for (const storyModule of Object.values(modules)) {
    for (const entry of storyModule.default?.parameters?.inventory ?? []) {
      const name = Object.keys(entry.piece)[0] ?? '';
      pieces.set(name, entry.piece[name]);
    }
  }
  const rows = compositions.map((composition) => ({
    task: composition.task,
    stillOwed: composition.stillOwed ?? null,
    pieces: composition.pieces.map((line) => {
      const { name, piece } = readName(line.use, `The task "${composition.task}": ${line.element}`, problems);
      if (pieces.get(name) !== piece || !pieces.has(name)) {
        problems.push(`The task "${composition.task}" draws ${line.element} with ${name}, which has no inventory entry under that name.`);
      }
      return { element: line.element, use: name };
    }),
  }));
  if (problems.length > 0) {
    throw new Error(`The worked tasks cannot be built:\n- ${problems.join('\n- ')}`);
  }
  return rows;
}

/** The worked tasks as text, for an agent filling in a UI ticket's component table. */
export function compositionsText(rows: readonly CompositionRow[]): string {
  return rows
    .map((row) =>
      [
        row.task,
        ...row.pieces.map((line) => `  ${line.element}: ${line.use}`),
        ...(row.stillOwed === null ? [] : [`  Still drawn by hand: ${row.stillOwed}`]),
      ].join('\n'),
    )
    .join('\n\n');
}
