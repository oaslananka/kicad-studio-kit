#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { exit } from "node:process";
import { parse as parseYaml } from "yaml";

const files = {
  rootPackage: "package.json",
  extensionPackage: "apps/vscode-extension/package.json",
  workspaceConfig: "pnpm-workspace.yaml",
  lockfile: "pnpm-lock.yaml",
  releasePlease: "release-please-config.json",
  releasePleaseWorkflow: ".github/workflows/release-please.yml",
  publishExtension: ".github/workflows/publish-extension.yml",
  crossRepoCompatibility: ".github/workflows/cross-repo-compatibility.yml",
  docsRelease: "docs/release.md",
  docsPublishing: "docs/publishing.md",
  releaseAssetsScript: "apps/vscode-extension/scripts/create-release-assets.js",
};

// Visual Studio Marketplace Trusted Publishing requires @vscode/vsce 4.0.0+.
// The repository pins the current mature stable release (4.1.1).
const MINIMUM_OIDC_VSCE_VERSION = [4, 0, 0];

function read(path) {
  return readFileSync(path, "utf8");
}

function readJson(path) {
  return JSON.parse(read(path));
}

function expect(condition, message, failures) {
  if (!condition) failures.push(message);
}

function expectIncludes(content, needle, label, failures) {
  expect(content.includes(needle), `${label} must include ${needle}`, failures);
}

function checkPackageNames(failures) {
  const rootPackage = readJson(files.rootPackage);
  const releasePlease = readJson(files.releasePlease);
  expect(
    rootPackage.private === true,
    "root package must remain private",
    failures,
  );
}

function parsePinnedVersion(version) {
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/u.test(version)) {
    return null;
  }
  return version.split(".").map((part) => Number.parseInt(part, 10));
}

function meetsMinimumVersion(actual, minimum) {
  const parsed = parsePinnedVersion(actual);
  if (!parsed) return false;
  for (let index = 0; index < minimum.length; index += 1) {
    if (parsed[index] > minimum[index]) return true;
    if (parsed[index] < minimum[index]) return false;
  }
  return true;
}

function checkExtensionOidcTooling(failures) {
  const extensionPackage = readJson(files.extensionPackage);
  const workspace = parseYaml(read(files.workspaceConfig));
  const lockfile = parseYaml(read(files.lockfile));
  const vsceVersion = extensionPackage.devDependencies?.["@vscode/vsce"];
  const expectedMessage = `extension @vscode/vsce must be pinned to at least ${MINIMUM_OIDC_VSCE_VERSION.join(".")} for Marketplace OIDC publishing`;
  expect(
    meetsMinimumVersion(vsceVersion, MINIMUM_OIDC_VSCE_VERSION),
    expectedMessage,
    failures,
  );
  expect(
    workspace?.overrides?.["@vscode/vsce"] === vsceVersion,
    "pnpm-workspace.yaml @vscode/vsce override must match apps/vscode-extension/package.json",
    failures,
  );
  const importer =
    lockfile?.importers?.["apps/vscode-extension"]?.devDependencies?.[
      "@vscode/vsce"
    ];
  const lockedVersion = String(importer?.version ?? "").split("(")[0];
  expect(
    importer?.specifier === vsceVersion && lockedVersion === vsceVersion,
    "pnpm-lock.yaml @vscode/vsce importer entry must match apps/vscode-extension/package.json",
    failures,
  );
  expect(
    lockfile?.packages?.[`@vscode/vsce@${vsceVersion}`] !== undefined,
    "pnpm-lock.yaml must resolve the pinned @vscode/vsce package",
    failures,
  );
}

function checkReleaseAssets(failures) {
  const script = read(files.releaseAssetsScript);
  for (const artifact of ["provenance.json", "release-summary.md"]) {
    expectIncludes(script, artifact, "release assets script", failures);
  }
  for (const field of [
    "sourceCommit",
    "releaseTag",
    "buildEnvironment",
    "GITHUB_RUN_ID",
  ]) {
    expectIncludes(script, field, "release assets script", failures);
  }
}

function checkWorkflowEvidence(failures) {
  const extension = read(files.publishExtension);
  const workflow = parseYaml(extension);
  const releasePleaseWorkflow = read(files.releasePleaseWorkflow);
  const crossRepoCompatibility = read(files.crossRepoCompatibility);
  const publishVscode = workflow.jobs?.publish_vscode;
  const publishOpenvsx = workflow.jobs?.publish_openvsx;
  const openvsxNeeds = Array.isArray(publishOpenvsx?.needs)
    ? publishOpenvsx.needs
    : [publishOpenvsx?.needs].filter(Boolean);
  const marketplacePublish = publishVscode?.steps?.find(
    (step) => step.name === "Publish Visual Studio Marketplace",
  );
  const marketplaceRun = marketplacePublish?.run ?? "";
  const marketplaceWriteScopes = Object.entries(
    publishVscode?.permissions ?? {},
  )
    .filter(([, value]) => value === "write")
    .map(([scope]) => scope)
    .sort((left, right) => left.localeCompare(right));

  expectIncludes(
    extension,
    "sha256sum --check",
    "extension workflow",
    failures,
  );
  expectIncludes(
    extension,
    "gh release upload",
    "extension workflow",
    failures,
  );
  expectIncludes(
    extension,
    "attestations: write",
    "extension workflow",
    failures,
  );
  expectIncludes(extension, "actions/attest@", "extension workflow", failures);
  expectIncludes(extension, "provenance.json", "extension workflow", failures);
  expectIncludes(
    extension,
    "release-summary.md",
    "extension workflow",
    failures,
  );
  expectIncludes(
    extension,
    "release-assets/vscode-extension",
    "extension workflow",
    failures,
  );
  expectIncludes(
    extension,
    "scripts/validate-vsix-metadata.js",
    "extension workflow",
    failures,
  );
  expectIncludes(
    extension,
    'VSIX_DIR="$GITHUB_WORKSPACE/release-assets/vscode-extension"',
    "extension workflow",
    failures,
  );
  expectIncludes(
    extension,
    'OPENVSX_VERIFY_DIR="$GITHUB_WORKSPACE/release-assets/openvsx-verify"',
    "extension workflow",
    failures,
  );
  expectIncludes(
    extension,
    'MARKETPLACE_VERIFY_DIR="$GITHUB_WORKSPACE/release-assets/marketplace-verify"',
    "extension workflow",
    failures,
  );
  expectIncludes(
    extension,
    '--compare-content "$VSIX_PATH" "$COMPARE_VSIX"',
    "extension workflow",
    failures,
  );
  expectIncludes(
    extension,
    "gzip.decompress(data)",
    "extension workflow",
    failures,
  );
  expectIncludes(
    extension,
    '--compare-content "$VSIX_PATH" "$downloaded"',
    "extension workflow",
    failures,
  );
  expect(
    !extension.includes('sha256sum "$downloaded"'),
    "registry verification must compare VSIX payload content instead of mutable ZIP container digests",
    failures,
  );
  expectIncludes(
    extension,
    "vsce show oaslananka.kicadstudiokit --json",
    "extension workflow",
    failures,
  );
  expect(
    publishVscode?.environment === "extension-marketplaces",
    "Visual Studio Marketplace publish must stay bound to the extension-marketplaces environment",
    failures,
  );
  expect(
    publishVscode?.permissions?.actions === "read" &&
      publishVscode?.permissions?.contents === "read",
    "Visual Studio Marketplace publish must keep read-only workflow metadata and content access",
    failures,
  );
  expect(
    JSON.stringify(marketplaceWriteScopes) === JSON.stringify(["id-token"]),
    "Visual Studio Marketplace publish must request only the id-token write scope",
    failures,
  );
  expectIncludes(
    marketplaceRun,
    "--oidc",
    "Marketplace OIDC publish argument",
    failures,
  );
  expect(
    !marketplaceRun.includes("--pat") && !marketplaceRun.includes("VSCE_PAT"),
    "Marketplace publish must not use PAT authentication",
    failures,
  );
  expect(
    !JSON.stringify(marketplacePublish?.env ?? {}).includes("VSCE_PAT"),
    "Marketplace publish must not receive VSCE_PAT",
    failures,
  );
  expect(
    !extension.includes("secrets.VSCE_PAT"),
    "extension workflow must not access the VSCE_PAT secret",
    failures,
  );
  expect(
    marketplacePublish?.env?.IS_PRERELEASE ===
      "${{ needs.package.outputs.is_prerelease }}",
    "Marketplace pre-release flag must be passed through a validated environment variable",
    failures,
  );
  expectIncludes(
    marketplaceRun,
    'if [[ "$IS_PRERELEASE" == "true" ]]',
    "Marketplace environment-controlled pre-release flag",
    failures,
  );
  expect(
    !marketplaceRun.includes("${{"),
    "Marketplace publish script must not interpolate workflow expressions into shell code",
    failures,
  );
  expectIncludes(
    extension,
    "ovsx get oaslananka.kicadstudiokit",
    "extension workflow",
    failures,
  );
  expectIncludes(extension, "--packagePath", "extension workflow", failures);
  expectIncludes(
    extension,
    "inputs.release_tag != ''",
    "extension workflow",
    failures,
  );
  expectIncludes(
    extension,
    "ref: ${{ inputs.release_tag || github.event.release.tag_name || github.ref }}",
    "extension workflow",
    failures,
  );
  expectIncludes(
    extension,
    "needs.publish_vscode.result == 'success'",
    "extension workflow",
    failures,
  );
  expect(
    publishVscode?.["continue-on-error"] !== true,
    "Visual Studio Marketplace publish must fail the workflow on errors",
    failures,
  );
  expect(
    openvsxNeeds.includes("publish_vscode"),
    "Open VSX publish must wait for Visual Studio Marketplace",
    failures,
  );
  // A successful upload can take longer than five minutes to appear in the
  // Open VSX index. Replays must also be safe for an already-published VSIX.
  const openvsxSteps = publishOpenvsx?.steps ?? [];
  const openvsxPublish =
    openvsxSteps.find((step) => step.name === "Publish Open VSX")?.run ?? "";
  const openvsxVerify =
    openvsxSteps.find(
      (step) => step.name === "Verify Open VSX published content",
    )?.run ?? "";
  expectIncludes(
    openvsxPublish,
    "--skip-duplicate",
    "Open VSX duplicate-safe publish",
    failures,
  );
  expectIncludes(
    openvsxVerify,
    "seq 1 20",
    "Open VSX bounded delayed indexing",
    failures,
  );
  expectIncludes(
    openvsxVerify,
    '--compare-content "$VSIX_PATH" "$downloaded"',
    "Open VSX published payload verification",
    failures,
  );

  expect(
    !extension.includes("publish likely succeeded but indexing is delayed"),
    "post-publish verification must fail closed instead of masking missing registry versions",
    failures,
  );
  for (const required of [
    "if: github.ref == 'refs/heads/main'",
    "environment: release",
    "dopplerhq/secrets-fetch-action@451892f16195f9ac360e1a5bcbf0b5fd0e957534",
    "doppler-token: ${{ secrets.DOPPLER_TOKEN }}",
    'test "$DOPPLER_PROJECT" = "kicad-studio-kit"',
    'test "$DOPPLER_CONFIG" = "main"',
    'test -n "$RELEASE_PLEASE_TOKEN"',
  ]) {
    expectIncludes(
      releasePleaseWorkflow,
      required,
      "release-please Doppler policy",
      failures,
    );
  }
  expectIncludes(
    releasePleaseWorkflow,
    "token: ${{ steps.doppler_release.outputs.RELEASE_PLEASE_TOKEN }}",
    "release-please workflow",
    failures,
  );
  expectIncludes(
    releasePleaseWorkflow,
    "GITHUB_TOKEN: ${{ steps.doppler_release.outputs.RELEASE_PLEASE_TOKEN }}",
    "release-please workflow release-branch commit",
    failures,
  );
  expectIncludes(
    extension,
    "release:\n    types: [published]",
    "extension workflow",
    failures,
  );
  expect(
    !releasePleaseWorkflow.includes("gh workflow run publish-extension.yml"),
    "release-please workflow must rely on the authenticated release event and avoid a duplicate publish dispatch",
    failures,
  );
  expectIncludes(
    crossRepoCompatibility,
    "validateProtocolPayload",
    "cross-repo compatibility workflow",
    failures,
  );
  expectIncludes(
    crossRepoCompatibility,
    "version('kicad-mcp-pro')",
    "cross-repo compatibility workflow",
    failures,
  );
  expect(
    !crossRepoCompatibility.includes("import kicad_mcp_pro"),
    "cross-repo compatibility workflow must validate the PyPI distribution instead of assuming an import package name",
    failures,
  );
  expect(
    !crossRepoCompatibility.includes("pypi_version=not-found"),
    "cross-repo compatibility workflow must fail when PyPI smoke validation fails",
    failures,
  );
  expect(
    !crossRepoCompatibility.includes("2>&1 || true"),
    "cross-repo compatibility workflow must not mask published artifact failures",
    failures,
  );
}

function checkDocs(failures) {
  const release = read(files.docsRelease);
  const publishing = read(files.docsPublishing);
  for (const surface of ["VSIX", "provenance.json"]) {
    expectIncludes(release, surface, "release docs", failures);
  }
  for (const registry of ["Visual Studio Marketplace", "Open VSX"]) {
    expectIncludes(publishing, registry, "publishing docs", failures);
  }
  expectIncludes(
    publishing,
    "Rollback and re-publish policy",
    "publishing docs",
    failures,
  );
  expectIncludes(publishing, "Trusted Publishing", "publishing docs", failures);
  expectIncludes(publishing, "--oidc", "publishing docs", failures);
  expectIncludes(publishing, "id-token: write", "publishing docs", failures);
}

const failures = [];
checkPackageNames(failures);
checkExtensionOidcTooling(failures);
checkReleaseAssets(failures);
checkWorkflowEvidence(failures);
checkDocs(failures);

if (failures.length > 0) {
  console.error("Release provenance check failed:");
  for (const failure of failures) console.error(`- ${failure}`);
  exit(1);
}

console.log("Release provenance check passed.");
