import { describe, expect, it } from "vitest";
import { normalizeCallupEntries } from "./normalize-callup-entries";

describe("normalizeCallupEntries", () => {
  it("keeps waitlisted players visible in the waitlist after realtime updates", () => {
    const entries = [
      { id: "1", status: "confirmed" },
      { id: "2", status: "waitlisted" },
      { id: "3", status: "waitlist" },
    ] as Parameters<typeof normalizeCallupEntries>[0];

    const visible = normalizeCallupEntries(entries);
    expect(visible.filter((entry) => entry.status === "waitlist").map((entry) => entry.id))
      .toEqual(["2", "3"]);
    expect(visible[0].status).toBe("confirmed");
  });
});
