import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CopyButton } from "./copy-button";

/** How long the button shows "Copied" before it resets. */
const COPIED_RESET_MS = 2000;

function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.assign(navigator, { clipboard: { writeText } });
}

describe("CopyButton", () => {
  it("puts the text on the clipboard, swaps its label for the copied label and announces it to screen readers", async () => {
    // A clipboard that takes a moment: the status is on the page, empty, before the copy finishes.
    const writeText = vi.fn(() => new Promise<void>((resolve) => { setTimeout(resolve, 20); }));
    stubClipboard(writeText);
    render(<CopyButton copiedLabel="Link copied" label="Share" testId="share" text="https://example.com/x" />);

    fireEvent.click(screen.getByRole("button", { name: "Share" }));

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Link copied"));
    expect(screen.getByTestId("share")).toHaveTextContent("Link copied");
    expect(writeText).toHaveBeenCalledWith("https://example.com/x");
  });

  it("goes back to its label a moment after copying, so a second copy reads the same as the first", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      stubClipboard(vi.fn().mockResolvedValue(undefined));
      render(<CopyButton label="Share" testId="share" text="x" />);

      fireEvent.click(screen.getByRole("button", { name: "Share" }));
      await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Copied"));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(COPIED_RESET_MS);
      });

      expect(screen.getByTestId("share")).toHaveTextContent("Share");
      expect(screen.getByRole("status")).toHaveTextContent("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("says the copy failed, under the button, when the browser refuses the clipboard", async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error("denied")));
    render(<CopyButton failedMessage="Copy it by hand." label="Share" testId="share" text="x" />);

    fireEvent.click(screen.getByRole("button", { name: "Share" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Copy it by hand.");
    expect(screen.getByTestId("share")).toHaveTextContent("Share");
  });

  it("treats a page with no Clipboard API, such as a plain-http one, as a refused copy instead of doing nothing", async () => {
    Object.assign(navigator, { clipboard: undefined });
    render(<CopyButton label="Share" text="x" />);

    fireEvent.click(screen.getByRole("button", { name: "Share" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't copy");
  });

  it("names an icon-only button by its label and announces Copied to screen readers", async () => {
    stubClipboard(vi.fn().mockResolvedValue(undefined));
    render(<CopyButton iconOnly label="Copy league code" text="GOLF-1234" />);

    const button = screen.getByRole("button", { name: "Copy league code" });
    expect(button).not.toHaveTextContent("Copy league code");
    fireEvent.click(button);

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Copied"));
  });
});
