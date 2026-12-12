import { describe, expect, it } from "bun:test";
import { runtimeIdentity } from "./capabilities.ts";

/** A ping's answer to `ping` as the socket carries it: through JSON, so a key the runtime did not send is absent. */
const wire = (capabilities: Record<string, unknown>): Record<string, unknown> => JSON.parse(JSON.stringify(capabilities)) as Record<string, unknown>;
const CALLS = ["rename", "reorder", "split", "move", "arrange", "worktrees"] as const;
const allOff = { rename: false, reorder: false, split: false, move: false, arrange: false, worktrees: false };
const layoutOf = (capabilities: Record<string, unknown>) => runtimeIdentity(wire(capabilities)).layout;

describe("what a ping says of its runtime", () => {
  it("tells nothing of a server that does not name herdr-core, whatever its layout says", () => {
    expect(runtimeIdentity(undefined)).toEqual({});
    expect(runtimeIdentity(wire({ protocol: 22, direct_terminal_attach: true }))).toEqual({});
    // herdr's TUI server lays out its own workspaces, tabs and splits: its layout is not Ovis's to read
    expect(runtimeIdentity(wire({ runtime: "herdr", layout: { rename: true, reorder: true, arrange: true } }))).toEqual({});
  });

  it("gives a herdr-core that names no layout every call off, reorder among them", () => {
    expect(runtimeIdentity(wire({ runtime: "herdr-core", protocol: 22, direct_terminal_attach: true })))
      .toEqual({ runtime: "herdr-core", layout: allOff });
    // a layout that is absent, or not the object the whitelist reads, says none of the calls
    for (const absent of [null, "rename", ["rename", "reorder"], 7]) expect(layoutOf({ runtime: "herdr-core", layout: absent })).toEqual(allOff);
  });

  it("whitelists each layout call into its own field, reorder included", () => {
    for (const call of CALLS) expect(layoutOf({ runtime: "herdr-core", layout: { [call]: true } })).toEqual({ ...allOff, [call]: true });
    // a core that arranges its panes and names its tabs says nothing of the order
    expect(layoutOf({ runtime: "herdr-core", layout: { rename: true, split: true, move: true, arrange: true, worktrees: true } }))
      .toEqual({ rename: true, reorder: false, split: true, move: true, arrange: true, worktrees: true });
    // no other flag of the ping's layout reaches a viewer
    expect(layoutOf({ runtime: "herdr-core", layout: { reorder: true, focus: true, direct_terminal_attach: true, session: "x" } })).toEqual({ ...allOff, reorder: true });
  });

  it("takes the order from reorder alone, never from arrange", () => {
    expect(layoutOf({ runtime: "herdr-core", layout: { reorder: true, arrange: false } })).toEqual({ ...allOff, reorder: true });
    expect(layoutOf({ runtime: "herdr-core", layout: { arrange: true, reorder: false } })).toEqual({ ...allOff, arrange: true });
    expect(layoutOf({ runtime: "herdr-core", layout: { reorder: true, arrange: true } })).toEqual({ ...allOff, reorder: true, arrange: true });
  });

  it("counts only a literal true, so a malformed reorder is off", () => {
    for (const wrong of ["true", 1, 0, null, {}, [], "yes", false]) {
      expect(layoutOf({ runtime: "herdr-core", layout: { reorder: wrong, arrange: true } })).toEqual({ ...allOff, arrange: true });
    }
  });

  it("carries restore_screen only when the runtime says it, beside the order", () => {
    expect(runtimeIdentity(wire({ runtime: "herdr-core", restore_screen: true, layout: { reorder: true } })))
      .toEqual({ runtime: "herdr-core", layout: { ...allOff, reorder: true }, restore_screen: true });
    expect(runtimeIdentity(wire({ runtime: "herdr-core", restore_screen: "true" }))).toEqual({ runtime: "herdr-core", layout: allOff });
    expect(layoutOf({ runtime: "herdr-core", restore_screen: true })).toEqual(allOff);
  });
});
