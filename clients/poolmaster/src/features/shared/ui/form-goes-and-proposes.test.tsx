import { CodeKind, codePatternOf } from "@poolmaster/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiWrite } from "@/lib/api-writes";
import { dismissAllToasts } from "@/lib/toast-store";
import { proposedCode } from "./form-code";
import { FormDialog } from "./form-dialog";

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });

const zJoin = z.object({ inviteCode: z.string().min(1) });

function Join({ onClose }: { onClose: () => void }) {
  return (
    <QueryClientProvider client={client()}>
      <MemoryRouter>
        <Routes>
          <Route
            element={(
              <FormDialog
                fields={(field) => [field.text("inviteCode", { label: "Invite code" })]}
                goes={({ inviteCode }) => `/invite/${inviteCode}`}
                onClose={onClose}
                open
                schema={zJoin}
                testId="join"
                title="Join a league"
                values={{ inviteCode: "" }}
              />
            )}
            path="/"
          />
          <Route element={<p>The join page</p>} path="/invite/abc123" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("a form dialog that goes to an address", () => {
  it("goes to the address made from the checked values, as typed, on Continue", async () => {
    const onClose = vi.fn();
    render(<Join onClose={onClose} />);

    type("join-inviteCode", " abc123 ");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByText("The join page")).toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("says a value the schema refuses under its field and goes nowhere", async () => {
    render(<Join onClose={() => undefined} />);

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByText("Invite code is required.")).toBeInTheDocument();
    expect(screen.queryByText("The join page")).not.toBeInTheDocument();
  });

  it("closes without asking about discarding what was typed", () => {
    const onClose = vi.fn();
    render(<Join onClose={onClose} />);

    type("join-inviteCode", "abc");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Discard your changes?")).not.toBeInTheDocument();
  });
});

const zLeague = z.object({ name: z.string().min(1), code: z.string().regex(codePatternOf(CodeKind.LEAGUE_ADDRESS)) });
type League = z.output<typeof zLeague>;

function CreateLeague({ code = "", send }: { code?: string; send: (request: { body: League }) => Promise<{ id: string }> }) {
  const [write] = useState(() => apiWrite(() => ({ mutationFn: send }), { invalidates: () => [], log: { feature: "test", action: "league.create" } }));
  return (
    <QueryClientProvider client={client()}>
      <FormDialog
        creates="Create league"
        fields={(field) => [
          field.text("name", { label: "League name" }),
          field.text("code", { label: "Web address", as: "code", codeKind: CodeKind.LEAGUE_ADDRESS, proposedFrom: "name" }),
        ]}
        onClose={() => undefined}
        open
        request={(values) => ({ body: values })}
        schema={zLeague}
        testId="league"
        title="Create league"
        values={{ name: "", code }}
        write={write}
      />
    </QueryClientProvider>
  );
}

const lands = () => vi.fn((_request: { body: League }) => Promise.resolve({ id: "league-1" }));
const codeBox = () => screen.getByTestId("league-code");

afterEach(() => dismissAllToasts());

describe("a code proposed from typed text", () => {
  it("follows the name as it is typed, in the kind's characters and length, and is what is sent", async () => {
    const send = lands();
    render(<CreateLeague send={send} />);

    type("league-name", "Big Dawgs' Pool of 2027!");
    expect(codeBox()).toHaveValue("BIGDAWGSPOOLOF20");
    fireEvent.click(screen.getByRole("button", { name: "Create league" }));

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body.code).toBe("BIGDAWGSPOOLOF20");
  });

  it("stops following once the person sets the code, and follows again once they empty it", () => {
    render(<CreateLeague send={lands()} />);

    type("league-code", "mine");
    type("league-name", "Big Dawgs");
    expect(codeBox()).toHaveValue("MINE");

    type("league-code", "");
    expect(codeBox()).toHaveValue("");
    type("league-name", "Bigger Dawgs");
    expect(codeBox()).toHaveValue("BIGGERDAWGS");
  });

  it("leaves a code the form opened with as it is", () => {
    render(<CreateLeague code="OLDCODE" send={lands()} />);

    type("league-name", "Big Dawgs");

    expect(codeBox()).toHaveValue("OLDCODE");
  });

  it("proposes only what passes the kind's rule or is too short for it, for each kind", () => {
    const names = ["", "a", "9 lives", "_under", "Big Dawgs' Pool!", "ünïcode name", "x".repeat(80)];
    for (const kind of Object.values(CodeKind)) {
      for (const name of names) {
        const code = proposedCode(name, kind);
        const passes = codePatternOf(kind).test(code);
        expect(passes || code.length < (kind === CodeKind.LEAGUE_ADDRESS ? 3 : 1)).toBe(true);
      }
    }
  });
});

describe("a code field and its schema", () => {
  it("refuses to set up a code field whose schema is not built from the rule it names", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => render(
      <QueryClientProvider client={client()}>
        <MemoryRouter>
          <FormDialog
            fields={(field) => [field.text("name", { label: "Name", as: "code", codeKind: CodeKind.PROFILE })]}
            goes={() => "/"}
            onClose={() => undefined}
            open
            schema={zJoin.extend({ name: z.string() })}
            testId="wrong"
            title="Wrong"
            values={{ name: "", inviteCode: "" }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    )).toThrow('The field "name" is not a PROFILE code by its request schema.');
    vi.restoreAllMocks();
  });
});
