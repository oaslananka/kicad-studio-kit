---
search: false
---

# KiCad 10.0.9 Feature Parity

The machine-readable capability contract is
[`compatibility.yaml`](../../compatibility.yaml) under
`kicad10FeatureParity`, reviewed 2026-12-23.
This document records the verified 10.0.9 patch baseline without rewriting
the historical [10.0.7 parity record](kicad-10-0-7-feature-parity.md) or
[10.0.5 full matrix](kicad-10-0-5-feature-parity.md).

## Current validation

[KiCad 10.0.9 qualification evidence](../evidence/kicad-10-0-9/2026-12-23/summary.md)
summarizes the authoritative `kicad-mcp-pro` (`#2127`) 32-probe native CLI
canary and GUI live checks across Linux (`ubuntu-24.04`), Windows
(`windows-2025`), and macOS (`macos-15`), together with extension-side
KiCad `10.0.9` Marketplace capture (`#1099`) and padstack per-layer native
SVG verification (`#1093`, PRs `#1105` and `#1107`).

## Feature and product boundaries

| Capability                                                | Studio support contract                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Altium, Cadstar, Eagle, Fabmaster, PADS, PCAD, SolidWorks | CLI help-gated importer; maintain corresponding test and fixture evidence                         |
| Allegro                                                   | **Blocked** in the stable CLI (GUI import is separate); remain capability gated                   |
| gEDA/Lepton                                               | Probe-gated; do not claim without an installed CLI command                                        |
| DRC/ERC, BOM/netlist                                      | Supported CLI workflows; report real violations rather than masking them                          |
| Gerber, drill, IPC-2581, STEP/STEPZ, 3D formats           | Native CLI command- and output-gated; real canary artifacts produced                              |
| Layer-dependent PCB padstacks                             | Fail-closed interactive guard; inspect per layer via native `kicad-cli` SVG plot or open in KiCad |
| KiCad native graphical editing                            | Native KiCad application responsibility; not replaced by Studio                                   |
| Expanded IPC wrappers                                     | **Blocked** on native update persistence semantics (`kicad-mcp-pro#2013`)                         |
| KiCad 11                                                  | Nightly/RC readiness only; not part of 10.0.9 release promotion                                   |

Official references:
[10.0.9 release notes](https://www.kicad.org/blog/2026/12/KiCad-10.0.9-Release/),
[KiCad source tag](https://github.com/KiCad/kicad-source-mirror/releases/tag/10.0.9).
