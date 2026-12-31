import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { ViewFilter, ViewLinks } from "./view-filter";

const OPTIONS = [
  { label: "Pending", testId: "view-pending", value: "pending" },
  { label: "Expired", testId: "view-expired", value: "expired" },
];

describe("ViewFilter", () => {
  it("offers the views as one named radio group, and marks the chosen one", () => {
    render(<ViewFilter aria-label="Invites to show" onChange={() => undefined} options={OPTIONS} value="pending" />);

    expect(screen.getByRole("radiogroup", { name: "Invites to show" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Pending" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Expired" })).not.toBeChecked();
  });

  it("hands the page the view that was picked", async () => {
    const onChange = vi.fn();
    render(<ViewFilter aria-label="Invites to show" onChange={onChange} options={OPTIONS} value="pending" />);

    await userEvent.click(screen.getByTestId("view-expired"));

    expect(onChange).toHaveBeenCalledWith("expired");
  });

  it("shows a visible focus ring on every view", () => {
    render(<ViewFilter aria-label="Invites to show" onChange={() => undefined} options={OPTIONS} value="pending" />);

    expect(screen.getByRole("radio", { name: "Expired" })).toHaveClass("focus-visible:ring-2");
  });
});

describe("ViewFilter from the keyboard", () => {
  function Views() {
    const [value, setValue] = useState("pending");
    return <ViewFilter aria-label="Invites to show" onChange={setValue} options={OPTIONS} value={value} />;
  }

  it("is one Tab stop on the chosen view, and the arrow keys move to and pick the next view", async () => {
    render(<Views />);

    await userEvent.tab();
    expect(screen.getByRole("radio", { name: "Pending" })).toHaveFocus();
    expect(screen.getByRole("radio", { name: "Expired" })).toHaveAttribute("tabindex", "-1");

    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Expired" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Expired" })).toHaveFocus();
    expect(screen.getByRole("radio", { name: "Pending" })).toHaveAttribute("tabindex", "-1");
  });

  it("leaves other keys to the page", async () => {
    const onChange = vi.fn();
    render(<ViewFilter aria-label="Invites to show" onChange={onChange} options={OPTIONS} value="pending" />);

    await userEvent.tab();
    await userEvent.keyboard("a");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("ViewFilter's counts", () => {
  it("shows a view's count as a number and reads it out in words, with one of a thing in the singular", () => {
    render(
      <ViewFilter
        aria-label="Invites to show"
        onChange={() => undefined}
        options={[
          { count: { noun: "page.shared.gridRowInvite", total: 1200 }, label: "Pending", value: "pending" },
          { count: { noun: "page.shared.gridRowInvite", total: 1 }, label: "Expired", value: "expired" },
        ]}
        value="pending"
      />,
    );

    expect(screen.getByRole("radio", { name: "Pending, 1,200 invites" })).toHaveTextContent("Pending1,200");
    expect(screen.getByRole("radio", { name: "Expired, 1 invite" })).toHaveTextContent("Expired1");
  });
});

describe("ViewLinks", () => {
  it("draws views that have their own addresses as links in a named landmark, the open one marked current", () => {
    render(
      <MemoryRouter>
        <ViewLinks aria-label="Team history views" links={[{ isChosen: true, label: "One year", to: "/2026" }, { isChosen: false, label: "All time", to: "/all" }]} />
      </MemoryRouter>,
    );

    expect(screen.getByRole("navigation", { name: "Team history views" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "One year" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "All time" })).toHaveAttribute("href", "/all");
    expect(screen.getByRole("link", { name: "All time" })).not.toHaveAttribute("aria-current");
  });
});
