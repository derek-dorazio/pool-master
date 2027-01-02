import type { StoryObj } from "@storybook/react-vite";
import { Trophy } from "lucide-react";
import { Button } from "./button";
import { Icon } from "./icon";
import { Grid, InlinePair, Row, Stack } from "./layout";
import { Chip } from "./status-badge";
import { Text } from "./text";
import { Tile } from "./tile";
import { DataGrid } from "./data-grid";
import { FactList } from "./fact-list";
import { FormDialog } from "./form-dialog";
import { FormPage } from "./form-page";
import { MetricGrid } from "./metric-grid";
import { PageHeader } from "./page-header";
import { SectionCard } from "./section-card";
import { SimpleTable } from "./simple-table";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Layout/Stack, Row, Grid, InlinePair",
  component: Stack,
  args: { children: null },
  parameters: {
    inventory: [
      {
        piece: { Stack },
        kind: "primitive",
        job: "Things one under another with an even gap.",
        useWhen: "Spacing a page's sections, or the blocks inside a dialog or a tile.",
        notWhen: [
          { when: "the blocks are inside a section, which divides them itself", use: { SectionCard } },
          { when: "they are a dialog form's fields, which the form lays out", use: { FormDialog } },
          { when: "they are a page form's fields", use: { FormPage } },
          { when: "they sit side by side", use: { Row } },
        ],
      },
      {
        piece: { Row },
        kind: "primitive",
        job: "Things side by side that wrap when they run out of room.",
        useWhen: "A line of chips, or a card's actions.",
        notWhen: [
          { when: "it is a label beside its value", use: { FactList } },
          { when: "it is a dialog's Save and Cancel, which the frame places", use: { FormDialog } },
          { when: "the two must never part", use: { InlinePair } },
          { when: "they are equal columns", use: { Grid } },
        ],
      },
      {
        piece: { Grid },
        kind: "primitive",
        job: "Equal columns that collapse on a phone.",
        useWhen: "Tiles or cards of equal weight.",
        notWhen: [
          { when: "they are headline numbers", use: { MetricGrid } },
          { when: "it is a small table of data", use: { SimpleTable } },
          { when: "it is a table that searches or sorts", use: { DataGrid } },
        ],
      },
      {
        piece: { InlinePair },
        kind: "primitive",
        job: "A small thing beside the words it belongs to, never parted by a line break.",
        useWhen: "An icon and its words, a value and its marker, or a name and its (?), inside a line, a cell or a title.",
        notWhen: [
          { when: "the things may wrap apart", use: { Row } },
          { when: "the badge belongs to a section's title or row, which have a place for it", use: { SectionCard } },
          { when: "the badge belongs to the page's header (`status`)", use: { PageHeader } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Stack>;

export default meta;
type Story = StoryObj<typeof meta>;

function Blocks({ count }: { count: number }) {
  return Array.from({ length: count }, (_, index) => <Tile key={index} padding="sm"><Text>Block {index + 1}</Text></Tile>);
}

/** The three gaps: lines that belong together, blocks, and a page's sections. */
export const StackGaps: Story = {
  render: () => (
    <Stack gap="section">
      {(["tight", "normal", "section"] as const).map((gap) => (
        <Stack gap="tight" key={gap}>
          <Text as="p" variant="label">{gap}</Text>
          <Stack gap={gap}><Blocks count={3} /></Stack>
        </Stack>
      ))}
    </Stack>
  ),
};

/** Chips run on to the next line when they run out of room. */
export const RowOfChips: Story = {
  render: () => (
    <Row>
      {["Bracket", "Squares", "Survivor", "Pick'em", "Budget", "Tiers", "Sweepstakes", "Clutch Card"].map((name) => <Chip key={name}>{name}</Chip>)}
    </Row>
  ),
};

/** How a row lines its children up, and where they sit along it. */
export const RowAlignment: Story = {
  render: () => (
    <Stack>
      {(["start", "center", "end", "baseline"] as const).map((align) => (
        <Tile key={align} padding="sm">
          <Row align={align} gap="normal"><Text variant="numeral">12</Text><Text variant="caption">{align}</Text><Button size="sm" variant="secondary">Edit</Button></Row>
        </Tile>
      ))}
      {(["start", "end", "between"] as const).map((justify) => (
        <Tile key={justify} padding="sm">
          <Row justify={justify}><Text>{justify}</Text><Button size="sm" variant="secondary">Edit</Button></Row>
        </Tile>
      ))}
    </Stack>
  ),
};

/** On a phone each action is its own full-width line; from the small breakpoint they sit in a row. */
export const RowStackedOnPhone: Story = {
  render: () => (
    <Row onPhone="stack">
      <Button>Start entry</Button>
      <Button variant="secondary">See the rules</Button>
    </Row>
  ),
};

export const GridOfTwo: Story = { render: () => <Grid><Blocks count={4} /></Grid> };
export const GridOfThree: Story = { render: () => <Grid columns={3}><Blocks count={5} /></Grid> };
/** Small tiles led by a picture keep two across on a phone. */
export const GridTwoOnAPhone: Story = { render: () => <Grid columns={3} onPhone="two"><Blocks count={5} /></Grid>, globals: { viewport: { value: "phone", isRotated: false } } };
export const GridTight: Story = { render: () => <Grid columns={3} gap="tight"><Blocks count={5} /></Grid> };

/** An icon and its words, and a value and its marker, inside a line. */
export const Pairs: Story = {
  render: () => (
    <Stack gap="tight">
      <Text as="p"><InlinePair><Icon icon={Trophy} size={16} />Clutch Cup</InlinePair></Text>
      <Text as="p"><InlinePair>T2 <Chip>Yours</Chip></InlinePair></Text>
    </Stack>
  ),
};
