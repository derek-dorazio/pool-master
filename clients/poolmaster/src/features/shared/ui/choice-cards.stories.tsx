import type { StoryObj } from "@storybook/react-vite";
import { queryOptions } from "@tanstack/react-query";
import { Coins, Layers, Swords } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { galleryAnswersWhatItSaved } from "@/test/form-gallery-sample";
import { ChoiceCard } from "./choice-card";
import { ChoiceCards } from "./choice-cards";
import { ChoiceList } from "./choice-list";
import { CountPeek } from "./count-peek";
import { FilterPicker } from "./filter-picker";
import { FormPage } from "./form-page";
import { ReadOnlyDetailModal } from "./modal-templates";
import { Page } from "./page";
import { refusalOf } from "./refusal";
import { Text } from "./text";
import { useChosenCard } from "./use-address-choice";
import type { GalleryMeta } from "../../../../.storybook/inventory";

// In an app the cards, what is refused and why, the counts and the ranges come from an API read.
type Golfer = { name: string };
const FORMATS = [
  { value: "TIERED", label: "Tiered picks", description: "Pick one golfer from each tier.", icon: Layers, link: { label: "How to Play", to: "/how-to-play" } },
  { value: "BUDGET", label: "Budget", description: "Build a team under a budget. Every golfer has a price, and the best four scores count.", icon: Coins, link: { label: "How to Play", to: "/how-to-play" } },
  { value: "BRACKET", label: "Bracket", description: "Pick the winner of every match.", icon: Swords, refusal: refusalOf("ContestEntryRefusal", "ENTRIES_CLOSED"), link: { label: "How to Play", to: "/how-to-play" } },
] as const;
const PRESETS = [
  { value: "classic", label: "Classic", description: "Six tiers, best four count." },
  { value: "short", label: "Short card", description: "Four tiers, every golfer counts." },
];
// The setup the API marks as the default, which is not always the first in its order.
const PRESET_DEFAULT = { value: "short" };
const golfers = (count: number) => queryOptions({
  queryKey: ["gallery-choice-cards", count],
  queryFn: (): Promise<Golfer[]> => Promise.resolve(Array.from({ length: count }, (_, index) => ({ name: `Golfer ${String(index + 1)}` }))),
});
const coverage = (count: number, part: string) => ({
  count: `${String(count)} golfers`,
  title: `${String(count)} golfers in ${part}`,
  names: golfers(count),
  nameOf: (golfer: Golfer) => golfer.name,
});
const STARTS = [
  { value: "round-1", label: "Round 1", description: "Thursday, April 8", count: coverage(89, "Round 1") },
  { value: "round-3", label: "Round 3", description: "Saturday, April 10", count: coverage(54, "Round 3") },
];

const zSetUpRequest = z.object({
  name: z.string().min(1).max(40),
  entriesPerMember: z.number().int().min(1).max(5),
  lastPickMinutes: z.number().int(),
  payouts: z.array(z.number().int().min(1).max(100)).min(1).max(5),
  isPrivate: z.boolean(),
});
type SetUp = z.output<typeof zSetUpRequest>;
const creates = galleryAnswersWhatItSaved<SetUp>(true);

function SetUpForm() {
  const [preview, setPreview] = useState<SetUp | null>(null);
  return (
    <>
      <FormPage
        cancelTo="/"
        check={{ label: "Preview picks", opens: setPreview }}
        creates="Create contest"
        fields={(field) => [
          field.section({ title: "Name", step: 1, help: "Members see it on the contest and in every email about it." }, [
            field.text("name", { label: "Contest name" }),
          ]),
          field.section({ title: "Entries", step: 2 }, [
            field.choice("entriesPerMember", { label: "Entries for each member", min: 1, max: 5, labelOf: String }),
            field.choice("lastPickMinutes", { label: "Picks close", options: [{ value: 0, label: "At tee time" }, { value: 15, label: "15 minutes before" }, { value: 60, label: "An hour before" }] }),
          ]),
          field.section({ title: "Payouts and visibility", step: 3, help: "Shown on the contest. Nothing is charged or paid here." }, [
            field.numbers("payouts", { label: "Share for each place", helperText: "First place first." }),
            field.yesNo("isPrivate", { label: "Only members can see it" }),
          ]),
        ]}
        inSection
        request={(body) => ({ path: { id: "league-1" }, body })}
        schema={zSetUpRequest}
        testId="gallery-set-up"
        title="Set up"
        values={{ name: "Masters Pool", entriesPerMember: 1, lastPickMinutes: 0, payouts: [60, 30, 10], isPrivate: true }}
        write={creates}
      />
      <ReadOnlyDetailModal
        detailContent={<Text>{`${preview?.name ?? ""}: ${String(preview?.entriesPerMember ?? "")} entries each, paying ${preview?.payouts.join(", ") ?? ""}.`}</Text>}
        onCancel={() => setPreview(null)}
        onOpenChange={() => setPreview(null)}
        open={preview !== null}
        size="sm"
        testId="gallery-preview"
        title="Preview picks"
      />
    </>
  );
}

/** A page that reads the same choices as its cards and draws the rest from them. */
function SetUpAContest() {
  const format = useChosenCard("format", FORMATS, "nothing");
  const preset = useChosenCard("preset", PRESETS, PRESET_DEFAULT);
  const start = useChosenCard("start", STARTS);
  return (
    <Page header={{ title: "The Masters" }} testId="gallery-set-up-page">
      <ChoiceCards label="Format" opensOn="nothing" options={FORMATS} param="format" testId="format" />
      {format === null ? null : (
        <>
          <ChoiceCards label="Setup" opensOn={PRESET_DEFAULT} options={PRESETS} param="preset" testId="preset" />
          <ChoiceCards label="Starts" options={STARTS} param="start" testId="start" />
          <SetUpForm key={`${format}:${preset ?? ""}:${start ?? ""}`} />
        </>
      )}
    </Page>
  );
}

const meta = {
  title: "Forms/ChoiceCards",
  component: SetUpAContest,
  parameters: {
    inventory: [
      {
        piece: { ChoiceCards },
        kind: "composite",
        job: "A handful of cards, one chosen, for a choice kept in the page's link that decides what the page below is. Each card has a line to choose by and, under it, the API's reason it cannot be chosen now, one link, and a count that opens its names. Changing the choice with changes in a form below asks \"Discard your changes?\", as any link does.",
        useWhen: "The choice is in the address, the page below depends on it, and each option needs a line to choose by: a contest's format, its setup, where it starts.",
        notWhen: [
          { when: "it is a value the form sends with the rest (field.choice, with look cards)", use: { FormPage } },
          { when: "a name is enough to choose by, or the list is long and nested", use: { ChoiceList } },
          { when: "it narrows a list", use: { FilterPicker } },
          { when: "the choice is neither sent by a form nor in the address", use: { ChoiceCard } },
        ],
        builtFrom: [{ CountPeek }],
      },
    ],
  },
} satisfies GalleryMeta<typeof SetUpAContest>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Nothing is chosen until the address names a format; choose one and its setup, its start and the
 * form appear. Type in the form, then choose another card: it asks first. Put "60, 3.5" in the
 * shares and press Preview picks: it checks the form as Create contest does, and sends nothing.
 */
export const SetUp: Story = { globals: { viewport: { value: "desktop", isRotated: false } } };
/** The same on a phone: one card a row, its line close under it. */
export const SetUpOnAPhone: Story = {};
/** Cards with nothing under them. */
export const CardsOnly: StoryObj = { render: () => <ChoiceCards label="Setup" options={PRESETS} param="preset" testId="preset" /> };
