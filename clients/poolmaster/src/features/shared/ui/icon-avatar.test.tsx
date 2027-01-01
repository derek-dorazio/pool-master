import { Trophy } from "lucide-react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IconAvatar } from "./icon-avatar";

describe("pool-master-3lo.14: shared IconAvatar primitive", () => {
  it("rule: renders accessible icon avatars when labels are provided", () => {
    render(
      <IconAvatar label="League icon">
        <Trophy aria-hidden size={18} />
      </IconAvatar>,
    );

    expect(screen.getByLabelText("League icon")).toBeInTheDocument();
  });

  it("draws a team's own colours in place of the league's gold", () => {
    render(
      <IconAvatar label="Team icon" theme="ocean">
        <Trophy aria-hidden size={18} />
      </IconAvatar>,
    );

    expect(screen.getByLabelText("Team icon")).toHaveAttribute("data-team-theme", "ocean");
  });

  it("says it is the chosen one only while it is selected", () => {
    render(
      <>
        <IconAvatar label="Chosen" selected><Trophy aria-hidden size={18} /></IconAvatar>
        <IconAvatar label="Other"><Trophy aria-hidden size={18} /></IconAvatar>
      </>,
    );

    expect(screen.getByLabelText("Chosen")).toHaveAttribute("data-selected", "true");
    expect(screen.getByLabelText("Other")).not.toHaveAttribute("data-selected");
  });
});
