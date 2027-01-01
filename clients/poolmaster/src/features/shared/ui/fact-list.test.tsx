import { render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { FactList } from "./fact-list";

function StatefulValue({ testId, value }: { testId: string; value: string }) {
  const [initialValue] = useState(value);
  return <span data-testid={testId}>{initialValue}</span>;
}

describe("FactList", () => {
  it("pairs each label with its value as a description list, in the order given", () => {
    render(
      <FactList
        facts={[
          { id: "status", label: "Status", value: "Open" },
          { id: "phase", label: "Phase", value: "Live" },
        ]}
        testId="facts"
      />,
    );

    const list = screen.getByTestId("facts");
    expect(list.tagName).toBe("DL");
    expect(within(list).getAllByRole("term").map((term) => term.textContent)).toEqual(["Status", "Phase"]);
    expect(within(list).getAllByRole("definition").map((value) => value.textContent)).toEqual(["Open", "Live"]);
  });

  it("puts a fact's detail line inside its value, so the value's test id reads both", () => {
    render(<FactList facts={[{ detail: "PGA Tour, NBA", id: "leagues", label: "Sports leagues", testId: "leagues", value: "2 of 3" }]} />);

    expect(screen.getByTestId("leagues")).toHaveTextContent("2 of 3PGA Tour, NBA");
  });

  it("keeps each value with its fact's identity when the facts are reordered", () => {
    const build = (order: Array<"status" | "score">) =>
      order.map((id) => ({
        id,
        label: id,
        value: <StatefulValue testId={`${id}-value`} value={id === "status" ? "Open" : "12 pts"} />,
      }));
    const { rerender } = render(<FactList facts={build(["status", "score"])} />);

    rerender(<FactList facts={build(["score", "status"])} />);

    expect(screen.getByTestId("score-value")).toHaveTextContent("12 pts");
    expect(screen.getByTestId("status-value")).toHaveTextContent("Open");
  });
});
