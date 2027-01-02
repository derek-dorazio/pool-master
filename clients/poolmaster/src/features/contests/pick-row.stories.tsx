import type { StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import type { SharedEnums } from '@poolmaster/contract/display-strings';
import { answerAfter, gallerySaveOnPress } from '@/test/gallery-sends';
import { FilterPicker, LockedChoice, PickChoice, PicksSavedLine, PlainList, SectionCard, SectionStack, refusalOf, type StatedRefusal } from '@/features/shared/ui';
import { LockedPickRow, PickList, PickRow, type PickRowFact } from './pick-row';
import type { GalleryMeta } from '../../../.storybook/inventory';
import { refusedByTheApi } from '@/test/refused-by-the-api';

type Request = { path: { entryId: string }; body: { golfer: string; picked: boolean } };
type Golfer = {
  name: string;
  country: string;
  facts: PickRowFact[];
  status?: SharedEnums['SportEventParticipantStatus'];
  refusal?: StatedRefusal | null;
};

const golfer = (name: string, country: string, rank: number, odds: string, price: string): Golfer => ({
  name,
  country,
  facts: [{ label: 'Rank', fact: { kind: 'figure', text: String(rank) } }, { label: 'Odds', fact: { kind: 'figure', text: odds } }, { label: 'Price', fact: { kind: 'figure', text: price } }],
});

// A tier's field as the API would send it: the rows in order, each with its facts.
const FIELD: Golfer[] = [
  golfer('Scottie Scheffler', 'USA', 1, '+450', '$12.0M'),
  golfer('Rory McIlroy', 'NIR', 2, '+800', '$11.5M'),
  golfer('Xander Schauffele', 'USA', 3, '+1200', '$11.0M'),
  golfer('Ludvig Åberg', 'SWE', 4, '+1400', '$10.5M'),
  golfer('Collin Morikawa', 'USA', 5, '+1600', '$10.0M'),
  { ...golfer('Hideki Matsuyama', 'JPN', 6, '+2000', '$9.5M'), status: 'WITHDRAWN', refusal: refusalOf('ParticipantPickRefusal', 'WITHDRAWN', { sport: 'GOLF' }) },
  // No status from the API for this row: the reason it cannot be picked is drawn after the name.
  { ...golfer('Viktor Hovland', 'NOR', 7, '+2200', '$9.0M'), refusal: refusalOf('ParticipantPickRefusal', 'NO_PRICE', { sport: 'GOLF' }) },
  golfer('Tommy Fleetwood', 'ENG', 8, '+2500', '$8.5M'),
  golfer('Christiaan Bezuidenhout', 'RSA', 9, '+2800', '$8.0M'),
  golfer('Patrick Cantlay', 'USA', 10, '+3000', '$7.5M'),
];

const refuses = gallerySaveOnPress<Request['body'], Request>(
  answerAfter(800, () => { throw refusedByTheApi(); }),
  { action: 'gallery.pickRow', refused: 'The tournament has started, so its picks are locked.' },
);

/** A tier on one write, holding the picks a page would read from the API. */
function Tier({ facts = 2, field = FIELD, locked = false, picked = [], refused = false, searched = false, tiers, title = 'Tier 1' }: {
  /** The list folds, one of this many tiers that do. */
  tiers?: number;
  /** The list has its name search, for a long field. */
  searched?: boolean;
  /** How many of each row's facts the list carries. */
  facts?: 0 | 1 | 2 | 3;
  field?: Golfer[];
  /** The picks can no longer change: only the picked rows show, each with a padlock. */
  locked?: boolean;
  picked?: string[];
  /** Every press is refused. */
  refused?: boolean;
  title?: string;
}) {
  const [picks, setPicks] = useState(picked);
  const [saves] = useState(() => (refused ? refuses : gallerySaveOnPress<Request['body'], Request>(
    answerAfter(900, ({ body }) => {
      setPicks((before) => (body.picked ? [...before, body.golfer] : before.filter((name) => name !== body.golfer)));
      return body;
    }),
    { action: 'gallery.pickRow', refused: 'That pick was not saved.' },
  )));
  const columns = (field[0]?.facts ?? []).slice(0, facts).map((fact) => fact.label);
  if (locked) {
    return (
      <PickList columns={columns} locked testId="tier" title="Your picks">
        {field.filter((row) => picks.includes(row.name)).map((row) => (
          <LockedPickRow affiliation={row.country} facts={row.facts.slice(0, facts)} key={row.name} name={row.name} status={row.status && { kind: 'status', enumName: 'SportEventParticipantStatus', value: row.status }} testId={`row-${row.name}`} />
        ))}
      </PickList>
    );
  }
  const rowOf = (row: Golfer) => {
    const isPicked = picks.includes(row.name);
    return (
      <PickRow
        affiliation={row.country}
        facts={row.facts.slice(0, facts)}
        isPicked={isPicked}
        key={row.name}
        name={row.name}
        press={{ pick: { write: saves, request: { path: { entryId: 'entry-1' }, body: { golfer: row.name, picked: !isPicked } }, label: row.name } }}
        status={row.status && { kind: 'status', enumName: 'SportEventParticipantStatus', value: row.status }}
        testId={`row-${row.name}`}
        refusal={isPicked ? null : row.refusal}
      />
    );
  };
  const list = { columns, progress: { picked: picks.length, picksFromGroup: 3, says: 'picked' as const }, testId: 'tier' };
  if (tiers !== undefined) {
    return (
      <SectionCard title="Build your lineup" trailing={<PicksSavedLine write={saves} />}>
        <SectionStack>
          {Array.from({ length: tiers }, (_, at) => {
            const rows = field.filter((_row, place) => place % tiers === at);
            return (
              <PickList columns={columns} folds key={at} progress={{ picked: rows.filter((row) => picks.includes(row.name)).length, picksFromGroup: 2, says: 'saved' }} testId={`tier-${String(at + 1)}`} title={`Tier ${String(at + 1)}`}>
                {rows.map(rowOf)}
              </PickList>
            );
          })}
        </SectionStack>
      </SectionCard>
    );
  }
  return (
    <SectionCard padded title="Build your lineup" trailing={<PicksSavedLine write={saves} />}>
      {searched
        ? <PickList {...list} rows={field.map((row) => ({ id: row.name, name: row.name, row: rowOf(row) }))} search={{ label: 'Find a golfer', placeholder: 'Search by name' }} title="The field" />
        : <PickList {...list} title={title}>{field.map(rowOf)}</PickList>}
    </SectionCard>
  );
}

/**
 * One participant in a list a member picks from, as one compact line: about ten to a phone
 * screen. The row draws what is inside the shared pick choice, which owns the press, the save and
 * the refusal; a screen gives each row's facts as data from the API's answer, and no markup.
 * Press a golfer to see it save.
 */
const meta = {
  title: 'Contests/PickRow',
  component: Tier,
  args: { picked: ['Scottie Scheffler', 'Ludvig Åberg'] },
  parameters: {
    inventory: [
      {
        piece: { PickRow },
        kind: 'composite',
        job: 'One participant in a list a member picks from, as one compact line: check box, name and affiliation, a status where the API says to show one, then up to three facts in columns that line up down the list. It saves on the press through the pick choice it is drawn in.',
        useWhen: 'A member picks one or more participants from a list: a tier\'s golfers, a budget\'s field, a Clutch Card\'s players.',
        notWhen: [
          { when: 'the pick can no longer change', use: { LockedPickRow } },
          { when: 'nobody picks from the list', use: { PlainList } },
          { when: 'the choice is not a participant in a list, such as a side of a game', use: { PickChoice } },
        ],
        builtFrom: [{ PickChoice }],
      },
      {
        piece: { PickList },
        kind: 'composite',
        job: 'The list a member picks from: a heading line that names the list, how far along it is and its fact columns, then its rows ruled off from each other. Open, it is the set its rows are picked in; locked, a plain list of locked rows. Given `search` and its `rows` as data, it puts a name search above a long list: the list owns the box, the narrowing by name and the words when nothing matches, and narrowing never changes a pick, a count or the progress words. With `folds` it starts closed behind a row that shows its title and progress.',
        useWhen: 'Around the pick rows of one tier or one field. With `search` for a list too long to scan, such as a budget lineup\'s whole field. With `folds` for one of several lists on a page, such as the tiers of a lineup.',
        notWhen: [
          { when: 'nobody picks from the list', use: { PlainList } },
          { when: 'the list should be filtered by anything but the name', use: { FilterPicker } },
        ],
        builtFrom: [{ PickRow }, { LockedPickRow }],
      },
      {
        piece: { LockedPickRow },
        kind: 'composite',
        job: 'A pick once it can no longer change: the same line as a pick row, not a button, with a padlock where the check box was.',
        useWhen: 'Showing an entry\'s picks from a list after picks have closed.',
        notWhen: [
          { when: 'the pick can still change', use: { PickRow } },
          { when: 'the locked choice is a side of a game', use: { LockedChoice } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Tier>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A long list with its name search: type part of a name, and the rows narrow to it. A picked row the search hides stays picked. */
export const WithNameSearch: Story = { args: { facts: 3, searched: true } };

/** Rank and odds: a tiered list. Press a golfer: the row shows picked at once with a spinner, then the card says "Saved". */
export const RankAndOdds: Story = {};

/** No facts: the name has the whole line. */
export const NoFacts: Story = { args: { facts: 0 } };

/** One fact. */
export const OneFact: Story = { args: { facts: 1 } };

/** Three facts: on a phone the third column is left off. */
export const ThreeFacts: Story = { args: { facts: 3 } };

/** Ten rows at phone width: the whole tier on one screen, a long name cut with an ellipsis. */
export const TenRowsOnAPhone: Story = { globals: { viewport: { value: 'phone', isRotated: false } } };

/** A long title at phone width: it and the progress stand whole on lines of their own, above the two headings. */
export const LongTitleOnAPhone: Story = { ...TenRowsOnAPhone, args: { title: 'Arnold Palmer Invitational field' } };

/** Press a golfer: the row goes back, and the app-level message names the golfer and the reason. */
export const Refused: Story = { args: { refused: true } };

/** Several tiers, each closed behind its name and progress. Press one: it opens in place and stays open while golfers are picked. */
export const FoldingTiers: Story = { args: { tiers: 3 } };

/** The same at phone width. */
export const FoldingTiersOnAPhone: Story = { ...TenRowsOnAPhone, args: { tiers: 3 } };

/** Picks closed: only the picked golfers, each with a padlock, and nothing to press. */
export const Locked: Story = { args: { locked: true } };
