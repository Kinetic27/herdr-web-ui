/**
 * Shared native layout names (commit 1: rename only), in a real browser against a real Ovis server and a
 * real hc of this run's own: a core the Herdr app arranges, seeded with a synthetic `herdr-app` document
 * whose terminals are two shells this script starts. A desktop page and a phone page, plus a writer of
 * the document that belongs to neither page, prove both directions: a workspace renamed in Ovis is in
 * the app's raw document, a tab renamed on the phone shows on the desktop, and the app's own writer is
 * read by both pages. The document's opaque fields and an empty tab survive every
 * rename, no `ovis.*` label is written, and no terminal starts or ends.
 * The independent writer is not the native app: native private-View interoperability is separate QA.
 *
 * Usage:
 *   OVIS_TEST_HC_BIN=/abs/path/hc bun scripts/shared-hc-layout-browser-qa.ts
 *   OVIS_TEST_HC_BIN=/abs/path/hc bun scripts/shared-hc-layout-browser-qa.ts --baseline
 *
 * `--baseline` is output only: it seeds the same shared document, screenshots the sidebar's and the tab
 * row's menus as the code under test draws them, and prints whether each offers Rename. It asserts no
 * rename works, so an older revision's disabled UI can be recorded without claiming a pass.
 *
 * Needs a built web client (built here through ensureBuiltClient) and Chromium (scripts/chrome-path.ts).
 * The core is this run's own: its socket, session, home, XDG folders, cache and tmp, and isolationProblem
 * must agree before the first hc call. The host is a disposable loopback server, the roster stays
 * enabled as a normal server's, and the pane is opened with its view preference after the roster is in.
 * Fixtures, documents and screenshots are synthetic; UI_EVIDENCE_DIR keeps the screenshots.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { ensureEvidenceDir, launchBrowser, saveEvidence, waitUntil, withBrowserPage } from "./browser-page.ts";
import { assetsFor, ensureBuiltClient } from "./built-client.ts";
import { HcConnection } from "../packages/hc/connection.ts";
import { spawnHcConnect } from "../apps/host/herdr-core/hc-connect.ts";
import { IsolatedCore, coreFolder, corePids, isolationProblem, stoppedCleanly } from "./test-hc.ts";

const BASELINE = process.argv.includes("--baseline");
const WAIT_MS = 30_000;
const DOC = "herdr-app";

/** Synthetic document ids; opaque extensions, mods and empty entries must stay untouched. */
const SPACE = "synthetic-space";
const TAB = "synthetic-tab";
const OTHER_SPACE = "synthetic-other-space";
const OTHER_TAB = "synthetic-other-tab";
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

/** The app's document over the two terminals this run started: only a rename may change it. */
const documentOf = (first: string, second: string): AppDocument => ({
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
    ] },
  ],
});

const workspaceRow = (id: string) => `.workspace-group[data-workspace=${JSON.stringify(id)}]`;
const paneSlot = (pane: string) => `[data-layout-pane=${JSON.stringify(pane)}]`;
const menu = (page: Page) => page.locator(".row-sheet, .row-menu");
const tabRow = (page: Page) => page.locator(".tab-strip [role=tab]");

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
async function offers(page: Page): Promise<{ workspace: boolean; tab: boolean }> {
  await showSidebar(page, false);
  await page.locator(`${workspaceRow(SPACE)} .workspace-select`).first().hover();
  const more = page.locator(`${workspaceRow(SPACE)} .row-menu-toggle`);
  await more.waitFor({ state: "visible", timeout: WAIT_MS });
  await more.click();
  await menu(page).waitFor({ timeout: WAIT_MS });
  const workspace = (await menu(page).getByText("Rename workspace", { exact: true }).count()) > 0;
  await saveEvidence(page, evidence, "shared-names-baseline-workspace-menu.png");
  await page.keyboard.press("Escape");
  await menu(page).waitFor({ state: "detached", timeout: WAIT_MS });
  const name = (await tabRow(page).first().textContent())?.trim() ?? "";
  await tabRow(page).first().click({ button: "right" });
  await page.getByRole("menu").waitFor({ timeout: WAIT_MS });
  const tab = (await page.getByRole("menuitem", { name: "Rename tab", exact: true }).count()) > 0;
  assert.ok(name !== "", "the shown tab has a name");
  await saveEvidence(page, evidence, "shared-names-baseline-tab-menu.png");
  await page.keyboard.press("Escape");
  return { workspace, tab };
}

async function main(): Promise<void> {
  const bin = hcBin();
  const clientDist = await ensureBuiltClient("shared-hc-layout-browser-qa");
  const scratch = mkdtempSync(join(process.env["TMPDIR"] || tmpdir(), "slq-"));
  const core = new IsolatedCore(bin, coreFolder(scratch));
  for (const sub of ["xdg-cache", "xdg-tmp", "state"]) mkdirSync(join(core.root, sub), { recursive: true, mode: 0o700 });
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
      throw error;
    }
  };

  try {
    await core.start();
    const child = Bun.spawn([process.execPath, "apps/host/index.ts"], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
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
    // the two terminals the app's document places, labeled as the app labels its own
    const first = (await native.call("terminal.run", { argv: ["/bin/cat"], cwd: core.root, labels: { "herdr.space": SPACE, "herdr.tab": TAB } })).address;
    const second = (await native.call("terminal.run", { argv: ["/bin/cat"], cwd: core.root, labels: { "herdr.space": OTHER_SPACE, "herdr.tab": OTHER_TAB } })).address;
    const seeded = documentOf(first, second);
    await native.call("doc.set", { name: DOC, value: seeded, version: (await native.call("doc.get", { name: DOC })).version });
    const at = await native.call("doc.get", { name: DOC });
    console.log("PROCESS host pid", child.pid, "panes", first, second, "seeded doc version", at.version);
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
    });

    // the desktop page stays open while the phone's runs: two clients of one core, each with its own errors
    await withBrowserPage(opened, pageOptions(false, first), async ({ page: desktop }) => {
      await onPage("desktop", desktop, async () => {
        await ready(desktop, "desktop", first);
        if (BASELINE) {
          const offer = await offers(desktop);
          console.log("BASELINE desktop · workspace menu offers Rename:", offer.workspace, "· tab menu offers Rename:", offer.tab);
          return;
        }
        await withBrowserPage(opened, pageOptions(true, second), async ({ page: phone }) => {
          await onPage("phone", phone, async () => {
            await ready(phone, "phone", second);
            await screenshot(desktop, "shared-names-before-desktop.png");
            await screenshot(phone, "shared-names-before-phone.png");
            steps.push({ action: "open", target: "desktop and phone", result: "live isolated roster and actual panes rendered" });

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

            // Opaque fixture extensions are not native private View; no label or terminal changed.
            const final = (await native!.call("doc.get", { name: DOC })).value as AppDocument;
            assert.deepEqual(final.windows, seeded.windows, "opaque window extensions stay unchanged");
            assert.equal(final.version, "synthetic-document-version", "the document's own version string is kept");
            assert.deepEqual(final.spaces[0]!.mods, { keep: true }, "the space's mods are kept");
            assert.deepEqual(final.spaces[0]!.tabs[0]!.mods, ["keep"], "the tab's mods are kept");
            assert.deepEqual(final.spaces[0]!.tabs[1], seeded.spaces[0]!.tabs[1], "the empty tab is kept");
            for (const terminal of [first, second]) {
              const record = await native!.call("terminal.get", { terminal });
              assert.deepEqual(Object.keys(record.labels ?? {}).filter((key) => key.startsWith("ovis.")), [], `no ovis.* label is written on ${terminal}`);
              assert.equal(record.state, "live", `${terminal} still runs`);
            }
            const listed = await native!.call("terminal.list", {});
            assert.equal(listed.terminals.length, 2, "no terminal was started or ended by a rename");
            await screenshot(desktop, "shared-names-final-desktop.png");
            await screenshot(phone, "shared-names-final-phone.png");
            steps.push({ action: "verify preservation", target: "raw document and terminals", result: "opaque extensions and empty entries kept; no ovis.* labels or terminal lifecycle changes" });
            console.log("PASS opaque extensions, mods and empty tab survive; no ovis.* label and no terminal changed");
          });
        });
      });
    });
    if (BASELINE) {
      console.log("BASELINE recorded the menus as the code under test draws them; it asserts no rename and reports no pass");
    } else console.log("PASS desktop/phone renames and independent writes converge, preserving the raw document's other fields");
  } catch (error) {
    failure = { error };
  }
  {
    const cleanupFailures: unknown[] = [];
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

await main();
