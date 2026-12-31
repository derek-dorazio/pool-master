import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Input } from '../src/features/shared/ui/form-field';
import { Stack } from '../src/features/shared/ui/layout';
import { PageHeader } from '../src/features/shared/ui/page-header';
import { PlainList } from '../src/features/shared/ui/plain-list';
import { SimpleTable, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../src/features/shared/ui/simple-table';
import { SectionBody, SectionCard, SectionEmpty, SectionNote } from '../src/features/shared/ui/section-card';
import { Text } from '../src/features/shared/ui/text';
import { ViewFilter } from '../src/features/shared/ui/view-filter';
import { narrowInventory, notWhenLine, type InventoryRow } from './inventory';
import { compositions, inventory } from './inventory-entries';

type Kind = InventoryRow['kind'] | 'all';

const KINDS: { label: string; value: Kind }[] = [
  { label: 'All', value: 'all' },
  { label: 'Primitives', value: 'primitive' },
  { label: 'Composites', value: 'composite' },
];

const KIND_WORD: Record<InventoryRow['kind'], string> = { primitive: 'Primitive', composite: 'Composite' };

/** The inventory's table: one row a piece, its name opening the piece's own page. */
function PieceTable({ rows }: { rows: InventoryRow[] }) {
  return (
    <SimpleTable>
      <TableHead>
        <TableRow>
          <TableHeaderCell>Piece</TableHeaderCell>
          <TableHeaderCell>Kind</TableHeaderCell>
          <TableHeaderCell>Its job</TableHeaderCell>
          <TableHeaderCell>Use it when</TableHeaderCell>
          <TableHeaderCell>Not when, and what instead</TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.name}>
            <TableCell>
              {/* The story draws inside the gallery's frame: the link opens the piece's page in the gallery itself. */}
              <a className="font-semibold text-primary hover:underline" href={`./?path=${row.galleryPath}`} target="_top">
                {row.name}
              </a>
              <Text as="div" variant="meta">{row.group}</Text>
            </TableCell>
            <TableCell>{KIND_WORD[row.kind]}</TableCell>
            <TableCell>{row.job}</TableCell>
            <TableCell>{row.useWhen}</TableCell>
            <TableCell>
              <PlainList dense items={row.notWhen.map(notWhenLine)} marker="none" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </SimpleTable>
  );
}

/**
 * The gallery's first page: every shared piece, what it is for, when to use it, and what to use
 * when it is the wrong one. Built from the entries beside each piece's stories
 * (`.storybook/inventory.ts`); `npm run gallery:inventory` prints the same rows as text. Each
 * name opens the piece's own page, with its options and every look.
 */
function Inventory() {
  const [rows] = useState(inventory);
  const [kind, setKind] = useState<Kind>('all');
  const [search, setSearch] = useState('');
  const shown = narrowInventory(rows, kind, search);
  return (
    <Stack gap="section">
      <PageHeader
        meta={`${shown.length} of ${rows.length} shared pieces`}
        search={<Input aria-label="Search the inventory" onChange={(event) => setSearch(event.target.value)} placeholder="Search by name or job" value={search} />}
        tabsEnd={<ViewFilter aria-label="Kind of piece" onChange={(value) => setKind(value as Kind)} options={KINDS} value={kind} />}
        title="Component inventory"
      />
      {shown.length === 0 ? (
        <SectionEmpty>No piece matches. A screen element with no piece is raised as a gap, not built in the page.</SectionEmpty>
      ) : (
        <PieceTable rows={shown} />
      )}
    </Stack>
  );
}

/** The group a whole-page template's stories are filed under, in every story file's `title`. */
const PAGE_TEMPLATES_GROUP = 'Page templates';

/**
 * Where a new screen starts: the whole-page templates together, with when to use each. The rows
 * are the inventory's own, those whose stories are filed under "Page templates".
 */
function PageTemplates() {
  const [rows] = useState(() => inventory().filter((row) => row.group === PAGE_TEMPLATES_GROUP));
  return (
    <Stack gap="section">
      <PageHeader meta="A screen starts from one of these, and fills it with sections" title="Page templates" />
      <PieceTable rows={rows} />
    </Stack>
  );
}

/**
 * Six real tasks, each as the pieces that draw it: where a planner starts a screen's component
 * table. `npm run gallery:inventory -- tasks` prints the same.
 */
function WorkedTasks() {
  const [tasks] = useState(compositions);
  return (
    <Stack gap="section">
      <PageHeader meta="Each task as the shared pieces that draw it" title="Worked tasks" />
      {tasks.map((task) => (
        <SectionCard key={task.task} title={task.task}>
          <SimpleTable density="compact">
            <TableHead>
              <TableRow>
                <TableHeaderCell>On the screen</TableHeaderCell>
                <TableHeaderCell>The piece</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {task.pieces.map((line) => (
                <TableRow key={line.element}>
                  <TableCell>{line.element}</TableCell>
                  <TableCell>{line.use}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </SimpleTable>
          {task.stillOwed === null ? null : <SectionBody><SectionNote>Still drawn by hand: {task.stillOwed}.</SectionNote></SectionBody>}
        </SectionCard>
      ))}
    </Stack>
  );
}

const meta = {
  title: 'Inventory',
  component: Inventory,
  // The inventory is the table itself: it has no options to document.
  tags: ['!autodocs'],
  // A wide table: it takes the whole canvas rather than the phone or laptop frame the pieces are shown in.
  globals: { viewport: { value: 'full', isRotated: false } },
} satisfies Meta<typeof Inventory>;

export default meta;

export const AllPieces: StoryObj<typeof meta> = { name: 'All pieces' };

export const Templates: StoryObj<typeof meta> = { name: 'Page templates', render: () => <PageTemplates /> };

export const Tasks: StoryObj<typeof meta> = { name: 'Worked tasks', render: () => <WorkedTasks /> };
