import type { Meta, StoryObj } from "@storybook/react-vite";
import { ToolsArea } from "./nav-menus";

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
} satisfies Meta<typeof ToolsArea>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Leaves with the last mode of the shared navigation (#4309); no new caller. */
export const Default: Story = {};
