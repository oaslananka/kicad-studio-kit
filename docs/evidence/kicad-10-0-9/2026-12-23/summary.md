---
search: false
---

# KiCad 10.0.9 stable CLI and platform qualification

- **Recorded:** 2026-12-23
- **Primary release line:** KiCad 10.0.x
- **Baseline version:** `10.0.9`
- **Qualification owner:** [KiCad MCP Pro](https://oaslananka.github.io/kicad-mcp-pro/) (`df1f9755`, PR `#2127`, issue `#2121`, reviewed `2026-12-14`)
- **Official [10.0.9 release notes](https://www.kicad.org/blog/2026/12/KiCad-10.0.9-Release/) and [source tag](https://github.com/KiCad/kicad-source-mirror/releases/tag/10.0.9):** confirmed.
- **Historical evidence:** [10.0.7 acceptance](../../kicad-10-0-7/2026-10-20/summary.md) and [10.0.5 AppImage result](../../kicad-10-0-5/2026-07-26/summary.md) retained unchanged.

## Authoritative cross-platform results (`kicad-mcp-pro` `#2127`)

| Platform | Runner         | Native canary run | Steps | Semantic matches | Key evidence                                                                                                                        |
| -------- | -------------- | ----------------- | ----- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Linux    | `ubuntu-24.04` | `49175880972`     | 32/32 | 5/5              | Differential SHA-256 `e6df93d6d710233e6f04a5d99d2b12905737980bb7b70e03a0b6a92a542091d1`; GUI live tests 2/2 (`Ubuntu 26.04.1` Xvfb) |
| Windows  | `windows-2025` | `49175880961`     | 32/32 | 5/5              | Differential SHA-256 `6e4d1bc52121db424f48ec4c692d450741470c53ab55d4ac0dd434205964835f`; GUI live tests 2/2 (run `49177950300`)     |
| macOS    | `macos-15`     | `49179894267`     | 32/32 | 5/5              | Summary SHA-256 `54f3bf4a42df3924842aebb76be0446bc5c4d2f148e5b45b4df09e98fb7360d4`; GUI live tests 2/2, BOM cancel qualified        |

## Extension-side KiCad 10.0.9 evidence

- **Marketplace captures:** Regenerated against KiCad `10.0.9` in `#1099` (`36c2d5f`).
- **Padstack native layer SVG verification (`#1093`, PRs `#1105` & `#1107`):** Verified locally on Windows `kicad-cli 10.0.9` feeding authentic per-layer SVGs into the extension webview in Playwright Chromium (`custom`: `1.0/1.4/1.8/2.2 mm`, `front_inner_back`: `1.0/1.6/1.6/2.0 mm`, source SHA-256 unchanged).

## Scope and non-claims

- Promoting `kicad.latestVerified` to `10.0.9` covers existing supported CLI and platform surfaces only.
- **KiCad 11** remains separate (nightly/RC preview only; not promoted).
- **Allegro CLI importer** remains `blocked` (not advertised in `kicad-cli pcb import --help`).
- **Expanded IPC wrappers** (tables and reference-point updates) remain `blocked` due to native update persistence semantics documented in `kicad-mcp-pro` issue `#2013`.
- This record does not assert interactive KiCanvas padstack rendering support or blanket manufacturing acceptance.
