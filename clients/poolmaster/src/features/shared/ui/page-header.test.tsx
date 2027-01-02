import { UserStatus } from "@poolmaster/contract";
import { enumLabel } from "@poolmaster/contract/display-strings";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { Button } from "./button";
import { PageHeader } from "./page-header";

function renderHeader(ui: React.ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

describe("PageHeader", () => {
  it("shows the title as the page's one h1, in its header", () => {
    renderHeader(<PageHeader testId="members" title="Members" />);

    const heading = screen.getByRole("heading", { level: 1, name: "Members" });
    expect(heading).toHaveAttribute("data-testid", "members-name");
    expect(screen.getByTestId("members").tagName).toBe("HEADER");
  });

  it("draws an icon in the avatar square named after the title", () => {
    renderHeader(<PageHeader icon={<span>🏆</span>} title="Big Dawgs" />);

    expect(screen.getByLabelText("Big Dawgs icon")).toHaveTextContent("🏆");
  });

  it("shows the caller's own avatar in place of the standard square, and draws no second one", () => {
    renderHeader(
      <PageHeader avatar={<span aria-label="Casey Crushers icon" className="team-icon-theme-ocean" />} title="Casey Crushers" />,
    );

    expect(screen.getAllByLabelText("Casey Crushers icon")).toHaveLength(1);
  });

  it("shows no picture when given neither an icon nor an avatar", () => {
    renderHeader(<PageHeader title="Members" />);

    expect(screen.queryByLabelText("Members icon")).not.toBeInTheDocument();
  });

  it("shows the fact line and the rule line under the title", () => {
    renderHeader(
      <PageHeader
        description="Members never see which plan it is on."
        meta={<span>12 members · 2 active contests</span>}
        title="Plan"
      />,
    );

    expect(screen.getByText("12 members · 2 active contests")).toBeInTheDocument();
    expect(screen.getByText("Members never see which plan it is on.")).toBeInTheDocument();
  });

  it("puts actions in the right slot beside the title", () => {
    renderHeader(<PageHeader actions={<Button>Edit team</Button>} testId="team" title="Casey Crushers" />);

    const slot = screen.getByTestId("team-actions");
    expect(within(slot).getByRole("button", { name: "Edit team" })).toBeInTheDocument();
  });

  it("puts the page's search in the right slot", () => {
    renderHeader(<PageHeader search={<input aria-label="Find a member" type="search" />} testId="members" title="Members" />);

    const slot = screen.getByTestId("members-search");
    expect(within(slot).getByRole("searchbox", { name: "Find a member" })).toBeInTheDocument();
    expect(screen.queryByTestId("members-actions")).not.toBeInTheDocument();
  });

  it("links each breadcrumb up the trail and marks the current page", () => {
    renderHeader(
      <PageHeader breadcrumbs={[{ href: "/manage", label: "Manage" }, { label: "Users" }]} title="Users" />,
    );

    expect(screen.getByRole("link", { name: "Manage" })).toHaveAttribute("href", "/manage");
    expect(screen.getByText("Users", { selector: "span" })).toHaveAttribute("aria-current", "page");
  });

  it("puts the breadcrumb on the header's first line, above the title", () => {
    renderHeader(
      <PageHeader breadcrumbs={[{ href: "/manage", label: "Manage" }, { label: "Users" }]} testId="users" title="Users" />,
    );

    const trailRow = screen.getByTestId("users-trail-row");
    expect(within(trailRow).getByRole("navigation", { name: "Breadcrumbs" })).toBeInTheDocument();
    expect(trailRow.compareDocumentPosition(screen.getByTestId("users-title-row")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("puts the status chip at the right end of the breadcrumb line when there is a trail", () => {
    renderHeader(
      <PageHeader
        actions={<Button>Edit</Button>}
        breadcrumbs={[{ href: "/contests", label: "Contests" }, { label: "Masters Pool" }]}
        status={<span>Live</span>}
        testId="contest"
        title="Masters Pool"
      />,
    );

    const slot = screen.getByTestId("contest-status-slot");
    expect(slot).toHaveTextContent("Live");
    expect(screen.getByTestId("contest-trail-row")).toContainElement(slot);
    expect(screen.getByTestId("contest-title-row")).not.toContainElement(slot);
  });

  it("ends the title row with the status chip, when there is no trail", () => {
    renderHeader(
      <PageHeader actions={<Button>Edit team</Button>} status={<span>12 entries</span>} testId="team" title="Casey Crushers" />,
    );

    const slot = screen.getByTestId("team-status-slot");
    expect(slot).toHaveTextContent("12 entries");
    expect(screen.getByTestId("team-title-row")).toContainElement(slot);
    expect(screen.queryByTestId("team-trail-row")).not.toBeInTheDocument();
  });

  it("shows no status slot when the page has no status", () => {
    renderHeader(<PageHeader testId="members" title="Members" />);

    expect(screen.queryByTestId("members-status-slot")).not.toBeInTheDocument();
  });

  it("shows what the page puts beside the title, such as an info icon", () => {
    renderHeader(<PageHeader testId="entry" title="Birdie Hunters 2" titleAside={<button aria-label="Entry status">i</button>} />);

    const titleRow = within(screen.getByTestId("entry-title-row"));
    expect(titleRow.getByRole("heading", { level: 1, name: "Birdie Hunters 2" })).toBeInTheDocument();
    expect(titleRow.getByRole("button", { name: "Entry status" })).toBeInTheDocument();
  });

  it("takes several lines under the fact line, each its own paragraph", () => {
    renderHeader(<PageHeader description={<><p>Your best: 3rd.</p><p>Final standings.</p></>} title="Masters Pool" />);

    expect(screen.getByText("Your best: 3rd.").tagName).toBe("P");
    expect(screen.getByText("Final standings.")).toBeInTheDocument();
  });

  it("gives a page filter a line of its own under the title row", () => {
    renderHeader(<PageHeader tabsEnd={<span>Sport: Golf</span>} testId="how" title="How to Play" />);

    expect(within(screen.getByTestId("how-tab-row")).getByText("Sport: Golf")).toBeInTheDocument();
  });

  it("draws facts given as data in the page's order", () => {
    renderHeader(<PageHeader facts={[{ kind: "text", text: "2 owners" }, { kind: "text", text: "Active" }]} testId="team" title="Casey Crushers" />);

    expect(screen.getByTestId("team-meta")).toHaveTextContent(/^2 ownersActive$/);
  });

  it("draws a status given as data as its badge in the header's status slot, and no slot for a status the API has not sent", () => {
    const { unmount } = renderHeader(<PageHeader status={{ kind: "status", enumName: "UserStatus", value: UserStatus.INACTIVE }} testId="account" title="My account" />);
    expect(within(screen.getByTestId("account-status-slot")).getByTestId("account-status")).toHaveTextContent(enumLabel("UserStatus", UserStatus.INACTIVE));
    unmount();

    renderHeader(<PageHeader status={{ kind: "status", enumName: "UserStatus", value: null }} testId="account" title="My account" />);
    expect(screen.queryByTestId("account-status-slot")).not.toBeInTheDocument();
  });

  it("keeps the other facts when a time counted down has passed, with nothing in its place", () => {
    renderHeader(<PageHeader
      facts={[
        { kind: "text", text: "Tiered" },
        { kind: "timeUntil", asOf: { answeredAt: "2027-04-08T12:36:00.000Z", receivedAt: Date.now() }, label: "Entries close in", until: "2027-04-08T12:35:00.000Z" },
        { kind: "text", text: "12 entered" },
      ]}
      testId="contest"
      title="Masters Pick 6"
    />);

    expect(screen.getByTestId("contest-meta")).toHaveTextContent(/^Tiered12 entered$/);
  });

  it("gives a description in words the header's test id, and takes facts or a drawn line, never both", () => {
    renderHeader(<PageHeader description="Friends from work" testId="league" title="Weekend Warriors" />);
    expect(screen.getByTestId("league-description")).toHaveTextContent(/^Friends from work$/);

    // @ts-expect-error -- one line, in one form
    const refused = <PageHeader facts={[{ kind: "text", text: "2 owners" }]} meta="2 owners" title="Casey Crushers" />;
    expect(refused).toBeDefined();
  });
});
