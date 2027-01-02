import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiWrite } from "@/lib/api-writes";
import { ApiError } from "@/lib/errors";
import { dismissAllToasts } from "@/lib/toast-store";
import { FormDialog } from "./form-dialog";

/** Stands in for a generated request schema; the key is one a refusal's details can name. */
const zListRequest = z.object({ sources: z.array(z.string().max(12).regex(/^[^\s@]*@[a-z.]+$/)).max(3) });
type Request = { body: z.output<typeof zListRequest> };

const lands = () => vi.fn((_request: Request) => Promise.resolve({ id: "list-1" }));

function ListDialog({ locked, send, sources }: { locked?: string; send: (request: Request) => Promise<{ id: string }>; sources: string[] }) {
  const [write] = useState(() => apiWrite(() => ({ mutationFn: send }), { invalidates: () => [], refused: { fallback: "We could not save that." }, log: { feature: "form-lines-test", action: "list.save" } }));
  return (
    <FormDialog
      fields={(field) => [field.lines("sources", { label: "Only send to", helperText: "ann@example.com or @example.com.", locked })]}
      onClose={() => undefined}
      open
      request={(values) => ({ body: values })}
      schema={zListRequest}
      testId="list"
      title="Email settings"
      values={{ sources }}
      write={write}
    />
  );
}
function show(props: Parameters<typeof ListDialog>[0]) {
  render(<QueryClientProvider client={new QueryClient()}><ListDialog {...props} /></QueryClientProvider>);
}
const box = () => screen.getByRole("textbox", { name: "Only send to" });
const typeAndSave = (text: string) => {
  fireEvent.change(box(), { target: { value: text } });
  fireEvent.click(screen.getByTestId("list-save"));
};

afterEach(() => dismissAllToasts());

describe("a form field of lines", () => {
  it("shows the saved entries one a line", () => {
    show({ send: lands(), sources: ["@a.com", "b@b.com"] });
    expect(box()).toHaveValue("@a.com\nb@b.com");
  });

  it("sends an entry for each line, without blank lines and end spaces, and changes nothing else", async () => {
    const send = lands();
    show({ send, sources: [] });
    typeAndSave("  B@b.com \n\n@a.com\r\n@a.com\n");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body).toEqual({ sources: ["B@b.com", "@a.com", "@a.com"] });
  });

  it("sends an empty list when every line is cleared", async () => {
    const send = lands();
    show({ send, sources: ["@a.com"] });
    typeAndSave("\n  \n");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body).toEqual({ sources: [] });
  });

  it.each([
    ["the one entry that is not valid", "@a.com\nnot an addr", '"not an addr" is not valid.'],
    ["the first entry that is not valid and how many more, an entry wrong in two ways counted once", "nope\n@a.com\nno address at all", '"nope" and 1 more are not valid.'],
    ["an entry that is too long, with the most the API takes", "ann@example.com", '"ann@example.com" must be 12 characters or fewer.'],
    ["the most entries the API takes", "@a.com\n@b.com\n@c.com\n@d.com", "Only send to takes at most 3."],
  ])("names %s under the field, keeps the text as typed and sends nothing", async (_name, typed, words) => {
    const send = lands();
    show({ send, sources: [] });
    typeAndSave(typed);
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(box()).toHaveAccessibleDescription(expect.stringContaining(words));
    await waitFor(() => expect(box()).toHaveFocus());
    expect(box()).toHaveValue(typed);
    expect(send).not.toHaveBeenCalled();
  });

  it("shows a refusal that names the field under the field", async () => {
    const send = vi.fn((_request: Request) => Promise.reject<{ id: string }>(new ApiError({ error: { code: "PLATFORM_TIER_PROFILE_INVALID", kind: "VALIDATION", message: "no", details: { field: "sources" } } }, 422)));
    show({ send, sources: [] });
    typeAndSave("@a.com");
    await waitFor(() => expect(box()).toBeInvalid());
    await waitFor(() => expect(box()).toHaveFocus());
  });

  it("names the saved entries when the value is locked", () => {
    show({ locked: "Set by the server.", send: lands(), sources: ["@a.com", "b@b.com"] });
    expect(screen.getByTestId("list-sources")).toHaveTextContent("@a.com, b@b.com");
  });
});
