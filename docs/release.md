# Release

Before tagging or publishing a release candidate, a maintainer runs the
[release candidate smoke-test checklist](release-candidate-checklist.md) against
the packaged VSIX and records the results in the release PR or issue.

Extension Host release confidence is tracked by the
[VS Code integration and E2E test matrix](testing-strategy.md#vs-code-integration-and-e2e-test-matrix),
which maps operating systems, VS Code versions, KiCad lines, Workspace Trust
states, and single-root/multi-root workspace shapes to their covering tests and
CI lanes.

Current product versions are represented in:

- `.release-please-manifest.json`
- `apps/vscode-extension/package.json`

The MCP server (`kicad-mcp-pro`) source and version files now live in [KiCad MCP Pro](https://oaslananka.github.io/kicad-mcp-pro/).

## Release Surface Source of Truth

`apps/vscode-extension/package.json` `version` is the single authoritative
extension version. It is pinned to `.release-please-manifest.json` by
`scripts/check-version-consistency.mjs`, and every other user-facing surface that
repeats the version is derived from it:

- the root `README.md` "Version Baseline" block (generated between
  `<!-- release-surface:start -->` / `<!-- release-surface:end -->` markers);
- `apps/vscode-extension/CHANGELOG.md` (owned by Release Please);
- `compatibility.yaml` `products.kicad-studio.version`;
- `apps/vscode-extension/src/mcp/compatibilityMatrix.ts` `products.kicadStudio.version`
  and `products.kicadMcpPro.compatibleExtension.testedAgainst`;
- the generated `docs/support-matrix.md` and `docs/versions.md` tables (owned by
  `corepack pnpm run docs:generate`).

Verify every surface in one command before tagging or publishing:

```bash
corepack pnpm run check:release-surface
```

It fails with a per-file diff when any surface is stale. Regenerate the surfaces
this repo owns directly (README block, `compatibility.yaml` version, and the
`compatibilityMatrix.ts` version fields) with:

```bash
corepack pnpm run release:surface
corepack pnpm run docs:generate
```

`release:surface` rewrites the README/compatibility/matrix versions from
`apps/vscode-extension/package.json`; `docs:generate` refreshes the generated
docs tables. Release Please owns the changelog and manifest.

Release Please owns the versioned package.json, the manifest, and the changelog.
The canonical generator branch
(release-please--branches--main--components--vscode-extension) now owns the
ONE visible release PR. The same PR also receives README, compatibility.yaml,
compatibilityMatrix.ts, and generated support/version documentation updates.

On a trusted main push, the workflow resolves the existing PR even if Release
Please reports no changed proposal, validates exact head SHA, owner, and
ancestry against current main, then generates derived files on the canonical
branch and appends a GitHub-verified commit using expected-head compare-and-swap.
If the branch moves or goes stale, the job fails closed rather than overwriting
it. It does not create a shadow PR, close a valid generator PR, or force a ref.

All required CI, Sonar and release readiness checks run against that one PR.
On protected squash merge, the standard Release Please action creates the
component tag and GitHub Release; the verified GitHub merge preserves the
owner identity. Historical signed-shadow verification tests remain as prior
release evidence but no longer create or publish any release artifacts.

`check:release-surface` also runs inside `corepack pnpm run check:version`, so CI
fails on README or release-surface drift on every pull request. Marketplace and
Open VSX indexing remain advisory and never block a successful package upload
(see `publish-extension.yml`).

`.release-please-manifest.json` tracks product package paths only. The private repository root is not released.

Release PRs are created by `.github/workflows/release-please.yml` with separate Release Please pull requests per product package path. The VS Code extension can release independently from the MCP server. Release publication workflows run from GitHub Releases and protected environments.

The publish workflows keep release evidence product-scoped:

- `publish-extension.yml` validates the VSIX, emits `SHA256SUMS.txt`, a
  CycloneDX SBOM, a `provenance.json` record, and a human-readable
  `release-summary.md`, creates GitHub artifact attestations for the checksummed
  extension package, publishes the shared VSIX to the Visual Studio Marketplace,
  verifies the Marketplace version and normalized VSIX payload content, and then
  publishes the same VSIX to Open VSX in a separate non-blocking job that
  downloads the published VSIX and verifies the same payload content. The
  normalized comparison ignores registry-rewritten ZIP container metadata.
- `provenance.json` records the source commit, release tag, package version,
  build environment, and CI run identifiers so a downloaded VSIX can be traced
  back to the exact commit and workflow run that produced it. `release-summary.md`
  restates the same evidence and links the Visual Studio Marketplace, Open VSX,
  and GitHub Release locations for the published version.
- The trusted Release Please workflow fetches `RELEASE_PLEASE_TOKEN` at runtime
  from Doppler project `kicad-studio-kit`, config `main`, using a read-only
  Service Token stored as `DOPPLER_TOKEN` in the GitHub `release` environment.
  Restrict that environment to the protected `main` branch; remove any
  repository-wide copy of `DOPPLER_TOKEN` after the environment secret works.
  Never make this release-config Service Token available to pull-request jobs.
  The PR analysis workflows retain their existing credentials until a separate,
  lower-privilege Doppler CI config is available.
  The fetched `RELEASE_PLEASE_TOKEN` is used to create release PRs,
  update their generated surfaces, and publish GitHub Releases. The authenticated
  `release: published` event triggers `publish-extension.yml` exactly once; the
  workflow checks out the release tag and attaches VSIX, checksum, SBOM, and
  provenance evidence to that GitHub Release. Manual workflow dispatch remains a
  recovery path for restoring evidence or selectively retrying marketplaces.
- `publish-python.yml` (now in [KiCad MCP Pro](https://oaslananka.github.io/kicad-mcp-pro/)) validates the wheel and source distribution, emits SHA256SUMS.txt, emits a CycloneDX SBOM,
  uploads that evidence as `python-release-evidence`, and creates GitHub
  artifact attestations for the Python wheel and source distribution before PyPI
  trusted publishing. The publish jobs verify local checksums before upload and
  verify PyPI/TestPyPI SHA-256 digests after upload. The `python-dist` artifact
  intentionally contains only `*.whl` and `*.tar.gz` files.
- `publish-mcp-container.yml` (now in [KiCad MCP Pro](https://oaslananka.github.io/kicad-mcp-pro/)) validates the Docker image on pull requests and
  publishes signed multi-arch GHCR images with BuildKit SBOM/provenance for
  `mcp-server-v*` GitHub Releases.

Update [docs/support-matrix.md](support-matrix.md) and release notes whenever KiCad, VS Code, MCP, Node, pnpm, Python, or tool-schema support changes.

## Runtime dependency changes outside the product directory

Release Please partitions commits by the configured product path. A root-only
lockfile or override update can fix the production dependency graph without
creating a VS Code extension release proposal, even with a product-scoped
Conventional Commit subject. For a release-relevant runtime dependency change,
include a genuine user-facing product change or security update note in
`apps/vscode-extension` in the same PR when applicable. The packaged
`SECURITY.md` is the existing place for public dependency security update
and installed-version guidance. Do not add empty commits, fake changes, or
unnecessary releases for development-only updates.

After merging a release-relevant change, verify that Release Please actually
creates or updates the product proposal. Review the exact candidate VSIX and
its SBOM, follow the normal smoke-test and protected publishing workflows,
and verify the published artifacts. Until publication succeeds, distinguish
source remediation from remediation of the installed extension.

## Conventional Commit Scopes

Release Please derives product changelogs from Conventional Commits on `main`. Pull request titles are **not** restricted by the metadata CI job; authors can use clear, human-friendly titles without a fixed scope or prefix. Because `main` is squash-only, ensure the **squash commit subject** uses a supported Conventional Commit scope when merging release-relevant changes. The supported commit scopes are:

- `kicad-studio` for `apps/vscode-extension`.
- `kicad-mcp-pro` for KiCad MCP Pro (source in separate repository).
- `repo` for repository governance, documentation, workflow, and shared release policy changes.
- `config` for repository configuration migrations (including Renovate schema updates).
- `docs` for documentation-only changes (changelogs, README, architecture docs, spec documents).
- `superpowers` for cross-cutting capability or spec-design documentation.
- `.gitignore` for `.gitignore` file changes (single-file repo governance).
- `deps` for dependency and tooling updates.

Intermediate PR commits should remain readable and well formed; CI does not force PR authors to amend/rebase/force-push existing branch history or rename a PR to meet release metadata policy. Durable/default-branch commit validation and release configuration/version checks remain strict. Release Please generated PRs may retain their upstream `chore(main): release ...` titles.

Run product dry-runs before merging release-related changes:

```bash
corepack pnpm run release:dry-run:kicad-studio
corepack pnpm run release:dry-run
corepack pnpm run check:release-please
```
