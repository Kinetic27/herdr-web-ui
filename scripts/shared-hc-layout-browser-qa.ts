/**
 * Shared native layout names and order, in a real browser against a real Ovis server and a
 * real hc of this run's own: a core the Herdr app arranges, seeded with a synthetic `herdr-app` document
 * whose terminals are three disposable programs this script starts. A desktop page and a phone page, plus a writer of
 * the document that belongs to neither page, prove both directions: a workspace renamed in Ovis is in
 * the app's raw document, a tab renamed on the phone shows on the desktop, and the independent writer is
 * read by both pages. The document's opaque fields and an empty tab survive every
 * rename and reorder, no `ovis.*` label is written, and no terminal starts or ends.
 * The independent writer is not the native app: native private-View interoperability is separate QA.
 *
 * Usage:
 *   OVIS_TEST_HC_BIN=/abs/path/hc bun scripts/shared-hc-layout-browser-qa.ts
 *   OVIS_TEST_HC_BIN=/abs/path/hc bun scripts/shared-hc-layout-browser-qa.ts --baseline
 *
 * `--baseline` is output only: it seeds the same shared document, screenshots the sidebar's and the tab
 * row's menus as the code under test draws them, and records names/order offers. It requires ordering
 * to be absent and performs no mutation, so the earlier UI is recorded without claiming a feature pass.
 *
 * Needs a built web client (built here through ensureBuiltClient) and Chromium (scripts/chrome-path.ts).
 * The core is this run's own: its socket, session, home, XDG folders, cache and tmp, and isolationProblem
 * must agree before the first hc call. The host is a disposable loopback server, the roster stays
 * enabled as a normal server's, and the pane is opened with its view preference after the roster is in.
 * Fixtures, documents and screenshots are synthetic; UI_EVIDENCE_DIR keeps the screenshots.
 */
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Browser, Page, Request as BrowserRequest, Response as BrowserResponse } from "playwright-core";
import { ensureEvidenceDir, launchBrowser, saveEvidence, waitForAnimations, waitUntil, withBrowserPage } from "./browser-page.ts";
import { assetsFor, ensureBuiltClient } from "./built-client.ts";
import { HcConnection } from "../packages/hc/connection.ts";
import { spawnHcConnect } from "../apps/host/herdr-core/hc-connect.ts";
import { IsolatedCore, coreFolder, corePids, isolationProblem, stoppedCleanly } from "./test-hc.ts";

const BASELINE = process.argv.includes("--baseline");
const WAIT_MS = 30_000;
const DOC = "herdr-app";

/** Host-only preload: hold one real CAS call, never replace its answer or its raw value. */
function observeCas(directory: string): void {
  assert.ok(isAbsolute(directory), "the CAS timing fixture belongs to an absolute isolated root");
  assert.equal(isolationProblem(process.env, join(directory, "..")), null, "the preloaded host reaches only this run's core");
  type Call = HcConnection["call"];
  const descriptor = Object.getOwnPropertyDescriptor(HcConnection.prototype, "call");
  assert.equal(typeof descriptor?.value, "function", "the observed transport method exists");
  const call = descriptor!.value as (this: HcConnection, ...args: Parameters<Call>) => ReturnType<Call>;
  HcConnection.prototype.call = async function (this: HcConnection, ...args: Parameters<typeof call>) {
    const [method, params] = args;
    if (method === "doc.set" && "name" in params && params.name === DOC && "version" in params) {
      appendFileSync(join(directory, "sets.jsonl"), `${JSON.stringify({ version: params.version })}\n`);
      if (existsSync(join(directory, "arm"))) {
        rmSync(join(directory, "arm"));
        writeFileSync(join(directory, "held"), JSON.stringify({ version: params.version }));
        await waitUntil(() => existsSync(join(directory, "release")), "release the held real CAS", WAIT_MS);
      }
    }
    return call.apply(this, args);
  } as Call;
}

const observedCas = process.env["SHARED_LAYOUT_CAS_PROBE"];
if (observedCas !== undefined) observeCas(observedCas);

/** Synthetic document ids; opaque extensions, mods and empty entries must stay untouched. */
const SPACE = "synthetic-space";
const TAB = "synthetic-tab";
const OTHER_SPACE = "synthetic-other-space";
const OTHER_TAB = "synthetic-other-tab";
const NEXT_TAB = "synthetic-next-tab";
const EMPTY_SPACE = "synthetic-empty-space";
const DESKTOP_WORKSPACE_NAME = "Reviewed space";
const PHONE_TAB_NAME = "Reviewed tab";
const NATIVE_SPACE_NAME = "Native space";

/** The app's document, as the writer of it keeps it: only the fields a rename may touch are named here. */
interface AppDocument {
  version: string;
  windows: unknown[];
  spaces: { id: string; name: string; folder: string; mods?: unknown; tabs: { id: string; name: string; mods?: unknown; root: unknown }[] }[];
}

const evidence = ensureEvidenceDir();
const screenshots: string[] = [];
const steps: { action: string; target: string; result: string }[] = [];
async function screenshot(page: Page, filename: string): Promise<void> {
  await waitForAnimations(page);
  await saveEvidence(page, evidence, filename);
  if (evidence) screenshots.push(join(evidence, filename));
}

/** The hc this run uses: an absolute path the caller names, never a PATH search. */
function hcBin(): string {
  const named = process.env["OVIS_TEST_HC_BIN"] ?? "";
  assert.ok(named !== "", "name the hc this run uses in OVIS_TEST_HC_BIN (an absolute path)");
  assert.ok(isAbsolute(named), `OVIS_TEST_HC_BIN must be an absolute path, not ${named}`);
  return named;
}

type Child = ReturnType<typeof Bun.spawn<"ignore", "pipe", "pipe">>;

/** The app's document over this run's three terminals; only names and entry order may change. */
const documentOf = (first: string, second: string, third: string): AppDocument => ({
  version: "synthetic-document-version",
  windows: [{ id: "synthetic-window", view: { space: SPACE, tab: TAB, zoom: 1.25 } }],
  spaces: [
    { id: SPACE, name: "Synthetic space", folder: "/synthetic/space", mods: { keep: true }, tabs: [
      { id: TAB, name: "Synthetic tab", mods: ["keep"], root: { type: "row", id: "synthetic-root", children: [
        { type: "block", id: "synthetic-first", size: { weight: 1 }, content: { terminal: first } },
        { type: "block", id: "synthetic-mod", content: { mod: "synthetic-chart", props: { series: [1, 2] } } },
      ] } },
      { id: "synthetic-empty-tab", name: "Synthetic empty tab", root: { type: "row", id: "synthetic-empty-root", children: [] } },
    ] },
    { id: OTHER_SPACE, name: "Synthetic other space", folder: "/synthetic/other", tabs: [
      { id: OTHER_TAB, name: "Synthetic other tab", root: { type: "block", id: "synthetic-other", content: { terminal: second } } },
      { id: NEXT_TAB, name: "Synthetic next tab", mods: { keep: [3, 4] }, root: { type: "block", id: "synthetic-next", content: { terminal: third } } },
    ] },
    { id: EMPTY_SPACE, name: "Retained empty space", folder: "/synthetic/empty", tabs: [] },
  ],
});

const workspaceRow = (id: string) => `.workspace-group[data-workspace=${JSON.stringify(id)}]`;
const paneSlot = (pane: string) => `[data-layout-pane=${JSON.stringify(pane)}]`;
const menu = (page: Page) => page.locator(".row-sheet, .row-menu");
const tabRow = (page: Page) => page.locator(".tab-strip [role=tab]");
const shownWorkspaces = (page: Page) => page.locator(".workspace-group[data-workspace]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-workspace")).filter((id) => id === "synthetic-space" || id === "synthetic-other-space"));
const shownTabs = (page: Page) => tabRow(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-tab-id")));

/** The pages are ready when their own connection is live, the roster is in and the pane is drawn. */
async function ready(page: Page, label: string, pane: string): Promise<void> {
  await page.locator(".conn-live").waitFor({ timeout: WAIT_MS });
  await waitUntil(async () => (await page.locator(workspaceRow(SPACE)).count()) === 1, `${label}: the seeded workspace row from the roster`, WAIT_MS);
  await page.locator(paneSlot(pane)).first().waitFor({ state: "visible", timeout: WAIT_MS });
}

/** Opens the sidebar where it is a drawer (a phone's) and waits for the seeded row. */
async function showSidebar(page: Page, phone: boolean): Promise<void> {
  if (phone) {
    const open = await page.evaluate(() => document.querySelector("#workspace-drawer")?.getAttribute("aria-modal") === "true");
    if (!open) {
      await page.locator("#drawer-toggle").tap();
      await page.waitForFunction(() => document.querySelector("#workspace-drawer")?.getAttribute("aria-modal") === "true", null, { timeout: WAIT_MS });
    }
  }
  await page.locator(workspaceRow(SPACE)).waitFor({ state: "visible", timeout: WAIT_MS });
}

/** The row's name as drawn, once it is `wanted`. */
async function workspaceNamed(page: Page, label: string, id: string, wanted: string): Promise<void> {
  await waitUntil(async () => (await page.locator(`${workspaceRow(id)} .workspace-name`).first().textContent()) === wanted, `${label}: the ${id} row says ${wanted}`, WAIT_MS);
}

/** Rename workspace, from the row's own More menu (a phone's is a sheet). */
async function renameWorkspace(page: Page, label: string, phone: boolean, name: string): Promise<void> {
  await showSidebar(page, phone);
  if (!phone) await page.locator(`${workspaceRow(SPACE)} .workspace-select`).first().hover();
  const more = page.locator(`${workspaceRow(SPACE)} .row-menu-toggle`);
  await more.waitFor({ state: "visible", timeout: WAIT_MS });
  if (phone) await more.tap(); else await more.click();
  await menu(page).waitFor({ timeout: WAIT_MS });
  const item = menu(page).getByText("Rename workspace", { exact: true });
  if ((await item.count()) === 0) throw new Error(`${label}: the workspace's menu offers no Rename workspace (the core's layout offer keeps rename off)`);
  if (phone) await item.tap(); else await item.click();
  const field = page.locator(".workspace-rename-input");
  await field.waitFor({ timeout: WAIT_MS });
  await field.fill(name);
  await field.press("Enter");
  await workspaceNamed(page, label, SPACE, name);
}

/** Rename the tab from its own row: right-click on desktop, its accessible More button on a phone. */
async function renameTab(page: Page, label: string, phone: boolean, tabName: string, name: string): Promise<void> {
  if (phone) {
    await page.getByRole("button", { name: `Actions for ${tabName}`, exact: true }).tap();
    await menu(page).waitFor({ timeout: WAIT_MS });
    const item = page.getByText("Rename tab", { exact: true });
    await waitUntil(() => item.isVisible(), `${label}: tab row offers Rename tab`, WAIT_MS);
    await item.tap();
  } else {
    await tabRow(page).filter({ hasText: tabName }).first().click({ button: "right" });
    const names = page.getByRole("menu", { name: tabName, exact: true });
    await names.waitFor({ timeout: WAIT_MS });
    await names.getByRole("menuitem", { name: "Rename tab", exact: true }).click();
  }
  const field = page.getByRole("textbox", { name: "Tab name", exact: true });
  await field.waitFor({ timeout: WAIT_MS });
  await field.fill(name);
  await field.press("Enter");
}

/** Selects another workspace's pane from the sidebar, so its tab row is the one shown. */
async function selectWorkspace(page: Page, phone: boolean, id: string): Promise<void> {
  await showSidebar(page, phone);
  await page.locator(`${workspaceRow(id)} .workspace-select`).first().click();
}

/**
 * Whether the code under test offers each rename, read from the menus themselves: the baseline records
 * an older revision's UI this way, and asserts nothing about a rename happening.
 */
async function offers(page: Page, prefix = "shared-layout-baseline"): Promise<{ workspace: boolean; tab: boolean; reorderWorkspace: boolean; reorderTab: boolean }> {
  await showSidebar(page, false);
  const reorderWorkspace = (await page.locator(`${workspaceRow(SPACE)} .workspace-select`).first().getAttribute("aria-keyshortcuts"))?.includes("Alt+ArrowDown") === true;
  await page.locator(`${workspaceRow(SPACE)} .workspace-select`).first().hover();
  const more = page.locator(`${workspaceRow(SPACE)} .row-menu-toggle`);
  await more.waitFor({ state: "visible", timeout: WAIT_MS });
  await more.click();
  await menu(page).waitFor({ timeout: WAIT_MS });
  const workspace = (await menu(page).getByText("Rename workspace", { exact: true }).count()) > 0;
  await screenshot(page, `${prefix}-workspace-menu.png`);
  await page.keyboard.press("Escape");
  await menu(page).waitFor({ state: "detached", timeout: WAIT_MS });
  await selectWorkspace(page, false, OTHER_SPACE);
  const name = (await tabRow(page).first().textContent())?.trim() ?? "";
  await tabRow(page).first().click({ button: "right" });
  await page.getByRole("menu").waitFor({ timeout: WAIT_MS });
  const tab = (await page.getByRole("menuitem", { name: "Rename tab", exact: true }).count()) > 0;
  const reorderTab = (await page.getByRole("menuitem", { name: "Move tab right", exact: true }).count()) > 0;
  assert.ok(name !== "", "the shown tab has a name");
  await screenshot(page, `${prefix}-tab-menu.png`);
  await page.keyboard.press("Escape");
  return { workspace, tab, reorderWorkspace, reorderTab };
}

async function main(): Promise<void> {
  const bin = hcBin();
  const clientDist = await ensureBuiltClient("shared-hc-layout-browser-qa");
  const scratch = mkdtempSync(join(process.env["TMPDIR"] || tmpdir(), "slq-"));
  const core = new IsolatedCore(bin, coreFolder(scratch));
  const cas = join(core.root, "cas-probe");
  const releaseHolds: (() => void)[] = [];
  let muteDesktopPushes = false;
  for (const sub of ["xdg-cache", "xdg-tmp", "state"]) mkdirSync(join(core.root, sub), { recursive: true, mode: 0o700 });
  mkdirSync(cas, { recursive: true, mode: 0o700 });
  // the core and the host run with these alone: no HC_*, HOME or XDG_* of this process's
  const env = {
    ...core.env,
    XDG_CACHE_HOME: join(core.root, "xdg-cache"),
    TMPDIR: join(core.root, "xdg-tmp"),
    USER: process.env["USER"] ?? "ovis",
    SHELL: "/bin/sh",
    HERDR_TEST_SESSION: `shared-names-qa-${process.pid}`,
    OVIS_HC_BIN: bin,
    OVIS_RUNTIME: "herdr-core",
    OVIS_STATE_DIR: join(core.root, "state", "ovis"),
    OVIS_ASSETS: assetsFor(clientDist, scratch),
    OVIS_ACCOUNT_SERVICE_URL: "off",
    OVIS_TELEMETRY: "0",
    SHARED_LAYOUT_CAS_PROBE: cas,
    HOST: "127.0.0.1",
    PORT: "0",
  };
  Object.assign(core.env, { XDG_CACHE_HOME: env.XDG_CACHE_HOME, TMPDIR: env.TMPDIR, SHELL: env.SHELL });
  // before any hc command, the environment itself is refused unless it reaches this run's core alone
  const problem = isolationProblem(env, core.root);
  assert.equal(problem, null, `the run's environment must be isolated before any hc command: ${problem ?? ""}`);

  let host: Child | null = null;
  let browser: Browser | null = null;
  let native: HcConnection | null = null;
  let failure: { error: unknown } | null = null;
  /** what a failing step left behind, read before cleanup closes the pages and the core */
  const captured: string[] = [];
  let origin = "";
  const capture = async (what: string, page: Page): Promise<void> => {
    try {
      await saveEvidence(page, evidence, `shared-names-failed-${what}.png`);
      captured.push(`shared-names-failed-${what}.png`);
    } catch (error) { captured.push(`${what}: screenshot failed: ${String(error)}`); }
    try { captured.push(`${what}: document ${JSON.stringify(await native!.call("doc.get", { name: DOC }))}`); } catch (error) { captured.push(`${what}: document unreadable: ${String(error)}`); }
    try { captured.push(`${what}: rows ${JSON.stringify(await page.locator(".workspace-name").allTextContents())} tabs ${JSON.stringify(await tabRow(page).allTextContents())}`); } catch (error) { captured.push(`${what}: rows unreadable: ${String(error)}`); }
  };
  /** Runs `step` for one page: a failing page is screenshotted with its document before anything closes. */
  const onPage = async (what: string, page: Page, step: () => Promise<void>): Promise<void> => {
    try {
      await step();
    } catch (error) {
      await capture(what, page);
      muteDesktopPushes = false;
      for (const release of releaseHolds) release();
      throw error;
    }
  };

  /** Lose only the real accepted HTTP answer, with a queued undo and no usable push snapshot. */
  const unknownUndo = async (desktop: Page, phone: Page, errors: string[], expected: AppDocument): Promise<void> => {
    const before = await native!.call("doc.get", { name: DOC });
    assert.deepEqual(before.value, expected, "unknown-outcome fixture starts from independently known raw data");
    const acceptedValue = structuredClone(expected);
    acceptedValue.spaces = [acceptedValue.spaces[1]!, acceptedValue.spaces[2]!, acceptedValue.spaces[0]!];
    const undoValue = structuredClone(expected);
    undoValue.spaces = [undoValue.spaces[2]!, undoValue.spaces[0]!, undoValue.spaces[1]!];
    const drop = Promise.withResolvers<void>();
    const reads = Promise.withResolvers<void>();
    const release = (): void => { drop.resolve(); reads.resolve(); muteDesktopPushes = false; };
    releaseHolds.push(release);
    const posts: BrowserRequest[] = [];
    const currentReads = new Set<BrowserRequest>();
    const timeline: string[] = [];
    const movePath = "**/api/workspace/move";
    const sessionPath = (url: URL): boolean => url.pathname === "/api/session";
    let lost = false;
    let receivedStatus = 0;
    let responseCount = 0;
    let earlyPost = false;
    let interceptFirst = true;
    const errorStart = errors.length;
    const onRequest = (request: BrowserRequest): void => {
      if (request.method() !== "POST" || !request.url().endsWith("/api/workspace/move")) return;
      posts.push(request);
      timeline.push(`move-request-${posts.length}`);
      if (posts.length > 1 && responseCount === 0) earlyPost = true;
    };
    const onResponse = (response: BrowserResponse): void => {
      if (currentReads.has(response.request())) {
        responseCount++;
        timeline.push("current-read-response");
      }
    };
    desktop.on("request", onRequest);
    desktop.on("response", onResponse);
    muteDesktopPushes = true;
    await desktop.route(sessionPath, async (route) => {
      if (lost) { currentReads.add(route.request()); timeline.push("current-read-request"); }
      await reads.promise;
      const response = await route.fetch();
      await route.fulfill({ response });
    });
    await desktop.route(movePath, async (route) => {
      if (!interceptFirst) { await route.continue(); return; }
      interceptFirst = false;
      const response = await route.fetch();
      receivedStatus = response.status();
      timeline.push("real-write-answered-server-side");
      await drop.promise;
      lost = true;
      timeline.push("accepted-answer-dropped");
      await route.abort("failed");
    });
    try {
      await desktop.locator(`${workspaceRow(SPACE)} .workspace-select`).first().press("Alt+ArrowDown");
      await waitUntil(() => receivedStatus !== 0, "the real server answered the held workspace move", WAIT_MS);
      assert.equal(receivedStatus, 200, "the real host accepted the move before its answer was lost");
      const applied = await native!.call("doc.get", { name: DOC });
      assert.equal(applied.version, before.version + 1);
      assert.deepEqual(applied.value, acceptedValue, "the supposedly lost move really reached native persistence");
      await waitUntil(async () => JSON.stringify(await shownWorkspaces(desktop)) === JSON.stringify([OTHER_SPACE, SPACE]), "the first local order is optimistic", WAIT_MS);
      await desktop.locator(`${workspaceRow(SPACE)} .workspace-select`).first().press("Alt+ArrowUp");
      await waitUntil(async () => JSON.stringify(await shownWorkspaces(desktop)) === JSON.stringify([SPACE, OTHER_SPACE]), "the undo is queued while the first answer is held", WAIT_MS);
      drop.resolve();
      // The failed first intent was superseded. Waiting for a latest-intent error here
      // would hold the recovery read until that read itself times out.
      await waitUntil(() => currentReads.size > 0, "the failed batch actively reads current order", WAIT_MS);
      assert.equal(posts.length, 1, "queued undo has not been planned from cached geometry");
      assert.equal((await native!.call("doc.get", { name: DOC })).version, before.version + 1, "loss causes no automatic replay");
      await screenshot(desktop, "shared-order-unknown-awaiting-read.png");
      reads.resolve();
      await waitUntil(async () => (await native!.call("doc.get", { name: DOC })).version === before.version + 2, "one undo is planned after the actual current read", WAIT_MS);
      const undone = await native!.call("doc.get", { name: DOC });
      assert.deepEqual(undone.value, undoValue, "the queued undo restores visible order, keeping every raw entry intact");
      assert.equal(posts.length, 2, "one accepted move and one undo, never a resend of the lost request");
      assert.equal(earlyPost, false, "no second POST preceded a real current-read response");
      assert.ok(timeline.indexOf("current-read-response") < timeline.indexOf("move-request-2"), "browser network events prove read-before-recovery order");
      for (const page of [desktop, phone]) await waitUntil(async () => JSON.stringify(await shownWorkspaces(page)) === JSON.stringify([SPACE, OTHER_SPACE]), "both pages converge after the unknown-outcome recovery", WAIT_MS);
      const injected = errors.slice(errorStart);
      assert.ok(injected.length <= 1 && injected.every((message) => message === "console: Failed to load resource: net::ERR_FAILED"), `only the deliberately lost HTTP answer may add a console error: ${JSON.stringify(injected)}`);
      // This exact asserted fault is part of the evidence; every unrelated console/page error stays fatal.
      errors.splice(errorStart, injected.length);
      await screenshot(desktop, "shared-order-unknown-recovered.png");
      steps.push({ action: "accepted answer lost with queued undo", target: SPACE, result: `two real writes; no resend; ${timeline.join(" → ")}; expected console fault ${JSON.stringify(injected)}` });
      await native!.call("doc.set", { name: DOC, value: expected, version: undone.version });
      assert.deepEqual((await native!.call("doc.get", { name: DOC })).value, expected, "independent fixture restoration changes order only");
    } finally {
      release();
      await desktop.unroute(movePath);
      await desktop.unroute(sessionPath);
      desktop.off("request", onRequest);
      desktop.off("response", onResponse);
    }
  };

  try {
    await core.start();
    const child = Bun.spawn([process.execPath, "--preload", import.meta.path, "apps/host/index.ts"], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    host = child;
    origin = await new Promise<string>((resolve, reject) => {
      let text = "";
      const decoder = new TextDecoder();
      void (async () => {
        for await (const bytes of child.stdout) {
          text += decoder.decode(bytes, { stream: true });
          const found = /Ovis listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(text);
          if (found) { resolve(found[1]!); return; }
        }
        reject(new Error(`the host ended before listening: ${text}`));
      })();
      void (async () => { for await (const bytes of child.stderr) process.stderr.write(bytes); })();
    });
    native = new HcConnection(() => spawnHcConnect(bin, env));
    // The fixture terminals are labeled as the app labels its own.
    const first = (await native.call("terminal.run", { argv: ["/bin/cat"], cwd: core.root, labels: { "herdr.space": SPACE, "herdr.tab": TAB } })).address;
    const second = (await native.call("terminal.run", { argv: ["/bin/cat"], cwd: core.root, labels: { "herdr.space": OTHER_SPACE, "herdr.tab": OTHER_TAB } })).address;
    const third = (await native.call("terminal.run", { argv: ["/bin/cat"], cwd: core.root, labels: { "herdr.space": OTHER_SPACE, "herdr.tab": NEXT_TAB } })).address;
    const seeded = documentOf(first, second, third);
    await native.call("doc.set", { name: DOC, value: seeded, version: (await native.call("doc.get", { name: DOC })).version });
    const at = await native.call("doc.get", { name: DOC });
    console.log("PROCESS host pid", child.pid, "panes", first, second, third, "seeded doc version", at.version);
    core.pids.push(...(await corePids(bin, core.env)).filter((pid) => !core.pids.includes(pid)));

    browser = await launchBrowser();
    const opened = browser;
    const pageOptions = (phone: boolean, pane: string) => ({
      ...(phone ? { phone: true } : { viewport: { width: 1440, height: 900 } }),
      language: "en",
      // the pane's own view preference, as a person left it: the terminal, not the chat
      storage: { [`ovis:view:${pane}`]: JSON.stringify("terminal") },
      settings: { sidebarRows: "two" } as Record<string, unknown>,
      url: `${origin}/?pane=${encodeURIComponent(pane)}&view=terminal`,
      consoleErrors: true,
      checkErrors: "shared names: no page errors",
      beforeGoto: async (page: Page) => {
        page.on("response", (response) => {
          if (response.status() >= 400) console.error("HTTP_ERROR", response.status(), response.request().method(), response.url());
        });
        if (phone) return;
        await page.routeWebSocket("**/*", (socket) => {
          const server = socket.connectToServer();
          server.onMessage((message) => { if (!muteDesktopPushes) socket.send(message); });
        });
      },
    });

    // the desktop page stays open while the phone's runs: two clients of one core, each with its own errors
    await withBrowserPage(opened, pageOptions(false, first), async ({ page: desktop, errors: desktopErrors }) => {
      await onPage("desktop", desktop, async () => {
        await ready(desktop, "desktop", first);
        if (BASELINE) {
          const offer = await offers(desktop);
          console.log("BASELINE desktop offers", JSON.stringify(offer));
          assert.equal(offer.reorderWorkspace, false, "the before-C2 client offers no shared workspace ordering");
          assert.equal(offer.reorderTab, false, "the before-C2 client offers no shared tab ordering");
          await withBrowserPage(opened, pageOptions(true, second), async ({ page: phone }) => {
            await onPage("baseline-phone", phone, async () => {
              await ready(phone, "baseline phone", second);
              await phone.getByRole("button", { name: "Actions for Synthetic other tab", exact: true }).tap();
              await menu(phone).waitFor({ timeout: WAIT_MS });
              assert.equal(await menu(phone).getByText("Move tab right", { exact: true }).count(), 0, "the before-C2 phone offers no shared tab ordering");
              await screenshot(phone, "shared-layout-baseline-phone-tab-menu.png");
            });
          });
          return;
        }
        await withBrowserPage(opened, pageOptions(true, second), async ({ page: phone }) => {
          await onPage("phone", phone, async () => {
            await ready(phone, "phone", second);
            await screenshot(desktop, "shared-names-before-desktop.png");
            await screenshot(phone, "shared-names-before-phone.png");
            steps.push({ action: "open", target: "desktop and phone", result: "live isolated roster and actual panes rendered" });
            assert.deepEqual(await offers(desktop, "shared-order-enabled"), { workspace: true, tab: true, reorderWorkspace: true, reorderTab: true }, "names and order controls are offered without pane arrangement");

            // direction 1: the desktop renames the workspace; the phone and the app's raw document see it
            const beforeWorkspace = await native!.call("doc.get", { name: DOC });
            await renameWorkspace(desktop, "desktop", false, DESKTOP_WORKSPACE_NAME);
            const afterWorkspace = await native!.call("doc.get", { name: DOC });
            assert.equal(afterWorkspace.version, beforeWorkspace.version + 1, "one accepted rename is one document write");
            const expected = structuredClone(seeded);
            expected.spaces[0]!.name = DESKTOP_WORKSPACE_NAME;
            assert.deepEqual(afterWorkspace.value, expected, "the whole raw document is kept, one known name field changed");
            await workspaceNamed(phone, "phone", SPACE, DESKTOP_WORKSPACE_NAME);
            await screenshot(desktop, "shared-names-desktop-workspace-renamed.png");
            await screenshot(phone, "shared-names-phone-workspace-renamed.png");
            steps.push({ action: "rename workspace", target: SPACE, result: "desktop mutation persisted once and phone observed it" });
            console.log("PASS desktop renamed the workspace; the phone and the app's raw document agree, every other field kept");

            // direction 2: the phone renames its own tab; the desktop follows once it shows that workspace
            const beforeTab = await native!.call("doc.get", { name: DOC });
            await renameTab(phone, "phone", true, "Synthetic other tab", PHONE_TAB_NAME);
            await waitUntil(async () => ((await native!.call("doc.get", { name: DOC })).value as AppDocument).spaces[1]!.tabs[0]!.name === PHONE_TAB_NAME, "phone: the app's raw tab name", WAIT_MS);
            const afterTab = await native!.call("doc.get", { name: DOC });
            assert.equal(afterTab.version, beforeTab.version + 1, "the phone's rename is one document write");
            expected.spaces[1]!.tabs[0]!.name = PHONE_TAB_NAME;
            assert.deepEqual(afterTab.value, expected, "the tab's name alone changed");
            await selectWorkspace(desktop, false, OTHER_SPACE);
            await waitUntil(async () => (await tabRow(desktop).filter({ hasText: PHONE_TAB_NAME }).count()) > 0, "desktop: the tab row follows the phone's rename", WAIT_MS);
            await screenshot(desktop, "shared-names-desktop-tab-renamed.png");
            await screenshot(phone, "shared-names-phone-tab-renamed.png");
            steps.push({ action: "rename tab", target: OTHER_TAB, result: "phone mutation persisted once and desktop observed it" });
            console.log("PASS the phone renamed the tab; the desktop and the app's raw document agree");

            // direction 3: an independent client renames the desktop's space; both pages follow it
            const beforeNative = await native!.call("doc.get", { name: DOC });
            const independent = structuredClone(beforeNative.value) as AppDocument;
            independent.spaces[0]!.name = NATIVE_SPACE_NAME;
            await native!.call("doc.set", { name: DOC, value: independent, version: beforeNative.version });
            const afterNative = await native!.call("doc.get", { name: DOC });
            expected.spaces[0]!.name = NATIVE_SPACE_NAME;
            assert.deepEqual(afterNative.value, expected, "the independent writer's change is kept beside Ovis's tab name");
            await workspaceNamed(desktop, "desktop", SPACE, NATIVE_SPACE_NAME);
            await workspaceNamed(phone, "phone", SPACE, NATIVE_SPACE_NAME);
            await screenshot(desktop, "shared-names-desktop-peer-rename.png");
            await screenshot(phone, "shared-names-phone-peer-rename.png");
            steps.push({ action: "independent doc.set", target: SPACE, result: "both pages observed external names while keeping Ovis's tab name" });
            console.log("PASS an independent writer renamed a space; both pages show it and the tab Ovis renamed");

            const beforeOrders = structuredClone(expected);
            const beforeWorkspaceOrder = await native!.call("doc.get", { name: DOC });
            await desktop.locator(`${workspaceRow(SPACE)} .workspace-select`).first().press("Alt+ArrowDown");
            expected.spaces = [expected.spaces[1]!, expected.spaces[2]!, expected.spaces[0]!];
            await waitUntil(async () => JSON.stringify(((await native!.call("doc.get", { name: DOC })).value as AppDocument).spaces.map((space) => space.id)) === JSON.stringify([OTHER_SPACE, EMPTY_SPACE, SPACE]), "desktop: native workspace insertion boundary persisted", WAIT_MS);
            const afterWorkspaceOrder = await native!.call("doc.get", { name: DOC });
            assert.equal(afterWorkspaceOrder.version, beforeWorkspaceOrder.version + 1, "one workspace move is one document write");
            assert.deepEqual(afterWorkspaceOrder.value, expected, "only the requested native workspace moved, including retained empty entries");
            await waitUntil(async () => JSON.stringify(await shownWorkspaces(phone)) === JSON.stringify([OTHER_SPACE, SPACE]), "phone follows desktop workspace order", WAIT_MS);
            await screenshot(desktop, "shared-order-workspace-desktop.png");
            await screenshot(phone, "shared-order-workspace-phone.png");
            steps.push({ action: "reorder workspace", target: SPACE, result: "desktop Alt+Down persisted once and phone observed the order" });

            const beforeTabOrder = await native!.call("doc.get", { name: DOC });
            await phone.getByRole("button", { name: `Actions for ${PHONE_TAB_NAME}`, exact: true }).tap();
            await menu(phone).waitFor({ timeout: WAIT_MS });
            await screenshot(phone, "shared-order-phone-tab-menu.png");
            await menu(phone).getByText("Move tab right", { exact: true }).tap();
            const other = expected.spaces[0]!;
            other.tabs = [other.tabs[1]!, other.tabs[0]!];
            await waitUntil(async () => ((await native!.call("doc.get", { name: DOC })).value as AppDocument).spaces[0]!.tabs[0]!.id === NEXT_TAB, "phone: native tab boundary persisted", WAIT_MS);
            const afterTabOrder = await native!.call("doc.get", { name: DOC });
            assert.equal(afterTabOrder.version, beforeTabOrder.version + 1, "one tab move is one document write");
            assert.deepEqual(afterTabOrder.value, expected, "the raw tab entries moved intact without pane edits");
            await waitUntil(async () => JSON.stringify(await shownTabs(desktop)) === JSON.stringify([NEXT_TAB, OTHER_TAB]), "desktop follows phone tab order", WAIT_MS);
            await screenshot(desktop, "shared-order-tab-desktop.png");
            await screenshot(phone, "shared-order-tab-phone.png");
            steps.push({ action: "reorder tab", target: OTHER_TAB, result: "phone menu persisted once and desktop observed the order" });

            const beforePeerOrder = await native!.call("doc.get", { name: DOC });
            const peerOrder = structuredClone(beforePeerOrder.value) as AppDocument;
            peerOrder.spaces = [peerOrder.spaces[2]!, peerOrder.spaces[0]!, peerOrder.spaces[1]!];
            const peerTabs = peerOrder.spaces[1]!.tabs;
            peerOrder.spaces[1]!.tabs = [peerTabs[1]!, peerTabs[0]!];
            await native!.call("doc.set", { name: DOC, value: peerOrder, version: beforePeerOrder.version });
            expected.spaces = beforeOrders.spaces;
            assert.deepEqual((await native!.call("doc.get", { name: DOC })).value, expected, "independent order changes retain all names and opaque fields");
            for (const page of [desktop, phone]) {
              await waitUntil(async () => JSON.stringify(await shownWorkspaces(page)) === JSON.stringify([SPACE, OTHER_SPACE]), "both pages follow independent workspace order", WAIT_MS);
              await waitUntil(async () => JSON.stringify(await shownTabs(page)) === JSON.stringify([OTHER_TAB, NEXT_TAB]), "both pages follow independent tab order", WAIT_MS);
            }
            await screenshot(desktop, "shared-order-peer-desktop.png");
            await screenshot(phone, "shared-order-peer-phone.png");
            steps.push({ action: "independent order", target: "native arrays", result: "both pages converged without a local order overlay" });

            await phone.getByRole("button", { name: `Actions for ${PHONE_TAB_NAME}`, exact: true }).tap();
            await waitUntil(async () => await phone.getByText("Move tab right", { exact: true }).count() === 1, "the phone's completed move releases its gate after peer convergence");
            await screenshot(phone, "shared-order-ready-phone-menu.png");
            await phone.keyboard.press("Escape");
            steps.push({ action: "confirm move lifecycle", target: "phone tab menu", result: "ordering is offered again after the completed move and independent order" });

            // Exercise the actual sort action, not a stub or an already-sorted no-op.
            const unsorted = structuredClone(expected);
            unsorted.spaces = [unsorted.spaces[1]!, unsorted.spaces[2]!, unsorted.spaces[0]!];
            await native!.call("doc.set", { name: DOC, value: unsorted, version: (await native!.call("doc.get", { name: DOC })).version });
            for (const page of [desktop, phone]) await waitUntil(async () => JSON.stringify(await shownWorkspaces(page)) === JSON.stringify([OTHER_SPACE, SPACE]), "both clients see the genuinely unsorted fixture", WAIT_MS);
            const beforeSort = await native!.call("doc.get", { name: DOC });
            const paletteErrorsStart = desktopErrors.length;
            const pluginUrl = `${origin}/api/plugins/actions`;
            const pluginReply = desktop.waitForResponse((response) => response.url() === pluginUrl);
            const pluginConsole = desktop.waitForEvent("console", {
              predicate: (message) => message.type() === "error" && message.location().url === pluginUrl,
            });
            await desktop.keyboard.press("Control+Shift+K");
            await desktop.getByRole("dialog", { name: "Command palette", exact: true }).waitFor();
            // The existing palette probes plugins, which hc explicitly does not implement.
            // Prove the actual refusal and its exact console event; never ignore arbitrary 404s.
            const refusal = await pluginReply;
            assert.equal(refusal.status(), 404);
            const refusalBody = await refusal.json() as { error: { code: string; message: string } };
            assert.equal(refusalBody.error.code, "unsupported");
            assert.match(refusalBody.error.message, /^plugin\.(?:list|action\.list) is not available on herdr-core$/);
            const refusalConsole = `console: ${(await pluginConsole).text()}`;
            assert.equal(refusalConsole, "console: Failed to load resource: the server responded with a status of 404 (Not Found)");
            const refusalIndex = desktopErrors.indexOf(refusalConsole, paletteErrorsStart);
            assert.ok(refusalIndex >= paletteErrorsStart, "the captured console event belongs to the verified plugin refusal");
            desktopErrors.splice(refusalIndex, 1);
            steps.push({ action: "palette's optional plugin probe", target: "/api/plugins/actions", result: `real 404 ${JSON.stringify(refusalBody)}; exact URL-bound console event ${JSON.stringify(refusalConsole)}; every other error remains fatal` });
            await desktop.getByRole("searchbox", { name: "Search panes and actions", exact: true }).fill("Sort workspaces by name");
            await desktop.getByRole("option", { name: "Sort workspaces by name", exact: true }).click();
            await waitUntil(async () => (await native!.call("doc.get", { name: DOC })).version === beforeSort.version + 1, "sort persists one actual move", WAIT_MS);
            const sorted = await native!.call("doc.get", { name: DOC });
            const anotherValidSort = structuredClone(expected);
            anotherValidSort.spaces = [anotherValidSort.spaces[2]!, anotherValidSort.spaces[0]!, anotherValidSort.spaces[1]!];
            assert.ok(isDeepStrictEqual(sorted.value, expected) || isDeepStrictEqual(sorted.value, anotherValidSort), "either minimal single-source sort retains the entire raw entries and empty space");
            for (const page of [desktop, phone]) await waitUntil(async () => JSON.stringify(await shownWorkspaces(page)) === JSON.stringify([SPACE, OTHER_SPACE]), "both clients show actual name-sorted native order", WAIT_MS);
            await screenshot(desktop, "shared-order-sort-desktop.png");
            await screenshot(phone, "shared-order-sort-phone.png");
            steps.push({ action: "sort workspaces by name", target: "real command palette action", result: "unsorted native order sorted by one real write; both clients and all raw entries agree" });
            expected.spaces[0]!.name = "Ready native space";
            await native!.call("doc.set", { name: DOC, value: expected, version: sorted.version });
            for (const page of [desktop, phone]) await workspaceNamed(page, "sort fixture restored", SPACE, "Ready native space");

            // Only timing is instrumented: the competing value and stale-token rejection are real hc.
            const versions = (): number[] => existsSync(join(cas, "sets.jsonl"))
              ? readFileSync(join(cas, "sets.jsonl"), "utf8").trim().split("\n").map((line) => (JSON.parse(line) as { version: number }).version)
              : [];
            const beforeConflict = await native!.call("doc.get", { name: DOC });
            const setsBefore = versions().length;
            const releaseCas = (): void => { writeFileSync(join(cas, "release"), "release"); };
            releaseHolds.push(releaseCas);
            writeFileSync(join(cas, "arm"), "hold the next real herdr-app CAS");
            await desktop.locator(`${workspaceRow(SPACE)} .workspace-select`).first().press("Alt+ArrowDown");
            await waitUntil(() => existsSync(join(cas, "held")), "the actual host captured a CAS token before sending it", WAIT_MS);
            assert.equal((JSON.parse(readFileSync(join(cas, "held"), "utf8")) as { version: number }).version, beforeConflict.version);
            const competitor = structuredClone(expected);
            competitor.spaces[1]!.name = "Concurrent peer space";
            await native!.call("doc.set", { name: DOC, value: competitor, version: beforeConflict.version });
            expected.spaces[1]!.name = "Concurrent peer space";
            const reapplied = structuredClone(expected);
            reapplied.spaces = [reapplied.spaces[1]!, reapplied.spaces[2]!, reapplied.spaces[0]!];
            releaseCas();
            await waitUntil(async () => (await native!.call("doc.get", { name: DOC })).version === beforeConflict.version + 2, "one real stale CAS is reapplied with a fresh token", WAIT_MS);
            assert.deepEqual(versions().slice(setsBefore), [beforeConflict.version, beforeConflict.version + 1], "exactly two real CAS attempts, never a third");
            assert.deepEqual((await native!.call("doc.get", { name: DOC })).value, reapplied, "reapply retains the competitor's field and every unrelated raw value");
            for (const page of [desktop, phone]) {
              await workspaceNamed(page, "peer conflict", OTHER_SPACE, "Concurrent peer space");
              await waitUntil(async () => JSON.stringify(await shownWorkspaces(page)) === JSON.stringify([OTHER_SPACE, SPACE]), "both clients refresh after the genuine CAS conflict", WAIT_MS);
            }
            await screenshot(desktop, "shared-order-conflict-refreshed.png");
            steps.push({ action: "genuine CAS conflict and refresh", target: DOC, result: `real tokens ${versions().slice(setsBefore).join(" → ")}; peer rename retained; both clients refreshed; no third attempt` });
            expected.spaces[0]!.name = "Recovery native space";
            await native!.call("doc.set", { name: DOC, value: expected, version: beforeConflict.version + 2 });
            for (const page of [desktop, phone]) {
              await workspaceNamed(page, "recovery fixture restored", SPACE, "Recovery native space");
              await waitUntil(async () => JSON.stringify(await shownWorkspaces(page)) === JSON.stringify([SPACE, OTHER_SPACE]), "both clients see the recovery fixture's starting order", WAIT_MS);
            }

            const beforeUnknownSets = versions().length;
            await unknownUndo(desktop, phone, desktopErrors, expected);
            assert.equal(versions().length - beforeUnknownSets, 2, "unknown answer means one move and one qualified undo, not a hidden CAS resend");

            // Opaque fixture extensions are not native private View; no label or terminal changed.
            const final = (await native!.call("doc.get", { name: DOC })).value as AppDocument;
            assert.deepEqual(final.windows, seeded.windows, "opaque window extensions stay unchanged");
            assert.equal(final.version, "synthetic-document-version", "the document's own version string is kept");
            assert.deepEqual(final.spaces[0]!.mods, { keep: true }, "the space's mods are kept");
            assert.deepEqual(final.spaces[0]!.tabs[0]!.mods, ["keep"], "the tab's mods are kept");
            assert.deepEqual(final.spaces[0]!.tabs[1], seeded.spaces[0]!.tabs[1], "the empty tab is kept");
            assert.deepEqual(final, expected, "the complete raw document matches the independently retained expected value");
            for (const terminal of [first, second, third]) {
              const record = await native!.call("terminal.get", { terminal });
              assert.deepEqual(Object.keys(record.labels ?? {}).filter((key) => key.startsWith("ovis.")), [], `no ovis.* label is written on ${terminal}`);
              assert.equal(record.state, "live", `${terminal} still runs`);
            }
            const listed = await native!.call("terminal.list", {});
            assert.equal(listed.terminals.length, 3, "no terminal was started or ended by names or order changes");
            await screenshot(desktop, "shared-names-final-desktop.png");
            await screenshot(phone, "shared-names-final-phone.png");
            steps.push({ action: "verify preservation", target: "raw document and terminals", result: "opaque extensions and empty entries kept; no ovis.* labels or terminal lifecycle changes" });
            console.log("PASS opaque extensions, mods and empty tab survive; no ovis.* label and no terminal changed");
          });
        });
      });
    });
    if (BASELINE) {
      console.log("BASELINE recorded ordering-disabled menus; no mutation and no feature pass claimed");
    } else console.log("PASS desktop/phone names, order and independent writes converge, preserving every other raw field");
  } catch (error) {
    failure = { error };
  }
  {
    const cleanupFailures: unknown[] = [];
    muteDesktopPushes = false;
    for (const release of releaseHolds) release();
    const bounded = async (work: Promise<unknown>, ms: number, what: string): Promise<void> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`${what} did not finish in ${ms} ms`)), ms); });
      try { await Promise.race([work, deadline]); } finally { clearTimeout(timer); }
    };
    if (captured.length > 0) console.error("FAILED captured before cleanup:\n  ", captured.join("\n  "), evidence ?? "(UI_EVIDENCE_DIR unset)");
    try { await bounded(browser?.close() ?? Promise.resolve(), 15_000, "closing the browser"); } catch (error) { cleanupFailures.push(error); }
    if (host !== null) {
      const owned = host;
      if (owned.exitCode === null) owned.kill("SIGTERM");
      try { await bounded(owned.exited, 10_000, `host pid ${owned.pid} exiting`); } catch (error) {
        cleanupFailures.push(error);
        owned.kill("SIGKILL");
        await owned.exited;
      }
      console.log("CLEANUP host pid", owned.pid, "exited", owned.exitCode);
    }
    native?.close();
    const report = await core.stop();
    console.log("CLEANUP core", JSON.stringify(report));
    // the core lives under scratch: a root it could not prove gone is kept for a look, never deleted under a live process
    if (report.rootGone) rmSync(scratch, { recursive: true, force: true });
    else console.log("CLEANUP kept", scratch, "the core may still be running");
    for (const cleanupFailure of cleanupFailures) console.error("CLEANUP failed:", cleanupFailure);
    if (failure !== null) {
      if (!stoppedCleanly(report)) console.error("CLEANUP the core did not stop cleanly", JSON.stringify(report));
      throw failure.error;
    }
    assert.ok(stoppedCleanly(report), "the core stopped cleanly");
    if (cleanupFailures.length > 0) throw cleanupFailures[0];
  }
  if (evidence && !BASELINE) writeFileSync(join(evidence, `shared-layout-automation-${process.pid}.json`), JSON.stringify({ schemaVersion: 1, kind: "browser-automation", status: "passed", steps, screenshots, cleanup: "isolated host/browser/core stopped cleanly" }, null, 2));
}

if (import.meta.main) await main();
