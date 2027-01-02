import type { StoryObj } from "@storybook/react-vite";
import { PageHeaderPlaceholder, TitlePlaceholder } from "./header-placeholder";
import { Page } from "./page";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Page templates/Header placeholders",
  component: PageHeaderPlaceholder,
  parameters: {
    inventory: [
      {
        piece: { PageHeaderPlaceholder },
        kind: "composite",
        job: "Holds a page header's place while the thing it names is still being read, so the frame stays put.",
        useWhen: "Inside a page frame in shared UI. It is not exported to features.",
        notWhen: [
          { when: "a page waits on a read: give the page `reads`, and it draws this", use: { Page } },
          { when: "only the title waits", use: { TitlePlaceholder } },
        ],
      },
      {
        piece: { TitlePlaceholder },
        kind: "composite",
        job: "Holds a page title's place while the thing it names is still being read.",
        useWhen: "Inside a page frame in shared UI whose other header parts are already known. It is not exported to features.",
        notWhen: [{ when: "the whole header waits", use: { PageHeaderPlaceholder } }],
      },
    ],
  },
} satisfies GalleryMeta<typeof PageHeaderPlaceholder>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Header: Story = {};

/** The title alone, for a frame whose other header parts are already known. */
export const Title: Story = { render: () => <TitlePlaceholder /> };
