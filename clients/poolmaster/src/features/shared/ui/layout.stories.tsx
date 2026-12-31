import type { Meta, StoryObj } from "@storybook/react-vite";
import { Trophy } from "lucide-react";
import { Button } from "./button";
import { Icon } from "./icon";
import { Grid, InlinePair, Row, Stack } from "./layout";
import { Chip } from "./status-badge";
import { Text } from "./text";
import { Tile } from "./tile";

const meta = {
  title: "Layout/Stack, Row, Grid, InlinePair",
  component: Stack,
  args: { children: null },
} satisfies Meta<typeof Stack>;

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
