import type { StoryObj } from "@storybook/react-vite";
import { refusedByTheApi } from "@/test/refused-by-the-api";
import { QueryState } from "./read-states";
import { Text } from "./text";
import { Notice } from "./notice";
import { PendingPage } from "./pending-page";
import { SectionCard } from "./section-card";
import { StatusPage } from "./status-page";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const refetch = () => undefined;

/**
 * One query outside a section, such as in a dialog or a peek. A section gives its reads to
 * `SectionCard` instead (Sections/SectionCard, the stories that start with "Reads").
 */
const meta = {
  title: "Feedback/QueryState",
  parameters: {
    inventory: [
      {
        piece: { QueryState },
        kind: "composite",
        job: "One query's loading, failed and empty states, with Try again from the query itself, then its body once the data is there. A refresh that goes wrong keeps the body under a notice.",
        useWhen: "One query is read outside a section: in a dialog, a peek, or a piece of a section whose read needs a value from the section's.",
        notWhen: [
          { when: "a section waits on the read: give the card `reads`", use: { SectionCard } },
          { when: "the whole page is only a status", use: { StatusPage } },
          { when: "the header names the thing being read", use: { PendingPage } },
          { when: "the message is not a read's state", use: { Notice } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof QueryState>;

export default meta;
type Story = StoryObj;

export const Loading: Story = {
  render: () => <QueryState query={{ data: undefined, isError: false, error: null, refetch }} rows={3}>{() => null}</QueryState>,
};

export const Failed: Story = {
  render: () => <QueryState query={{ data: undefined, isError: true, error: new Error("Failed to fetch"), refetch }}>{() => null}</QueryState>,
};

/** The data is the API's last answer: running the read again went wrong. */
export const NotRefreshed: Story = {
  render: () => (
    <QueryState query={{ data: ["Scheffler", "McIlroy"], isError: true, error: new Error("Failed to fetch"), refetch }}>
      {(rows) => <Text>{rows.join(", ")}</Text>}
    </QueryState>
  ),
};

/** The API answers that the thing is not there, and the piece says the words the page gave. */
export const NotFound: Story = {
  render: () => (
    <QueryState notFound="This entry has no results." query={{ data: undefined, isError: true, error: refusedByTheApi("NOT_FOUND"), refetch }}>
      {() => null}
    </QueryState>
  ),
};

export const Empty: Story = {
  render: () => (
    <QueryState empty="No entries yet." isEmpty={(rows) => rows.length === 0} query={{ data: [] as string[], isError: false, error: null, refetch }}>
      {() => null}
    </QueryState>
  ),
};

export const Body: Story = {
  render: () => (
    <QueryState query={{ data: ["Scheffler", "McIlroy"], isError: false, error: null, refetch }}>
      {(rows) => <Text>{rows.join(", ")}</Text>}
    </QueryState>
  ),
};
