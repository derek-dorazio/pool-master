import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { ToolsArea } from "./nav-menus";

describe("ToolsArea", () => {
  function renderArea() {
    render(
      <MemoryRouter>
        <ToolsArea
          back={{ label: "Back to league", testId: "tools-back", to: "/leagues/l1" }}
          eyebrow="Commissioner tools"
          tabs={[
            { isActive: false, label: "Settings", testId: "tools-settings", to: "/leagues/l1/admin" },
            { isActive: true, label: "Members", testId: "tools-members", to: "/leagues/l1/admin/teams" },
          ]}
          tabsLabel="Commissioner tools"
          testId="tools"
          title="Saturday Golf League"
        >
          <p>Members page body</p>
        </ToolsArea>
      </MemoryRouter>,
    );
  }

  it("names the area in gold and what it acts on in one slim band, with a plain link back", () => {
    renderArea();

    const band = screen.getByTestId("tools-band");
    expect(within(band).getByText("Commissioner tools")).toHaveClass("text-primary");
    expect(within(band).getByText("Saturday Golf League")).toBeVisible();
    expect(within(band).getByRole("link", { name: "Back to league" })).toHaveAttribute("href", "/leagues/l1");
  });

  it("shows the tools as one row of tab links, marking only the open tool as the current page", () => {
    renderArea();

    const tabs = screen.getByRole("navigation", { name: "Commissioner tools" });
    expect(within(tabs).getByRole("link", { name: "Settings" })).not.toHaveAttribute("aria-current");
    expect(within(tabs).getByRole("link", { name: "Members" })).toHaveAttribute("aria-current", "page");
  });

  it("renders the page below the band and tabs", () => {
    renderArea();

    expect(screen.getByText("Members page body")).toBeVisible();
  });

  it("adds no second row of tabs unless the open tool has its own choices", () => {
    renderArea();

    expect(screen.getAllByRole("navigation")).toHaveLength(1);
  });

  it("shows the open tool's own choices as a second row of tab links under the tools, marking the open one", () => {
    render(
      <MemoryRouter>
        <ToolsArea
          back={{ label: "Exit Manage", testId: "tools-back", to: "/" }}
          eyebrow="Root admin"
          subTabs={{
            items: [
              { isActive: true, label: "Golf", testId: "tools-golf", to: "/manage/sports/golf" },
              { isActive: false, label: "Tennis", testId: "tools-tennis", to: "/manage/sports/tennis" },
            ],
            label: "Sports",
          }}
          tabs={[{ isActive: true, label: "Sports", testId: "tools-sports", to: "/manage/sports" }]}
          tabsLabel="Manage"
          title="Manage"
        >
          <p>Golf page body</p>
        </ToolsArea>
      </MemoryRouter>,
    );

    const sports = screen.getByRole("navigation", { name: "Sports" });
    expect(within(sports).getByRole("link", { name: "Golf" })).toHaveAttribute("aria-current", "page");
    expect(within(sports).getByRole("link", { name: "Tennis" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("navigation", { name: "Manage" })).toBeInTheDocument();
  });
});
