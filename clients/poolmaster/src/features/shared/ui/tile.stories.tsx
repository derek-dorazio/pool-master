import type { StoryObj } from "@storybook/react-vite";
import { Trophy } from "lucide-react";
import footballPhoto from "../../../../public/email/sports/football.jpg";
import { actionOf } from "./action-of";
import { Eyebrow } from "./eyebrow";
import { Heading } from "./heading";
import { Grid, Row, Stack } from "./layout";
import { MineMarker } from "./mine-marker";
import { Text } from "./text";
import { PanelCard, Tile } from "./tile";
import { ExpandableTile } from "./expandable-tile";
import { LinkTile } from "./link-tile";
import { SectionCard } from "./section-card";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/Tile",
  component: Tile,
  args: { children: <Text>A bordered box.</Text> },
  parameters: {
    inventory: [
      {
        piece: { Tile },
        kind: "primitive",
        job: "A bordered box with the one 8px content corner. `emphasis` colours its whole edge: `featured` gold for the one of a set to look at first, `mine` for the viewer's own, `danger` for something to put right before going on. The red fill, `variant=\"danger\"`, is an area whose action destroys something. `padding=\"none\"` is for content that reaches the edges, such as a list of rows, and clips it to the corners. `foot` is the card's one or two actions, as `actionOf` data, at its bottom left, so the buttons line up across a `Grid`, and `title` is that card's title.",
        useWhen: "A card that is not a page section: a landing tile, a panel, a frame for a list.",
        notWhen: [
          { when: "the box has a title and no action of its own", use: { SectionCard } },
          { when: "the whole tile is a link", use: { LinkTile } },
          { when: "the tile opens in place", use: { ExpandableTile } },
          { when: "it is one of the few panels that stand apart from the page", use: { PanelCard } },
        ],
      },
      {
        piece: { PanelCard },
        kind: "primitive",
        job: "The same box with the larger corner, for a panel that stands apart from the page. With `photo` it carries a sport's photo across its top, as the one panel that opens a page.",
        useWhen: "Only the panels the UX rules name, such as the sign-in panel, and an event page's hero (one photo panel to a page).",
        notWhen: [
          { when: "it is any ordinary card", use: { Tile } },
          { when: "it is a section of a page", use: { SectionCard } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Tile>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Subtle: Story = { args: { variant: "subtle" } };
export const Inverse: Story = { args: { variant: "inverse" } };
export const InverseDeep: Story = { args: { variant: "inverseDeep" } };
/** The one of a set to look at first. At most one in a set. */
export const Featured: Story = { args: { emphasis: "featured" } };
/** The viewer's own, always beside its "Yours" mark. */
export const Mine: Story = { args: { children: <Row><Text variant="strong">Weekend Warriors</Text><MineMarker /></Row>, emphasis: "mine", variant: "subtle" } };
/** Something to put right before going on, with the words that say what. */
export const Danger: Story = { args: { children: <Text as="p" tone="danger">$300 over the cap. Drop a golfer to save.</Text>, emphasis: "danger" } };
export const SmallPadding: Story = { args: { padding: "sm" } };
/** Content that reaches the edges is clipped to the corners. */
export const NoPadding: Story = { args: { children: <div className="bg-surface-inverse p-2"><Text tone="onInverse">A strip across the top</Text></div>, padding: "none" } };
/** `PanelCard`: the panel corner, for a panel that stands apart from the content. */
export const Panel: Story = { render: (args) => <PanelCard {...args} />, args: { variant: "inverse" } };
export const LiveEdge: Story = { render: (args) => <PanelCard {...args} />, args: { edge: "live", variant: "inverse" } };
export const OpenEdge: Story = { render: (args) => <PanelCard {...args} />, args: { edge: "open", variant: "inverse" } };

const ways = [
  { name: "Survivor", line: "Pick one winner a week. Lose and you are out." },
  { name: "Pick'em", line: "Pick the winner of every game, with a confidence number on each. The most points over the season takes it, and a week you miss scores nothing." },
  { name: "Squares", line: "Claim boxes on a grid." },
] as const;

/** `title` and `foot`: a card draws its own title and has its action at its bottom left. The cards of a row are one height, so the buttons line up. */
export const WithFoot: Story = {
  render: () => (
    <Grid columns={3}>
      {ways.map(({ line, name }) => (
        <Tile foot={actionOf.create({ label: "Create this contest", to: "/contests/new" })} key={name} padding="sm" title={name}>
          <Text as="p" variant="meta">{line}</Text>
        </Tile>
      ))}
    </Grid>
  ),
};
/** `titleIn="group"`: cards in a named group inside a section have a smaller title, here with the small line over it. */
export const TitledInAGroup: Story = {
  render: () => (
    <Grid columns={3}>
      {ways.map(({ line, name }) => (
        <Tile eyebrow={{ icon: Trophy, words: name }} foot={actionOf.create({ label: "Create this contest", to: "/contests/new" })} key={name} padding="sm" title={`Season ${name}`} titleIn="group">
          <Text as="p" variant="meta">{line}</Text>
        </Tile>
      ))}
    </Grid>
  ),
};
/** A foot of two actions, the main one last, on panels. */
export const PanelWithFoot: Story = {
  render: () => (
    <Grid>
      {ways.slice(0, 2).map(({ line, name }) => (
        <PanelCard foot={[actionOf.goes({ label: `Start with ${name}`, to: "/start" }), actionOf.goes({ label: "How it plays", to: "/how-to-play" })]} key={name} title={name}>
          <Text as="p" variant="meta">{line}</Text>
        </PanelCard>
      ))}
    </Grid>
  ),
};

const eventHero = (
  <Stack>
    <Eyebrow>January 24</Eyebrow>
    <Heading level={1} variant="hero">Championship Weekend</Heading>
    <Text as="p" size="base" variant="meta">Four teams left, two games, one afternoon.</Text>
  </Stack>
);

/** `PanelCard` with `photo`: the one panel that opens a page, its sport's photo across the top. */
export const WithPhoto: Story = { render: () => <PanelCard photo={{ src: footballPhoto }}>{eventHero}</PanelCard> };
/** A photo that will not load leaves the content alone in its panel. */
export const PhotoMissing: Story = { render: () => <PanelCard photo={{ src: "missing.jpg" }}>{eventHero}</PanelCard> };
