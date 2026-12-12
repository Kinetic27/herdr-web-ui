import { expect, test } from "bun:test";
import { HcConnection } from "../../../../packages/hc/connection.ts";
import { FakeHcCore } from "../../../../packages/hc/core.fake.ts";
import { LayoutStore, readCore } from "../../../../packages/hc/layout-ops.ts";
import { LAYOUT_DOC } from "../../../../packages/hc/snapshot.ts";
import { ReorderCoordinator, type WorkspaceMove } from "./workspaceOrder.ts";

// Real shared-document moves, not a second implementation of the order algorithm or fabricated receipts.
test("a queued undo reads the actual native order after an accepted move loses its response", async () => {
  const core = new FakeHcCore({ allowAppWrites: true });
  const spaces = ["a", "b", "c"].map((id) => {
    const tab = `tab-${id}`;
    const terminal = core.spawn({ argv: ["/bin/cat"], cwd: "/fictional", labels: { "herdr.space": id, "herdr.tab": tab } });
    return { id, tabs: [{ id: tab, root: { type: "block", id: `pane-${id}`, content: { terminal: terminal.address } } }] };
  });
  core.docs.set(LAYOUT_DOC, { value: { spaces, opaque: { retained: true } }, version: 1 });
  const hc = new HcConnection(() => core.transport());
  try {
    const snapshot = async () => (await readCore(hc, { host: "linux" })).shown;
    const store = new LayoutStore(hc, { snapshot: () => readCore(hc, { host: "linux" }), terminal: (terminal) => hc.call("terminal.get", { terminal }), newId: () => "unused" });
    const reads: string[] = [];
    const coordinator = new ReorderCoordinator({ read: async (id) => { reads.push(id); return snapshot(); } });
    coordinator.roster([{ id: "local", snapshot: await snapshot() }], { kind: "event" });
    const accepted = Promise.withResolvers<void>();
    const lost = Promise.withResolvers<void>();
    const sent: WorkspaceMove[] = [];
    const move = async (step: WorkspaceMove): Promise<void> => {
      sent.push(step);
      await store.moveWorkspace(step.workspaceId, step.insertIndex);
      if (sent.length === 1) { accepted.resolve(); await lost.promise; }
    };
    const first = coordinator.reorder("local", ["a", "b", "c"], ["b", "a", "c"], move).catch((error: unknown) => error);
    await accepted.promise;
    expect((await snapshot()).workspaces.map((space) => space.workspace_id)).toEqual(["b", "a", "c"]);
    const undo = coordinator.reorder("local", ["b", "a", "c"], ["a", "b", "c"], move);
    lost.reject(new Error("the accepted HTTP response was lost"));
    await first;
    await undo;
    expect((await snapshot()).workspaces.map((space) => space.workspace_id)).toEqual(["a", "b", "c"]);
    expect(reads).toEqual(["local"]);
    expect(core.herdrAppWrites).toHaveLength(2);
  } finally {
    hc.close();
  }
});

test.each([[false, false], [true, false], [false, true], [true, true]])("queued order intents do not use cached coordinates without an active read (reader %s, earlier move accepted %s)", async (provided, partial) => {
  let reads = 0;
  const coordinator = new ReorderCoordinator(provided ? { read: async () => { reads++; throw new Error("active session read is offline"); } } : {});
  coordinator.roster([{ id: "local", snapshot: { workspaces: ["a", "b", "c"].map((workspace_id) => ({ workspace_id })) } }], { kind: "event" });
  const entered = Promise.withResolvers<void>();
  const lost = Promise.withResolvers<void>();
  let sends = 0;
  const move = (): Promise<void> => {
    sends++;
    if (partial && sends === 1) return Promise.resolve();
    entered.resolve();
    return lost.promise;
  };
  const first = coordinator.reorder("local", ["a", "b", "c"], ["c", "b", "a"], move).catch((error: unknown) => error);
  await entered.promise;
  const undo = coordinator.reorder("local", ["c", "b", "a"], ["a", "b", "c"], move).catch((error: unknown) => error);
  lost.reject(new Error("the move outcome is unknown"));
  await first;
  const refused = await undo;
  expect(refused).toBeInstanceOf(Error);
  expect((refused as Error).message).toContain(provided ? "offline" : "Could not confirm");
  expect(sends).toBe(partial ? 2 : 1);
  expect(reads).toBe(provided ? 1 : 0);
});
