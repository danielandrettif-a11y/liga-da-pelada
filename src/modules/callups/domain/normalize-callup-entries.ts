import type { CallupWithEntries } from "@/lib/actions/callups";

type Entry = Omit<CallupWithEntries["entries"][number], "status"> & {
  status: "confirmed" | "waitlist" | "waitlisted";
};

export function normalizeCallupEntries(entries: Entry[]): CallupWithEntries["entries"] {
  return entries.map((entry) => ({
    ...entry,
    status: entry.status === "waitlisted" ? "waitlist" : entry.status,
  }));
}
