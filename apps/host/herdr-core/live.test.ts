import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HC_METHODS } from "../../../scripts/hc-types.ts";
import { corePids, isolatedHcEnv, isolationProblem, stopTestCores } from "../../../scripts/test-hc.ts";
import { herdrRpc, paneMoveBeside, paneMoveToNewTab, paneRead, paneRename, paneSendText, ping, sessionSnapshot, tabRename, workspaceClose, workspaceCreate, workspaceRename } from "../herdr/client.ts";
import { startCoreWire } from "./core-wire.ts";
import { CoreAttachSession, PAINT_END } from "./attach-session.ts";
import { HcConnection, HC_GENERATION } from "../../../packages/hc/connection.ts";
import { spawnHcConnect } from "./hc-connect.ts";
import { listHcMachines } from "./machine-bridge.ts";
import { MachineScopedConnection } from "./machine-scope.ts";
import { startShellAgent } from "../agents/shell-agents.ts";
import { shellCommandLine } from "../platform/shell-quote.ts";
import { buildSnapshot, LAYOUT_DOC } from "../../../packages/hc/snapshot.ts";
import { renameAppLayout } from "../../../packages/hc/app-layout.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";

/**
 * The hc client against a real hc, in a core of its own: a session name and state, config and
 * runtime folders no other core uses, so the user's core and the Herdr app never see it.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];

const WAIT_MS = 5000;

/** whether release `a` is older than release `b`, both `major.minor.patch` */
const olderThan = (a: string, b: string): boolean => {
  const [left, right] = [a, b].map((version) => version.split(".").map(Number));
  for (let at = 0; at < 3; at++) if (left![at] !== right![at]) return (left![at] ?? 0) < (right![at] ?? 0);
  return false;
};
const TEST_MS = 30_000;

/**
 * Every variable a core of this test's own runs with, all under `root`: home, state, config, runtime,
 * cache and tmp. Nothing of this process's HC_*, HOME or XDG_* is inherited, and isolationProblem
 * proves no hc call of the test can reach the user's own core.
 */
function isolatedEnv(root: string, extra: Record<string, string> = {}): Record<string, string> {
  for (const sub of ["home", "state", "config", "run", "cache", "tmp"]) mkdirSync(join(root, sub), { recursive: true, mode: 0o700 });
  const env = isolatedHcEnv(root, { XDG_CACHE_HOME: join(root, "cache"), TMPDIR: join(root, "tmp"), ...extra });
  const problem = isolationProblem(env, root);
  if (problem) throw new Error(`not an isolated core: ${problem}`);
  return env;
}

interface Waiter { check: () => boolean; resolve: () => void }

describe.skipIf(!bin)("hc client against a real hc", () => {
  let dir = "";
  /** set only once every isolating variable is in it: nothing runs hc without it */
  let env: Record<string, string> | null = null;
  let pids: number[] = [];
  let hc: HcConnection;
  const waiters = new Set<Waiter>();
  const wake = () => { for (const waiter of [...waiters]) if (waiter.check()) { waiters.delete(waiter); waiter.resolve(); } };
  const until = (label: string, check: () => boolean): Promise<void> => {
    if (check()) return Promise.resolve();
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const waiter = { check, resolve: () => { clearTimeout(timer); resolve(); } };
    const timer = setTimeout(() => { waiters.delete(waiter); reject(new Error(`no ${label} within ${WAIT_MS}ms`)); }, WAIT_MS);
    waiters.add(waiter);
    return promise;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ovis-hc-live-"));
    // an inherited HC_* or HOME (a terminal of the user's core, its socket) points nothing here at that core
    const isolated = isolatedEnv(dir, { HC_SESSION: `ovis-live-${process.pid}` });
    env = isolated;
    const started = Bun.spawn([bin!, "server", "start"], { env: isolated, stdout: "ignore", stderr: "pipe" });
    expect({ exit: await started.exited, stderr: await new Response(started.stderr).text() }).toMatchObject({ exit: 0 });
    pids = await corePids(bin!, isolated);
    // Pass this core's isolated environment to each connection.
    hc = new HcConnection(() => spawnHcConnect(bin!, isolated));
  }, TEST_MS);

  afterAll(async () => {
    hc?.close();
    // a core started with anything but the isolated env could be the user's: only this test's is stopped,
    // its holder included (read again: there was none right after the start)
    const { stopped, killed, unproven, socketsLeft } = bin && env ? await stopTestCores(bin, [{ env, pids }], WAIT_MS) : { stopped: [], killed: [], unproven: [], socketsLeft: [] };
    if (dir) rmSync(dir, { recursive: true, force: true });
    expect({ stopped, killed, unproven, socketsLeft }).toEqual({ stopped: bin && env ? [0] : [], killed: [], unproven: [], socketsLeft: [] });
  }, TEST_MS);

  it("publishes the schema hc-api.generated.ts was made from, or what the types rely on in an older hc", async () => {
    const proc = Bun.spawn([bin!, "schema"], { env: env!, stdout: "pipe", stderr: "ignore" });
    const schema = JSON.parse(await new Response(proc.stdout).text()) as { info: { version: string }; methods: { name: string }[] };
    expect(await proc.exited).toBe(0);
    const stored = JSON.parse(readFileSync(join(import.meta.dir, "../../../scripts/hc-schema.json"), "utf8")) as typeof schema;
    const hello = await hc.hello();
    expect([hello.version, stored.info.version].filter((version) => !/^\d+\.\d+\.\d+$/.test(version)), "a release of hc names itself major.minor.patch: name a release in OVIS_TEST_HC_BIN").toEqual([]);
    if (!olderThan(hello.version, stored.info.version)) {
      // the hc the types were made from, or a newer one: refresh with OVIS_HC_BIN=<it> bun run generate:types --refresh-hc
      expect(schema).toEqual(stored);
    } else {
      // an older supported hc publishes another schema; what the types and the client call must still be there
      expect(schema.methods.map((method) => method.name)).toEqual(expect.arrayContaining([...HC_METHODS]));
      expect(hello.methods).toEqual(expect.arrayContaining([...HC_METHODS]));
      expect(hello.features).toEqual(expect.arrayContaining(["framed", "attach", "events", "resize_notifications"]));
    }
  }, TEST_MS);

  it("speaks generation 1 in framed mode", async () => {
    const hello = await hc.hello();
    expect(hello.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(hello.core.id).not.toBe("");
  }, TEST_MS);

  it("attaches, resizes, types, and hears the program's OSC 7501 status as events", async () => {
    const events: { type: string; terminal?: string; data?: Record<string, unknown> }[] = [];
    let pending = "";
    const subscription = await hc.open("events.subscribe", {}, {
      onData: (payload) => {
        pending += new TextDecoder().decode(payload);
        for (let at = pending.indexOf("\n"); at !== -1; at = pending.indexOf("\n")) {
          const line = pending.slice(0, at);
          pending = pending.slice(at + 1);
          const message = JSON.parse(line) as { method: string; params: { type: string; terminal?: string; data?: Record<string, unknown> } };
          if (message.method === "event") events.push(message.params);
        }
        wake();
      },
      onClose: () => {},
    });
    const report = (state: string) => `printf '\\033]7501;state=${state}:app=ovis-test\\033\\\\'`;
    const script = `stty -echo; while IFS= read -r line; do case "$line" in w) ${report("working")};; d) ${report("done")};; esac; echo "got:$line"; done`;
    const record = await hc.call("terminal.run", { argv: ["bash", "-c", script] });

    let screen = "";
    const attach = await hc.open("terminal.attach", { terminal: record.address, cols: 80, rows: 24 }, {
      onData: (payload) => { screen += new TextDecoder().decode(payload); wake(); },
      onClose: () => {},
    });
    await until("first paint", () => screen.length > 0);
    const attached = await hc.call("terminal.get", { terminal: record.address });
    expect([attached.cols, attached.rows]).toEqual([80, 24]);

    attach.channel.resize(100, 30);
    await until("resize", () => events.some((event) => event.type === "size" && event.terminal === record.address && event.data?.["cols"] === 100));
    const resized = await hc.call("terminal.get", { terminal: record.address });
    expect([resized.cols, resized.rows]).toEqual([100, 30]);

    const stateOf = (event: (typeof events)[number]) => (event.data?.["status"] as { state?: string } | null | undefined)?.state;
    attach.channel.write("w\r");
    await until("working", () => events.some((event) => event.type === "status" && event.terminal === record.address && stateOf(event) === "working"));
    attach.channel.write("d\r");
    await until("done", () => events.some((event) => event.type === "status" && event.terminal === record.address && stateOf(event) === "done"));
    await until("echo", () => screen.includes("got:d"));

    await attach.channel.close();
    await hc.call("terminal.kill", { terminal: record.address });
    await until("finished", () => events.some((event) => event.type === "finished" && event.terminal === record.address));
    await hc.call("terminal.rm", { terminal: record.address });
    await until("removed", () => events.some((event) => event.type === "removed" && event.terminal === record.address));
    await subscription.channel.close();
  }, TEST_MS);

  it("gets a reply the viewer's terminal made itself to the program, whether or not hc confirms automatic input", async () => {
    const hello = await hc.hello();
    const record = await hc.call("terminal.run", { argv: ["bash", "-c", "stty -echo; IFS= read -r line; echo \"got:$line\"; exit 3"] });
    let screen = "";
    const exit = Promise.withResolvers<number | null>();
    const session = new CoreAttachSession({
      hc,
      terminal: record.address,
      cols: 80,
      rows: 24,
      onData: (data) => { screen += data; wake(); },
      onPaintEnd: () => {},
      onExit: (code) => exit.resolve(code),
    });
    await until("first paint", () => screen.length > 0);
    // a core without the feature must get it as DATA: AUTOMATIC_INPUT it does not know would be dropped
    session.write("auto\r", true);
    expect(await exit.promise).toBe(3);
    expect(screen).toContain("got:auto");
    // what the pinned core says, for whoever raises the pin: hc 0.1.14 to 0.1.17 do not name the feature
    console.info(`hc ${hello.version} automatic_input: ${hello.features.includes("automatic_input")}`);
    await hc.call("terminal.rm", { terminal: record.address });
  }, TEST_MS);

  it("streams a terminal through CoreAttachSession: typing, a resize, and the program's exit code", async () => {
    const record = await hc.call("terminal.run", { argv: ["bash", "-c", "stty -echo; IFS= read -r line; echo \"got:$line\"; exit 7"] });
    let sizes = "";
    const events = await hc.open("events.subscribe", { terminal: record.address }, {
      onData: (payload) => { sizes += new TextDecoder().decode(payload); wake(); },
      onClose: () => {},
    });
    let screen = "";
    let painted: string | null = null;
    const exit = Promise.withResolvers<number | null>();
    const session = new CoreAttachSession({
      hc,
      terminal: record.address,
      cols: 80,
      rows: 24,
      onData: (data) => { screen += data; wake(); },
      onPaintEnd: () => { painted = screen; wake(); },
      onExit: (code) => exit.resolve(code),
    });
    await until("first paint", () => painted !== null);
    // the paint's end is told once its 9001 mark is in, from a real core too
    expect(painted!.split(PAINT_END)).toHaveLength(2);
    expect(painted!).toMatch(/\x1b\[\?9001[hl]/);
    session.resize(90, 20);
    await until("resize", () => sizes.includes('"cols":90'));
    const sized = await hc.call("terminal.get", { terminal: record.address });
    expect([sized.cols, sized.rows]).toEqual([90, 20]);
    session.write("hi\r");
    expect(await exit.promise).toBe(7);
    expect(screen).toContain("got:hi");
    await events.channel.close();
    await hc.call("terminal.rm", { terminal: record.address });
  }, TEST_MS);
  it("places an hc run child after its parent's tab and carries its OSC 7501 kind, message and progress", async () => {
    const events: { type: string; terminal?: string; data?: Record<string, unknown> }[] = [];
    let pending = "";
    const subscription = await hc.open("events.subscribe", {}, {
      onData: (payload) => {
        pending += new TextDecoder().decode(payload);
        for (let at = pending.indexOf("\n"); at !== -1; at = pending.indexOf("\n")) {
          const message = JSON.parse(pending.slice(0, at)) as { method: string; params: { type: string; terminal?: string; data?: Record<string, unknown> } };
          pending = pending.slice(at + 1);
          if (message.method === "event") events.push(message.params);
        }
        wake();
      },
      onClose: () => {},
    });
    // the spec's msg is base64; hc keeps it decoded
    const msg = Buffer.from("Allow bash: rm -rf build?").toString("base64");
    const child = `printf '\\033]7501;state=blocked:app=codex:kind=permission:progress=60:msg=${msg}\\033\\\\'; sleep 30`;
    // started from inside the parent, as an agent starts a helper: hc names the parent from HC_TERMINAL_ID
    const parent = await hc.call("terminal.run", {
      argv: ["bash", "-c", '"$OVIS_TEST_HC" run --bg --name helper -- bash -c "$OVIS_TEST_CHILD"; sleep 30'],
      env: { OVIS_TEST_HC: bin!, OVIS_TEST_CHILD: child },
      labels: { "herdr.space": "s-live", "herdr.tab": "t-live" },
    });
    const statusOf = (event: (typeof events)[number]) => event.data?.["status"] as { state?: string; kind?: string } | null | undefined;
    await until("the child's blocked report", () => events.some((event) => event.type === "status" && event.terminal !== parent.address && statusOf(event)?.kind === "permission"));
    const childAddress = events.find((event) => event.type === "status" && statusOf(event)?.kind === "permission")!.terminal!;

    const list = await hc.call("terminal.list", {});
    const snapshot = buildSnapshot(list.terminals, null, "live");
    expect(snapshot.tabs.filter((tab) => tab.workspace_id === "s-live").map((tab) => tab.tab_id)).toEqual(["t-live", `s-live:${childAddress}`]);
    expect(snapshot.panes.find((pane) => pane.pane_id === childAddress)).toMatchObject({
      workspace_id: "s-live", parent_pane_id: parent.address, agent_status: "blocked", agent: "codex",
      agent_kind: "permission", agent_message: "Allow bash: rm -rf build?", agent_progress: 60,
    } satisfies Partial<HerdrPane>);

    for (const address of [childAddress, parent.address]) {
      await hc.call("terminal.kill", { terminal: address });
      await until(`${address} finished`, () => events.some((event) => event.type === "finished" && event.terminal === address));
      await hc.call("terminal.rm", { terminal: address });
    }
    await subscription.channel.close();
  }, TEST_MS);

  it("renames and moves Ovis's own workspaces and tabs in labels, and splits them in its own document, on a core no Herdr app arranges", async () => {
    const socket = join(dir, "herdr.sock");
    const adapter = startCoreWire(hc, socket);
    try {
      expect((await ping(socket)).layout).toEqual({ rename: true, reorder: true, split: true, move: true, arrange: true, worktrees: true });
      const api = await workspaceCreate({ cwd: dir, label: "api" }, socket);
      const web = await workspaceCreate({ cwd: dir, label: "web" }, socket);

      await workspaceRename(api.workspace.workspace_id, "backend", socket);
      await tabRename(api.tab.tab_id, "server", socket);
      const right = (await herdrRpc<{ pane: HerdrPane }>("pane.split", { target_pane_id: api.root_pane.pane_id, direction: "right" }, socket)).pane;
      const down = (await herdrRpc<{ pane: HerdrPane }>("pane.split", { target_pane_id: api.root_pane.pane_id, direction: "down" }, socket)).pane;
      const tabRects = async () => (await sessionSnapshot(socket)).layouts.find((layout) => layout.tab_id === api.tab.tab_id)!.panes.map((pane) => [pane.pane_id, pane.rect]);
      const placed = [
        [api.root_pane.pane_id, { x: 0, y: 0, width: 500, height: 500 }],
        [down.pane_id, { x: 0, y: 500, width: 500, height: 500 }],
        [right.pane_id, { x: 500, y: 0, width: 500, height: 1000 }],
      ];
      expect(await tabRects()).toEqual(placed);
      for (const [paneId, cols, rows] of [[api.root_pane.pane_id, 15, 1], [down.pane_id, 56, 29], [right.pane_id, 56, 29]] as const) {
        const { channel } = await hc.open("terminal.attach", { terminal: paneId, cols, rows }, { onData: () => {}, onClose: () => {} });
        await channel.close();
      }
      expect(await tabRects()).toEqual(placed);
      expect(await tabRects()).toEqual(placed);
      expect((await hc.call("doc.get", { name: "ovis-layout" })).version).toBe(2);
      await herdrRpc("pane.close", { pane_id: down.pane_id }, socket);
      await herdrRpc("pane.close", { pane_id: right.pane_id }, socket);

      let snapshot = await sessionSnapshot(socket);
      expect(snapshot.workspaces.find((workspace) => workspace.workspace_id === api.workspace.workspace_id)?.label).toBe("backend");
      expect(snapshot.tabs.find((tab) => tab.tab_id === api.tab.tab_id)?.label).toBe("server");
      expect(snapshot.panes.filter((pane) => pane.tab_id === api.tab.tab_id).map((pane) => pane.pane_id)).toEqual([api.root_pane.pane_id]);

      const moved = await paneMoveToNewTab(web.root_pane.pane_id, api.workspace.workspace_id, "moved", socket);
      expect(moved).toMatchObject({ pane: { pane_id: web.root_pane.pane_id, workspace_id: api.workspace.workspace_id }, closed_tab_id: web.tab.tab_id, closed_workspace_id: web.workspace.workspace_id });
      snapshot = await sessionSnapshot(socket);
      expect(snapshot.workspaces.some((workspace) => workspace.workspace_id === web.workspace.workspace_id)).toBe(false);
      expect(snapshot.tabs.filter((tab) => tab.workspace_id === api.workspace.workspace_id).map((tab) => tab.label)).toEqual(["server", "moved"]);
      expect(snapshot.workspaces.find((workspace) => workspace.workspace_id === api.workspace.workspace_id)?.label).toBe("backend");
      await workspaceClose(api.workspace.workspace_id, socket);
    } finally {
      await adapter.stop();
    }
  }, TEST_MS);

  it("starts a shell-started agent with a line hc does not hold as a person's draft: a send goes in at once", async () => {
    const socket = join(dir, "herdr-start.sock");
    const adapter = startCoreWire(hc, socket);
    // startShellAgent speaks to herdr's socket, which is this adapter's for the test
    const herdrSocket = process.env["HERDR_SOCKET"];
    process.env["HERDR_SOCKET"] = socket;
    try {
      // a program named as gjc's script is, which reads what it is sent
      const agent = join(dir, "gjc.js");
      writeFileSync(agent, "for await (const line of console) {}\n");
      const made = await workspaceCreate({ cwd: dir, label: "start" }, socket);
      const paneId = made.root_pane.pane_id;
      expect(await startShellAgent("gjc", paneId, [], { command: shellCommandLine("posix", process.execPath, [agent]), timeoutMs: WAIT_MS })).toBeNumber();
      // a draft holds a send for up to a minute (hc's draft_wait); without one it waits only for the quiet pause
      await hc.call("terminal.send", { terminal: paneId, text: "after-start" }, WAIT_MS, AbortSignal.timeout(WAIT_MS));
      await workspaceClose(made.workspace.workspace_id, socket);
    } finally {
      if (herdrSocket === undefined) delete process.env["HERDR_SOCKET"];
      else process.env["HERDR_SOCKET"] = herdrSocket;
      await adapter.stop();
    }
  }, TEST_MS);

  it("types a card's answer as automatic input: a send right after it is not held as a person's draft (#5518)", async () => {
    const socket = join(dir, "herdr-answer.sock");
    const adapter = startCoreWire(hc, socket);
    try {
      // a menu that takes a key as it is pressed, as Copilot's approval takes its row's number
      const record = await hc.call("terminal.run", { argv: ["bash", "-c", "stty -icanon -echo; echo 'menu>'; while IFS= read -rn1 key; do echo \"got:$key\"; done"] });
      let screen = "";
      // watched only: this attach types nothing
      const watch = await hc.open("terminal.attach", { terminal: record.address, cols: 80, rows: 24, observe: true }, {
        onData: (payload) => { screen += new TextDecoder().decode(payload); wake(); },
        onClose: () => {},
      });
      await until("the menu", () => screen.includes("menu>"));
      await paneSendText(record.address, "1", socket, undefined, undefined, true);
      await until("the menu taking the key", () => screen.includes("got:1"));
      await watch.channel.close();
      // a typed key holds a send for up to a minute (hc's draft_wait) until Enter, Ctrl+C or Ctrl+U; an answer's never
      await hc.call("terminal.send", { terminal: record.address, text: "after-answer" }, WAIT_MS, AbortSignal.timeout(WAIT_MS));
      await hc.call("terminal.kill", { terminal: record.address });
    } finally {
      await adapter.stop();
    }
  }, TEST_MS);

  it("brings a pane of another tab beside a pane by its labels and Ovis's document, its program running on", async () => {
    const socket = join(dir, "herdr.sock");
    const adapter = startCoreWire(hc, socket);
    try {
      const api = await workspaceCreate({ cwd: dir, label: "api" }, socket);
      const web = await workspaceCreate({ cwd: dir, label: "web" }, socket);
      const logs = (await herdrRpc<{ pane: HerdrPane }>("pane.split", { target_pane_id: web.root_pane.pane_id, direction: "right" }, socket)).pane;
      const pid = async (address: string) => (await hc.call("terminal.get", { terminal: address })).pid;
      const running = await pid(logs.pane_id);
      expect(typeof running).toBe("number");
      // logs leaves a tab of two: web's root pane stays there
      expect(await paneMoveBeside(logs.pane_id, api.root_pane.pane_id, "down", socket)).toEqual({ changed: true, reason: null });
      const snapshot = await sessionSnapshot(socket);
      expect(snapshot.panes.find((pane) => pane.pane_id === logs.pane_id)).toMatchObject({ tab_id: api.tab.tab_id, workspace_id: api.workspace.workspace_id });
      expect(snapshot.panes.filter((pane) => pane.tab_id === web.tab.tab_id).map((pane) => pane.pane_id)).toEqual([web.root_pane.pane_id]);
      expect(Object.fromEntries(snapshot.layouts.find((layout) => layout.tab_id === api.tab.tab_id)!.panes.map((pane) => [pane.pane_id, pane.rect]))).toEqual({
        [api.root_pane.pane_id]: { x: 0, y: 0, width: 1000, height: 500 },
        [logs.pane_id]: { x: 0, y: 500, width: 1000, height: 500 },
      });
      expect(await pid(logs.pane_id)).toBe(running);
      // web's last pane: its tab and workspace close with the move
      const last = await herdrRpc<{ move_result: { changed: boolean; closed_tab_id: string | null; closed_workspace_id: string | null } }>("pane.move", {
        pane_id: web.root_pane.pane_id, destination: { type: "tab", tab_id: api.tab.tab_id, target_pane_id: logs.pane_id, split: "right" },
      }, socket);
      expect(last.move_result).toMatchObject({ changed: true, closed_tab_id: web.tab.tab_id, closed_workspace_id: web.workspace.workspace_id });
      await workspaceClose(api.workspace.workspace_id, socket);
    } finally {
      await adapter.stop();
    }
  }, TEST_MS);
});

/**
 * Names on a core the Herdr app arranges: Ovis reads the app's own `herdr-app` document and renames a
 * workspace or a tab by one narrow, versioned write of that exact value, on a real hc. Splits,
 * cross-workspace moves and pane arrangement stay off; workspace/tab order uses narrow array edits, never `ovis.*` labels. Two connections
 * stand in for the two clients (Ovis's adapter, and a native writer reading and writing the same doc),
 * and the whole core is the test's own: its socket, session, home, XDG folders, cache and tmp.
 */
interface AppDocument {
  version: string;
  windows: unknown[];
  spaces: { id: string; name: string; folder: string; mods?: unknown; tabs: { id: string; name: string; mods?: unknown; root: unknown }[] }[];
}

describe.skipIf(!bin)("shared native layout names on a real hc", () => {
  /** Synthetic opaque trees, mods, window extensions and an empty tab; native private View is separate. */
  const SPACE = "synthetic-space";
  const TAB = "synthetic-tab";
  const OTHER_SPACE = "synthetic-other-space";
  const OTHER_TAB = "synthetic-other-tab";
  let dir = "";
  let env: Record<string, string> | null = null;
  let pids: number[] = [];
  /** Ovis's side: the connection the adapter reads and writes through */
  let hc: HcConnection;
  /** the other client: a connection of its own, as the Herdr app's writer is */
  let native: HcConnection;
  let adapter: ReturnType<typeof startCoreWire> | null = null;
  let socket = "";
  /** the version the app's document was seeded at, so a rename proves exactly one increment */
  let seeded = 0;
  /** the terminals the document places, started here */
  const terminals: string[] = [];
  const TEST_LONG_MS = 60_000;

  const address = (index: number): string => terminals[index]!;
  /** the document as the app keeps it, with the two terminals this test started */
  const document = (): AppDocument => ({
    version: "synthetic-document-version",
    windows: [{ id: "synthetic-window", view: { space: SPACE, tab: TAB, zoom: 1.25 } }],
    spaces: [
      { id: SPACE, name: "Synthetic space", folder: "/synthetic/space", mods: { keep: true }, tabs: [
        { id: TAB, name: "Synthetic tab", mods: ["keep"], root: { type: "row", id: "synthetic-root", children: [
          { type: "block", id: "synthetic-first", size: { weight: 1 }, content: { terminal: address(0) } },
          { type: "block", id: "synthetic-mod", content: { mod: "synthetic-chart", props: { series: [1, 2] } } },
        ] } },
        { id: "synthetic-empty-tab", name: "Synthetic empty tab", root: { type: "row", id: "synthetic-empty-root", children: [] } },
      ] },
      { id: OTHER_SPACE, name: "Synthetic other space", folder: "/synthetic/other", tabs: [
        { id: OTHER_TAB, name: "Synthetic other tab", root: { type: "block", id: "synthetic-other", content: { terminal: address(1) } } },
      ] },
    ],
  });
  const read = async (connection: Pick<HcConnection, "call"> = hc) => connection.call("doc.get", { name: LAYOUT_DOC });
  /** the document written at the version that value had: the app's own write, by the other client */
  const writeNative = async (value: unknown, version: number) => {
    await native.call("doc.set", { name: LAYOUT_DOC, value, version });
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ovis-hc-shared-names-"));
    const isolated = isolatedEnv(dir, { HC_SESSION: `ovis-shared-${process.pid}` });
    env = isolated;
    const started = Bun.spawn([bin!, "server", "start"], { env: isolated, stdout: "ignore", stderr: "pipe" });
    expect({ exit: await started.exited, stderr: await new Response(started.stderr).text() }).toMatchObject({ exit: 0 });
    pids = await corePids(bin!, isolated);
    hc = new HcConnection(() => spawnHcConnect(bin!, isolated));
    native = new HcConnection(() => spawnHcConnect(bin!, isolated));
    for (const labels of [{ "herdr.space": SPACE, "herdr.tab": TAB }, { "herdr.space": OTHER_SPACE, "herdr.tab": OTHER_TAB }]) {
      // labeled as the app labels its own: with the app's document gone, Ovis groups them by these alone
      terminals.push((await hc.call("terminal.run", { argv: ["/bin/cat"], cwd: dir, labels })).address);
    }
    // the app's document at the version hc has (zero for a name never written)
    const initial = await read();
    seeded = initial.version + 1;
    await hc.call("doc.set", { name: LAYOUT_DOC, value: document(), version: initial.version });
    socket = join(dir, "herdr.sock");
    adapter = startCoreWire(hc, socket);
  }, TEST_LONG_MS);

  afterAll(async () => {
    await adapter?.stop();
    hc?.close();
    native?.close();
    // only this test's core, by its own isolated env, its holders included
    const { stopped, killed, unproven, socketsLeft } = bin && env ? await stopTestCores(bin, [{ env, pids }], WAIT_MS) : { stopped: [], killed: [], unproven: [], socketsLeft: [] };
    if (dir && unproven.length === 0) rmSync(dir, { recursive: true, force: true });
    expect({ stopped, killed, unproven, socketsLeft }).toEqual({ stopped: bin && env ? [0] : [], killed: [], unproven: [], socketsLeft: [] });
  }, TEST_LONG_MS);

  it("offers shared names and order but no split, cross-workspace move, arrange or worktrees", async () => {
    expect((await ping(socket, WAIT_MS)).layout).toEqual({ rename: true, reorder: true, split: false, move: false, arrange: false, worktrees: false });
    // the unsupported operation families are refused by their own calls, not only by the offer
    await expect(paneRename(address(0), "shared pane", socket)).rejects.toMatchObject({ code: "unsupported" });
    await expect(herdrRpc("pane.split", { target_pane_id: address(0), direction: "right" }, socket)).rejects.toMatchObject({ code: "unsupported" });
    await expect(paneMoveToNewTab(address(0), OTHER_SPACE, null, socket)).rejects.toMatchObject({ code: "unsupported" });
    // and none of those refusals wrote the document
    expect((await read()).version).toBe(seeded);
  }, TEST_LONG_MS);

  it("renames a workspace and a tab by one narrow versioned write each, every other field kept", async () => {
    const before = await read();
    const expected = document();
    const running = new Map<string, number | null>();
    for (const terminal of terminals) running.set(terminal, (await hc.call("terminal.get", { terminal })).pid ?? null);
    await workspaceRename(SPACE, "Reviewed workspace", socket);
    const afterWorkspace = await read();
    expect(afterWorkspace.version).toBe(before.version + 1);
    expected.spaces[0]!.name = "Reviewed workspace";
    expect(afterWorkspace.value).toEqual(expected);
    await tabRename(TAB, "Reviewed tab", socket);
    const afterTab = await read();
    expect(afterTab.version).toBe(before.version + 2);
    expected.spaces[0]!.tabs[0]!.name = "Reviewed tab";
    expect(afterTab.value).toEqual(expected);
    // the names as the snapshot shows them, and no name in a label, no terminal started, killed or relabeled
    const snapshot = await sessionSnapshot(socket);
    expect(snapshot.workspaces.map((workspace) => [workspace.workspace_id, workspace.label])).toEqual([[SPACE, "Reviewed workspace"], [OTHER_SPACE, "Synthetic other space"]]);
    expect(snapshot.tabs.filter((tab) => tab.workspace_id === SPACE && tab.pane_count > 0).map((tab) => [tab.tab_id, tab.label])).toEqual([[TAB, "Reviewed tab"]]);
    expect(snapshot.panes.map((pane) => pane.pane_id).sort()).toEqual([...terminals].sort());
    for (const terminal of terminals) {
      const record = await hc.call("terminal.get", { terminal });
      expect(Object.keys(record.labels ?? {}).filter((key) => key.startsWith("ovis."))).toEqual([]);
      expect(record.pid ?? null).toBe(running.get(terminal) ?? null);
    }
  }, TEST_LONG_MS);

  it("reads the other client's own name change, and the other client reads Ovis's through doc.get and events", async () => {
    // the other client renames a tab in its document, at the version it read
    const current = await read();
    const value = structuredClone(current.value) as ReturnType<typeof document>;
    value.spaces[1]!.tabs[0]!.name = "Native renamed tab";
    const layouts: unknown[] = [];
    const subscription = await hc.open("events.subscribe", { docs: [LAYOUT_DOC] }, {
      onData: (payload) => {
        for (const line of new TextDecoder().decode(payload).split("\n").filter((entry) => entry !== "")) layouts.push(JSON.parse(line));
      },
      onClose: () => {},
    });
    try {
      await writeNative(value, current.version);
      // Ovis reads the app's name through its own snapshot, with no write of its own
      const shown = await untilValue("the app's tab name", async () => {
        const tab = (await sessionSnapshot(socket)).tabs.find((candidate) => candidate.tab_id === OTHER_TAB);
        return tab?.label === "Native renamed tab" ? tab : undefined;
      });
      expect(shown.workspace_id).toBe(OTHER_SPACE);
      expect((await read()).version).toBe(current.version + 1);
      // and a rename Ovis makes is in the document the other client reads, with one doc event of that version
      const ovisBefore = await read();
      await tabRename(OTHER_TAB, "From ovis", socket);
      const ovisAfter = await native.call("doc.get", { name: LAYOUT_DOC });
      expect(ovisAfter.version).toBe(ovisBefore.version + 1);
      const tabs = (ovisAfter.value as ReturnType<typeof document>).spaces[1]!.tabs;
      expect(tabs.map((tab) => [tab.id, tab.name])).toEqual([[OTHER_TAB, "From ovis"]]);
      const seen = await untilValue("the doc event", () => layouts
        .map((message) => message as { method?: string; params?: { type?: string; data?: { name?: string; version?: number } } })
        .filter((message) => message.method === "event" && message.params?.type === "doc" && message.params.data?.name === LAYOUT_DOC)
        .map((message) => message.params!.data!.version!)
        .find((version) => version >= ovisAfter.version));
      expect(seen).toBe(ovisAfter.version);
    } finally {
      await subscription.channel.close();
    }
  }, TEST_LONG_MS);

  it("keeps another client's unrelated edit, refuses its own field taken elsewhere, and writes nothing for a name it has", async () => {
    const captured = await read();
    const original = structuredClone(captured.value) as ReturnType<typeof document>;
    // the other client moves an unrelated field on while Ovis holds the version it read
    const elsewhere = structuredClone(original);
    elsewhere.spaces[1]!.folder = "/synthetic/elsewhere";
    await writeNative(elsewhere, captured.version);
    // one recognized conflict is reread and the narrow intent applied to the fresh value
    await renameAppLayout(hc, captured, { tab: TAB, name: "Retried tab" });
    const retried = await read();
    expect(retried.version).toBe(captured.version + 2);
    const expected = structuredClone(elsewhere);
    expected.spaces[0]!.tabs[0]!.name = "Retried tab";
    expect(retried.value).toEqual(expected);
    // the other client gives that same tab a name: Ovis's different one is refused, and the app's stays
    const contested = await read();
    const theirs = structuredClone(contested.value) as ReturnType<typeof document>;
    theirs.spaces[0]!.tabs[0]!.name = "Native wins";
    await writeNative(theirs, contested.version);
    await expect(renameAppLayout(hc, contested, { tab: TAB, name: "Mine" })).rejects.toMatchObject({ kind: "conflict" });
    expect(await read()).toEqual({ value: theirs, version: contested.version + 1 });
    // the name it already has: no write at all
    const unchanged = await read();
    await renameAppLayout(hc, unchanged, { tab: TAB, name: "Native wins" });
    expect((await read()).version).toBe(unchanged.version);
    // a target the document no longer holds is refused, not looked for in a label
    await expect(renameAppLayout(hc, unchanged, { tab: "synthetic-missing", name: "Gone" })).rejects.toMatchObject({ code: "tab_not_found" });
    await expect(renameAppLayout(hc, unchanged, { workspace: "synthetic-missing", name: "Gone" })).rejects.toMatchObject({ code: "workspace_not_found" });
  }, TEST_LONG_MS);

  it("shares native tab and workspace order with the other writer, preserving filtered entries and no-op versions", async () => {
    const before = await read();
    const value = structuredClone(before.value) as AppDocument;
    const firstSpace = value.spaces[0]!;
    for (const id of ["synthetic-next-tab", "synthetic-last-tab"]) {
      const terminal = await hc.call("terminal.run", { argv: ["/bin/cat"], cwd: dir, labels: { "herdr.space": SPACE, "herdr.tab": id } });
      firstSpace.tabs.push({ id, name: id, mods: { opaque: [1, 2] }, root: { type: "block", id: `${id}-root`, content: { terminal: terminal.address } } });
    }
    value.spaces.splice(1, 0, { id: "synthetic-empty-space", name: "Retained empty space", folder: "/synthetic/empty", tabs: [] });
    await writeNative(value, before.version);
    try {
      const count = (await hc.call("terminal.list", {})).terminals.length;
      const seededOrder = await read();
      await herdrRpc("tab.move", { tab_id: TAB, insert_index: 2 }, socket);
      const expected = structuredClone(value);
      const tabs = expected.spaces[0]!.tabs;
      expected.spaces[0]!.tabs = [tabs[1]!, tabs[2]!, tabs[0]!, tabs[3]!];
      expect(await read(native)).toEqual({ value: expected, version: seededOrder.version + 1 });
      expect((await sessionSnapshot(socket)).tabs.filter((tab) => tab.workspace_id === SPACE).map((tab) => tab.tab_id)).toEqual(["synthetic-next-tab", TAB, "synthetic-last-tab"]);

      await herdrRpc("workspace.move", { workspace_id: SPACE, insert_index: 2 }, socket);
      const spaces = expected.spaces;
      expected.spaces = [spaces[1]!, spaces[2]!, spaces[0]!];
      expect(await read(native)).toEqual({ value: expected, version: seededOrder.version + 2 });
      expect((await sessionSnapshot(socket)).workspaces.map((space) => space.workspace_id)).toEqual([OTHER_SPACE, SPACE]);

      await herdrRpc("tab.move", { tab_id: TAB, insert_index: 2 }, socket);
      await herdrRpc("workspace.move", { workspace_id: SPACE, insert_index: 2 }, socket);
      expect(await read()).toEqual({ value: expected, version: seededOrder.version + 2 });
      await expect(herdrRpc("tab.move", { tab_id: TAB, insert_index: 4 }, socket)).rejects.toMatchObject({ code: "invalid_params" });
      expect(await read()).toEqual({ value: expected, version: seededOrder.version + 2 });

      // The independent writer puts both back; the adapter's next actual snapshot follows it.
      await writeNative(value, seededOrder.version + 2);
      expect((await sessionSnapshot(socket)).workspaces.map((space) => space.workspace_id)).toEqual([SPACE, OTHER_SPACE]);
      expect((await sessionSnapshot(socket)).tabs.filter((tab) => tab.workspace_id === SPACE).map((tab) => tab.tab_id)).toEqual([TAB, "synthetic-next-tab", "synthetic-last-tab"]);
      expect(await read()).toEqual({ value, version: seededOrder.version + 3 });
      expect((await hc.call("terminal.list", {})).terminals.length).toBe(count);
      for (const terminal of (await hc.call("terminal.list", {})).terminals) {
        const record = await hc.call("terminal.get", { terminal: terminal.address });
        expect(Object.keys(record.labels ?? {}).filter((key) => key.startsWith("ovis."))).toEqual([]);
      }
    } finally {
      await writeNative(before.value, (await read()).version);
    }
  }, TEST_LONG_MS);

  it("refuses to rewrite a raw integer JS cannot hold, keeping the app's exact digits", async () => {
    // The app wrote a number past 2^53-1: the framed client reads it rounded, so a write of what it
    // read would hand the app a different number. Ovis refuses rather than rewrite the document lossily.
    const plain = await plainHc(env!["HC_SOCKET"]!);
    const before = await read();
    try {
      const stated = JSON.parse(await plain.call("doc.get", `{"name":${JSON.stringify(LAYOUT_DOC)}}`)) as { result: { version: number } };
      // a placeholder a raw digit string takes the place of: JSON.stringify would round it on the way out
      const exact = JSON.stringify({ ...document(), extension: { counter: 0 } }).replace("\"counter\":0", "\"counter\":9007199254740993");
      const wrote = JSON.parse(await plain.call("doc.set", `{"name":${JSON.stringify(LAYOUT_DOC)},"value":${exact},"version":${stated.result.version}}`)) as { result?: { version: number }; error?: unknown };
      expect(wrote.error).toBeUndefined();
      const seededVersion = wrote.result!.version;
      const asWritten = async () => (await plain.call("doc.get", `{"name":${JSON.stringify(LAYOUT_DOC)}}`)).includes("\"counter\":9007199254740993");
      expect(await asWritten()).toBe(true);
      // the offer keeps rename off for a document it cannot write without losing that number
      expect((await ping(socket, WAIT_MS)).layout?.rename).toBe(false);
      expect((await ping(socket, WAIT_MS)).layout?.reorder).toBe(false);
      await expect(workspaceRename(SPACE, "Would lose the number", socket)).rejects.toMatchObject({ code: "unsupported" });
      await expect(tabRename(TAB, "Would lose the number", socket)).rejects.toMatchObject({ code: "unsupported" });
      await expect(herdrRpc("workspace.move", { workspace_id: SPACE, insert_index: 2 }, socket)).rejects.toMatchObject({ code: "unsupported" });
      // and neither refusal wrote it: the exact digits and the version are as the app left them
      const after = JSON.parse(await plain.call("doc.get", `{"name":${JSON.stringify(LAYOUT_DOC)}}`)) as { result: { version: number } };
      expect(after.result.version).toBe(seededVersion);
      expect(await asWritten()).toBe(true);
      expect((await sessionSnapshot(socket)).workspaces.find((workspace) => workspace.workspace_id === SPACE)?.label).toBe("Synthetic space");
    } finally {
      // the document of the other tests comes back, at the version that one has
      const current = await read();
      await hc.call("doc.set", { name: LAYOUT_DOC, value: before.value, version: current.version });
      plain.close();
    }
  }, TEST_LONG_MS);

  it("keeps Ovis's own label names where the app's document is gone again", async () => {
    const current = await read();
    await hc.call("doc.set", { name: LAYOUT_DOC, value: null, version: current.version });
    expect((await ping(socket, WAIT_MS)).layout?.rename).toBe(true);
    // own cores keep names in labels, as before: a rename writes ovis.workspace on every terminal of it
    await workspaceRename(SPACE, "Own labelled workspace", socket);
    const labels = [];
    for (const terminal of terminals) labels.push((await hc.call("terminal.get", { terminal })).labels?.["ovis.workspace"]);
    expect(labels).toEqual(["Own labelled workspace", undefined]);
    expect((await sessionSnapshot(socket)).workspaces.find((workspace) => workspace.workspace_id === SPACE)?.label).toBe("Own labelled workspace");
  }, TEST_LONG_MS);
});

/**
 * A core's plain (unframed) line, as `hc` itself speaks it before framing: the raw JSON of an answer, with
 * no JS number ever made of it. The framed client parses every answer, so an integer past 2^53-1 reads
 * back rounded there; this connection observes those digits without reserializing that rounded value.
 */
async function plainHc(path: string): Promise<{ call: (method: string, params: string) => Promise<string>; close: () => void }> {
  const decoder = new TextDecoder();
  const waiting = new Map<number, (line: string) => void>();
  let buffered = "";
  let next = 0;
  const socket = await Bun.connect({
    unix: path,
    socket: {
      open() {},
      data(_socket, chunk) {
        buffered += decoder.decode(chunk);
        for (let at = buffered.indexOf("\n"); at !== -1; at = buffered.indexOf("\n")) {
          const line = buffered.slice(0, at);
          buffered = buffered.slice(at + 1);
          const answered = (JSON.parse(line) as { id?: number }).id;
          if (typeof answered === "number") waiting.get(answered)?.(line);
        }
      },
      close() {},
    },
  });
  const call = (method: string, params: string): Promise<string> => {
    const id = ++next;
    const { promise, resolve } = Promise.withResolvers<string>();
    waiting.set(id, resolve);
    socket.write(`{"jsonrpc":"2.0","id":${id},"method":${JSON.stringify(method)},"params":${params}}\n`);
    return promise;
  };
  await call("hello", `{"generation":${HC_GENERATION},"framed":false}`);
  return { call, close: () => socket.end() };
}

/** resolves `valueOf()` once it is not undefined, or throws what `what` waited for */async function untilValue<T>(what: string, valueOf: () => T | undefined | Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = await valueOf();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`no ${what} within ${WAIT_MS}ms`);
    await Bun.sleep(25);
  }
}

describe.skipIf(!bin)("another machine of a real hc's core", () => {
  let dir = "";
  /** each core's env, set only once every isolating variable is in it */
  const envs: Record<string, string>[] = [];
  /** each core's pid and its holder's, in the order of `envs`: stopped (or killed) in afterAll */
  const pids: number[][] = [];
  let hc: MachineScopedConnection | null = null;
  let stopAdapter: ReturnType<typeof startCoreWire>["stop"] | null = null;
  let socket = "";

  const until = async <T>(label: string, read: () => Promise<T | null>): Promise<T> => {
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
      const value = await read();
      if (value !== null) return value;
      if (Date.now() > deadline) throw new Error(`no ${label} within ${WAIT_MS}ms`);
      await Bun.sleep(25);
    }
  };
  const run = async (env: Record<string, string>, args: string[]) => {
    const proc = Bun.spawn([bin!, ...args], { env, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    expect({ args, code, err: code === 0 ? "" : err }).toEqual({ args, code: 0, err: "" });
    return out;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ovis-hc-machine-"));
    // `--via` finds hc on the PATH as `herdr-core`
    mkdirSync(join(dir, "bin"));
    symlinkSync(bin!, join(dir, "bin", "herdr-core"));
    for (const name of ["here", "lab"]) {
      // each core's own HOME, cache and tmp too: the root of this test alone, never the user's
      envs.push(isolatedEnv(join(dir, name), {
        PATH: `${join(dir, "bin")}:${process.env["PATH"] ?? "/usr/bin:/bin"}`,
        HC_SESSION: `ovis-machine-${name}-${process.pid}`,
      }));
    }
    const [here, lab] = envs as [Record<string, string>, Record<string, string>];
    await run(here, ["server", "start"]);
    await run(lab, ["server", "start"]);
    const via = join(dir, "bin", "via-lab");
    // the whole isolated environment goes over `--via`: its HOME, XDG folders and cache, not just HC_*
    const assignments = Object.entries(lab).map(([key, value]) => `${key}='${value.replaceAll("'", `'\\''`)}'`).join(" ");
    writeFileSync(via, `#!/bin/sh\nexec env ${assignments} sh -c "$1"\n`);
    chmodSync(via, 0o755);
    for (const env of envs) pids.push(await corePids(bin!, env));
    await run(here, ["machine", "add", "--name", "lab", "--via", via]);
    await run(here, ["run", "--bg", "bash"]);
    hc = new MachineScopedConnection(() => spawnHcConnect(bin!, here), "lab", (JSON.parse(await run(here, ["machine", "ls", "--json"])) as { machines: { id: string }[] }).machines[0]!.id);
    socket = join(dir, "lab.sock");
    stopAdapter = startCoreWire(hc, socket, undefined, { otherMachine: true }).stop;
  }, TEST_MS);

  afterAll(async () => {
    await stopAdapter?.();
    hc?.close();
    // only this test's cores, each by its own isolated env, holders included. `here` goes first: while it
    // runs it keeps dialing `lab` through the --via command, and an `hc connect` there starts a core again
    // once `lab` is stopped (and, with `dir` deleted, from the hc on the PATH rather than this one)
    const { stopped, killed, unproven, socketsLeft } = await stopTestCores(bin!, envs.map((env, at) => ({ env, pids: pids[at] ?? [] })), WAIT_MS);
    // an unproven pid leaves `lab` unstopped: its folder (socket and hc) stays so it can still be reached and ended
    if (dir && unproven.length === 0) rmSync(dir, { recursive: true, force: true });
    expect({ stopped, killed, unproven, socketsLeft }).toEqual({ stopped: envs.map(() => 0), killed: [], unproven: [], socketsLeft: [] });
  }, TEST_MS);

  it("lists the machine, then starts, types into and reads a terminal there by its own address", async () => {
    expect((await listHcMachines(hc!)).map((machine) => [machine.name, machine.connected])).toEqual([["lab", true]]);
    expect((await sessionSnapshot(socket)).panes).toEqual([]);
    const made = await workspaceCreate({ label: "on lab" }, socket);
    const paneId = made.root_pane.pane_id;
    expect(paneId).not.toContain("/");
    const listed = JSON.parse(await run(envs[1]!, ["ls", "--json"])) as { terminals: { address: string }[] };
    expect(listed.terminals.map((terminal) => terminal.address)).toContain(paneId);
    expect((await sessionSnapshot(socket)).workspaces.map((workspace) => workspace.label)).toEqual(["on lab"]);
    await paneSendText(paneId, "echo lab-$((40+2))\r", socket);
    const text = await until("echo", async () => {
      const read = await paneRead({ paneId, source: "recent", format: "text", lines: 50 }, socket);
      return read.text.includes("lab-42") ? read.text : null;
    });
    expect(text).toContain("lab-42");
  }, TEST_MS);

  it("renames and reorders only the permanent target's native document when both cores use the same layout ids", async () => {
    const here = new HcConnection(() => spawnHcConnect(bin!, envs[0]!));
    const lab = new HcConnection(() => spawnHcConnect(bin!, envs[1]!));
    const originals = await Promise.all([here.call("doc.get", { name: LAYOUT_DOC }), lab.call("doc.get", { name: LAYOUT_DOC })]);
    try {
      const local = await here.call("terminal.run", { argv: ["/bin/cat"], cwd: join(dir, "here", "home") });
      const remote = await lab.call("terminal.run", { argv: ["/bin/cat"], cwd: join(dir, "lab", "home") });
      const [localSibling, localOther, remoteSibling, remoteOther] = await Promise.all([
        here.call("terminal.run", { argv: ["/bin/cat"], cwd: join(dir, "here", "home") }),
        here.call("terminal.run", { argv: ["/bin/cat"], cwd: join(dir, "here", "home") }),
        lab.call("terminal.run", { argv: ["/bin/cat"], cwd: join(dir, "lab", "home") }),
        lab.call("terminal.run", { argv: ["/bin/cat"], cwd: join(dir, "lab", "home") }),
      ]);
      const scopedDocument = (scope: string, first: string, sibling: string, other: string) => ({ spaces: [
        { id: "scoped-space", name: `${scope} original`, tabs: [
          { id: "scoped-tab", name: `${scope} tab`, root: { type: "block", id: "scoped-block", content: { terminal: first } } },
          { id: "scoped-sibling-tab", name: "Sibling", root: { type: "block", id: "scoped-sibling-block", content: { terminal: sibling } } },
        ] },
        { id: "scoped-other-space", name: "Other", tabs: [{ id: "scoped-other-tab", name: "Other tab", root: { type: "block", id: "scoped-other-block", content: { terminal: other } } }] },
      ], scope, opaque: { retained: true } });
      const localValue = scopedDocument("here", local.address, localSibling.address, localOther.address);
      const remoteValue = scopedDocument("lab", remote.address, remoteSibling.address, remoteOther.address);
      await here.call("doc.set", { name: LAYOUT_DOC, value: localValue, version: originals[0]!.version });
      await lab.call("doc.set", { name: LAYOUT_DOC, value: remoteValue, version: originals[1]!.version });
      const localBefore = await here.call("doc.get", { name: LAYOUT_DOC });
      await workspaceRename("scoped-space", "Remote renamed", socket);
      await tabRename("scoped-tab", "Remote renamed tab", socket);
      await herdrRpc("tab.move", { tab_id: "scoped-tab", insert_index: 2 }, socket);
      await herdrRpc("workspace.move", { workspace_id: "scoped-space", insert_index: 2 }, socket);
      const expected = structuredClone(remoteValue);
      expected.spaces[0]!.name = "Remote renamed";
      expected.spaces[0]!.tabs[0]!.name = "Remote renamed tab";
      const tabs = expected.spaces[0]!.tabs;
      expected.spaces[0]!.tabs = [tabs[1]!, tabs[0]!];
      const spaces = expected.spaces;
      expected.spaces = [spaces[1]!, spaces[0]!];
      expect(await lab.call("doc.get", { name: LAYOUT_DOC })).toEqual({ value: expected, version: originals[1]!.version + 5 });
      expect(await here.call("doc.get", { name: LAYOUT_DOC })).toEqual(localBefore);
      expect((await sessionSnapshot(socket)).workspaces.find((workspace) => workspace.workspace_id === "scoped-space")?.label).toBe("Remote renamed");
      expect((await sessionSnapshot(socket)).workspaces.filter((workspace) => workspace.workspace_id.startsWith("scoped-")).map((workspace) => workspace.workspace_id)).toEqual(["scoped-other-space", "scoped-space"]);
    } finally {
      for (const [index, connection] of [here, lab].entries()) {
        const current = await connection.call("doc.get", { name: LAYOUT_DOC });
        await connection.call("doc.set", { name: LAYOUT_DOC, value: originals[index]!.value, version: current.version });
        connection.close();
      }
    }
  }, TEST_MS);
});
