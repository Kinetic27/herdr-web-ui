# Ovis's layout on herdr-core

herdr-core (`hc`) has terminals, labels and documents, but no workspaces, tabs or splits. On a
core no Herdr app arranges (its `herdr-app` document was never written, or was deleted), Ovis
keeps them itself, in the places below. Any hc client may read them; a client that writes
them keeps to the rules here, so Ovis and it do not undo each other's changes.

Where that document exists, the app arranges the core: its workspaces, tabs, splits, order and
names are the truth. Ovis reads it, and renames an existing workspace or tab by the narrow edit
below, in the app's own fields. It writes nothing else there: no tree, no order, no zoom, and no
pane name.

## Terminal labels

Which workspace and tab a terminal is in, and the names a person gave, are labels on the
terminal (hc's `terminal.label` call; a label set to the empty string is removed):

| Label | Value | Set by |
|---|---|---|
| `herdr.space` | the workspace's id | Ovis, on every terminal it starts; the Herdr app groups by it too |
| `herdr.tab` | the tab's id | Ovis, as above |
| `herdr.seen`, `herdr.pinned` | as the Herdr app's `docs/labels.md` says | every Herdr client |
| `ovis.workspace` | a workspace's name Ovis gives | Ovis, on each terminal of a renamed workspace it lays out |
| `ovis.tab` | a tab's name Ovis gives | Ovis, on each terminal of a renamed tab it lays out |
| `ovis.pane` | the pane's name (else the terminal's own `name`) | Ovis, on a renamed pane |
| `ovis.opencode` | the OpenCode sessions the terminal reported, newest last, space separated | Ovis, while OpenCode runs there; removed once it is gone |

`ovis.*` labels hold only small facts about one terminal. Nothing else Ovis keeps (approvals,
prompt answers, conversations) is stored in hc.

On a core the app arranges, these labels still place what Ovis starts, until the app takes it
into its document; a rename there edits that document alone and writes no label. So a workspace
or tab the app does not hold (one it has not placed yet, or Other terminals) is refused:
`workspace_not_found`, `tab_not_found` or `unsupported`.

## The `ovis-layout` document

The order of workspaces and tabs, each tab's splits and the pane it shows alone live in one hc
document, `ovis-layout`, read and written over hc's API (`doc.get` / `doc.set`, over `hc connect`):

```json
{
  "schema": 1,
  "workspaces": [
    { "id": "ovis-3f…", "tabs": [
      { "id": "ovis-9a…", "zoomed": null, "root":
        { "split": "right", "ratio": 0.5,
          "first": { "split": "down", "ratio": 0.5, "first": { "leaf": "t1" }, "second": { "leaf": "t3" } },
          "second": { "leaf": "t2" } } }
    ] }
  ]
}
```

- `workspaces` and each workspace's `tabs` are in display order; `id`s are the `herdr.space` and
  `herdr.tab` label values.
- `root` is a node: `{ "leaf": "<terminal address>" }`, or `{ "split": "right" | "down",
  "ratio": 0.1..0.9, "first": node, "second": node }`. `right` puts `first` on the left, `down`
  puts it on top; `ratio` is `first`'s share.
- `zoomed` is the terminal address the tab shows alone, or `null`.

Labels stay the truth for membership. A pane Ovis moves into another tab is relabeled first, then
placed beside its target in one write of the document. Every time Ovis reads the core it reconciles
the document with them: a leaf whose terminal is gone or labeled into another tab is dropped (its sibling takes
the space), a terminal labeled into a tab the document does not place is added to that tab's
right, and a workspace or tab the document does not list follows the ones it does, in hc's
terminal order. A tab the document does not know shows its terminals side by side.

Geometry comes from the tree alone: a tab is cut top down by the ratios, never from the
terminals' sizes. A viewer then sizes each terminal to its pane.

### Writing it

1. `doc.get ovis-layout`, and keep its `version`.
2. Reconcile it with the labels as above, and make the change.
3. `doc.set ovis-layout` with that `version`. On `conflict` someone wrote first: start again from
   step 1 (Ovis does so once, then reports the conflict).

A document whose `schema` is not one a client knows is neither read nor overwritten by it: Ovis
then lays tabs out from the labels and refuses layout changes.

## Names in the Herdr app's document

Where the app arranges the core, a workspace's and a tab's name are fields of its `herdr-app`
document (a `doc.get` of `herdr-app`), not labels:

```json
{
  "spaces": [
    { "id": "space-a", "name": "api", "tabs": [
      { "id": "tab-a", "name": "build",
        "root": { "type": "row", "id": "row-a",
          "children": [ { "type": "block", "id": "block-a", "content": { "terminal": "t1" } } ] } }
    ] }
  ]
}
```

That is the shape Ovis edits, not the whole document: spaces, tabs and blocks carry other fields
of the app's (folders, sizes, hidden blocks), which come back as they were read.

Renaming one is one narrow edit: read `herdr-app` with `doc.get`, change only that entry's
`name`, and write it with `doc.set` at the version read. Everything else the document holds
comes back exactly as it was read: the app's trees, hidden entries, other spaces and tabs, and
fields this Ovis does not know. A name that already is the one asked for writes nothing.

The rules of that edit:

- **One version, one write.** A `conflict` means someone wrote first: Ovis reads the document
  once more and applies only the name again. A second conflict is reported, not retried.
- **Another name is a refusal.** If the same entry's `name` is no longer the one the edit was
  asked against, or the tab has moved to another workspace, another client changed it first:
  Ovis reports the conflict and writes nothing, so neither name silently wins. An entry the
  document no longer holds is `workspace_not_found` or `tab_not_found`.
- **Nothing is replayed.** A write whose answer came back as unknown may have been accepted:
  Ovis reports it as unknown and does not send it again.
- **What Ovis cannot carry stays read-only.** Integers outside JavaScript's safe-integer range are
  rounded on read, and a negative zero is lost on write. Such a document is still read and shown,
  but Ovis writes nothing into it: it will not hand back a value it cannot keep exactly.
- **Any other edit is not Ovis's.** Split, move, arrange, worktrees, pane names and reordering
  workspaces or tabs stay refused on such a core: order is Ovis's own `ovis-layout` document
  only. `ping` offers `rename` alone there, and only where the document is a `spaces[]`/`tabs[]`
  envelope whose ids are unique, whose names are strings, whose values JSON carries exactly, and
  the core's hello names `doc.set`.

The document itself stays out of what Ovis shows: `session.snapshot` carries workspaces, tabs and
panes as before, never the raw `herdr-app` value.

What that document holds is not all shared. Its `spaces` and each space's `tabs` are the shared
layout, and so are the fields it keeps beside them. The app's own view of a person sitting at
that machine (focus, the active tab, zoom, recent and attention state, settled flags) is kept in a
`View` the app does not share through the document, and Ovis neither synthesizes it nor draws it
from what a rename leaves behind: on such a core Ovis shows the shared names and trees, and
leaves that view to the app.

Ovis preserves every field of the document it receives, including top-level ones it does not
know. That is Ovis's own rule, not the app's: the release it was checked against writes
`spaces` alone at the document's top level, while an individual space or tab keeps unknown
fields beside its own (`#[serde(flatten)]`, herdr-app `src/mirror.rs`). A native
client's later write may therefore drop something it never modeled. That is the app's behaviour,
not a defect Ovis works around here.

Those shapes were read in the v0.1.21 release source
(`4e6c8b3b3a146925aeae9069d4c06d328c2c44a1`, herdr-app `src/mirror.rs`); an earlier
assessment had read an older master revision instead, which is not that tree.
