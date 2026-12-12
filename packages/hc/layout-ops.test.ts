import { afterEach, describe, expect, it } from "bun:test";
import { HcConnection, HcError } from "./connection.ts";
import { FakeHcCore, type FakeCoreOptions } from "./core.fake.ts";
import { LayoutStore, readCore } from "./layout-ops.ts";
import { LAYOUT_DOC, OTHER_WORKSPACE_ID } from "./snapshot.ts";

const connections: HcConnection[] = [];
afterEach(() => { for (const hc of connections.splice(0)) hc.close(); });

function fixture(options: FakeCoreOptions = { allowAppWrites: true }) {
  const core = new FakeHcCore(options);
  const terminal = core.spawn({ argv: ["/bin/sh"], cwd: "/fictional", labels: { "herdr.space": "S", "herdr.tab": "T" } });
  const tabs = [
    { id: "T", name: "Original tab", extra: ["preserve"], root: { type: "row", id: "root", children: [{ type: "block", id: "p", content: { terminal: terminal.address } }, { type: "block", id: "mod", content: { mod: "fictional-chart", props: { series: [1, 2] } } }] } },
    { id: "empty", name: "Retained empty tab", root: { type: "row", id: "empty-root", children: [] } },
  ];
  const document = {
    extension: { version: "future", values: [1, { keep: true }] },
    spaces: [{ id: "S", name: "Fictional workspace", folder: "/fictional", extra: { color: "blue" }, tabs }, { id: "empty-space", name: "Retained empty space", tabs: [] as typeof tabs }],
  };
  core.docs.set(LAYOUT_DOC, { value: structuredClone(document), version: 3 });
  const hc = new HcConnection(() => core.transport());
  connections.push(hc);
  const snapshot = () => readCore(hc, { host: "linux" });
  const storeOn = (line: Pick<HcConnection, "call" | "hello">) => new LayoutStore(line, { snapshot: () => readCore(line, { host: "linux" }), newId: () => "unused", terminal: (address) => line.call("terminal.get", { terminal: address }) });
  return { core, hc, store: storeOn(hc), storeOn, document, snapshot };
}

/** Hold our first actual set while a separate native client commits an independent document. */
function heldWrite(f: ReturnType<typeof fixture>) {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const versions: number[] = [];
  const line: Pick<HcConnection, "call" | "hello"> = {
    hello: () => f.hc.hello(),
    call: (async (method, params) => {
      if (method === "doc.set") {
        versions.push((params as { version: number }).version);
        if (versions.length === 1) { started.resolve(); await release.promise; }
      }
      return f.hc.call(method, params);
    }) as HcConnection["call"],
  };
  const peer = new HcConnection(() => f.core.transport());
  connections.push(peer);
  const edit = async (change: (value: typeof f.document) => unknown) => {
    await started.promise;
    const doc = await peer.call("doc.get", { name: LAYOUT_DOC });
    const value = change(doc.value as typeof f.document);
    await peer.call("doc.set", { name: LAYOUT_DOC, value, version: doc.version });
    release.resolve();
  };
  return { store: f.storeOn(line), edit, versions };
}

function orderFixture() {
  const f = fixture();
  const tab = (space: string, id: string) => {
    const terminal = f.core.spawn({ argv: ["/bin/sh"], cwd: "/fictional", labels: { "herdr.space": space, "herdr.tab": id } });
    return { id, name: id, extra: [`opaque-${id}`], root: { type: "row", id: `${id}-root`, children: [{ type: "block", id: `${id}-pane`, content: { terminal: terminal.address } }] } };
  };
  f.document.spaces[0]!.tabs.push(tab("S", "U"), tab("S", "V"), { id: "tail-empty", name: "Retained tail", root: { type: "row", id: "tail-root", children: [] } });
  f.document.spaces.push({ id: "Q", name: "Other workspace", tabs: [tab("Q", "W")] });
  f.document.spaces.push({ id: "R", name: "Last workspace", tabs: [tab("R", "Z")] });
  f.core.docs.set(LAYOUT_DOC, { value: structuredClone(f.document), version: 3 });
  return { ...f, tab };
}

describe("shared native layout order", () => {
  it("moves a native tab to the original insertion boundary without reconstructing filtered entries", async () => {
    const f = orderFixture();
    expect(await f.store.moveTab("T", 3)).toEqual({ changed: true, reason: null, workspace: "S" });
    const expected = structuredClone(f.document);
    const tabs = expected.spaces[0]!.tabs;
    expected.spaces[0]!.tabs = [tabs[1]!, tabs[2]!, tabs[3]!, tabs[4]!, tabs[0]!];
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: expected, version: 4 });
    expect((await f.snapshot()).shown.tabs.filter((tab) => tab.workspace_id === "S").map((tab) => tab.tab_id)).toEqual(["U", "V", "T"]);
    expect(f.core.calls().filter((call) => call.method === "doc.set").map((call) => call.params["name"])).toEqual([LAYOUT_DOC]);
  });

  it.each([
    ["T", 2, [1, 2, 0, 3, 4], ["U", "T", "V"]],
    ["V", 1, [0, 1, 3, 2, 4], ["T", "V", "U"]],
  ] as const)("moves %s through original boundary %i, not a post-removal slot", async (id, boundary, indices, shown) => {
    const f = orderFixture();
    expect((await f.store.moveTab(id, boundary)).changed).toBe(true);
    const expected = structuredClone(f.document);
    const tabs = expected.spaces[0]!.tabs;
    expected.spaces[0]!.tabs = indices.map((index) => tabs[index]!);
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: expected, version: 4 });
    expect((await f.snapshot()).shown.tabs.filter((tab) => tab.workspace_id === "S").map((tab) => tab.tab_id)).toEqual([...shown]);
  });

  it("moves a native workspace without dropping empty spaces or touching tab membership", async () => {
    const f = orderFixture();
    expect(await f.store.moveWorkspace("Q", 0)).toEqual({ changed: true, reason: null });
    const expected = structuredClone(f.document);
    const spaces = expected.spaces;
    expected.spaces = [spaces[2]!, spaces[0]!, spaces[1]!, spaces[3]!];
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: expected, version: 4 });
    expect((await f.snapshot()).shown.workspaces.map((space) => space.workspace_id)).toEqual(["Q", "S", "R"]);
    expect(f.core.calls().filter((call) => ["terminal.label", "terminal.run", "terminal.kill", "terminal.rm"].includes(call.method))).toEqual([]);
  });

  it.each([
    ["tab", "T", 0], ["tab", "T", 1], ["tab", "V", 2], ["tab", "V", 3],
    ["workspace", "S", 0], ["workspace", "S", 1], ["workspace", "R", 2], ["workspace", "R", 3],
  ] as const)("keeps a visible no-op %s %s at boundary %i byte-shape equivalent with zero writes", async (kind, id, boundary) => {
    const f = orderFixture();
    const result = kind === "tab" ? await f.store.moveTab(id, boundary) : await f.store.moveWorkspace(id, boundary);
    expect(result.changed).toBe(false);
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: f.document, version: 3 });
    expect(f.core.herdrAppWrites).toEqual([]);
  });

  it.each([-1, 0.5, 4, NaN, Infinity, "2", null])("refuses an invalid original boundary %s before writing", async (boundary) => {
    const f = orderFixture();
    await expect(f.store.moveTab("T", boundary)).rejects.toMatchObject({ code: "invalid_params" });
    await expect(f.store.moveWorkspace("S", boundary)).rejects.toMatchObject({ code: "invalid_params" });
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: f.document, version: 3 });
    expect(f.core.herdrAppWrites).toEqual([]);
  });

  it("moves an adopted native ID while retaining an opaque root the projection cannot draw", async () => {
    const f = orderFixture();
    const raw = { ...f.document, spaces: f.document.spaces.map((space) => space.id !== "S" ? space : { ...space, tabs: space.tabs.map((tab) => tab.id !== "T" ? tab : { ...tab, root: { futureNode: { mod: "fictional-opaque-view", values: [1, 2] } } }) }) };
    f.core.docs.set(LAYOUT_DOC, { value: structuredClone(raw), version: 3 });
    expect((await f.snapshot()).shown.tabs.filter((tab) => tab.workspace_id === "S").map((tab) => tab.tab_id)).toEqual(["T", "U", "V"]);
    await f.store.moveTab("T", 3);
    const expected = structuredClone(raw);
    const tabs = expected.spaces[0]!.tabs;
    expected.spaces[0]!.tabs = [tabs[1]!, tabs[2]!, tabs[3]!, tabs[4]!, tabs[0]!];
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: expected, version: 4 });
  });

  it("does not turn label-only tabs or Other terminals into native array entries", async () => {
    const f = orderFixture();
    f.core.spawn({ argv: ["/bin/sh"], cwd: "/fictional", labels: { "herdr.space": "S", "herdr.tab": "label-only" } });
    await expect(f.store.moveTab("label-only", 0)).rejects.toMatchObject({ code: "unsupported" });
    await expect(f.store.moveWorkspace(OTHER_WORKSPACE_ID, 0)).rejects.toMatchObject({ code: "unsupported" });
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: f.document, version: 3 });
    expect(f.core.herdrAppWrites).toEqual([]);
  });

  it("keeps the captured tab anchor across a concurrent insertion and unrelated native rename", async () => {
    const f = orderFixture();
    const peer = structuredClone(f.document);
    peer.spaces[0]!.tabs.splice(1, 0, f.tab("S", "N"));
    peer.spaces[0]!.name = "Peer workspace";
    const gate = heldWrite(f);
    const work = gate.store.moveTab("T", 2);
    await gate.edit(() => peer);
    expect((await work).changed).toBe(true);
    const expected = structuredClone(peer);
    const tabs = expected.spaces[0]!.tabs;
    expected.spaces[0]!.tabs = [tabs[1]!, tabs[2]!, tabs[3]!, tabs[0]!, tabs[4]!, tabs[5]!];
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: expected, version: 5 });
    expect(gate.versions).toEqual([3, 4]);
    expect((await f.snapshot()).shown.tabs.filter((tab) => tab.workspace_id === "S").map((tab) => tab.tab_id)).toEqual(["N", "U", "T", "V"]);
  });

  it("keeps the captured workspace anchor rather than replaying its stale numeric boundary", async () => {
    const f = orderFixture();
    const peer = structuredClone(f.document);
    peer.spaces.splice(1, 0, { id: "N", name: "New workspace", tabs: [f.tab("N", "X")] });
    const gate = heldWrite(f);
    const work = gate.store.moveWorkspace("S", 2);
    await gate.edit(() => peer);
    await work;
    const expected = structuredClone(peer);
    const spaces = expected.spaces;
    expected.spaces = [spaces[1]!, spaces[2]!, spaces[3]!, spaces[0]!, spaces[4]!];
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: expected, version: 5 });
    expect(gate.versions).toEqual([3, 4]);
    expect((await f.snapshot()).shown.workspaces.map((space) => space.workspace_id)).toEqual(["N", "Q", "S", "R"]);
  });

  it.each(["tab", "workspace"] as const)("keeps a frozen end intent after a native %s append", async (kind) => {
    const f = orderFixture();
    const peer = structuredClone(f.document);
    if (kind === "tab") peer.spaces[0]!.tabs.push(f.tab("S", "N"));
    else peer.spaces.push({ id: "N", name: "New workspace", tabs: [f.tab("N", "X")] });
    const gate = heldWrite(f);
    const work = kind === "tab" ? gate.store.moveTab("T", 3) : gate.store.moveWorkspace("S", 3);
    await gate.edit(() => peer);
    await work;
    const expected = structuredClone(peer);
    if (kind === "tab") {
      const tabs = expected.spaces[0]!.tabs;
      expected.spaces[0]!.tabs = [tabs[1]!, tabs[2]!, tabs[3]!, tabs[4]!, tabs[5]!, tabs[0]!];
    } else {
      const spaces = expected.spaces;
      expected.spaces = [spaces[1]!, spaces[2]!, spaces[3]!, spaces[4]!, spaces[0]!];
    }
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: expected, version: 5 });
    expect(gate.versions).toEqual([3, 4]);
  });

  it("preserves another writer's independent sibling order on the same side of the source", async () => {
    const f = orderFixture();
    const peer = structuredClone(f.document);
    const original = peer.spaces[0]!.tabs;
    peer.spaces[0]!.tabs = [original[0]!, original[1]!, original[3]!, original[2]!, original[4]!];
    const gate = heldWrite(f);
    const work = gate.store.moveTab("T", 3);
    await gate.edit(() => peer);
    await work;
    const expected = structuredClone(peer);
    const tabs = expected.spaces[0]!.tabs;
    expected.spaces[0]!.tabs = [tabs[1]!, tabs[2]!, tabs[3]!, tabs[4]!, tabs[0]!];
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: expected, version: 5 });
    expect(gate.versions).toEqual([3, 4]);
  });

  it.each(["source deleted", "source reparented", "source moved", "anchor deleted", "anchor reparented", "parent deleted", "duplicate ID", "document removed"])("refuses a conflicting %s without overwriting the native result", async (change) => {
    const f = orderFixture();
    const peer = structuredClone(f.document);
    const tabs = peer.spaces[0]!.tabs;
    if (change.startsWith("source")) {
      const source = tabs.shift()!;
      if (change === "source reparented") peer.spaces[2]!.tabs.push(source);
      if (change === "source moved") tabs.splice(2, 0, source);
    } else if (change.startsWith("anchor")) {
      const anchor = tabs.splice(3, 1)[0]!;
      if (change === "anchor reparented") peer.spaces[2]!.tabs.push(anchor);
    } else if (change === "parent deleted") peer.spaces.shift();
    else if (change === "duplicate ID") peer.spaces[2]!.id = "S";
    const value = change === "document removed" ? null : peer;
    const gate = heldWrite(f);
    const work = gate.store.moveTab("T", 2);
    await gate.edit(() => value);
    await expect(work).rejects.toMatchObject(change === "duplicate ID" || change === "document removed" ? { code: "unsupported" } : { kind: "conflict" });
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value, version: 4 });
    expect(gate.versions).toEqual([3]);
  });

  it("stops a shared order operation after two CAS conflicts", async () => {
    const f = orderFixture();
    f.core.conflictNext(2);
    await expect(f.store.moveWorkspace("S", 3)).rejects.toMatchObject({ kind: "conflict" });
    expect(f.core.herdrAppWrites).toHaveLength(2);
    expect(f.core.docs.get(LAYOUT_DOC)?.value).toEqual(f.document);
  });

  it("never resends an accepted order write whose response was lost", async () => {
    const f = orderFixture();
    const line: Pick<HcConnection, "call" | "hello"> = {
      hello: () => f.hc.hello(),
      call: (async (method, params) => {
        const result = await f.hc.call(method, params);
        if (method === "doc.set") throw new HcError("timeout", "the accepted order answer was lost");
        return result;
      }) as HcConnection["call"],
    };
    await expect(f.storeOn(line).moveTab("T", 3)).rejects.toMatchObject({ kind: "timeout" });
    const expected = structuredClone(f.document);
    const tabs = expected.spaces[0]!.tabs;
    expected.spaces[0]!.tabs = [tabs[1]!, tabs[2]!, tabs[3]!, tabs[4]!, tabs[0]!];
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: expected, version: 4 });
    expect(f.core.herdrAppWrites).toHaveLength(1);
  });
});

describe("shared native layout names", () => {
  it("renames the app's tab without rebuilding its opaque or filtered document", async () => {
    const f = fixture();
    await f.store.rename({ tab: "T", name: "Reviewed tab" });
    const expected = structuredClone(f.document);
    expected.spaces[0]!.tabs[0]!.name = "Reviewed tab";
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: expected, version: 4 });
    expect((await f.snapshot()).shown.tabs.find((tab) => tab.tab_id === "T")?.label).toBe("Reviewed tab");
    expect(f.core.calls().filter((call) => ["terminal.label", "terminal.run", "terminal.kill", "terminal.rm"].includes(call.method))).toEqual([]);
    expect(f.core.calls().filter((call) => call.method === "doc.set").map((call) => call.params["name"])).toEqual([LAYOUT_DOC]);
  });

  it("renames a workspace exactly, including Unicode, while preserving all other raw fields", async () => {
    const f = fixture();
    await f.store.rename({ workspace: "S", name: "검토된 작업 🌿" });
    const expected = structuredClone(f.document);
    expected.spaces[0]!.name = "검토된 작업 🌿";
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: expected, version: 4 });
    expect((await f.snapshot()).shown.workspaces.find((space) => space.workspace_id === "S")?.label).toBe("검토된 작업 🌿");
  });

  it("does not mutate a caller's captured raw document/value-version pair", async () => {
    const f = fixture();
    const view = await f.snapshot();
    const original = structuredClone(view.appDocument);
    const store = new LayoutStore(f.hc, { snapshot: async () => view, newId: () => "unused", terminal: (address) => f.hc.call("terminal.get", { terminal: address }) });
    await store.rename({ tab: "T", name: "Saved separately" });
    expect(view.appDocument).toEqual(original);
    expect(f.core.docs.get(LAYOUT_DOC)?.version).toBe(4);
  });

  it("keeps the fake's default app-write refusal audited, rather than silently weakening other suites", async () => {
    const f = fixture({});
    await expect(f.store.rename({ tab: "T", name: "Refused" })).rejects.toMatchObject({ kind: "refused" });
    expect(f.core.herdrAppWrites).toHaveLength(1);
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: f.document, version: 3 });
  });

  it("writes nothing when the raw name already matches", async () => {
    const f = fixture();
    await f.store.rename({ tab: "T", name: "Original tab" });
    expect(f.core.herdrAppWrites).toEqual([]);
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: f.document, version: 3 });
  });

  it("reapplies only our name after another connection changes independent content", async () => {
    const f = fixture();
    const gate = heldWrite(f);
    const work = gate.store.rename({ tab: "T", name: "Our tab" });
    await gate.edit((value) => { value.spaces[0]!.name = "Other screen"; value.extension.values.push({ keep: false }); return value; });
    await work;
    const expected = structuredClone(f.document);
    expected.spaces[0]!.name = "Other screen";
    expected.extension.values.push({ keep: false });
    expected.spaces[0]!.tabs[0]!.name = "Our tab";
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: expected, version: 5 });
    expect(gate.versions).toEqual([3, 4]);
  });

  it.each(["Our tab", "Their tab"])("does not overwrite a concurrent target name of %s", async (name) => {
    const f = fixture();
    const gate = heldWrite(f);
    const work = gate.store.rename({ tab: "T", name: "Our tab" });
    await gate.edit((value) => { value.spaces[0]!.tabs[0]!.name = name; return value; });
    if (name === "Our tab") await work;
    else await expect(work).rejects.toMatchObject({ kind: "conflict" });
    const expected = structuredClone(f.document);
    expected.spaces[0]!.tabs[0]!.name = name;
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: expected, version: 4 });
    expect(gate.versions).toEqual([3]);
  });

  it.each(["deleted", "reparented", "document removed"])("refuses a %s target after a conflicting native edit", async (change) => {
    const f = fixture();
    const gate = heldWrite(f);
    const work = gate.store.rename({ tab: "T", name: "Our tab" });
    await gate.edit((value) => {
      if (change === "document removed") return null;
      const tab = value.spaces[0]!.tabs.shift()!;
      if (change === "reparented") value.spaces[1]!.tabs.push(tab);
      return value;
    });
    const expected = structuredClone(f.core.docs.get(LAYOUT_DOC));
    await expect(work).rejects.toMatchObject(change === "deleted" ? { code: "tab_not_found" } : change === "reparented" ? { kind: "conflict" } : { code: "unsupported" });
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual(expected);
    expect(gate.versions).toEqual([3]);
    expect(f.core.calls().filter((call) => call.method === "terminal.label")).toEqual([]);
  });

  it("stops after two conflicts without a third set", async () => {
    const f = fixture();
    f.core.conflictNext(2);
    await expect(f.store.rename({ workspace: "S", name: "Our workspace" })).rejects.toMatchObject({ kind: "conflict" });
    expect(f.core.herdrAppWrites).toHaveLength(2);
    expect(f.core.docs.get(LAYOUT_DOC)?.value).toEqual(f.document);
  });

  it("revalidates identity uniqueness after a conflicting writer changes the envelope", async () => {
    const f = fixture();
    const gate = heldWrite(f);
    const work = gate.store.rename({ tab: "T", name: "Our tab" });
    await gate.edit((value) => { value.spaces[1]!.id = "S"; return value; });
    const expected = structuredClone(f.core.docs.get(LAYOUT_DOC));
    await expect(work).rejects.toMatchObject({ code: "unsupported" });
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual(expected);
    expect(gate.versions).toEqual([3]);
  });

  it("does not resend an accepted write whose answer was lost", async () => {
    const f = fixture();
    const line: Pick<HcConnection, "call" | "hello"> = {
      hello: () => f.hc.hello(),
      call: (async (method, params) => {
        const result = await f.hc.call(method, params);
        if (method === "doc.set") throw new HcError("timeout", "the accepted answer was lost");
        return result;
      }) as HcConnection["call"],
    };
    await expect(f.storeOn(line).rename({ tab: "T", name: "Accepted once" })).rejects.toMatchObject({ kind: "timeout" });
    expect(f.core.herdrAppWrites).toHaveLength(1);
    const expected = structuredClone(f.document);
    expected.spaces[0]!.tabs[0]!.name = "Accepted once";
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: expected, version: 4 });
  });

  it.each([2 ** 53, -(2 ** 53), -0])("refuses lossy opaque numbers such as %s rather than rewriting unrelated data", async (number) => {
    const f = fixture();
    const view = await f.snapshot();
    const received = { ...f.document, extension: { future: [{ counter: number }] } };
    view.appDocument = { value: received, version: 3 };
    f.core.docs.set(LAYOUT_DOC, { value: structuredClone(received), version: 3 });
    const store = new LayoutStore(f.hc, { snapshot: async () => view, newId: () => "unused", terminal: (address) => f.hc.call("terminal.get", { terminal: address }) });
    await expect(store.rename({ tab: "T", name: "Would rewrite metadata" })).rejects.toMatchObject({ code: "unsupported" });
    expect(f.core.herdrAppWrites).toEqual([]);
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value: received, version: 3 });
  });

  for (const [name, value] of [
    ["array envelope", []],
    ["nonarray spaces", { spaces: 1 }],
    ["nonrecord entry", { spaces: [null] }],
    ["duplicate space", { spaces: [{ id: "S", tabs: [] }, { id: "S", tabs: [] }] }],
    ["global ID collision", { spaces: [{ id: "S", tabs: [{ id: "S" }] }] }],
    ["reserved ID", { spaces: [{ id: "hc-other", tabs: [] }] }],
    ["nonarray tabs", { spaces: [{ id: "S", tabs: 1 }] }],
    ["invalid name", { spaces: [{ id: "S", name: 4, tabs: [] }] }],
  ] as const) it(`refuses ${name} without changing any document`, async () => {
    const f = fixture();
    f.core.docs.set(LAYOUT_DOC, { value, version: 3 });
    await expect(f.store.rename({ tab: "T", name: "Our tab" })).rejects.toMatchObject({ code: "unsupported" });
    expect(f.core.herdrAppWrites).toEqual([]);
    expect(f.core.docs.get(LAYOUT_DOC)).toEqual({ value, version: 3 });
  });

  it("does not create a native entry for a label-only synthetic tab", async () => {
    const f = fixture();
    f.core.docs.set(LAYOUT_DOC, { value: { spaces: [] }, version: 3 });
    await expect(f.store.rename({ tab: "T", name: "Our tab" })).rejects.toMatchObject({ code: "tab_not_found" });
    expect(f.core.herdrAppWrites).toEqual([]);
  });

  it("keeps pane names unsupported and requires doc.set for shared names", async () => {
    const f = fixture();
    await expect(f.store.rename({ pane: "t1", name: "Not enabled" })).rejects.toMatchObject({ code: "unsupported" });
    expect(f.core.calls().filter((call) => call.method === "terminal.label")).toEqual([]);
    const readonly = fixture({ allowAppWrites: true, methods: ["hello", "terminal.list", "terminal.get", "doc.get"] });
    await expect(readonly.store.rename({ tab: "T", name: "Not enabled" })).rejects.toMatchObject({ code: "unsupported" });
    expect(readonly.core.herdrAppWrites).toEqual([]);
  });
});
