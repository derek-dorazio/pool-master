import type { Meta, StoryObj } from "@storybook/react-vite";
import { QueryState } from "./read-states";
import { Text } from "./text";

const refetch = () => undefined;

/**
 * One query outside a section, such as in a dialog or a peek. A section gives its reads to
 * `SectionCard` instead (Sections/SectionCard, the stories that start with "Reads").
 */
const meta = { title: "Feedback/QueryState" } satisfies Meta;

export default meta;
type Story = StoryObj;

export const Loading: Story = {
  render: () => <QueryState query={{ data: undefined, isError: false, refetch }} rows={3}>{() => null}</QueryState>,
};

export const Failed: Story = {
  render: () => <QueryState query={{ data: undefined, isError: true, refetch }}>{() => null}</QueryState>,
};

export const Empty: Story = {
  render: () => (
    <QueryState empty="No entries yet." isEmpty={(rows) => rows.length === 0} query={{ data: [] as string[], isError: false, refetch }}>
      {() => null}
    </QueryState>
  ),
};

export const Body: Story = {
  render: () => (
    <QueryState query={{ data: ["Scheffler", "McIlroy"], isError: false, refetch }}>
      {(rows) => <Text>{rows.join(", ")}</Text>}
    </QueryState>
  ),
};
