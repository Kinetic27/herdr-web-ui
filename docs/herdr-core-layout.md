# Ovis's layout on herdr-core

herdr-core (`hc`) has terminals, labels and documents, but no workspaces, tabs or splits. On a
core no Herdr app arranges (its `herdr-app` document was never written, or was deleted), Ovis
keeps them itself, in the places below. Any hc client may read them; a client that writes
them keeps to the rules here, so Ovis and it do not undo each other's changes.

Where that document exists, the app arranges the core: its workspaces, tabs, splits, order and
names are the truth. Ovis reads it, and renames or reorders an existing workspace or tab by the
narrow edits below, in the app's own fields. It writes nothing else there: no tree, no zoom, and
no pane name.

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
into its document; a rename or a reorder there edits that document alone and writes no label. So a
workspace or tab the app does not hold (one it has not placed yet, or Other terminals) is refused:
`workspace_not_found`, `tab_not_found` or `unsupported`.

## The `ovis-layout` document

Where Ovis arranges the core, the order of workspaces and tabs, each tab's splits and the pane it
shows alone live in one hc document, `ovis-layout`, read and written over hc's API (`doc.get` /
`doc.set`, over `hc connect`):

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
- **Any other edit is not Ovis's.** Split, move, arrange, worktrees and pane names stay refused
  on such a core: splits and zoom are the app's, and a pane stays where the app puts it. `ping`
  offers `rename` and `reorder` there, and only where the document is a `spaces[]`/`tabs[]`
  envelope whose ids are unique, whose names are strings, whose values JSON carries exactly, and
  the core's hello names `doc.set`.

The document itself stays out of what Ovis shows: `session.snapshot` carries workspaces, tabs and
panes as before, never the raw `herdr-app` value.

What that document holds is not all shared. Its `spaces` and each space's `tabs` are the shared
layout, and so are the fields it keeps beside them. The app's own view of a person sitting at
that machine (focus, the active tab, zoom, recent and attention state, settled flags) is kept in a
`View` the app does not share through the document, and Ovis neither synthesizes it nor draws it
from what a rename or a reorder leaves behind: on such a core Ovis shows the shared names, order
and trees, and leaves that view to the app.

Ovis preserves every field of the document it receives, including top-level ones it does not
know. That is Ovis's own rule, not the app's: the release it was checked against writes
`spaces` alone at the document's top level, while an individual space or tab keeps unknown
fields beside its own (`#[serde(flatten)]`, herdr-app `src/mirror.rs`). A native
client's later write may therefore drop something it never modeled. That is the app's behaviour,
not a defect Ovis works around here.

## Order in the Herdr app's document

Order is two raw arrays: the document's `spaces`, in the order the app shows workspaces, and each
space's `tabs`, in the order it shows that workspace's tabs. A move edits those arrays and nothing
else. It is not projected from the snapshot Ovis shows, nor from labels, the visible terminals or
a tab's tree, so entries Ovis does not show keep their places, and every field beside them comes
back as Ovis read it.

Its rules:

- **A boundary, frozen once.** The caller's `insert_index` is herdr's boundary before the source
  is taken out. Ovis reads it once against the order as it is: the source entry (for a tab, its
  parent space too) and the entry the source goes before, by id, or the end. A retry applies that
  same anchor, never the old index against a newer array.
- **Zero writes for a visible no-op.** Where the entries Ovis shows are already in the requested
  order, the move answers unchanged and writes nothing; an invisible entry between them is not
  moved to make the write visible.
- **One recognized conflict, one reapply.** A `conflict` means someone wrote first: Ovis reads the
  document once more and applies only that move again. A second conflict is reported, not retried.
- **Nothing is replayed.** A write whose answer came back as unknown may have been accepted: Ovis
  reports it as unknown and does not send it again. Before it recovers a batch whose answer was
  lost, the screen reads the order again and plans from that read; if the read fails it reports
  the failure and never plans from the order it last showed, so a move that order no longer shows
  is not planned at all.
- **A competing move on the source is a refusal.** The edit changes nothing when the source is
  gone or now sits in another space, when the anchor is gone or moved, or when another writer has
  moved a surviving original sibling across the source. Another writer's insertions, deletions and
  moves on either side of the source are kept, and the move still lands.
- **One list only.** A tab moves among its own space's tabs and a workspace among the spaces; a
  move across workspaces, and any placement of panes, is not this edit's. An entry the document
  does not hold is refused, never added to either array.
- **`reorder` is not `arrange`.** `ping` reports them separately: `arrange` is splits, swap, zoom,
  resize and pane names in Ovis's own document; `reorder` is shared array order. A core whose shared
  layout is editable offers `reorder` beside `rename` while `arrange` stays false. A present shared
  document too malformed to edit safely leaves `reorder` false, never `arrange`'s value; a core
  with no such document is Ovis's own, and there `reorder` follows `arrange` as order does.
- **What Ovis cannot carry stays read-only.** The safe-integer and negative-zero rule above
  covers order too: such a document is read and shown, but no array is rewritten.

A move of a shared document on another PC reaches that PC's document through its permanent
machine id, not its name: a machine renamed since is still the one edited, and a name another
machine took after a rename reaches nothing.

Those shapes were read in the v0.1.21 release source
(`4e6c8b3b3a146925aeae9069d4c06d328c2c44a1`, herdr-app `src/mirror.rs`); an earlier
assessment had read an older master revision instead, which is not that tree.

## Synthetic browser checks

From the repository, name the real hc binary to test; the browser CI lane does not install it:

```sh
mkdir -p "$HOME/.cache/ovis-tmp/shared-layout"
TMPDIR="$HOME/.cache/ovis-tmp/shared-layout" \
UI_EVIDENCE_DIR="$HOME/.cache/ovis-tmp/shared-layout/evidence" \
OVIS_TEST_HC_BIN=/absolute/path/to/hc \
bun scripts/shared-hc-layout-browser-qa.ts
```

The script builds the client when needed and requires Chromium (`scripts/chrome-path.ts`). It
starts only its own isolated core and loopback host, using synthetic terminals and names. Desktop
and phone clients prove shared names, moves, sort, a real competing CAS write, and recovery after
an accepted move loses its HTTP answer. Screenshots and an automation transcript are saved in the
evidence folder; the owned host, browser and core are stopped afterward.

The independent raw-document writer is not Herdr-app. This check does not prove native private
View preservation, Mac/iOS behavior, Windows behavior or which terminal transport was used;
native-app interoperability requires its separate isolated app check.
