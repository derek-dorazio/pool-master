import type { StoryObj } from "@storybook/react-vite";
import { actionOf } from "./action-of";
import { AppFrame } from "./app-frame";
import { Page } from "./page";
import { Text } from "./text";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const LINKS = [
  { label: "How to Play", testId: "gallery-frame-how-to-play", to: "/how-to-play" },
  { label: "Plans", testId: "gallery-frame-plans", to: "/plans" },
];
const FOOTER = LINKS.map((link) => ({ ...link, testId: `${link.testId}-footer` }));

const chooser = {
  current: { name: "Weekend Warriors" },
  rows: [
    { id: "WARRIORS", name: "Weekend Warriors", to: "/league/WARRIORS", isCurrent: true, isCommissioner: true, quietNote: null },
    { id: "OFFICE", name: "Office Pool", to: "/league/OFFICE", isCurrent: false, isCommissioner: false, quietNote: null },
  ],
  join: actionOf.goes({ label: "Join another league", to: "?joinLeague=1" }),
  create: actionOf.goes({ label: "Create league", to: "?createLeague=1" }),
  testId: "gallery-frame-chooser",
};

// Stands in for the account menu, which is a feature's own component.
const account = <Text tone="onInverse" variant="nav">SR</Text>;

const meta = {
  title: "Layout/AppFrame",
  component: AppFrame,
  args: {
    children: <Text>The page.</Text>,
    end: { account },
    footerLinks: FOOTER,
    home: "/",
    navigation: null,
  },
  parameters: {
    layout: "fullscreen",
    inventory: [
      {
        piece: { AppFrame },
        kind: "composite",
        job: "The frame every screen sits in: the app bar (brand, league chooser, account menu or a signed-out visitor's links), the navigation under it, the page, and the footer, with the header, main and footer landmarks and the skip link.",
        useWhen: "Once, by the app shell.",
        notWhen: [
          { when: "it is a page's own layout", use: { Page } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof AppFrame>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Signed in, in a league: the chooser sits beside the brand on a laptop and takes its own row on a phone. */
export const SignedIn: Story = { args: { chooser } };

/** Signed out: no chooser, and two links at the end of the bar. */
export const SignedOut: Story = { args: { end: { links: LINKS } } };

/** No chooser (a root admin in Manage): no empty middle, and no empty second row on a phone. */
export const NoChooser: Story = {};
