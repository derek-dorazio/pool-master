import { ContestType } from "@poolmaster/contract";
import type { StoryObj } from "@storybook/react-vite";
import { queryOptions } from "@tanstack/react-query";
import { FormatIllustration } from "@/features/contest-types/components";
import footballPhoto from "../../../../public/email/sports/football.jpg";
import { refusedByTheApi } from "@/test/refused-by-the-api";
import { Breadcrumbs } from "./page-header";
import type { GalleryMeta } from "../../../../.storybook/inventory";
import { actionOf } from "./action-of";
import { LandingPage, type LandingHero } from "./landing-page";
import { MainActionTwice } from "./main-action-twice";
import { Page } from "./page";
import { PublicInviteJoinPage } from "./page-templates";
import { SectionCard, SectionRow, SectionRows } from "./section-card";
import { Chip } from "./status-badge";
import { StatusPage } from "./status-page";
import { PanelCard } from "./tile";

const meta = {
  title: "Page templates/LandingPage",
  parameters: {
    inventory: [
      {
        piece: { LandingPage },
        kind: "composite",
        job: "A landing page: a hero with the page's one action, a photo or a drawing, its sections and its small print. It repeats the action in a bar on a phone once the hero's button has scrolled away, and given `reads` it draws loading, failed, not found and no access itself.",
        useWhen: "A public page someone arrives on from an ad, a link or a search.",
        notWhen: [
          { when: "the page is inside the app", use: { Page } },
          { when: "someone arrives from an invite link and is asked to join", use: { PublicInviteJoinPage } },
        ],
        builtFrom: [{ PanelCard }, { Breadcrumbs }, { Chip }, { MainActionTwice }, { StatusPage }],
      },
    ],
  },
} satisfies GalleryMeta<unknown>;

export default meta;
type Story = StoryObj;

const PHONE = { viewport: { value: "phone", isRotated: false } };

type EventPage = { name: string; closesAt: string };

/** Stands in for a generated read and its named options. */
const eventRead = (name: string, send: () => Promise<EventPage>) => queryOptions({ queryKey: ["story", "landing", name], queryFn: send, retry: false });

const photoHero = (event: EventPage): LandingHero => ({
  action: actionOf.goes({ label: "Start your league", testId: "event-start", to: "/start" }),
  art: { photo: footballPhoto },
  breadcrumbs: [{ href: "/how-to-play", label: "How to Play" }, { href: "/how-to-play/football", label: "Football" }, { label: event.name }],
  eyebrow: "NFL",
  facts: [{ kind: "date", value: "2027-01-24" }, { kind: "labelledDate", label: "Entries close", value: event.closesAt }],
  line: "Two games decide the big one. Pick a way to play and get your group in before kickoff.",
  note: { kind: "offer", text: "Your first league is free" },
  title: event.name,
});

const sections = (
  <>
    {["Ways to play", "Ready before kickoff", "Questions"].map((title) => (
      <SectionCard key={title} title={title}>
        <SectionRows>{["Pick'em", "Confidence", "Squares", "Brackets"].map((name) => <SectionRow key={name} name={name} />)}</SectionRows>
      </SectionCard>
    ))}
  </>
);

function eventPage(name: string, send: () => Promise<EventPage>) {
  return (
    <LandingPage
      hero={photoHero}
      loading="Loading the event..."
      reads={eventRead(name, send)}
      smallPrint={() => "Not affiliated with the NFL or any sports league."}
      testId="event"
      wayBack={{ back: { label: "See every way to play", to: "/how-to-play" }, notFound: { title: "This page has moved", body: "The event it was about is over." } }}
    >
      {() => sections}
    </LandingPage>
  );
}

const loaded = () => Promise.resolve({ name: "Championship Weekend", closesAt: "2027-01-24T20:00:00Z" });

/** A sport's photo across the top. */
export const WithAPhoto: Story = { render: () => eventPage("photo", loaded) };
/** On a phone: scroll down to see the bar take over from the hero's button, and the room under the small print. */
export const WithAPhotoOnAPhone: Story = { globals: PHONE, render: () => eventPage("photo-phone", loaded) };

const pictureHero: LandingHero = {
  action: actionOf.goes({ label: "Start a Clutch Card", testId: "card-start", to: "/start" }),
  art: { picture: <FormatIllustration contestType={ContestType.CLUTCH_CARD} size="besideIntro" /> },
  eyebrow: "Clutch Card",
  line: "Pick one player for each round. Every stat counts toward your card.",
  note: { kind: "text", text: "Free to start. No card needed." },
  secondAction: actionOf.goes({ label: "See the cards", to: "#card-types" }),
  title: ["Who shows up", "when it counts?"],
};

/** A drawing beside the words, a second action, and a title of two lines. Nothing is read, so the hero and sections are given as they are. */
export const WithAPicture: Story = {
  render: () => <LandingPage hero={pictureHero} smallPrint="Not affiliated with any sports league." testId="card">{sections}</LandingPage>,
};
export const WithAPictureOnAPhone: Story = { ...WithAPicture, globals: PHONE };

export const Loading: Story = { render: () => eventPage("loading", () => new Promise(() => undefined)) };
export const Failed: Story = { render: () => eventPage("failed", () => Promise.reject(refusedByTheApi("INTERNAL"))) };
/** An old ad's address, which the API no longer knows: one way on. */
export const NotFound: Story = { render: () => eventPage("not-found", () => Promise.reject(refusedByTheApi("NOT_FOUND"))) };
