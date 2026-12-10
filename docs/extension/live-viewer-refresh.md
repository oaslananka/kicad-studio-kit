# Live PCB and schematic viewer refresh

KiCad Studio automatically refreshes an **open, visible** PCB or schematic
viewer when another application saves its source file. The change can come
from KiCad, an MCP-driven workflow, a script, or another editor: no MCP
connection or additional background service is needed.

## How it works

- The extension uses VS Code's workspace file-change notifications for
  `*.kicad_pcb` and `*.kicad_sch`. The corresponding watcher is created
  only while at least one viewer of that type is open, and is disposed when
  the last such viewer closes. There is no periodic filesystem polling.
- Repeated notifications for the same open file are coalesced for 500 ms.
  The extension compares file size and modification time twice, 120 ms
  apart, before loading the new content. An unstable write receives at most
  two additional settle retries without a new event. After a notification,
  interactive files are reread even if metadata matches; identical metadata
  and content digest skip a redundant redraw. Oversized files keep bounded
  metadata reads rather than hashing the entire source.
- A hidden viewer is not redrawn in the background. It refreshes when shown.
  On focus the extension also compares file metadata, which helps recover
  from missed file notifications on some remote or network drives.
- Obvious incomplete external writes are rejected. The old image is retained
  until a later change or focus; a repeated failed read is not continuously
  retried. As with any file watcher, a fully valid-looking intermediate
  write cannot be distinguished perfectly from a finished file.
- Files over the existing interactive-viewer size limit continue to use the
  metadata-only fallback. The viewer preserves its existing selection,
  layers and other state during refresh.
- If another refresh arrives while a large file is still being decoded in a
  web worker, the previous preparation is cancelled. Its late results cannot
  mount over the newer document; only the latest viewer load may update the
  visible surface. This prevents unnecessary stale work but does not make
  KiCanvas's subsequent full-board render incremental.
- If a text editor has unsaved changes for the same file, external refresh
  is held until the document is saved. **The extension does not overwrite
  unsaved editor contents.**
- DRC/ERC findings are marked stale after a successful viewer refresh.
  Refresh does **not** run DRC/ERC, export manufacturing files, modify the
  design or approve a manufacturing gate.

## Multilayer PCB inspection

Open a `*.kicad_pcb` file and select **Panel** in the embedded viewer to
display the **PCB Layers** section. The colored swatches are read from the
actual KiCanvas layer model, so the legend reflects the active renderer theme
rather than a separate, misleading hard-coded color map. An unavailable
renderer color is shown as a neutral swatch.

- The layer list comes from the complete top-level PCB layer table, regardless
  of line breaks. Oversized-file metadata still uses the existing bounded
  source prefix; an incomplete or invalid layer table is not guessed.
- **All**, **None** and **Copper Only** change the selected PCB layer set.
- Click a layer name to focus it and enter **Dim others** mode. KiCanvas draws
  the focused layer on top and dims other layers while retaining their context.
- **Solo** displays the selected PCB document layer; internal pad, via and
  overlay layers may remain for orientation. **Normal** restores the previous
  visible-layer selection. Selecting a different layer changes the focus.
- The active layer, mode and visible-layer selection are preserved with the
  viewer state when a saved file refreshes. They do not edit the KiCad board.
- Layer controls require the interactive KiCanvas renderer. The CLI SVG and
  metadata-only fallbacks explicitly disable these controls because their
  exported image does not expose independent interactive layers.

KiCanvas embedding is experimental. Real 4-, 8-, 16- and 32-copper-layer
tests cover the bundled renderer and its fallback. The KiCad PCB file remains
the sole design and manufacturing source of truth.

## Read-only PCB net inspection

Open **Panel → PCB Nets** in the interactive PCB viewer. Search an **exact**
net name or number; **Highlight net** overlays its tracks and vias, and
**Clear** removes the overlay. This is visual only, not DRC. Refresh matches
nets by name; if missing, the highlight clears. Other viewer modes hide the
panel.

## Configuration and limitations

The existing setting `kicadstudio.viewer.autoRefresh` (default: `true`)
controls automatic save-based and external-change refresh. Disable it to
use manual refresh only. In an embedded viewer, press **R** or select
**Reload Viewer** to request a fresh read of the saved source.
When returning from a native layer plot to a large PCB's already loaded,
explicitly incomplete partial preview, the toolbar returns to that bounded
snapshot instead of rereading the oversized source. Start a new preview region
to inspect a fresh bounded source; a partial snapshot is not the full design.

For a partial region, source headers are reserved before distributing the
2 MiB page budget across drawable kinds. Routing gets the first selection
opportunity, then each kind advances only through its own source-order
prefix. This avoids losing all routing to a large footprint, but a
near-budget footprint may be deferred to a later page. Objects that do not
fit are still reported as omitted; no smaller successor silently bypasses
them. The 80 MiB source ceiling and 8 MiB accumulated preview ceiling are
unchanged, and zones and connectivity remain unverified.

Refresh targets the **embedded KiCanvas preview**, not the KiCad editors.
Rendering is not incremental; large boards may take longer to redraw.

When the visible PCB is already using a full native CLI SVG composite plot,
a saved-source refresh can update that plot directly, without restarting
KiCanvas. The previous drawing and camera remain visible until the new SVG
is validated. This bounded path applies to at most 8 MiB of base64 source
(approximately 6 MiB of raw source) and 4 MiB of SVG string code units per
plot; it does not change the interactive-file size limit or the existing
interactive retained-frame limit. Native single-layer plots and partial
previews do not enter this path. An unavailable, oversized or invalid new
plot leaves the prior drawing explicitly marked stale. **Reload Viewer**
requests a fresh source read; **Panel → Viewer Engine → Retry KiCanvas**
requests a fresh read and deliberately retries the interactive renderer.
Board SVG requests are serialized per panel with only the latest queued
request retained. An already-running CLI export can finish, but a superseded
result cannot replace the newer source.

File events vary across remote workspaces, symlinks and network drives.
Focus-time metadata checks and manual refresh provide fallbacks. A delivered
file notification checks bounded interactive content as well as metadata. If
the filesystem suppresses a notification and both metadata values are preserved,
manual refresh can still be necessary. There is no continuous content hashing.

The implementation is event-driven and has no MCP protocol changes.
