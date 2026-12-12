/** Narrow edits to the native app's shared document; pane trees and unknown fields stay opaque. */
import { HcError, type HcConnection } from "./connection.ts";
import { AdapterError } from "./errors.ts";
import type { DocGetResult } from "./hc-api.generated.ts";
import { isRecord } from "./record.ts";
import { LAYOUT_DOC, OTHER_WORKSPACE_ID } from "./snapshot.ts";

interface AppTab extends Record<string, unknown> { id: string; name?: string }
interface AppSpace extends Record<string, unknown> { id: string; name?: string; tabs: AppTab[] }
interface AppLayout extends Record<string, unknown> { spaces: AppSpace[] }
type NameTarget = { workspace: string; name: string } | { tab: string; name: string };

/** Native JSON can hold integers JS rounded on read; do not write those or normalize signed zero. */
function safeNumbers(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0) && (!Number.isInteger(value) || Number.isSafeInteger(value));
  return value === null || typeof value !== "object" || Object.values(value).every(safeNumbers);
}

/** Validate our envelope and lossless numeric roundtrip, not the extensible native node/mod schema. */
export function appLayoutEditable(value: unknown): value is AppLayout {
  if (!isRecord(value) || !Array.isArray(value["spaces"]) || !safeNumbers(value)) return false;
  const ids = new Set<string>([OTHER_WORKSPACE_ID]);
  const entry = (row: unknown): row is Record<string, unknown> & { id: string } => {
    if (!isRecord(row) || typeof row["id"] !== "string" || row["id"] === "" || ids.has(row["id"])) return false;
    if (row["name"] !== undefined && typeof row["name"] !== "string") return false;
    ids.add(row["id"]);
    return true;
  };
  return value["spaces"].every((space: unknown) => entry(space) && Array.isArray(space["tabs"]) && space["tabs"].every(entry));
}

function named(layout: AppLayout, target: NameTarget): { row: AppSpace | AppTab; space: string } {
  for (const space of layout.spaces) {
    if ("workspace" in target) {
      if (space.id === target.workspace) return { row: space, space: space.id };
    } else {
      const tab = space.tabs.find((row) => row.id === target.tab);
      if (tab) return { row: tab, space: space.id };
    }
  }
  throw new AdapterError("workspace" in target ? "workspace_not_found" : "tab_not_found", "The shared layout no longer contains this target");
}

/** One CAS conflict permits one fresh read and narrow reapply; unknown outcomes are never replayed. */
export async function editAppLayout(hc: Pick<HcConnection, "call" | "hello">, initial: DocGetResult, change: (layout: AppLayout) => boolean): Promise<boolean> {
  if (!(await hc.hello()).methods.includes("doc.set")) throw new AdapterError("unsupported", "this herdr-core keeps no documents Ovis can write");
  let document = initial;
  for (let attempt = 0; ; attempt++) {
    if (!appLayoutEditable(document.value) || !Number.isSafeInteger(document.version) || document.version < 0) throw new AdapterError("unsupported", "this shared layout cannot be safely edited");
    const value = structuredClone(document.value);
    if (!change(value)) return false;
    try {
      await hc.call("doc.set", { name: LAYOUT_DOC, value, version: document.version });
      return true;
    } catch (error) {
      if (!(error instanceof HcError && error.kind === "conflict" && attempt === 0)) throw error;
      document = await hc.call("doc.get", { name: LAYOUT_DOC });
    }
  }
}

/** Rename the actual native field, refusing another client's different edit to the same name. */
export async function renameAppLayout(hc: Pick<HcConnection, "call" | "hello">, initial: DocGetResult, target: NameTarget): Promise<void> {
  if (!appLayoutEditable(initial.value)) throw new AdapterError("unsupported", "this shared layout cannot be safely edited");
  const original = named(initial.value, target);
  const originalName = original.row.name ?? "";
  await editAppLayout(hc, initial, (layout) => {
    const found = named(layout, target);
    if (found.space !== original.space) throw new HcError("conflict", "The shared tab moved to another workspace");
    const row = found.row;
    const current = row.name ?? "";
    if (current === target.name) return false;
    if (current !== originalName) throw new HcError("conflict", "The shared layout name changed elsewhere");
    row.name = target.name;
    return true;
  });
}
