import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReadOnlyDetailModal } from "./modal-templates";
import { Toaster } from "./toaster";
import { dismissAllToasts, dismissToast, getShownToasts, showToast } from "@/lib/toast-store";

describe("Toaster", () => {
  it("shows each toast called for anywhere in the app, in order, with its second line", () => {
    render(<Toaster />);

    act(() => {
      showToast({ title: "Profile saved", tone: "success" });
      showToast({ title: "You left Big Dawgs", description: "Your entries stay on past leaderboards." });
    });

    const toasts = screen.getAllByTestId("app-toast");
    expect(toasts).toHaveLength(2);
    expect(toasts[0]).toHaveTextContent("Profile saved");
    expect(toasts[1]).toHaveTextContent("Your entries stay on past leaderboards.");
  });

  it("removes a dismissed toast and clears them all on request", () => {
    render(<Toaster />);
    let first = 0;
    act(() => {
      first = showToast({ title: "First" });
      showToast({ title: "Second" });
    });

    act(() => dismissToast(first));
    expect(screen.queryByText("First")).not.toBeInTheDocument();
    expect(screen.getByText("Second")).toBeInTheDocument();

    act(() => dismissAllToasts());
    expect(screen.queryByTestId("app-toast")).not.toBeInTheDocument();
  });

  it("drops a toast from the list once it closes itself, as when the viewer presses Escape on it", () => {
    render(<Toaster />);
    act(() => {
      showToast({ title: "Settings saved" });
    });

    fireEvent.keyDown(screen.getByTestId("app-toast"), { key: "Escape" });

    expect(screen.queryByText("Settings saved")).not.toBeInTheDocument();
    expect(getShownToasts()).toEqual([]);
  });

  it("stacks its toasts above an open dialog's backdrop, so a toast a dialog raises is seen", () => {
    // The viewport sits in the app root and a dialog is portalled after it: at the same z-index the
    // dialog's backdrop paints over the toasts, as it did over Run re-mapping's refusal.
    render(
      <>
        <Toaster />
        <ReadOnlyDetailModal detailContent={<p>Body</p>} onCancel={() => undefined} onOpenChange={() => undefined} open title="NFL settings" />
      </>,
    );
    act(() => {
      showToast({ title: "Re-mapping refused", tone: "danger" });
    });

    const zIndexOf = (element: Element) => {
      const match = /(?:^|\s)z-(?:\[(\d+)\]|(\d+))(?:\s|$)/.exec(element.className);
      return Number(match?.[1] ?? match?.[2] ?? 0);
    };
    expect(screen.getByTestId("app-toast")).toBeInTheDocument();
    expect(zIndexOf(screen.getByTestId("app-toast-viewport"))).toBeGreaterThan(zIndexOf(screen.getByTestId("modal-backdrop")));
    act(() => dismissAllToasts());
  });
});
