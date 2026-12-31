import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { PanelTabbedCard, TabbedCard } from "./tabbed-card";
import { Text } from "./text";
import { PageTabs } from "./page-tabs";
import { SegmentedControl } from "./tabs";
import type { GalleryMeta } from "../../../../.storybook/inventory";

function SignInCard() {
  const [value, setValue] = useState("login");
  return (
    <div className="max-w-md">
      <PanelTabbedCard
        aria-label="Sign in or create account"
        onValueChange={setValue}
        tabs={[
          { label: "Sign in", value: "login", content: <Text>The sign-in form goes here.</Text> },
          { label: "Create account", value: "register", content: <Text>The create account form goes here.</Text> },
        ]}
        value={value}
      />
    </div>
  );
}

const meta = {
  title: "Navigation/TabbedCard",
  component: SignInCard,
  parameters: {
    inventory: [
      {
        piece: { TabbedCard },
        kind: "composite",
        job: "A card whose views switch by quiet tabs along its top, such as Sign in and Create account (PanelTabbedCard is the same as a panel standing apart from the page).",
        useWhen: "One card has two or three views of its own.",
        notWhen: [
          { when: "the views are the page's", use: { PageTabs } },
          { when: "it chooses a value inside a form or panel", use: { SegmentedControl } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof SignInCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Sign in / Create account on the signed-out home: tabs along the top, one view at a time. */
export const Default: Story = {};
