import type { StoryObj } from "@storybook/react-vite";
import { ToolsArea } from "./nav-menus";
import { NavigationBar } from "./navigation-bar";
import { PageTabs } from "./page-tabs";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Navigation/ToolsArea",
  component: ToolsArea,
  args: {
    back: { label: "Back to league", testId: "back", to: "/" },
    children: "The open tool's page",
    eyebrow: "Commissioner tools",
    tabs: [
      { isActive: true, label: "Settings", testId: "settings", to: "/settings" },
      { isActive: false, label: "Members", testId: "members", to: "/members" },
    ],
    tabsLabel: "Commissioner tools",
    title: "Weekend Warriors",
  },
  parameters: {
    inventory: [
      {
        piece: { ToolsArea },
        kind: "composite",
        job: "The old frame of commissioner tools and Manage: a navy band naming the area and the way back, and the tools as tabs. It leaves with the last mode of the shared navigation (#4309).",
        useWhen: "Never in new work: only commissioner tools and Manage, until the app shell draws their navigation.",
        notWhen: [
          { when: "a page needs navigation", use: { NavigationBar } },
        ],
        builtFrom: [{ PageTabs }],
      },
    ],
  },
} satisfies GalleryMeta<typeof ToolsArea>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
