import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DisplayPreferencesContext } from "./display-preferences";
import { TimeUntil } from "./time-until";

const ANSWERED_AT = "2026-04-03T12:00:00.000Z";
const HOUR_MS = 60 * 60_000;
const atMs = (ms: number) => new Date(Date.parse(ANSWERED_AT) + ms).toISOString();

/** The answer as just received by a device whose clock reads `deviceNow`. */
function asOfNow() {
  return { answeredAt: ANSWERED_AT, receivedAt: Date.now() };
}

function renderDays(until: string, { answeredAt = ANSWERED_AT, label, timeZone = "UTC" }: { answeredAt?: string; label?: string; timeZone?: string } = {}) {
  return render(
    <DisplayPreferencesContext.Provider value={{ timeZone, locale: "en-US", hour12: true }}>
      <TimeUntil asOf={{ answeredAt, receivedAt: Date.now() }} form="days" label={label} testId="time" until={until} />
    </DisplayPreferencesContext.Provider>,
  );
}

describe("TimeUntil", () => {
  beforeEach(() => { vi.useFakeTimers({ now: Date.parse(ANSWERED_AT) }); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    ["2d 14h", "2 days 14 hours", 62 * HOUR_MS + 30 * 60_000],
    ["1d 0h", "1 day 0 hours", 24 * HOUR_MS],
    ["5h 20m", "5 hours 20 minutes", 5 * HOUR_MS + 20 * 60_000],
    ["12m", "12 minutes", 12 * 60_000],
    ["1m", "1 minute", 60_000],
    ["under 1m", "under 1 minute", 59_000],
  ])("says %s in short, and %s to a screen reader", (shown, spoken, ms) => {
    render(<TimeUntil asOf={asOfNow()} form="short" until={atMs(ms)} />);

    expect(screen.getByText(shown)).toHaveAttribute("aria-hidden");
    expect(screen.getByText(spoken)).toBeInTheDocument();
  });

  it.each([
    ["Today", "2026-04-03T23:59:00.000Z"],
    ["Tomorrow", "2026-04-04T00:30:00.000Z"],
    ["In 2 days", "2026-04-05T00:30:00.000Z"],
    ["In 13 days", "2026-04-16T23:00:00.000Z"],
    ["In 2 weeks", "2026-04-17T01:00:00.000Z"],
    ["In 2 weeks", "2026-04-23T12:00:00.000Z"],
    ["In 3 weeks", "2026-04-24T12:00:00.000Z"],
  ])("says %s in days for %s, by the calendar and not by hours", (words, until) => {
    renderDays(until);

    expect(screen.getByTestId("time")).toHaveTextContent(new RegExp(`^${words}$`));
  });

  it("counts days on the viewer's own calendar, whatever zone the browser is in", () => {
    // 03:00 UTC on the 4th is still the 3rd in Los Angeles, and already the 4th in Tokyo as it is answered at 16:00 UTC.
    const at = { answeredAt: "2026-04-03T16:00:00.000Z" };
    const { unmount } = renderDays("2026-04-04T03:00:00.000Z", { ...at, timeZone: "America/Los_Angeles" });
    expect(screen.getByTestId("time")).toHaveTextContent("Today");
    unmount();

    renderDays("2026-04-04T14:30:00.000Z", { ...at, timeZone: "Asia/Tokyo" });
    expect(screen.getByTestId("time")).toHaveTextContent("Today");
  });

  it("reads on from its label in lower case, with the moment itself as a time element", () => {
    renderDays("2026-04-09T12:00:00.000Z", { label: "Entries close" });

    expect(screen.getByTestId("time")).toHaveTextContent("Entries close in 6 days");
    expect(screen.getByText("in 6 days")).toHaveAttribute("datetime", "2026-04-09T12:00:00.000Z");
  });

  it("draws days, hours and minutes as two-digit figures, each in its own box", () => {
    render(<TimeUntil asOf={asOfNow()} form="boxes" label="Entries close in" testId="time" until={atMs(51 * HOUR_MS + 4 * 60_000)} />);

    expect(screen.getByTestId("time-days")).toHaveTextContent("02Days");
    expect(screen.getByTestId("time-hours")).toHaveTextContent("03Hours");
    expect(screen.getByTestId("time-min")).toHaveTextContent("04Min");
  });

  it("draws the boxes as one timer with its label first, and its caption under them", () => {
    render(<TimeUntil asOf={asOfNow()} caption="until entries close" form="boxes" label="Entries close in" until={atMs(26 * HOUR_MS + 60_000)} />);

    expect(screen.getByRole("timer")).toHaveAccessibleName("Entries close in 1 day 2 hours 1 minute");
    expect(screen.getByText("until entries close")).toBeInTheDocument();
  });

  it("keeps itself up to date each minute, and draws nothing from the moment on, its label and caption included", () => {
    const asOf = asOfNow();
    const { container } = render(
      <>
        <TimeUntil asOf={asOf} form="short" label="Closes in" until={atMs(2 * 60_000 + 30_000)} />
        <TimeUntil asOf={asOf} caption="until entries close" form="boxes" label="Entries close in" until={atMs(2 * 60_000 + 30_000)} />
      </>,
    );
    expect(screen.getByText("2m")).toBeInTheDocument();

    act(() => { vi.advanceTimersByTime(30_001); });
    expect(screen.getByText("1m")).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByText("under 1m")).toBeInTheDocument();

    act(() => { vi.advanceTimersByTime(59_999); });
    expect(container).toBeEmptyDOMElement();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([["an hour behind", -HOUR_MS], ["an hour ahead", HOUR_MS]])("shows the same on a device whose clock is %s", (_which, wrongBy) => {
    vi.setSystemTime(Date.parse(ANSWERED_AT) + wrongBy);
    render(<TimeUntil asOf={asOfNow()} form="short" until={atMs(30 * 60_000)} />);

    expect(screen.getByText("30m")).toBeInTheDocument();
  });

  it("counts on from the answer when it was received a while ago", () => {
    const asOf = asOfNow();
    vi.setSystemTime(Date.parse(ANSWERED_AT) + 10 * 60_000);
    render(<TimeUntil asOf={asOf} form="short" until={atMs(30 * 60_000)} />);

    expect(screen.getByText("20m")).toBeInTheDocument();
  });

  it("draws nothing until the read it counts from has answered", () => {
    const { container } = render(<TimeUntil asOf={null} form="short" until={atMs(HOUR_MS)} />);

    expect(container).toBeEmptyDOMElement();
  });
});
