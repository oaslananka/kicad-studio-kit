#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";

const SCRIPT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_ROOT, "..");
const MINIMUM_RELEASE_AGE_MINUTES = 10080;
const ALLOWED_MINIMUM_RELEASE_AGE_EXCLUDES = [
  "tmp@0.2.7",
  "nanoid@3.3.18",
  "pnpm@11.11.0",
  "source-map-js@1.2.2",
  "handlebars@4.7.10",
  "follow-redirects@1.16.2",
  "vite@6.4.5",
  "markdown-it@14.3.3",
  "ip-address@10.7.4",
  "fast-uri@3.1.9",
  "serialize-javascript@7.1.3",
  "qs@6.16.1",
  "path-scurry@3.0.0",
  "tar@8.2.2",
  "glob@14.0.9",
  "minimatch@11.0.25",
  "@isaacs/nonrecursive-glob-match@1.1.13",
];
const ALLOWED_TRUST_POLICY_EXCLUDES = [
  "@octokit/endpoint@9.0.6",
  "chokidar@4.0.3",
];
// Reviewed exact pins. When Renovate bumps one, update it here and in the test in
// the same pull request. Do not automate that edit: a bump would approve itself.
const REQUIRED_SECURITY_OVERRIDES = Object.freeze({
  // GHSA-rfgr-cjwv-66j6: upgrade each affected major without crossing majors.
  "semver@>=5.0.0 <5.7.3": "5.7.3",
  "semver@>=6.0.0 <6.3.2": "6.3.2",
  "semver@>=7.0.0 <7.8.6": "7.8.6",
  // GHSA-wp8c-jm64-5g84 (CVE-2026-133245): patch parse5 DoS in packaging tooling.
  "parse5@>=7.0.0 <8.1.1": "8.1.1",
  // GHSA-6746-99mh-37fc: patch axios in docs tooling.
  "axios@>=1.7.6 <1.21.0": "1.22.0",
  // GHSA-mc5p-3gj7-h877: patch es-toolkit in commitlint tooling.
  "es-toolkit@>=1.26.0 <1.53.1": "1.53.1",
  // GHSA-42h4-gpjh-8xhf (+4 medium): patch domutils in Release Please dev chain.
  "css-select@5.2.2>domutils": "4.1.0",
  // GHSA-gcqx-w48m-w2h4: Jest-config only; latest deepmerge has no fix.
  "jest-config>deepmerge": "4.1.2",
  "brace-expansion@2.1.1": "2.1.7",
  "brace-expansion@5.0.6": "5.0.12",
  "brace-expansion@5.0.7": "5.0.12",
  "postcss@8.5.15": "8.5.28",
  "nanoid@3.3.16": "3.3.19",
  "nanoid@3.3.17": "3.3.19",
  "js-yaml": "4.3.3",
  "@xmldom/xmldom": "0.9.12",
  tar: "8.2.2",
  "cross-spawn": "7.1.2",
  terser: "5.51.4",
  "fast-uri": "3.1.9",
  "linkify-it": "5.0.2",
  undici: "7.30.1",
  "mocha>serialize-javascript": "7.1.3",
  qs: "6.16.1",
  glob: "14.0.9",
  "minimatch@9.0.9": "11.0.25",
  "minimatch@10.2.6": "11.0.25",
  "glob>minimatch": "11.0.25",
  "@azure/msal-node": "7.1.0",
  zod: "4.6.7",
  "@vitest/mocker": "4.1.12",
  "follow-redirects": "1.16.2",
  vite: "6.4.6",
  "markdown-it": "14.3.3",
});
const SUPPLY_CHAIN_CI_COMMAND = "corepack pnpm run check:supply-chain";
const FORBIDDEN_PNPM_SETTINGS = [
  "minimumReleaseAge",
  "minimumReleaseAgeExclude",
  "blockExoticSubdeps",
  "trustPolicy",
  "trustPolicyExclude",
  "trustLockfile",
];

function readText(repoRoot, relativePath, errors, { optional = false } = {}) {
  const filePath = path.join(repoRoot, relativePath);
  if (optional && !existsSync(filePath)) {
    return "";
  }
  try {
    return readFileSync(filePath, "utf8");
  } catch (error) {
    errors.push(`Missing ${relativePath}: ${error.message}`);
    return "";
  }
}

function readJson(repoRoot, relativePath, errors) {
  const text = readText(repoRoot, relativePath, errors);
  try {
    return JSON.parse(text);
  } catch (error) {
    errors.push(`${relativePath} must be strict JSON: ${error.message}`);
    return null;
  }
}

function readYaml(repoRoot, relativePath, errors) {
  const text = readText(repoRoot, relativePath, errors);
  try {
    return parse(text);
  } catch (error) {
    errors.push(`${relativePath} must be valid YAML: ${error.message}`);
    return null;
  }
}

function assertCondition(errors, condition, message) {
  if (!condition) {
    errors.push(message);
  }
}

function validateWorkspace(errors, workspace) {
  assertCondition(
    errors,
    workspace?.minimumReleaseAge === MINIMUM_RELEASE_AGE_MINUTES,
    "pnpm-workspace.yaml must set minimumReleaseAge: 10080",
  );
  assertCondition(
    errors,
    workspace?.trustPolicy === "no-downgrade",
    "pnpm-workspace.yaml must set trustPolicy: no-downgrade",
  );
  assertCondition(
    errors,
    workspace?.blockExoticSubdeps === true,
    "pnpm-workspace.yaml must set blockExoticSubdeps: true",
  );
  assertCondition(
    errors,
    workspace?.trustLockfile !== true,
    "pnpm-workspace.yaml must not enable trustLockfile for public PR CI",
  );
  const auditIgnores = workspace?.auditConfig?.ignoreGhsas;
  assertCondition(
    errors,
    auditIgnores === undefined || sameStringList(auditIgnores, []),
    "pnpm-workspace.yaml auditConfig.ignoreGhsas must be empty; use patched upstream releases instead of suppressing active advisories",
  );
  assertCondition(
    errors,
    sameStringList(
      workspace?.minimumReleaseAgeExclude,
      ALLOWED_MINIMUM_RELEASE_AGE_EXCLUDES,
    ),
    `pnpm-workspace.yaml minimumReleaseAgeExclude must be limited to version-scoped security exceptions: ${ALLOWED_MINIMUM_RELEASE_AGE_EXCLUDES.join(", ")}`,
  );
  assertCondition(
    errors,
    sameStringList(
      workspace?.trustPolicyExclude,
      ALLOWED_TRUST_POLICY_EXCLUDES,
    ),
    `pnpm-workspace.yaml trustPolicyExclude must be limited to reviewed version-scoped exceptions: ${ALLOWED_TRUST_POLICY_EXCLUDES.join(", ")}`,
  );
  for (const [selector, version] of Object.entries(
    REQUIRED_SECURITY_OVERRIDES,
  )) {
    assertCondition(
      errors,
      workspace?.overrides?.[selector] === version,
      `pnpm-workspace.yaml overrides must pin ${selector} to ${version}`,
    );
  }
}

function validatePackageJson(errors, packageJson) {
  assertCondition(
    errors,
    /^pnpm@11\./u.test(packageJson?.packageManager ?? ""),
    "package.json packageManager must pin pnpm 11.x",
  );
  assertCondition(
    errors,
    packageJson?.engines?.pnpm === ">=11.11.0 <12",
    "package.json engines.pnpm must stay on the supported pnpm 11 range",
  );
  for (const setting of FORBIDDEN_PNPM_SETTINGS) {
    assertCondition(
      errors,
      packageJson?.pnpm?.[setting] === undefined,
      `package.json must not define pnpm.${setting}; use pnpm-workspace.yaml`,
    );
  }
}

function validateRenovate(errors, renovate) {
  assertCondition(
    errors,
    renovate?.minimumReleaseAge === "7 days",
    'renovate.json must set top-level minimumReleaseAge to "7 days"',
  );
  assertCondition(
    errors,
    renovate?.internalChecksFilter === "strict",
    'renovate.json must set internalChecksFilter to "strict"',
  );
  assertCondition(
    errors,
    renovate?.minimumReleaseAgeBehaviour === "timestamp-required",
    'renovate.json must set minimumReleaseAgeBehaviour to "timestamp-required"',
  );
  const packageRules = Array.isArray(renovate?.packageRules)
    ? renovate.packageRules
    : [];
  // The monthly major lane has its own 14-day age; only npm datasource
  // rules must mirror pnpm's seven-day maturity gate.
  const maturityRules = packageRules.filter(
    (rule) =>
      typeof rule === "object" &&
      rule !== null &&
      Object.hasOwn(rule, "minimumReleaseAge") &&
      Array.isArray(rule.matchDatasources) &&
      rule.matchDatasources.includes("npm"),
  );
  const hasCanonicalNpmRule =
    maturityRules.length === 1 &&
    sameStringList(maturityRules[0]?.matchDatasources, ["npm"]) &&
    maturityRules[0]?.minimumReleaseAge === "7 days" &&
    maturityRules[0]?.internalChecksFilter === "strict" &&
    maturityRules[0]?.minimumReleaseAgeBehaviour === "timestamp-required";
  assertCondition(
    errors,
    hasCanonicalNpmRule,
    'renovate.json must define one npm package rule with minimumReleaseAge "7 days", internalChecksFilter "strict", and minimumReleaseAgeBehaviour "timestamp-required"',
  );
}

function validateNpmrc(errors, npmrc) {
  for (const setting of FORBIDDEN_PNPM_SETTINGS) {
    assertCondition(
      errors,
      !new RegExp(`^\\s*${setting}\\s*=`, "imu").test(npmrc),
      `.npmrc must not define ${setting}; pnpm 11 reads it from pnpm-workspace.yaml`,
    );
  }
}

function validateSecurityWorkflow(errors, workflow) {
  for (const phrase of [
    "pull_request:",
    "schedule:",
    "node --test scripts/verify-picomatch-mitigation.test.mjs",
    "node scripts/verify-picomatch-mitigation.mjs --audit",
  ]) {
    assertCondition(
      errors,
      workflow.includes(phrase),
      `security.yml must include ${phrase}`,
    );
  }
}

// Renovate bumps overrides without touching the reviewed pins above, so this
// checker has to run in a job that the required status check depends on.
function validateRequiredCiGate(errors, workflow) {
  const metadata = workflow?.jobs?.metadata;
  const runsCheck = (metadata?.steps ?? []).some(
    (step) =>
      step?.run === SUPPLY_CHAIN_CI_COMMAND &&
      step.if === undefined &&
      step["continue-on-error"] === undefined,
  );
  assertCondition(
    errors,
    runsCheck && metadata["continue-on-error"] === undefined,
    `ci.yml metadata job must run ${SUPPLY_CHAIN_CI_COMMAND} as a blocking, unconditional step`,
  );
  assertCondition(
    errors,
    [workflow?.jobs?.required?.needs ?? []].flat().includes("metadata"),
    "ci.yml required job must depend on the metadata job",
  );
}

function validateWorkflowPackageManagers(errors, repoRoot) {
  const directory = ".github/workflows";
  let workflows;
  try {
    workflows = readdirSync(path.join(repoRoot, directory)).filter((file) =>
      /\.ya?ml$/u.test(file),
    );
  } catch (error) {
    errors.push("Cannot read " + directory + ": " + error.message);
    return;
  }
  for (const file of workflows.sort((left, right) =>
    left.localeCompare(right, "en"),
  )) {
    const relative = directory + "/" + file;
    const workflow = readText(repoRoot, relative, errors);
    const activeLines = workflow
      .split(/\r?\n/u)
      .filter((line) => !/^\s*#/u.test(line));
    assertCondition(
      errors,
      !activeLines.some((line) =>
        /\bcorepack\s+(?:prepare\s+pnpm@|install\s+(?:-g|--global)\s+pnpm@)/u.test(
          line,
        ),
      ),
      relative +
        " must use the project packageManager pin, not a hard-coded Corepack pnpm activation",
    );
    assertCondition(
      errors,
      !activeLines.some((line) =>
        /^\s*(?:pnpm|npm)_config_pm_on_fail\s*:\s*["\x27]?(?:ignore|warn)\b/iu.test(
          line,
        ),
      ),
      relative + " must not suppress pnpm packageManager version mismatches",
    );
  }
}

function sameStringList(actual, expected) {
  if (!Array.isArray(actual) || actual.length !== expected.length) {
    return false;
  }
  return expected.every((value, index) => actual[index] === value);
}

function validateWorkspacePackageManagers(
  errors,
  repoRoot,
  workspace,
  rootPackage,
) {
  const expectedPackageManager = rootPackage?.packageManager;
  if (!expectedPackageManager) {
    errors.push("Root package.json missing packageManager");
    return;
  }
  const workspacePackages = Array.isArray(workspace?.packages)
    ? workspace.packages
    : [];
  for (const pkgPath of workspacePackages) {
    const fullPath = path.join(repoRoot, pkgPath, "package.json");
    if (!existsSync(fullPath)) {
      errors.push(`Workspace package missing package.json: ${pkgPath}`);
      continue;
    }
    const pkgJson = readJson(repoRoot, pkgPath + "/package.json", errors);
    if (!pkgJson) continue;
    if (pkgJson.packageManager !== expectedPackageManager) {
      errors.push(
        `Workspace package ${pkgPath} packageManager (${pkgJson.packageManager}) must match root packageManager (${expectedPackageManager})`,
      );
    }
  }
}

export function validatePnpmSupplyChain(repoRoot = DEFAULT_REPO_ROOT) {
  const errors = [];
  const workspace = readYaml(repoRoot, "pnpm-workspace.yaml", errors);
  const rootPackage = readJson(repoRoot, "package.json", errors);
  const renovate = readJson(repoRoot, "renovate.json", errors);
  const npmrc = readText(repoRoot, ".npmrc", errors, { optional: true });
  const securityWorkflow = readText(
    repoRoot,
    ".github/workflows/security.yml",
    errors,
  );
  const ciWorkflow = readYaml(repoRoot, ".github/workflows/ci.yml", errors);
  validateWorkspace(errors, workspace);
  validatePackageJson(errors, rootPackage);
  validateWorkspacePackageManagers(errors, repoRoot, workspace, rootPackage);
  validateRenovate(errors, renovate);
  validateNpmrc(errors, npmrc);
  validateSecurityWorkflow(errors, securityWorkflow);
  validateRequiredCiGate(errors, ciWorkflow);
  validateWorkflowPackageManagers(errors, repoRoot);

  return errors;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const errors = validatePnpmSupplyChain();
  if (errors.length > 0) {
    console.error("pnpm supply-chain check failed:");
    for (const error of errors) {
      console.error(`- ${error}`);
    }
    process.exitCode = 1;
  } else {
    console.log("pnpm supply-chain check passed.");
  }
}
