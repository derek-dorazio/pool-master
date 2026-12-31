import type { Meta, StoryObj } from "@storybook/react-vite";
import { BackButton, CreateButton, EditButton } from "./named-buttons";

/**
 * The named buttons a page places itself: Edit, Back and Create. Each has its own word and look,
 * so a page says where the button goes (`to` for a page, `onClick` for a dialog) and nothing
 * about how it is drawn. None of them saves: the form or dialog they open owns the save.
 *
 * Use them for the way into editing a thing, the way into creating one, and the way back from a
 * page that has nothing to show. A press that saves at once is `Button` with its `action`; a
 * form's Save and Cancel are placed by the form; any other link is `LinkButton`.
 */
const meta = {
  title: "Primitives/Named buttons",
  component: EditButton,
} satisfies Meta<typeof EditButton>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The three with their default words: Edit and Back plain, Create as the page's main action. */
export const DefaultWords: Story = {
  args: { to: "." },
  render: () => (
    <div className="flex flex-wrap items-start gap-3">
      <EditButton to="." />
      <BackButton to="." />
      <CreateButton to="." />
    </div>
  ),
};

/** `label` names the thing or the place, keeping the button's own word first. */
export const WithLabels: Story = {
  args: { to: "." },
  render: () => (
    <div className="flex flex-wrap items-start gap-3">
      <EditButton label="Edit picks" to="." />
      <BackButton label="Back to the league" to="." />
      <CreateButton label="Create contest" to="." />
    </div>
  ),
};

/** `size="sm"` for a section's or a row's corner. */
export const Small: Story = {
  args: { to: "." },
  render: () => (
    <div className="flex flex-wrap items-start gap-3">
      <EditButton size="sm" to="." />
      <BackButton size="sm" to="." />
      <CreateButton label="Create contest" size="sm" to="." />
    </div>
  ),
};

/** `onClick` for something the page opens itself, such as a dialog. It looks the same as the link. */
export const OpensOnThePage: Story = {
  args: { to: "." },
  render: () => <CreateButton label="Create league" onClick={() => undefined} />,
};

/** `unavailable` turns it off and says why in a line under it; it then goes nowhere, link or not. */
export const Unavailable: Story = {
  args: { to: "." },
  render: () => <EditButton to="." unavailable="This league is inactive, so it takes no changes." />,
};
