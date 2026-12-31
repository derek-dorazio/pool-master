import { apiWrite } from "@/lib/api-writes";

/**
 * Stand-ins for a feature's write definitions, for the gallery pages that show actions as data.
 * The gallery has no API: each answers by a timer. Sample data only.
 */
type Request = { path: { contestId: string } };
export const sampleRequest: Request = { path: { contestId: "contest-1" } };
const lands = () => ({ mutationFn: () => new Promise<{ success: true }>((resolve) => { setTimeout(() => resolve({ success: true }), 1200); }) });

export const sampleReminds = apiWrite<{ success: true }, Request>(lands, {
  invalidates: () => [],
  saved: () => ({ title: "Reminder sent to 4 teams", tone: "success" }),
  log: { feature: "gallery", action: "gallery.remind" },
});
export const sampleRemoves = apiWrite<{ success: true }, Request>(lands, {
  invalidates: () => [],
  saved: () => ({ title: "Big Dawgs removed from the contest", tone: "success" }),
  asks: { title: () => "Remove Big Dawgs?", sentence: () => "Their entry and its picks leave this contest.", confirmLabel: "Remove", tone: "danger" },
  log: { feature: "gallery", action: "gallery.remove" },
});
export const sampleDeletes = apiWrite<{ success: true }, Request>(lands, {
  invalidates: () => [],
  saved: () => ({ title: "Masters Pool deleted", tone: "success" }),
  asks: { title: () => "Delete Masters Pool?", sentence: () => "The contest and every entry in it are removed for good.", confirmLabel: "Delete contest", tone: "danger" },
  log: { feature: "gallery", action: "gallery.delete" },
});
