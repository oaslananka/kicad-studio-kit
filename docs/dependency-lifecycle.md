# Dependency Lifecycle

This runbook defines how dependency update PRs are created, triaged, labeled, tested, and closed for the KiCad Studio Kit monorepo.

## Tooling model

Renovate is the only normal version-update PR author for this repository. It owns scheduled updates for npm, Python project metadata, GitHub Actions, Dockerfiles, and lockfile maintenance.

GitHub's dependency graph and security alerts remain enabled. Renovate is the sole dependency-update PR author, including vulnerability-alert remediation. The deleted `.github/dependabot.yml` is intentionally absent (commit `5779718`); do not restore a second dependency-update PR generator. The MCP server moved to KiCad MCP Pro, so this repository must never restore the retired `/packages/mcp-server` uv target.

### Retired manifest reconciliation

`.github/retired-dependency-manifests.json` is the source of truth for dependency manifests that moved to another repository. `check:dependency-automation-policy` fails if a retired directory or manifest returns to the working tree. The weekly Governance Evidence workflow reads each recorded native manifest by its exact GitHub GraphQL node ID and separately queries the open-alert endpoint with the protected administrative read token. An absent graph node, an empty residue, or the frozen 183-dependency native Python graph residue is current while the manifest remains absent and open alerts remain zero. Any other dependency count, any open alert, or restoration of the retired tree fails closed. If either live API is unavailable, the job fails and still uploads a sanitized `unavailable` evidence artifact.

## Update lanes

| Lane              | Source                                                                                      | Default cadence                       | Approval                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Low-risk patch    | Patch updates and lockfile maintenance                                                      | Monday before 06:00 Europe/Istanbul   | Auto-merge allowed only for configured dev-dependency patch and lockfile-maintenance PRs after required checks pass; otherwise normal review |
| Medium-risk minor | Minor updates, build/test tooling, action digest updates, container base images             | Monday before 06:00 Europe/Istanbul   | Normal review, product checks required                                                                                                       |
| High-risk major   | Major updates, protocol/runtime packages, VS Code API packages, security-sensitive packages | Dashboard approval before PR creation | Migration notes and compatibility review required                                                                                            |
| Vulnerability fix | GitHub security alert consumed by Renovate                                                  | Immediate                             | No dashboard approval, security review required                                                                                              |

## Automated merge safety contract

The repository uses Renovate as its sole dependency PR author and GitHub's
protected squash PR merge as its merge authority. Mergify was intentionally
retired for this repository by #720; do not reintroduce a second merge bot or
a parallel Dependabot updater. The repository's GitHub **Allow auto-merge**
setting and active `main-standard` strict required checks must remain enabled.

Only npm **devDependency patch** updates and **lockfile maintenance** may enable
`platformAutomerge`. They wait for the seven-day release age policy, successful
strict main-branch status checks and resolution of review threads. GitHub
Actions, Docker, runtime/protocol dependencies, majors and vulnerability fixes
remain review-only, even when their dependency PR is opened automatically.
Major versions require dashboard approval; security remediation PRs are
created immediately without dashboard approval but still undergo review.
Cross-repo compatibility validates the newest signed published MCP artifact and real protocol behavior, but separately keeps the last accepted testedAgainst version in Studio's support matrix. A newly published compatible version cannot block unrelated low-risk bot PRs merely because the registry advanced; an incompatible release, broken real-pair test, missing provenance or unsupported major still fails the canary.\n\nThe bound of two commits and two PRs per hour (five concurrent PRs) is meant
to reduce superseded CI runs. Renovate's schedule is Monday before 06:00
Europe/Istanbul; merges occur automatically after eligible PRs pass, not on
an independent timer.

Prior verified Renovate-initiated merges include lockfile maintenance PR #715;
the configuration and policy tests alone cannot guarantee that future checks,
external service permissions or upstream releases will succeed. When an
eligible bot PR remains open, inspect its exact-head required checks and
Renovate status/PR body before diagnosing auto-merge failure.

## Labels

Every update PR should keep the base labels `dependencies` and `dependency-lifecycle`.

Product impact labels:

- `product:vscode-extension` for `apps/vscode-extension`.
- `product:mcp-server` for KiCad MCP Pro (MCP server source in a separate repository).
- `product:repo` for root workspace tooling, CI, release, docs, and governance.

Risk labels:

- `risk:low` for patch, lockfile, and docs-only update PRs.
- `risk:medium` for minor updates, build/test tooling, action updates, and container base image updates.
- `risk:high` for major updates, vulnerability fixes, protocol/runtime changes, and compatibility-sensitive packages.

Add `security` to vulnerability-fix PRs and `compatibility` to updates that affect KiCad, VS Code, MCP protocol, server-info, transport behavior, package publishing, or runtime constraints.

## Weekly dashboard triage

Review the dependency dashboard once each Monday after the scheduled run finishes.

For each pending item:

- Let configured low-risk dev-dependency patch and lockfile-maintenance PRs auto-merge only after required checks pass.
- Manually review other low-risk patch PRs when the grouped scope is small and CI is green.
- Review medium-risk PRs by product impact before merging.
- Leave major updates unapproved until migration notes, release notes, and compatibility impact are known.
- Split mixed runtime/build-tool updates when the PR combines unrelated risk lanes.
- Close stale update PRs when they are superseded by a newer version or repeatedly fail for the same upstream reason.
- Recreate stale update PRs after the base branch changes, lockfiles change, or an upstream package publishes a corrected release.

## Required validation

CI and contributors use the exact pnpm version in the root and workspace
`packageManager` fields through Corepack. Set up the pnpm shim with
`corepack enable pnpm` and use `corepack install` from the project root;
then run `corepack pnpm install --frozen-lockfile`. Do not activate a second,
hard-coded pnpm version in a workflow or suppress pnpm's version-mismatch
check. Nested pnpm commands must use the same project pin.

All dependency PRs must pass the root metadata checks:

```powershell
corepack pnpm run check:forbidden-refs
corepack pnpm run check:version
```

Product-specific checks:

- Extension updates: `corepack pnpm --filter kicadstudiokit run check`.
- MCP server updates: see [KiCad MCP Pro](https://oaslananka.github.io/kicad-mcp-pro/).
- Root, CI, or release updates: root checks plus affected workflow commands.

Compatibility-sensitive updates must also run the relevant contract or fixture tests before merge. If support boundaries change, update `compatibility.yaml`, [support-matrix.md](support-matrix.md), and the nearest release note in the same PR.

## Security updates

### December 2026 dependency security recovery

The December 9 security recovery pins cross-spawn 7.1.2, tar 8.1.6, glob
14.0.9, minimatch 11.0.12, and terser 5.51.4. In addition to registry
audit results, upstream advisories published December 7?9 require the newer
exact tar, glob and minimatch versions (GHSA-qxp6-2fh7-hvwj,
GHSA-2h56-6pjq-xv8m, GHSA-c2rc-mfgr-7g6v, GHSA-49wm-jrhm-7jr8).
These three versions have explicit, version-scoped release-age exceptions;
revisit each exception after its seven-day maturity period. The general age
policy, provenance/trust policy, build allowlist and audit gate remain enabled.
Tar v8 requires Node 22 or later (the repository targets Node 24); its
Go Task CLI consumer must pass install and archive API compatibility checks.
Do not infer production exposure or advisory closure from the workspace audit
alone. Verify the shipped artifact and GitHub alerts independently after merge.

### deepmerge advisory: Jest-only non-affected version

On 2026-11-04, Dependabot alert #169 and Scorecard code scanning alert #21
both reported the same low-severity vulnerability,
[GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4),
in deepmerge@4.3.1. It was introduced exclusively by jest-config@30.5.2
through the test-only Jest dependency tree, not by the published VSIX.
No fixed upstream release exists. The GitHub-reviewed advisory affects
versions from 4.2.0 through 4.3.1; 4.1.2 is outside that affected range.

The root pnpm-workspace.yaml therefore applies an exact-parent
jest-config>deepmerge: 4.1.2 override as a temporary risk reduction. This
intentionally falls below Jest's declared ^4.3.1 range: it is accepted only
after successful Jest configuration loading, real merged-config behavior,
all 1,330 existing Jest unit tests, frozen pnpm install and the security
audit. No global override, suppression, audit ignore or lowering of
security checks was introduced.

Remove the override only after Jest's upstream dependency chain resolves to
a maintained, non-vulnerable version and the full CI matrix and supply-chain
checks pass again. The exact-parent pin is enforced by the existing
supply-chain checker to prevent accidental reintroduction during maintenance.
GitHub alert closure must be verified separately after the updated lockfile
lands on main; local audit success alone is not proof of closure.

Vulnerability-fix PRs skip the weekly schedule and should be reviewed first. Keep the fix narrow:

- Prefer the lowest patched version that resolves the alert.
- Do not combine unrelated version updates with a vulnerability fix.
- Run the full affected product check and security workflow commands.
- If the patched npm version is newer than `minimumReleaseAge`, use only a
  version-scoped `minimumReleaseAgeExclude` entry and document the advisory.
  Do not add broad package-name exclusions.
- The temporary `handlebars@4.7.10` exception resolves the October 2026 critical
  advisories GHSA-8r5x-fm3f-whwj and GHSA-p8wg-vrv2-v86f in development
  tooling; reevaluate the exception after its seven-day maturity window.
- If the vulnerability is not exploitable because of local usage, document the reasoning in the PR and leave the alert state consistent with repository policy.

## Deferring and pinning

Defer an update when:

- The upstream release is less than the configured minimum release age.
- The update requires disabling `minimumReleaseAge`, `trustPolicy`, or
  `blockExoticSubdeps` in `pnpm-workspace.yaml`.
- CI fails because of an upstream regression.
- The update changes a supported KiCad, VS Code, MCP, Python, Node, pnpm, or package-publish contract.
- A major update lacks migration notes.

Pin or hold a dependency only when the support boundary is explicit. Examples:

- VS Code typings stay aligned with `engines.vscode`.
- Node typings stay inside the Node 24 runtime declared by the workspace.
- Protocol/runtime packages require dashboard approval because they can affect both the extension and MCP server.

### VS Code typings minimum policy

The lower bound of `apps/vscode-extension/package.json` `engines.vscode` is the
source of truth for the VS Code API surface used at compile time. Keep these
surfaces equal:

- `apps/vscode-extension/package.json` `engines.vscode`: `^<minimum>`;
- `apps/vscode-extension/package.json` `@types/vscode`: `<minimum>`;
- `compatibility.yaml` `vscode.minimum`: `<minimum>`;
- `compatibility.yaml` `vscode.enginesRange`: `^<minimum>`;
- the dedicated Renovate `@types/vscode` cap: `<=<minimum>`.

The cap prevents Renovate from moving the typings ahead of the oldest supported
VS Code release and allowing source code to compile against APIs unavailable to
users on that release. An intentional engine raise must update all five values,
the support matrix, and the release note in one reviewed compatibility change.
Validate the contract with:

```powershell
corepack pnpm run check:vscode-typings-policy
```

## Abandoned dependencies

Renovate flags a dependency as abandoned when it exceeds the inherited
`abandonments:recommended` inactivity threshold (one year without a release). Abandonment
is a maintenance signal, not a vulnerability; security exposure is handled separately by
`vulnerabilityAlerts` and OSV alerts.

Triage an abandonment flag by deciding one of:

- **Retain** when the package is feature-complete, still actively used, and has no
  maintained drop-in replacement. Record the decision by adding the package to the
  abandonment-suppression `packageRules` in `renovate.json` (`abandonmentThreshold: null`,
  scoped by `matchDatasources` and `matchPackageNames`) so the dashboard stops re-flagging
  a reviewed steady state. Genuinely new abandonment still surfaces.
- **Replace** when a maintained alternative exists. Migrate in a scoped PR and remove the
  suppression entry.
- **Remove** when the dependency is no longer used.

Reviewed and retained (suppressed) under #244, all still in active use:

| Package                  | Datasource | Used for                                                |
| ------------------------ | ---------- | ------------------------------------------------------- |
| `@vscode/test-electron`  | npm        | VS Code extension integration test harness              |
| `actionlint`             | npm        | GitHub Actions workflow linting                         |
| `exceljs` (+ `unzipper`) | npm        | spreadsheet/BOM export                                  |
| `husky`                  | npm        | git hook management                                     |
| `pngjs`                  | npm        | PNG snapshot/image tooling                              |
| `docker`                 | pypi       | `freerouting` optional extra (container-driven routing) |
| `mkdocs-minify-plugin`   | pypi       | documentation site minification                         |
| `radon`                  | pypi       | code-complexity metrics gate                            |

Revisit a suppressed entry if the package starts blocking a supported KiCad, VS Code, MCP,
Python, or Node contract, or once a maintained replacement is adopted.

## Escalation

Create or link a compatibility-regression issue when a dependency update fails canary, contract, or fixture tests. The issue must include:

- Package name and attempted version.
- Product impact.
- Failing command or workflow run.
- Reproduction notes.
- Required compatibility or migration decision.
