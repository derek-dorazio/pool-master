import type { StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { actionOf } from "./action-of";
import { ExpandableRow } from "./expandable-row";
import { ExpandableRows } from "./expandable-rows";
import { FaqList } from "./faq-list";
import { SectionCard } from "./section-card";
import { LoadingState } from "./state";
import { Text } from "./text";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const row = (name: string) => (
  <ExpandableRow about={name} actions={[actionOf.opens({ label: "Withdraw", opens: fn() })]} key={name} label={`Picks for ${name}`} look="bar" summary={<Text variant="strong">{name}</Text>}>
    <div className="px-4 py-3"><Text as="p" variant="meta">Scheffler -8 · McIlroy -5 · Åberg -3</Text></div>
  </ExpandableRow>
);

const meta = {
  title: "More info/ExpandableRows",
  component: ExpandableRows,
  args: {
    children: ["Weekend Warriors 1", "Weekend Warriors 2"].map(row),
    empty: { action: actionOf.opens({ label: "Start entry", opens: fn() }), title: "No entries yet" },
    testId: "story-rows",
  },
  parameters: {
    inventory: [
      {
        piece: { ExpandableRows },
        kind: "composite",
        job: "A list of rows that open, which can lose or gain a row while the page is open. It keeps the keyboard's place when a row goes, and says what the list says while it has none.",
        useWhen: "A list of `ExpandableRow`s whose rows can be taken away or added in front of the person, such as the entries of a contest still open.",
        notWhen: [
          { when: "the rows are fixed, such as a form's folded part", use: { ExpandableRow } },
          { when: "the rows are questions and answers", use: { FaqList } },
          { when: "no row opens", use: { SectionCard } },
        ],
        builtFrom: [{ LoadingState }],
      },
    ],
  },
} satisfies GalleryMeta<typeof ExpandableRows>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Two entries, each with its own action. */
export const Rows: Story = {};
/** The last row has gone: the same place on the page says so, and offers the first one. */
export const Empty: Story = { args: { children: [] } };
