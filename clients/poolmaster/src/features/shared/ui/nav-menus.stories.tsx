import type { StoryObj } from "@storybook/react-vite";
import { LeagueMenu, ToolsArea } from "./nav-menus";
import { PageTabs } from "./page-tabs";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Navigation/LeagueMenu",
  component: LeagueMenu,
  args: {
    "aria-label": "League",
    items: [
      { isActive: true, label: "Home", testId: "home", to: "/" },
      { isActive: false, label: "Contests", testId: "contests", to: "/contests" },
      { isActive: false, label: "My team", testId: "team", to: "/team" },
      { isActive: false, label: "Members", testId: "members", to: "/members" },
    ],
  },
  parameters: {
    inventory: [
      {
        piece: { LeagueMenu },
        kind: "composite",
        job: "The one row of links every member page in a league shares, under the app bar.",
        useWhen: "A member page inside a league.",
        notWhen: [
          { when: "it is commissioner tools or Manage", use: { ToolsArea } },
          { when: "they are one page's own views", use: { PageTabs } },
        ],
      },
      {
        piece: { ToolsArea },
        kind: "composite",
        job: "The frame of commissioner tools and Manage: a slim navy band naming the area and the way back, the tools as tabs, and an optional second row for the open tool's own choices.",
        useWhen: "A commissioner or admin area with several tools.",
        notWhen: [
          { when: "it is a member page in a league", use: { LeagueMenu } },
          { when: "they are one page's own views", use: { PageTabs } },
        ],
        builtFrom: [{ PageTabs }],
      },
    ],
  },
} satisfies GalleryMeta<typeof LeagueMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
