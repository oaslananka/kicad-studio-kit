import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parse as parseYaml } from "yaml";
import { validatePublishedBoardReadyOpsFindingsSchema } from "./verify-published-boardreadyops-schema.mjs";

import {
  validateCompatibilityAxes,
  validateCompatibilityContract,
  validateEmbeddedExtensionCompatibilityMatrix,
  validateKiCadPatchBaseline,
  validateMcpProtocolActivation,
} from "./check-compatibility-contract.mjs";

const compatibility = parseYaml(fs.readFileSync("compatibility.yaml", "utf8"));
const extensionPackage = JSON.parse(
  fs.readFileSync("apps/vscode-extension/package.json", "utf8"),
);
const matrixSource = fs.readFileSync(
  "apps/vscode-extension/src/mcp/compatibilityMatrix.ts",
  "utf8",
);
const protocolRegistrySource = fs.readFileSync(
  "apps/vscode-extension/src/mcp/protocol/protocolAdapterRegistry.ts",
  "utf8",
);
const protocolUpgradeAdrSource = fs.readFileSync(
  "docs/adr/0008-mcp-2026-07-28-protocol-upgrade.md",
  "utf8",
);
const adrIndexSource = fs.readFileSync("docs/adr/README.md", "utf8");

function validateRepositoryMcpActivation(overrides = {}) {
  return validateMcpProtocolActivation({
    compatibility,
    repoRoot: process.cwd(),
    registrySource: protocolRegistrySource,
    adrSource: protocolUpgradeAdrSource,
    adrIndexSource,
    ...overrides,
  });
}

test("embedded extension compatibility matrix matches compatibility metadata", () => {
  assert.deepEqual(
    validateEmbeddedExtensionCompatibilityMatrix({
      compatibility,
      extensionPackage,
      matrixSource,
    }),
    [],
  );
});

test("embedded extension compatibility matrix rejects product-version drift", () => {
  // Inject drift relative to the current authoritative version so this test
  // never needs a manual bump on release (the kicadStudio version equals
  // extensionPackage.version and is the first `version: '...'` in the matrix).
  const driftedSource = matrixSource.replace(
    `version: '${extensionPackage.version}'`,
    "version: '0.0.0'",
  );
  assert.notEqual(
    driftedSource,
    matrixSource,
    "drift fixture must actually mutate the matrix source",
  );

  assert.match(
    validateEmbeddedExtensionCompatibilityMatrix({
      compatibility,
      extensionPackage,
      matrixSource: driftedSource,
    }).join("\n"),
    /kicadStudioVersion/u,
  );
});

test("#621 embedded support axes reject BoardReadyOps required-range drift", () => {
  const driftedSource = matrixSource.replace(
    "required: '>=1.2.0 <2.0.0'",
    "required: '>=1.3.0 <2.0.0'",
  );
  assert.notEqual(driftedSource, matrixSource);
  assert.match(
    validateEmbeddedExtensionCompatibilityMatrix({
      compatibility,
      extensionPackage,
      matrixSource: driftedSource,
    }).join("\n"),
    /boardReadyOpsRequired/u,
  );
});

test("#621 embedded support axes reject BoardReadyOps contract drift", () => {
  const testedVersion =
    compatibility.supportAxes.boardReadyOps.testedAgainst.version;
  const driftedSource = matrixSource.replace(
    "testedAgainst: '" + testedVersion + "'",
    "testedAgainst: '0.0.0'",
  );
  assert.notEqual(driftedSource, matrixSource);
  assert.match(
    validateEmbeddedExtensionCompatibilityMatrix({
      compatibility,
      extensionPackage,
      matrixSource: driftedSource,
    }).join("\n"),
    /boardReadyOpsTestedAgainst/u,
  );
});

test("#623 BoardReadyOps support-matrix evidence matches compatibility metadata", () => {
  const supportMatrix = fs.readFileSync("docs/support-matrix.md", "utf8");
  const testedVersion =
    compatibility.supportAxes.boardReadyOps.testedAgainst.version;
  const documentedVersion = supportMatrix.match(
    /\|\s*BoardReadyOps\s*\|[^\n]*tested against npm `([^`]+)`/u,
  )?.[1];

  assert.equal(documentedVersion, testedVersion);
});

test("#1004 published and verified KiCad versions remain in one valid runtime table", () => {
  const supportMatrix = fs.readFileSync("docs/support-matrix.md", "utf8");
  const runtimeSection = supportMatrix
    .split("### Runtime Baseline\n")[1]
    ?.split("\n### KiCad Support")[0]
    ?.trimStart();

  assert.ok(runtimeSection, "generated runtime baseline section must exist");
  assert.match(
    runtimeSection,
    /^\| Runtime \| Policy \|\n\| --- \| --- \|\n(?:\|[^\n]+\|\n)+\nLatest published release:/u,
  );
  assert.match(runtimeSection, /^\| Published stable \| `10\.0\.9` \|$/mu);
  assert.match(runtimeSection, /^\| Verified baseline \| `10\.0\.7` \|$/mu);
});

test("Marketplace MCP requirement matches the canonical supported server range", () => {
  const marketplace = fs.readFileSync(
    "apps/vscode-extension/MARKETPLACE.md",
    "utf8",
  );
  const advertised = marketplace.match(
    /^- Optional MCP integration: kicad-mcp-pro (.+)$/mu,
  )?.[1];

  assert.equal(advertised, compatibility.supportAxes.mcpServer.required);
  assert.equal(advertised, compatibility.supportAxes.mcpServer.recommended);
});

test("#722 published MCP tested-pair evidence stays synchronized across docs and PyPI", () => {
  const mcpServer = compatibility.supportAxes.mcpServer;
  const publishedVersion = mcpServer.testedAgainst.version;
  const supportMatrix = fs.readFileSync("docs/support-matrix.md", "utf8");
  const documentedVersion = supportMatrix.match(
    /\|\s*MCP server product\s*\|[^\n]*tested against published `kicad-mcp-pro` `([^`]+)`/u,
  )?.[1];

  assert.equal(documentedVersion, publishedVersion);
  assert.equal(
    mcpServer.testedAgainst.source,
    `https://pypi.org/project/kicad-mcp-pro/${publishedVersion}/`,
  );
});

test("#845 real-pair workflow pins the published MCP tested-against version", () => {
  const ci = fs.readFileSync(".github/workflows/ci.yml", "utf8");
  const actual = [
    ...ci.matchAll(/REAL_SERVER_PYPI_VERSION:\s*(\d+\.\d+\.\d+)/gu),
  ].map((match) => match[1]);
  const expected = compatibility.supportAxes.mcpServer.testedAgainst.version;
  assert.deepEqual(actual, [expected, expected, expected]);
});

test("repository compatibility contract validates current state", () => {
  assert.deepEqual(validateCompatibilityContract(), []);
});

test("#621 support axes are independent, complete, and internally consistent", () => {
  assert.deepEqual(validateCompatibilityAxes({ compatibility }), []);
});

test("#621 rejects a missing product support axis", () => {
  const drifted = structuredClone(compatibility);
  delete drifted.supportAxes.mcpServer;

  assert.match(
    validateCompatibilityAxes({ compatibility: drifted }).join("\n"),
    /supportAxes\.mcpServer/u,
  );
});

test("#621 rejects contradictory Studio CLI lifecycle claims", () => {
  const drifted = structuredClone(compatibility);
  drifted.supportAxes.studioCli.kicad.stable = ["9.x"];

  assert.match(
    validateCompatibilityAxes({ compatibility: drifted }).join("\n"),
    /studioCli.*stable.*kicad\.primary/iu,
  );
});

test("#621 rejects stale published kicad-mcp-pro tested-pair evidence", () => {
  assert.match(
    validateCompatibilityAxes({
      compatibility,
      publishedArtifacts: { mcpServerVersion: "99.0.0" },
    }).join("\n"),
    /mcpServer.*testedAgainst.*99\.0\.0/iu,
  );
});

test("#621 rejects stale published BoardReadyOps contract evidence", () => {
  assert.match(
    validateCompatibilityAxes({
      compatibility,
      publishedArtifacts: { boardReadyOpsVersion: "99.0.0" },
    }).join("\n"),
    /boardReadyOps.*outside supported range/iu,
  );
});

test("#962 newly published compatible BoardReadyOps does not erase accepted testedAgainst evidence", () => {
  const accepted =
    compatibility.supportAxes.boardReadyOps.testedAgainst.version;
  const latest = `${accepted.split(".")[0]}.${Number(accepted.split(".")[1]) + 1}.0`;
  assert.notEqual(
    latest,
    accepted,
    "fixture must represent an independent newer release",
  );
  assert.deepEqual(
    validateCompatibilityAxes({
      compatibility,
      publishedArtifacts: { boardReadyOpsVersion: latest },
    }),
    [],
  );
  assert.equal(
    compatibility.supportAxes.boardReadyOps.testedAgainst.version,
    accepted,
  );
});

test("#962 rejects published BoardReadyOps rollback and unsupported or invalid versions", () => {
  for (const [latest, expected] of [
    ["1.70.0", /boardReadyOps.*older than.*testedAgainst/iu],
    ["2.0.0", /boardReadyOps.*outside.*supported/iu],
    ["1.72.0-rc.1", /boardReadyOps.*stable/iu],
    ["garbage", /boardReadyOps.*stable/iu],
  ]) {
    assert.match(
      validateCompatibilityAxes({
        compatibility,
        publishedArtifacts: { boardReadyOpsVersion: latest },
      }).join("\n"),
      expected,
      latest,
    );
  }
});

test("#962 live BoardReadyOps canary verifies the exact published CLI and findings schema", () => {
  const workflow = parseYaml(
    fs.readFileSync(".github/workflows/cross-repo-compatibility.yml", "utf8"),
  );
  const steps = workflow.jobs.canary.steps;
  const canary = steps.find(
    (step) =>
      step.name === "Canary published BoardReadyOps CLI and findings schema",
  );
  assert.ok(canary, "the published BoardReadyOps schema smoke must run");
  assert.match(canary.run, /npm exec --yes --package=/u);
  assert.match(canary.run, /boardreadyops --version/u);
  assert.match(canary.run, /boardreadyops schema findings/u);
  assert.match(canary.run, /EXPECTED_SCHEMA_VERSION="\$expected_schema"/u);
  assert.match(canary.run, /compatibility.yaml/u);
  assert.match(
    canary.run,
    /node scripts\/verify-published-boardreadyops-schema\.mjs/u,
  );
  assert.match(canary.run, /boardreadyops schema findings/u);
  const verify = steps.find(
    (step) =>
      step.name ===
      "Run check:compatibility-contract (compatibility contract validation)",
  );
  assert.ok(verify, "the existing full compatibility gate is still required");
  assert.ok(steps.indexOf(canary) < steps.indexOf(verify));
});

test("#962 published findings schema verification requires canonical identity and version", () => {
  const version =
    compatibility.supportAxes.boardReadyOps.reports.findingsSchema;
  const schema = {
    $id:
      "https://github.com/oaslananka/boardreadyops/schemas/findings-v" +
      version +
      ".json",
    properties: { schemaVersion: { const: version } },
  };
  assert.deepEqual(
    validatePublishedBoardReadyOpsFindingsSchema(schema, version),
    [],
  );
  assert.match(
    validatePublishedBoardReadyOpsFindingsSchema(
      {
        ...schema,
        $id: "https://evil.invalid/findings-v" + version + ".json",
      },
      version,
    ).join("\n"),
    /schema ID differs/u,
  );
  assert.match(
    validatePublishedBoardReadyOpsFindingsSchema(
      {
        ...schema,
        properties: { schemaVersion: { const: 999 } },
      },
      version,
    ).join("\n"),
    /schema version differs/u,
  );
  assert.match(
    validatePublishedBoardReadyOpsFindingsSchema(null, version).join("\n"),
    /not a JSON object/u,
  );
});

test("#962 published schema verifier CLI passes the canonical schema and fails closed on drift", () => {
  const version =
    compatibility.supportAxes.boardReadyOps.reports.findingsSchema;
  const schema = {
    $id:
      "https://github.com/oaslananka/boardreadyops/schemas/findings-v" +
      version +
      ".json",
    properties: { schemaVersion: { const: version } },
  };
  const verifier = path.resolve(
    "scripts/verify-published-boardreadyops-schema.mjs",
  );
  const valid = spawnSync(process.execPath, [verifier], {
    encoding: "utf8",
    input: JSON.stringify(schema),
    env: { ...process.env, EXPECTED_SCHEMA_VERSION: String(version) },
    timeout: 10000,
  });
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /schema matches Studio v/u);

  const invalid = spawnSync(process.execPath, [verifier], {
    encoding: "utf8",
    input: JSON.stringify({
      ...schema,
      $id: "https://invalid.example/schema.json",
    }),
    env: { ...process.env, EXPECTED_SCHEMA_VERSION: String(version) },
    timeout: 10000,
  });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /schema ID differs from Studio contract/u);
});

test("#621 keeps protocol activation separate from product semver compatibility", () => {
  const drifted = structuredClone(compatibility);
  drifted.supportAxes.mcpProtocol.active = "2025-11-25";

  assert.match(
    validateCompatibilityAxes({ compatibility: drifted }).join("\n"),
    /mcpProtocol\.active.*mcp\.protocolVersion/u,
  );
});

test("#494 compatibility contract rejects malformed runtime policy metadata", () => {
  const malformed = structuredClone(compatibility);
  malformed.runtimePolicy.enforcement.vscode = "ignore";

  assert.match(
    validateCompatibilityContract({
      runtimePolicyCompatibility: malformed,
      runtimePolicyExtensionPackage: extensionPackage,
    }).join("\n"),
    /runtimePolicy\.enforcement\.vscode/u,
  );
});

test("latest published KiCad stable release is distinct from the full verified canary baseline", () => {
  assert.equal(compatibility.kicad.latestPublished, "10.0.9");
  assert.equal(
    compatibility.kicad.latestPublishedSources.releaseNotes,
    "https://www.kicad.org/blog/2026/12/KiCad-10.0.9-Release/",
  );
  assert.equal(
    compatibility.kicad.latestPublishedSources.releaseTag,
    "https://github.com/KiCad/kicad-source-mirror/releases/tag/10.0.9",
  );
  assert.equal(compatibility.kicad.latestVerified, "10.0.7");
  assert.equal(compatibility.kicad10FeatureParity.baseline, "10.0.7");
  assert.deepEqual(validateKiCadPatchBaseline({ compatibility }), []);
});

test("latest published stable metadata rejects older versions and mismatched upstream sources", () => {
  const older = structuredClone(compatibility);
  older.kicad.latestPublished = "10.0.6";
  older.kicad.latestPublishedSources.releaseNotes =
    "https://www.kicad.org/blog/2026/08/KiCad-10.0.6-Release/";
  older.kicad.latestPublishedSources.releaseTag =
    "https://github.com/KiCad/kicad-source-mirror/releases/tag/10.0.6";
  assert.match(
    validateKiCadPatchBaseline({ compatibility: older }).join("\n"),
    /latestPublished must not be older than kicad\.latestVerified/u,
  );

  const mismatched = structuredClone(compatibility);
  mismatched.kicad.latestPublishedSources.releaseTag =
    "https://github.com/KiCad/kicad-source-mirror/releases/tag/10.0.7";
  assert.match(
    validateKiCadPatchBaseline({ compatibility: mismatched }).join("\n"),
    /latestPublishedSources\.releaseTag/u,
  );
});

test("latest published release metadata rejects prereleases and untrusted release notes", () => {
  const prerelease = structuredClone(compatibility);
  prerelease.kicad.latestPublished = "10.0.10-rc1";
  prerelease.kicad.latestPublishedSources.releaseNotes =
    "https://www.kicad.org/blog/2026/12/KiCad-10.0.10-rc1/";
  prerelease.kicad.latestPublishedSources.releaseTag =
    "https://github.com/KiCad/kicad-source-mirror/releases/tag/10.0.10-rc1";
  assert.match(
    validateKiCadPatchBaseline({ compatibility: prerelease }).join("\n"),
    /latestPublished must be a stable major\.minor\.patch version/u,
  );

  const untrusted = structuredClone(compatibility);
  untrusted.kicad.latestPublishedSources.releaseNotes =
    "https://example.com/KiCad-10.0.8-Release/";
  assert.match(
    validateKiCadPatchBaseline({ compatibility: untrusted }).join("\n"),
    /latestPublishedSources\.releaseNotes/u,
  );
});

test("latest verified KiCad 10.0.7 patch has live canary evidence and no preview", () => {
  assert.equal(compatibility.kicad.latestVerified, "10.0.7");
  assert.equal(compatibility.kicad10FeatureParity.baseline, "10.0.7");
  assert.equal(
    compatibility.kicad10FeatureParity.sources.canaryEvidence,
    "docs/evidence/kicad-10-0-7/2026-10-20/summary.md",
  );
  assert.equal(compatibility.kicad.patchCanary, undefined);
  assert.deepEqual(validateKiCadPatchBaseline({ compatibility }), []);
});

test("#558 verified stable patches do not require an active prerelease canary", () => {
  const stableOnly = structuredClone(compatibility);
  delete stableOnly.kicad.patchCanary;

  assert.deepEqual(
    validateKiCadPatchBaseline({ compatibility: stableOnly }),
    [],
  );
});

test("#491 rejects stable parity drift", () => {
  const drifted = structuredClone(compatibility);
  drifted.kicad10FeatureParity.baseline = "10.0.3";

  assert.match(
    validateKiCadPatchBaseline({ compatibility: drifted }).join("\n"),
    /kicad10FeatureParity\.baseline must match kicad\.latestVerified/u,
  );
});

test("#491 keeps future patch release candidates non-blocking", () => {
  const blocking = structuredClone(compatibility);
  blocking.kicad.patchCanary = {
    version: "10.0.6-rc1",
    reportedVersion: "10.0.6",
    state: "preview",
    blocking: true,
    owner: "KiCad MCP Pro",
    ownerDocumentation: "https://oaslananka.github.io/kicad-mcp-pro/",
    releaseNotes:
      "https://www.kicad.org/blog/2026/08/KiCad-Version-10.0.6-Release-Candidate-1-Available/",
    evidence: "docs/evidence/kicad-10-0-5-rc1/2026-07-21/summary.md",
  };

  assert.match(
    validateKiCadPatchBaseline({ compatibility: blocking }).join("\n"),
    /kicad\.patchCanary must remain preview-only and non-blocking/u,
  );
});

test("#491 requires reviewable stable canary evidence", () => {
  const missingEvidence = structuredClone(compatibility);
  missingEvidence.kicad10FeatureParity.sources.canaryEvidence =
    "docs/evidence/missing.md";

  assert.match(
    validateKiCadPatchBaseline({ compatibility: missingEvidence }).join("\n"),
    /sources\.canaryEvidence must reference an existing file/u,
  );
});

test("#492 blocked MCP activation must refresh after the target release date", () => {
  const stale = structuredClone(compatibility);
  stale.mcp.protocolVersion = "2025-11-25";
  stale.mcp.nextProtocolVersion = "2026-07-28";
  stale.mcp.activation.state = "blocked";
  stale.mcp.activation.adr.status = "Proposed";
  stale.mcp.activation.reviewed = "2026-07-27";
  stale.mcp.activation.finalSpecification = null;

  const errors = validateRepositoryMcpActivation({
    compatibility: stale,
    today: "2026-09-04",
  }).join("\n");

  assert.match(errors, /reviewed.*target protocol release date/iu);
  assert.match(errors, /finalSpecification.*required.*target release date/iu);
});

test("#492 pre-release MCP review may remain blocked without final-spec evidence", () => {
  assert.deepEqual(
    validateRepositoryMcpActivation({ today: "2026-07-27" }),
    [],
  );
});

test("#492 current MCP evidence note counts as a compatibility docs update", () => {
  const errors = validateCompatibilityContract({
    changedFiles: [
      "compatibility.yaml",
      "docs/evidence/mcp-2026-07-28/2026-09-04-review.md",
    ],
  });
  assert.doesNotMatch(errors.join("\n"), /no matching docs update found/u);
});

test("#492 current MCP final-activation record remains blocked and valid", () => {
  assert.deepEqual(validateRepositoryMcpActivation(), []);
});

test("#492 rejects selecting the target protocol while final evidence is incomplete", () => {
  const activated = structuredClone(compatibility);
  activated.mcp.protocolVersion = activated.mcp.nextProtocolVersion;
  delete activated.mcp.nextProtocolVersion;
  activated.mcp.activation.state = "active";
  // Deliberately simulate an unreviewed activation record: the current
  // blocked record now contains factual published-artifact evidence.
  activated.mcp.activation.pythonSdk = null;
  activated.mcp.activation.protocolSchemas = null;
  activated.mcp.activation.serverArtifact = null;
  activated.mcp.activation.extensionAdapter = null;
  activated.mcp.activation.realPair = null;

  assert.match(
    validateMcpProtocolActivation({
      compatibility: activated,
      repoRoot: process.cwd(),
      registrySource:
        "export const SUPPORTED_MCP_PROTOCOL_VERSIONS = ['2026-07-28'];",
      adrSource: "Status: Proposed",
      adrIndexSource: "| 0008 | MCP | Proposed |",
    }).join("\n"),
    /finalSpecification|pythonSdk|protocolSchemas|serverArtifact|extensionAdapter|realPair/u,
  );
});

test("#777 recorded artifact evidence does not itself approve production activation", () => {
  const prematurelyActivated = structuredClone(compatibility);
  prematurelyActivated.mcp.protocolVersion = "2026-07-28";
  delete prematurelyActivated.mcp.nextProtocolVersion;
  prematurelyActivated.mcp.activation.state = "active";
  prematurelyActivated.mcp.activation.adr.status = "Proposed";

  const errors = validateMcpProtocolActivation({
    compatibility: prematurelyActivated,
    repoRoot: process.cwd(),
    registrySource:
      "export const SUPPORTED_MCP_PROTOCOL_VERSIONS = ['2025-11-25'];",
    adrSource: "Status: Proposed",
    adrIndexSource: "| 0008 | MCP | Proposed |",
  }).join("\n");
  assert.match(errors, /ADR 0008 must be Accepted/u);
  assert.match(
    errors,
    /supported-adapter registry must select the active target/u,
  );
  assert.doesNotMatch(
    errors,
    /pythonSdk|protocolSchemas|serverArtifact|realPair/u,
  );
});

test("#777 MCP 2026 activation rejects legacy server ranges and disjunctive bypasses", () => {
  const candidate = structuredClone(compatibility);
  candidate.mcp.protocolVersion = "2026-07-28";
  delete candidate.mcp.nextProtocolVersion;
  candidate.mcp.activation.state = "active";
  candidate.mcp.activation.adr.status = "Accepted";
  const registry =
    "export const SUPPORTED_MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2026-07-28'];";
  const validate = () =>
    validateMcpProtocolActivation({
      compatibility: candidate,
      repoRoot: process.cwd(),
      registrySource: registry,
      adrSource: "Status: Accepted",
      adrIndexSource: "| 0008 | MCP | Accepted |",
    });

  // Simulate the previous 2025 range: it includes releases never verified
  // for final 2026 protocol and must not pass this activation gate.
  candidate.products["kicad-studio"].compatibleMcpPro.required =
    ">=3.5.2 <5.0.0";
  candidate.products["kicad-studio"].compatibleMcpPro.recommended =
    ">=3.5.2 <5.0.0";
  candidate.supportAxes.mcpServer.required = ">=3.5.2 <5.0.0";
  candidate.supportAxes.mcpServer.recommended = ">=3.5.2 <5.0.0";
  let errors = validate();
  assert.ok(
    errors.some((error) =>
      error.includes("products.kicad-studio.compatibleMcpPro.required"),
    ),
  );
  assert.ok(
    errors.some((error) => error.includes("supportAxes.mcpServer.required")),
  );

  const valid = ">=4.3.0 <5.0.0";
  candidate.products["kicad-studio"].compatibleMcpPro.required = valid;
  candidate.products["kicad-studio"].compatibleMcpPro.recommended = valid;
  candidate.supportAxes.mcpServer.required = valid;
  candidate.supportAxes.mcpServer.recommended = valid;
  assert.deepEqual(
    validate(),
    [],
    "the reviewed published baseline qualifies for a later coordinated cutover",
  );

  // Disjunctions and seemingly strict lower-bound clauses must not hide
  // permissive legacy branches that accept an unsupported 2025-only peer.
  candidate.products["kicad-studio"].compatibleMcpPro.required =
    ">=4.3.0 <5.0.0 || >=3.5.2 <4.0.0";
  errors = validate();
  assert.match(errors.join("\n"), /exclude all older unverified servers/u);
  candidate.products["kicad-studio"].compatibleMcpPro.required = valid;

  // A range that excludes our signed/actually tested server also fails.
  candidate.supportAxes.mcpServer.recommended = ">=4.4.0 <5.0.0";
  errors = validate();
  assert.match(
    errors.join("\n"),
    /include the verified published server 4\.3\.0/u,
  );
  candidate.supportAxes.mcpServer.recommended = "not-a-range";
  errors = validate();
  assert.match(errors.join("\n"), /must be a valid semver range/u);

  // A forged older artifact cannot lower the known first-final release floor.
  candidate.supportAxes.mcpServer.recommended = valid;
  candidate.mcp.activation.serverArtifact.version = "4.0.0";
  candidate.mcp.activation.serverArtifact.source =
    "https://pypi.org/project/kicad-mcp-pro/4.0.0/";
  errors = validate();
  assert.match(errors.join("\n"), /first verified final MCP 2026 server/u);
});

test("#492 accepts activation only with stable published artifacts and accepted ADR evidence", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-activation-"));
  try {
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.mkdirSync(path.join(root, "evidence"), { recursive: true });
    fs.mkdirSync(path.join(root, "docs", "adr"), { recursive: true });
    fs.mkdirSync(
      path.join(root, "apps", "vscode-extension", "src", "mcp", "protocol"),
      { recursive: true },
    );
    fs.writeFileSync(
      path.join(root, "src", "mcp2026ProtocolAdapter.ts"),
      "export const MCP_2026_PROTOCOL_VERSION = '2026-07-28';\nexport const lifecycle = 'stateless-discovery';\n",
    );
    fs.writeFileSync(
      path.join(
        root,
        "apps",
        "vscode-extension",
        "src",
        "mcp",
        "protocol",
        "protocolAdapterRegistry.ts",
      ),
      "export const SUPPORTED_MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2026-07-28'];\n",
    );
    fs.writeFileSync(path.join(root, "evidence", "real-pair.md"), "passed\n");
    fs.writeFileSync(
      path.join(root, "evidence", "activation.md"),
      "reviewed\n",
    );
    fs.writeFileSync(
      path.join(root, "docs", "adr", "0008.md"),
      "# ADR 0008\n\nStatus: Accepted\n",
    );

    const activated = structuredClone(compatibility);
    activated.mcp.protocolVersion = "2026-07-28";
    delete activated.mcp.nextProtocolVersion;
    activated.products["kicad-studio"].compatibleMcpPro.required =
      ">=4.3.0 <5.0.0";
    activated.products["kicad-studio"].compatibleMcpPro.recommended =
      ">=4.3.0 <5.0.0";
    activated.supportAxes.mcpServer.required = ">=4.3.0 <5.0.0";
    activated.supportAxes.mcpServer.recommended = ">=4.3.0 <5.0.0";
    activated.mcp.activation = {
      targetProtocolVersion: "2026-07-28",
      state: "active",
      reviewed: "2026-07-28",
      evidenceNote: "evidence/activation.md",
      finalSpecification: {
        version: "2026-07-28",
        source:
          "https://github.com/modelcontextprotocol/modelcontextprotocol/releases/tag/2026-07-28",
      },
      pythonSdk: {
        package: "mcp",
        version: "2.0.0",
        source: "https://pypi.org/project/mcp/2.0.0/",
      },
      protocolSchemas: {
        package: "@oaslananka/kicad-protocol-schemas",
        version: "2.0.0",
        source:
          "https://www.npmjs.com/package/@oaslananka/kicad-protocol-schemas/v/2.0.0",
      },
      serverArtifact: {
        package: "kicad-mcp-pro",
        version: "4.3.0",
        protocolVersion: "2026-07-28",
        source: "https://pypi.org/project/kicad-mcp-pro/4.3.0/",
      },
      extensionAdapter: { path: "src/mcp2026ProtocolAdapter.ts" },
      realPair: { evidence: "evidence/real-pair.md" },
      adr: { path: "docs/adr/0008.md", status: "Accepted" },
    };

    assert.deepEqual(
      validateMcpProtocolActivation({
        compatibility: activated,
        repoRoot: root,
        adrSource: "# ADR 0008\n\nStatus: Accepted\n",
        adrIndexSource: "| 0008 | MCP | Accepted |",
      }),
      [],
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("#492 detects ADR status drift before final protocol activation", () => {
  const current = structuredClone(compatibility);
  current.mcp.activation.adr.status = "Proposed";

  assert.match(
    validateMcpProtocolActivation({
      compatibility: current,
      repoRoot: process.cwd(),
      registrySource: fs.readFileSync(
        "apps/vscode-extension/src/mcp/protocol/protocolAdapterRegistry.ts",
        "utf8",
      ),
      adrSource: "Status: Proposed",
      adrIndexSource: "| 0008 | MCP | Accepted |",
    }).join("\n"),
    /ADR 0008 index status must match/u,
  );
});

test("#492 rejects RC specification and prerelease SDK evidence for active protocol", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-prerelease-"));
  try {
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.mkdirSync(path.join(root, "evidence"), { recursive: true });
    fs.mkdirSync(path.join(root, "docs", "adr"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "src", "adapter.ts"),
      "export const version = '2026-07-28'; export const lifecycle = 'stateless-discovery';",
    );
    fs.writeFileSync(
      path.join(root, "evidence", "activation.md"),
      "reviewed\n",
    );
    fs.writeFileSync(path.join(root, "evidence", "real-pair.md"), "passed\n");
    fs.writeFileSync(
      path.join(root, "docs", "adr", "0008.md"),
      "Status: Accepted\n",
    );

    const activated = structuredClone(compatibility);
    activated.mcp.protocolVersion = "2026-07-28";
    delete activated.mcp.nextProtocolVersion;
    activated.mcp.activation = {
      targetProtocolVersion: "2026-07-28",
      state: "active",
      reviewed: "2026-07-28",
      evidenceNote: "evidence/activation.md",
      finalSpecification: {
        version: "2026-07-28",
        source:
          "https://github.com/modelcontextprotocol/modelcontextprotocol/releases/tag/2026-07-28-RC",
      },
      pythonSdk: {
        package: "mcp",
        version: "2.0.0b2",
        source: "https://pypi.org/project/mcp/2.0.0b2/",
      },
      protocolSchemas: {
        package: "@oaslananka/kicad-protocol-schemas",
        version: "2.0.0-rc.1",
        source:
          "https://www.npmjs.com/package/@oaslananka/kicad-protocol-schemas/v/2.0.0-rc.1",
      },
      serverArtifact: {
        package: "kicad-mcp-pro",
        version: "4.0.0rc1",
        protocolVersion: "2026-07-28",
        source: "https://pypi.org/project/kicad-mcp-pro/4.0.0rc1/",
      },
      extensionAdapter: { path: "src/adapter.ts" },
      realPair: { evidence: "evidence/real-pair.md" },
      adr: { path: "docs/adr/0008.md", status: "Accepted" },
    };

    const errors = validateMcpProtocolActivation({
      compatibility: activated,
      repoRoot: root,
      registrySource:
        "export const SUPPORTED_MCP_PROTOCOL_VERSIONS = ['2026-07-28'];",
      adrSource: "Status: Accepted",
      adrIndexSource: "| 0008 | MCP | Accepted |",
    }).join("\n");

    assert.match(errors, /official stable release/u);
    assert.match(errors, /pythonSdk\.version must be a stable/u);
    assert.match(errors, /protocolSchemas\.version must be a stable/u);
    assert.match(errors, /serverArtifact\.version must be a stable/u);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("#492 activation evidence paths cannot escape the repository", () => {
  const escaped = structuredClone(compatibility);
  escaped.mcp.activation.evidenceNote = "../../outside.md";

  assert.match(
    validateMcpProtocolActivation({
      compatibility: escaped,
      repoRoot: process.cwd(),
      registrySource: fs.readFileSync(
        "apps/vscode-extension/src/mcp/protocol/protocolAdapterRegistry.ts",
        "utf8",
      ),
      adrSource: "Status: Proposed",
      adrIndexSource: "| 0008 | MCP | Proposed |",
    }).join("\n"),
    /evidenceNote must remain inside the repository/u,
  );
});

test("#736 README MCP header and compatibility paragraph advertise the same range", () => {
  const readme = fs.readFileSync("apps/vscode-extension/README.md", "utf8");
  const summaryPattern = /^- Supported MCP server: `([^`]+)`\r?$/mu;
  const summary = readme.match(summaryPattern)?.[1];
  const section = readme.match(
    /^KiCad Studio [^\n]+ supports `([^`]+)` and was tested against/mu,
  )?.[1];
  assert.ok(summary, "README must retain the supported MCP server summary");
  assert.ok(section, "README must retain the MCP compatibility paragraph");
  assert.equal(
    summary,
    section,
    "MCP support summary must match compatibility contract text",
  );
  assert.equal(
    readme.replace(/\r?\n/gu, "\r\n").match(summaryPattern)?.[1],
    section,
    "CRLF checkouts must preserve the same MCP support summary",
  );
});
