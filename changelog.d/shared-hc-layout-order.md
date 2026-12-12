### Added
- Reordering workspaces and tabs on a herdr-core the Herdr app arranges: Ovis moves one entry in the
  app's own shared layout document, keeping every other entry, every field beside it and the app's
  trees exactly as they were read.

### Changed
- Such a core now offers `reorder` beside `rename`, a new layout capability distinct from `arrange`,
  where its shared document can be edited safely; splits, pane moves, arrangement, worktrees and
  pane names stay the app's. A move that changes no visible order writes nothing, one recognized
  version conflict is reapplied once, a competing move of the same entries is refused, and a write
  whose answer was lost is reported, never replayed.
- Recovering an order batch whose answer was lost now reads the order again, so it plans from the
  order as it is rather than from the copy last shown; a failed read does not fall back to it.
