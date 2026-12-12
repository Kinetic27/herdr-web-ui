import { describe, expect, it } from "bun:test";
import { appLayoutOf } from "./machineContext.tsx";

import type { HerdrIdentity } from "../../../../packages/protocol/machines.ts";

/**
 * A PC's identity as GET /api/health carries it (HerdrIdentity through JSON): a key the server left out is absent, as
 * it is over the wire, rather than undefined in an object a test built.
 */
const wire = (identity: object): HerdrIdentity => JSON.parse(JSON.stringify(identity)) as HerdrIdentity;
const core = (layout?: unknown): HerdrIdentity => wire({ version: "0.1.17", protocol: 22, runtime: "herdr-core", ...(layout === undefined ? {} : { layout }) });
const allOff = { rename: false, reorder: false, split: false, move: false, arrange: false, worktrees: false };

describe("what a PC's identity offers the web client", () => {
  it("offers herdr's own TUI server every layout call and a PC with no identity none", () => {
    expect(appLayoutOf(wire({ version: "0.9.5", protocol: 22 }))).toEqual({ rename: true, reorder: true, split: true, move: true, arrange: true, worktrees: true });
    expect(appLayoutOf(undefined)).toEqual(allOff);
  });

  it("gives a herdr-core that names no readable layout every call off, reorder among them", () => {
    for (const identity of [core(), core({}), wire({ version: "0.1.17", protocol: 22, runtime: "herdr-core", layout: null }), wire({ version: "0.1.17", protocol: 22, runtime: "herdr-core", layout: "reorder" })]) {
      expect(appLayoutOf(identity)).toEqual(allOff);
    }
  });

  it("reads reorder from the identity alone, never from arrange", () => {
    const reorderOnly = { rename: true, reorder: true, split: false, move: false, arrange: false, worktrees: false };
    const arrangeOnly = { rename: false, reorder: false, split: true, move: true, arrange: true, worktrees: false };
    expect(appLayoutOf(core(reorderOnly))).toEqual(reorderOnly);
    expect(appLayoutOf(core(arrangeOnly))).toEqual(arrangeOnly);
    // the app's own core: Ovis keeps the layout, and names and order are shared beside it
    expect(appLayoutOf(core({ rename: true, reorder: true, arrange: true, split: false, move: false, worktrees: false })))
      .toEqual({ rename: true, reorder: true, split: false, move: false, arrange: true, worktrees: false });
  });

  it("counts only a literal true, so a reorder the wire says otherwise is off", () => {
    for (const wrong of ["true", 1, 0, null, {}, [], false]) {
      expect(appLayoutOf(core({ reorder: wrong, rename: true }))).toEqual({ ...allOff, rename: true });
    }
  });

  it("reads only the six calls, so a flag the identity adds beside them changes no offer", () => {
    expect(appLayoutOf(core({ reorder: true, focus: true, session: "x", direct_terminal_attach: true }))).toEqual({ ...allOff, reorder: true });
  });

  it("keeps an offer of each shape to itself: two identities differing only in reorder never share one", () => {
    const common = { rename: true, split: true, move: true, arrange: false, worktrees: false };
    const on = appLayoutOf(core({ ...common, reorder: true }));
    const off = appLayoutOf(core({ ...common, reorder: false }));
    expect([on.reorder, off.reorder]).toEqual([true, false]);
    expect(on).not.toBe(off);
    // the same values from another identity, or a key-order difference, are the one cached offer
    expect(appLayoutOf(core({ reorder: true, worktrees: false, arrange: false, move: true, split: true, rename: true }))).toBe(on);
    expect(appLayoutOf(core({ ...common, reorder: false }))).toBe(off);
  });

  it("freezes a cached offer, so one PC's offer cannot be bent for another's", () => {
    const offer = appLayoutOf(core({ reorder: true }));
    expect(Object.isFrozen(offer)).toBe(true);
    let refused: unknown = null;
    try { offer.reorder = false; } catch (reason) { refused = reason; }
    expect(refused).toBeInstanceOf(TypeError);
    expect(appLayoutOf(core({ reorder: true })).reorder).toBe(true);
  });
});
