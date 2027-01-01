import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { BackButton, CreateButton, EditButton } from "./named-buttons";
import { refusalOf } from "./refusal";

function Arrived() {
  const location = useLocation();
  return <p data-testid="arrived">{location.pathname} {JSON.stringify(location.state)}</p>;
}

function onAPage(children: ReactNode) {
  return render(
    <MemoryRouter initialEntries={["/start"]}>
      <Routes>
        <Route element={children} path="/start" />
        <Route element={<Arrived />} path="*" />
      </Routes>
    </MemoryRouter>,
  );
}

describe("the named buttons say their own word and draw their own look", () => {
  it("EditButton reads Edit and is drawn as a plain button", () => {
    onAPage(<EditButton to="/team/edit" />);
    expect(screen.getByRole("link", { name: "Edit" })).toHaveAttribute("data-variant", "secondary");
  });

  it("BackButton reads Back and is drawn as a plain button", () => {
    onAPage(<BackButton to="/league" />);
    expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("data-variant", "secondary");
  });

  it("CreateButton reads Create and is drawn as the page's main action", () => {
    onAPage(<CreateButton to="/contests/new" />);
    expect(screen.getByRole("link", { name: "Create" })).toHaveAttribute("data-variant", "primary");
  });

  it("shows the label a page gives in place of the default word", () => {
    onAPage(<><EditButton label="Edit picks" to="/a" /><BackButton label="Back to the league" to="/b" /><CreateButton label="Create contest" to="/c" /></>);
    expect(screen.getByRole("link", { name: "Edit picks" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to the league" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create contest" })).toBeInTheDocument();
  });
});

describe("a named button opens a page or something on this page", () => {
  it("given `to`, is a link that goes to that page and carries its state", () => {
    onAPage(<EditButton state={{ openedInApp: true }} to="/team/edit" />);
    const edit = screen.getByRole("link", { name: "Edit" });
    expect(edit).toHaveAttribute("href", "/team/edit");
    fireEvent.click(edit);
    expect(screen.getByTestId("arrived")).toHaveTextContent('/team/edit {"openedInApp":true}');
  });

  it("given `onClick`, is a button that calls it once per press and goes nowhere", () => {
    const open = vi.fn();
    onAPage(<CreateButton label="Create league" onClick={open} />);
    fireEvent.click(screen.getByRole("button", { name: "Create league" }));
    expect(open).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("arrived")).not.toBeInTheDocument();
  });

  it("keeps the screen reader name and test id a page gives it", () => {
    onAPage(<EditButton aria-label="Edit picks for Big Dawgs 2" data-testid="row-edit" label="Edit picks" to="/a" />);
    expect(screen.getByRole("link", { name: "Edit picks for Big Dawgs 2" })).toBe(screen.getByTestId("row-edit"));
  });
});

describe("a named button that cannot be pressed now", () => {
  it("given `to`, is no longer a link, says why under it, and a press goes nowhere", () => {
    onAPage(<EditButton to="/team/edit" refusal={refusalOf("LeagueChangeRefusal", "LEAGUE_INACTIVE")} />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    const edit = screen.getByRole("button", { name: "Edit" });
    expect(edit).toHaveAttribute("aria-disabled", "true");
    expect(edit).toHaveAccessibleDescription("This league is inactive, so it takes no changes until a commissioner activates it again.");
    fireEvent.click(edit);
    expect(screen.queryByTestId("arrived")).not.toBeInTheDocument();
  });

  it("given `onClick`, does not call it", () => {
    const open = vi.fn();
    onAPage(<BackButton onClick={open} refusal={refusalOf("LeagueChangeRefusal", "LEAGUE_INACTIVE")} />);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(open).not.toHaveBeenCalled();
    expect(screen.getByText("This league is inactive, so it takes no changes until a commissioner activates it again.")).toBeInTheDocument();
  });
});
