# Security

Report vulnerabilities through GitHub Security Advisories for the canonical repository:

https://github.com/oaslananka/kicad-studio-kit/security/advisories/new

Do not open public issues for active vulnerabilities. Include the affected package, version, reproduction details, and any known exploitability constraints.

## Security updates and installed versions

A security fix merged into the repository does not update an installed VSIX.
Check the installed KiCad Studio extension version in the VS Code Extensions
view and update through the official Marketplace or Open VSX listing, or
install a verified VSIX from the canonical [GitHub Releases](https://github.com/oaslananka/kicad-studio-kit/releases).
Use that release's checksum and software bill of materials (SBOM), not the
current development branch, to check the contents of an installed package.

### December 2026 dependency security update

The published 2.7.17 release SBOM identifies `minimatch@11.0.3` in the
production dependency tree through ExcelJS archive support. The dependency
remediation in [#1066](https://github.com/oaslananka/kicad-studio-kit/pull/1066)
updates the resolved version to `11.0.12` and also fixes affected build and
test dependencies (cross-spawn, tar, glob and terser). The dependency update
addresses public upstream advisories; dependency presence alone does not
establish that a vulnerable code path is reachable through this extension.

The December 30 advisory
[GHSA-p9q2-3w37-w9wr](https://github.com/advisories/GHSA-p9q2-3w37-w9wr)
supersedes that minimatch security floor. Install a published KiCad Studio
update whose release SBOM includes minimatch 11.0.25 or a later non-affected
version. Treat any previously published package whose SBOM identifies an
affected minimatch version as not yet updated; a clean source-tree audit
does not establish that the published VSIX has been remediated. Keep
Workspace Trust enabled and avoid untrusted workspaces or files when using
an affected package.
