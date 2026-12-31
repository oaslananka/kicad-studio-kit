import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { validatePnpmSupplyChain } from "./check-pnpm-supply-chain.mjs";

const CANONICAL_WORKSPACE = parseYaml(
  readFileSync(new URL("../pnpm-workspace.yaml", import.meta.url), "utf8"),
);
const MINIMUM_RELEASE_AGE_EXCLUDE_ERROR =
  "pnpm-workspace.yaml minimumReleaseAgeExclude must be limited to version-scoped security exceptions: tmp@0.2.7, nanoid@3.3.18, pnpm@11.11.0, source-map-js@1.2.2, handlebars@4.7.10, follow-redirects@1.16.2, vite@6.4.5, markdown-it@14.3.3, ip-address@10.7.4, fast-uri@3.1.9, serialize-javascript@7.1.3, qs@6.16.1, tar@8.2.2, glob@15.0.14, minimatch@11.0.25, @isaacs/nonrecursive-glob-match@1.1.13";

function workspaceFixture(mutate = () => {}) {
  const workspace = structuredClone(CANONICAL_WORKSPACE);
  mutate(workspace);
  return stringifyYaml(workspace);
}

const CI_GATE_ERROR =
  "ci.yml metadata job must run corepack pnpm run check:supply-chain as a blocking, unconditional step";

function ciFixture(mutate = () => {}) {
  const workflow = {
    jobs: {
      metadata: {
        steps: [{ run: "corepack pnpm run check:supply-chain" }],
      },
      required: { needs: ["ci-lanes", "metadata"] },
    },
  };
  mutate(workflow.jobs);
  return stringifyYaml(workflow);
}

function createFixture(overrides = {}) {
  const repoRoot = mkdtempSync(path.join(os.tmpdir(), "pnpm-supply-chain-"));
  mkdirSync(path.join(repoRoot, ".github/workflows"), { recursive: true });

  const workspacePackages = Array.isArray(overrides.workspacePackages)
    ? overrides.workspacePackages
    : [
        "apps/vscode-extension",
        "packages/kicad-fixtures",
        "packages/test-harness",
      ];

  for (const pkgPath of workspacePackages) {
    mkdirSync(path.join(repoRoot, pkgPath), { recursive: true });
    writeFileSync(
      path.join(repoRoot, pkgPath, "package.json"),
      JSON.stringify(
        overrides.workspacePackageJson ?? {
          packageManager: "pnpm@11.11.0",
          engines: { pnpm: ">=11.11.0 <12" },
        },
      ),
    );
  }

  writeFileSync(
    path.join(repoRoot, "pnpm-workspace.yaml"),
    overrides.workspace ?? workspaceFixture(),
  );
  writeFileSync(
    path.join(repoRoot, "package.json"),
    JSON.stringify(
      overrides.rootPackage ?? {
        packageManager: "pnpm@11.11.0",
        engines: { pnpm: ">=11.11.0 <12" },
      },
    ),
  );
  writeFileSync(
    path.join(repoRoot, "renovate.json"),
    JSON.stringify(
      overrides.renovate ?? {
        minimumReleaseAge: "7 days",
        internalChecksFilter: "strict",
        minimumReleaseAgeBehaviour: "timestamp-required",
        packageRules: [
          {
            matchDatasources: ["npm"],
            minimumReleaseAge: "7 days",
            internalChecksFilter: "strict",
            minimumReleaseAgeBehaviour: "timestamp-required",
          },
        ],
      },
    ),
  );
  writeFileSync(
    path.join(repoRoot, ".npmrc"),
    overrides.npmrc ?? "audit=true\n",
  );
  writeFileSync(
    path.join(repoRoot, ".github/workflows/ci.yml"),
    overrides.ciWorkflow ?? ciFixture(),
  );
  writeFileSync(
    path.join(repoRoot, ".github/workflows/security.yml"),
    overrides.securityWorkflow ??
      [
        "on:",
        "  pull_request:",
        "  schedule:",
        '    - cron: "23 3 * * 1"',
        "steps:",
        "  - run: node --test scripts/verify-picomatch-mitigation.test.mjs",
        "  - run: node scripts/verify-picomatch-mitigation.mjs --audit",
        "",
      ].join("\n"),
  );

  return repoRoot;
}

test("current repository keeps pnpm 11 supply-chain controls explicit", () => {
  assert.deepEqual(validatePnpmSupplyChain(), []);
});

test("fixture with expected supply-chain settings passes", () => {
  const repoRoot = createFixture();
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), []);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("CI package manager follows the manifest without mismatch suppression", () => {
  const repoRoot = createFixture();
  const workflow = path.join(repoRoot, ".github/workflows/package.yml");
  try {
    writeFileSync(
      workflow,
      "steps:\n  - run: corepack enable pnpm\n  - run: corepack install\n  - run: corepack pnpm install --frozen-lockfile\n# corepack prepare pnpm@11.6.0 --activate\n",
    );
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), []);
    writeFileSync(
      workflow,
      "env:\n  pnpm_config_pm_on_fail: ignore\nsteps:\n  - run: corepack prepare pnpm@11.6.0 --activate\n",
    );
    const expected = [
      ".github/workflows/package.yml must use the project packageManager pin, not a hard-coded Corepack pnpm activation",
      ".github/workflows/package.yml must not suppress pnpm packageManager version mismatches",
    ];
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), expected);
    writeFileSync(
      workflow,
      'env:\n  PNPM_CONFIG_PM_ON_FAIL: "warn"\nsteps:\n  - run: |\n      corepack install --global pnpm@11.6.0\n',
    );
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), expected);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("required security job cannot fall back to a raw unaudited patch exception", () => {
  const repoRoot = createFixture({
    securityWorkflow: [
      "on:",
      "  pull_request:",
      "  schedule:",
      "  - run: corepack pnpm audit --audit-level high",
    ].join("\n"),
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      "security.yml must include node --test scripts/verify-picomatch-mitigation.test.mjs",
      "security.yml must include node scripts/verify-picomatch-mitigation.mjs --audit",
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("workspace packageManager must match root packageManager", () => {
  const repoRoot = createFixture({
    rootPackage: {
      packageManager: "pnpm@11.28.3",
      engines: { pnpm: ">=11.11.0 <12" },
    },
    workspacePackageJson: {
      packageManager: "pnpm@11.11.0",
      engines: { pnpm: ">=11.11.0 <12" },
    },
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      "Workspace package apps/vscode-extension packageManager (pnpm@11.11.0) must match root packageManager (pnpm@11.28.3)",
      "Workspace package packages/kicad-fixtures packageManager (pnpm@11.11.0) must match root packageManager (pnpm@11.28.3)",
      "Workspace package packages/test-harness packageManager (pnpm@11.11.0) must match root packageManager (pnpm@11.28.3)",
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("workspace packageManager matches root passes validation", () => {
  const repoRoot = createFixture({
    rootPackage: {
      packageManager: "pnpm@11.28.3",
      engines: { pnpm: ">=11.11.0 <12" },
    },
    workspacePackageJson: {
      packageManager: "pnpm@11.28.3",
      engines: { pnpm: ">=11.11.0 <12" },
    },
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), []);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("mature PostCSS and tar releases cannot remain age exceptions", () => {
  const repoRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      workspace.minimumReleaseAgeExclude.push("postcss@8.5.24", "tar@7.5.22");
    }),
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      MINIMUM_RELEASE_AGE_EXCLUDE_ERROR,
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("disabled pnpm supply-chain controls fail validation", () => {
  const repoRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      workspace.minimumReleaseAge = 0;
      workspace.trustPolicy = "off";
      workspace.minimumReleaseAgeExclude = ["tmp"];
      workspace.trustPolicyExclude = ["chokidar"];
      workspace.blockExoticSubdeps = false;
      workspace.trustLockfile = true;
    }),
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      "pnpm-workspace.yaml must set minimumReleaseAge: 10080",
      "pnpm-workspace.yaml must set trustPolicy: no-downgrade",
      "pnpm-workspace.yaml must set blockExoticSubdeps: true",
      "pnpm-workspace.yaml must not enable trustLockfile for public PR CI",
      MINIMUM_RELEASE_AGE_EXCLUDE_ERROR,
      "pnpm-workspace.yaml trustPolicyExclude must be limited to reviewed version-scoped exceptions: @octokit/endpoint@9.0.6, chokidar@4.0.3",
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("#542 Renovate and pnpm enforce the same strict seven-day npm maturity gate", () => {
  const repoRoot = createFixture({
    renovate: {
      minimumReleaseAge: "3 days",
      internalChecksFilter: "flexible",
      minimumReleaseAgeBehaviour: "timestamp-optional",
      packageRules: [
        {
          matchDatasources: ["npm"],
          minimumReleaseAge: "1 day",
        },
      ],
    },
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      'renovate.json must set top-level minimumReleaseAge to "7 days"',
      'renovate.json must set internalChecksFilter to "strict"',
      'renovate.json must set minimumReleaseAgeBehaviour to "timestamp-required"',
      'renovate.json must define one npm package rule with minimumReleaseAge "7 days", internalChecksFilter "strict", and minimumReleaseAgeBehaviour "timestamp-required"',
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test(".npmrc and package.json cannot carry ignored pnpm supply-chain settings", () => {
  const repoRoot = createFixture({
    npmrc:
      "minimumReleaseAge=0\ntrustPolicy=off\ntrustPolicyExclude=chokidar\n",
    rootPackage: {
      packageManager: "pnpm@11.11.0",
      engines: { pnpm: ">=11.11.0 <12" },
      pnpm: {
        blockExoticSubdeps: false,
        trustPolicy: "off",
        trustPolicyExclude: ["chokidar"],
      },
    },
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      "package.json must not define pnpm.blockExoticSubdeps; use pnpm-workspace.yaml",
      "package.json must not define pnpm.trustPolicy; use pnpm-workspace.yaml",
      "package.json must not define pnpm.trustPolicyExclude; use pnpm-workspace.yaml",
      ".npmrc must not define minimumReleaseAge; pnpm 11 reads it from pnpm-workspace.yaml",
      ".npmrc must not define trustPolicy; pnpm 11 reads it from pnpm-workspace.yaml",
      ".npmrc must not define trustPolicyExclude; pnpm 11 reads it from pnpm-workspace.yaml",
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("GHSA-gcqx-w48m-w2h4 Jest-only non-affected deepmerge pin is required", () => {
  for (const insecure of [undefined, "4.3.1"]) {
    const repoRoot = createFixture({
      workspace: workspaceFixture((workspace) => {
        if (insecure === undefined) {
          delete workspace.overrides["jest-config>deepmerge"];
        } else {
          workspace.overrides["jest-config>deepmerge"] = insecure;
        }
      }),
    });
    try {
      assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
        "pnpm-workspace.yaml overrides must pin jest-config>deepmerge to 4.1.2",
      ]);
    } finally {
      rmSync(repoRoot, { recursive: true, force: true });
    }
  }
});

test("requires fixed semver versions within each affected major", () => {
  const repoRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      workspace.overrides["semver@>=5.0.0 <5.7.3"] = "5.7.2";
      delete workspace.overrides["semver@>=6.0.0 <6.3.2"];
      workspace.overrides["semver@>=7.0.0 <7.8.6"] = "7.8.5";
    }),
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      "pnpm-workspace.yaml overrides must pin semver@>=5.0.0 <5.7.3 to 5.7.3",
      "pnpm-workspace.yaml overrides must pin semver@>=6.0.0 <6.3.2 to 6.3.2",
      "pnpm-workspace.yaml overrides must pin semver@>=7.0.0 <7.8.6 to 7.8.6",
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("lockfile resolves only patched SemVer releases within each major", () => {
  const lockfile = parseYaml(
    readFileSync(new URL("../pnpm-lock.yaml", import.meta.url), "utf8"),
  );
  for (const section of ["packages", "snapshots"]) {
    const resolved = Object.keys(lockfile[section] ?? {})
      .filter((key) => key.startsWith("semver@"))
      .map((key) => key.slice("semver@".length).split("(")[0]);
    assert.deepEqual([...new Set(resolved)].sort(), [
      "5.7.3",
      "6.3.2",
      "7.8.6",
    ]);
  }
});

test("#506 missing brace-expansion security overrides fail validation", () => {
  const repoRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      delete workspace.overrides["brace-expansion@2.1.1"];
      delete workspace.overrides["brace-expansion@5.0.6"];
      delete workspace.overrides["brace-expansion@5.0.7"];
      delete workspace.overrides["postcss@8.5.15"];
    }),
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      "pnpm-workspace.yaml overrides must pin brace-expansion@2.1.1 to 2.1.7",
      "pnpm-workspace.yaml overrides must pin brace-expansion@5.0.6 to 5.0.12",
      "pnpm-workspace.yaml overrides must pin brace-expansion@5.0.7 to 5.0.12",
      "pnpm-workspace.yaml overrides must pin postcss@8.5.15 to 8.5.28",
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("#506 stale js-yaml security override fails validation", () => {
  for (const stale of ["4.2.0", "4.3.2"]) {
    const repoRoot = createFixture({
      workspace: workspaceFixture((workspace) => {
        workspace.overrides["js-yaml"] = stale;
      }),
    });
    try {
      assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
        "pnpm-workspace.yaml overrides must pin js-yaml to 4.3.3",
      ]);
    } finally {
      rmSync(repoRoot, { recursive: true, force: true });
    }
  }
});

test("#506 stale tar security override fails validation", () => {
  const repoRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      workspace.overrides.tar = "8.2.1";
    }),
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      "pnpm-workspace.yaml overrides must pin tar to 8.2.2",
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("#508 newly disclosed transitive security fixes stay pinned", () => {
  const repoRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      workspace.overrides["fast-uri"] = "3.1.2";
      workspace.overrides["linkify-it"] = "5.0.1";
    }),
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      "pnpm-workspace.yaml overrides must pin fast-uri to 3.1.9",
      "pnpm-workspace.yaml overrides must pin linkify-it to 5.0.2",
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("GHSA-2v37-7h3g-55p8 nanoid fix stays pinned", () => {
  const repoRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      workspace.minimumReleaseAgeExclude =
        workspace.minimumReleaseAgeExclude.filter(
          (entry) => entry !== "nanoid@3.3.18",
        );
      delete workspace.overrides["nanoid@3.3.16"];
      delete workspace.overrides["nanoid@3.3.17"];
    }),
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      MINIMUM_RELEASE_AGE_EXCLUDE_ERROR,
      "pnpm-workspace.yaml overrides must pin nanoid@3.3.16 to 3.3.19",
      "pnpm-workspace.yaml overrides must pin nanoid@3.3.17 to 3.3.19",
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("#554 newly disclosed PostCSS and brace-expansion fixes stay pinned", () => {
  const repoRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      workspace.minimumReleaseAgeExclude = ["tmp@0.2.7"];
      workspace.overrides["brace-expansion@5.0.6"] = "5.0.7";
      delete workspace.overrides["brace-expansion@5.0.7"];
      delete workspace.overrides["postcss@8.5.15"];
    }),
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      MINIMUM_RELEASE_AGE_EXCLUDE_ERROR,
      "pnpm-workspace.yaml overrides must pin brace-expansion@5.0.6 to 5.0.12",
      "pnpm-workspace.yaml overrides must pin brace-expansion@5.0.7 to 5.0.12",
      "pnpm-workspace.yaml overrides must pin postcss@8.5.15 to 8.5.28",
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("#554 active advisory suppressions fail validation", () => {
  const repoRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      workspace.auditConfig = {
        ignoreGhsas: ["GHSA-mh99-v99m-4gvg"],
      };
    }),
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      "pnpm-workspace.yaml auditConfig.ignoreGhsas must be empty; use patched upstream releases instead of suppressing active advisories",
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("root package.json missing packageManager fails validation", () => {
  const repoRoot = createFixture({
    rootPackage: {
      engines: { pnpm: ">=11.11.0 <12" },
    },
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      "package.json packageManager must pin pnpm 11.x",
      "Root package.json missing packageManager",
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("workspace package missing package.json fails validation", () => {
  const repoRoot = createFixture({
    workspacePackages: ["packages/missing-package"],
    workspace: workspaceFixture((ws) => {
      ws.packages = ["packages/missing-package"];
    }),
  });
  rmSync(path.join(repoRoot, "packages/missing-package/package.json"));
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      "Workspace package missing package.json: packages/missing-package",
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("workspace package with malformed package.json fails validation", () => {
  const repoRoot = createFixture();
  writeFileSync(
    path.join(repoRoot, "packages/kicad-fixtures", "package.json"),
    "{ invalid json",
  );
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      "packages/kicad-fixtures/package.json must be strict JSON: Expected property name or '}' in JSON at position 2 (line 1 column 3)",
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("#554 patched brace-expansion 5 and minimatch 11 preserve API and bound output", () => {
  const pnpmRoot = path.resolve("node_modules/.pnpm");
  const require = createRequire(import.meta.url);
  const officialDirectory = readdirSync(pnpmRoot).find((entry) =>
    entry.startsWith("brace-expansion@5.1.6"),
  );
  assert.ok(
    officialDirectory,
    "expected patched brace-expansion 5.1.6 installation",
  );
  const { expand } = require(
    path.join(pnpmRoot, officialDirectory, "node_modules/brace-expansion"),
  );
  assert.equal(typeof expand, "function");
  assert.deepEqual(expand("{a,b}"), ["a", "b"]);

  const expanded = expand("{a,b}".repeat(1500), {
    max: 100,
    maxLength: 10_000,
  });
  const totalLength = expanded.reduce((sum, value) => sum + value.length, 0);
  assert.ok(expanded.length > 0);
  assert.ok(expanded.length <= 100);
  assert.ok(totalLength <= 10_000);

  const lockfile = parseYaml(
    readFileSync(new URL("../pnpm-lock.yaml", import.meta.url), "utf8"),
  );
  for (const section of ["packages", "snapshots"]) {
    const lockedPackages = Object.keys(lockfile[section] ?? {});
    assert.ok(
      !lockedPackages.some((name) =>
        /^minimatch@(9\.0\.9|10\.2\.6)$/u.test(name),
      ),
      `vulnerable minimatch in ${section}`,
    );
  }
  const minimatchDirectory = readdirSync(pnpmRoot).find((entry) =>
    entry.startsWith("minimatch@11.0.25"),
  );
  assert.ok(
    minimatchDirectory,
    "expected patched minimatch 11.0.25 installation",
  );
  const minimatchModule = require(
    path.join(pnpmRoot, minimatchDirectory, "node_modules/minimatch"),
  );
  assert.equal(minimatchModule.minimatch("src/a.js", "src/*.{js,ts}"), true);
  assert.equal(minimatchModule.minimatch("src/a.css", "src/*.{js,ts}"), false);
  assert.deepEqual(minimatchModule.braceExpand("a{b,c}d"), ["abd", "acd"]);
});

test("GHSA-g3hv-75wg-m249 pins both previously vulnerable minimatch majors", () => {
  const repoRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      delete workspace.overrides["minimatch@9.0.9"];
      workspace.overrides["minimatch@10.2.6"] = "10.2.6";
    }),
  });
  try {
    const errors = validatePnpmSupplyChain(repoRoot);
    assert.ok(
      errors.includes(
        "pnpm-workspace.yaml overrides must pin minimatch@9.0.9 to 11.0.25",
      ),
    );
    assert.ok(
      errors.includes(
        "pnpm-workspace.yaml overrides must pin minimatch@10.2.6 to 11.0.25",
      ),
    );
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("2026-10 security overrides are immutable until reviewed", () => {
  const repoRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      workspace.overrides["mocha>serialize-javascript"] = "7.1.2";
      workspace.overrides["@azure/msal-node"] = "6.0.1";
      workspace.overrides.zod = "4.6.5";
      workspace.overrides["@vitest/mocker"] = "4.1.11";
      workspace.overrides.undici = "7.30.0";
    }),
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      "pnpm-workspace.yaml overrides must pin undici to 7.30.1",
      "pnpm-workspace.yaml overrides must pin mocha>serialize-javascript to 7.1.3",
      "pnpm-workspace.yaml overrides must pin @azure/msal-node to 7.1.0",
      "pnpm-workspace.yaml overrides must pin zod to 4.6.7",
      "pnpm-workspace.yaml overrides must pin @vitest/mocker to 4.1.12",
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("2026-10 version-scoped exemptions must not become wildcard bypasses", () => {
  const repoRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      workspace.minimumReleaseAgeExclude.push("fast-uri");
    }),
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(repoRoot), [
      MINIMUM_RELEASE_AGE_EXCLUDE_ERROR,
    ]);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("December 2026 security overrides reject vulnerable cross-spawn, glob, minimatch and terser", () => {
  const repoRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      workspace.overrides["cross-spawn"] = "7.0.6";
      workspace.overrides.glob = "14.0.3";
      workspace.overrides.terser = "5.51.2";
      workspace.overrides["glob>minimatch"] = "11.0.24";
    }),
  });
  try {
    const errors = validatePnpmSupplyChain(repoRoot);
    for (const [name, version] of Object.entries({
      "cross-spawn": "7.1.2",
      glob: "15.0.14",
      terser: "5.51.4",
      "glob>minimatch": "11.0.25",
    })) {
      assert.ok(
        errors.includes(
          `pnpm-workspace.yaml overrides must pin ${name} to ${version}`,
        ),
      );
    }
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("December 2026 fixed security dependencies are the only resolved versions", () => {
  const lockfile = parseYaml(
    readFileSync(new URL("../pnpm-lock.yaml", import.meta.url), "utf8"),
  );
  const expected = {
    "cross-spawn": "7.1.2",
    domutils: "4.1.0",
    "es-toolkit": "1.53.1",
    tar: "8.2.2",
    glob: "15.0.14",
    "css-what": "8.1.0",
    "js-yaml": "4.3.3",
    minimatch: "11.0.25",
    parse5: "8.1.1",
    terser: "5.51.4",
  };
  for (const section of ["packages", "snapshots"]) {
    for (const [name, version] of Object.entries(expected)) {
      const versions = Object.keys(lockfile[section] ?? {})
        .filter((key) => key.startsWith(name + "@"))
        .map((key) => key.slice(name.length + 1).split("(")[0]);
      assert.ok(versions.length > 0, name + " missing from " + section);
      assert.deepEqual(
        [...new Set(versions)],
        [version],
        name + " in " + section,
      );
    }
  }
});

test("December 2026 upgraded tar and cross-spawn preserve basic consumer APIs", async () => {
  // Fixed paths intentionally exercise exactly the installed security pins.
  const require = createRequire(import.meta.url);
  const spawn = require("../node_modules/.pnpm/cross-spawn@7.1.2/node_modules/cross-spawn");
  const result = spawn.sync(
    process.execPath,
    ["-e", "process.stdout.write(process.argv[1])", "studio probe with spaces"],
    { encoding: "utf8", timeout: 5000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "studio probe with spaces");

  const tar = require("../node_modules/.pnpm/tar@8.2.2/node_modules/tar");
  const root = mkdtempSync(path.join(os.tmpdir(), "studio-tar-smoke-"));
  try {
    const source = path.join(root, "source");
    const output = path.join(root, "output");
    const archive = path.join(root, "probe.tar.gz");
    mkdirSync(source);
    mkdirSync(output);
    writeFileSync(path.join(source, "probe.txt"), "archive round trip");
    await tar.create({ cwd: source, file: archive, gzip: true }, ["probe.txt"]);
    await tar.extract({ cwd: output, file: archive });
    assert.equal(
      readFileSync(path.join(output, "probe.txt"), "utf8"),
      "archive round trip",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#1084 fixed css-what preserves the Release Please parser consumer", () => {
  const extensionRequire = createRequire(
    new URL("../apps/vscode-extension/package.json", import.meta.url),
  );
  const releaseRequire = createRequire(
    extensionRequire.resolve("release-please/package.json"),
  );
  const parserRequire = createRequire(
    releaseRequire.resolve("node-html-parser/package.json"),
  );
  const selectorRequire = createRequire(parserRequire.resolve("css-select"));
  assert.equal(selectorRequire("css-what/package.json").version, "8.1.0");
  const domutilsEntry = selectorRequire.resolve("domutils");
  const domutilsPkg = JSON.parse(
    readFileSync(
      path.resolve(path.dirname(domutilsEntry), "..", "package.json"),
      "utf8",
    ),
  );
  assert.equal(domutilsPkg.version, "4.1.0");

  const downgradedRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      workspace.overrides["css-select@5.2.2>domutils"] = "3.2.2";
    }),
  });
  const missingRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      delete workspace.overrides["css-select@5.2.2>domutils"];
    }),
  });
  try {
    const expectedMessage =
      "pnpm-workspace.yaml overrides must pin css-select@5.2.2>domutils to 4.1.0";
    assert.ok(
      validatePnpmSupplyChain(downgradedRoot).includes(expectedMessage),
    );
    assert.ok(validatePnpmSupplyChain(missingRoot).includes(expectedMessage));
  } finally {
    rmSync(downgradedRoot, { recursive: true, force: true });
    rmSync(missingRoot, { recursive: true, force: true });
  }

  const { parse } = releaseRequire("node-html-parser");
  const html = parse(
    '<details><summary>Test</summary><p class="note" data-kind="a">a</p><p class="note" data-kind="b">b</p></details>',
  );
  assert.equal(
    html.querySelectorAll('details > p.note:not([data-kind="b"])').length,
    1,
  );
  assert.equal(html.querySelector('p[data-kind="b"]').textContent, "b");
  assert.equal(html.getElementsByTagName("summary")[0].textContent, "Test");

  const { PullRequestBody } = releaseRequire(
    "./build/src/util/pull-request-body.js",
  );
  const { Version } = releaseRequire("./build/src/version.js");
  const body = new PullRequestBody(
    [
      {
        component: "extension",
        version: Version.parse("2.7.22"),
        notes: "## Fixes\n\n- Geometry",
      },
    ],
    { useComponents: true },
  );
  const parsed = PullRequestBody.parse(body.toString());
  assert.equal(parsed.releaseData[0].version.toString(), "2.7.22");
  assert.equal(parsed.releaseData[0].component, "extension");
  assert.match(parsed.releaseData[0].notes, /Geometry/u);
});

test("GHSA-wp8c-jm64-5g84 fixed parse5 protects packaging tooling from low-surrogate DoS", async () => {
  const downgradedRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      workspace.overrides["parse5@>=7.0.0 <8.1.1"] = "8.0.1";
    }),
  });
  const missingRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      delete workspace.overrides["parse5@>=7.0.0 <8.1.1"];
    }),
  });
  try {
    const expectedMessage =
      "pnpm-workspace.yaml overrides must pin parse5@>=7.0.0 <8.1.1 to 8.1.1";
    assert.ok(
      validatePnpmSupplyChain(downgradedRoot).includes(expectedMessage),
    );
    assert.ok(validatePnpmSupplyChain(missingRoot).includes(expectedMessage));
  } finally {
    rmSync(downgradedRoot, { recursive: true, force: true });
    rmSync(missingRoot, { recursive: true, force: true });
  }

  const extensionRequire = createRequire(
    new URL("../apps/vscode-extension/package.json", import.meta.url),
  );
  const vsceRequire = createRequire(
    extensionRequire.resolve("@vscode/vsce/package.json"),
  );
  const parse5Entry = vsceRequire.resolve("parse5");
  const parse5Pkg = JSON.parse(
    readFileSync(
      path.resolve(path.dirname(parse5Entry), "..", "package.json"),
      "utf8",
    ),
  );
  assert.equal(parse5Pkg.version, "8.1.1");

  const { parse, parseFragment } = await import(
    pathToFileURL(parse5Entry).href
  );
  assert.doesNotThrow(() => parse("\uDC00\uDC00"), RangeError);
  assert.doesNotThrow(() => parseFragment("\uDC00\uDC00"), RangeError);
  const doc = parse("<p>ok</p>");
  assert.equal(doc.nodeName, "#document");
  assert.ok(doc.childNodes.length > 0);
});

test("GHSA-6746-99mh-37fc and GHSA-mc5p-3gj7-h877 pin patched axios and es-toolkit in dev tooling", () => {
  const downgradedRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      workspace.overrides["axios@>=1.7.6 <1.21.0"] = "1.20.0";
      workspace.overrides["es-toolkit@>=1.26.0 <1.53.1"] = "1.52.0";
    }),
  });
  const missingRoot = createFixture({
    workspace: workspaceFixture((workspace) => {
      delete workspace.overrides["axios@>=1.7.6 <1.21.0"];
      delete workspace.overrides["es-toolkit@>=1.26.0 <1.53.1"];
    }),
  });
  try {
    const axiosMessage =
      "pnpm-workspace.yaml overrides must pin axios@>=1.7.6 <1.21.0 to 1.22.0";
    const esToolkitMessage =
      "pnpm-workspace.yaml overrides must pin es-toolkit@>=1.26.0 <1.53.1 to 1.53.1";
    for (const root of [downgradedRoot, missingRoot]) {
      const errors = validatePnpmSupplyChain(root);
      assert.ok(errors.includes(axiosMessage));
      assert.ok(errors.includes(esToolkitMessage));
    }
  } finally {
    rmSync(downgradedRoot, { recursive: true, force: true });
    rmSync(missingRoot, { recursive: true, force: true });
  }

  const lockfile = parseYaml(
    readFileSync(new URL("../pnpm-lock.yaml", import.meta.url), "utf8"),
  );
  for (const section of ["packages", "snapshots"]) {
    const axiosEntries = Object.keys(lockfile[section] ?? {}).filter((key) =>
      key.startsWith("axios@"),
    );
    assert.deepEqual(
      axiosEntries,
      [],
      "axios optional peer should stay absent from " + section,
    );
  }

  const rootRequire = createRequire(
    new URL("../package.json", import.meta.url),
  );
  const commitlintRequire = createRequire(
    rootRequire.resolve("@commitlint/cli/package.json"),
  );
  const commitlintLoadRequire = createRequire(
    commitlintRequire.resolve("@commitlint/load/package.json"),
  );
  assert.equal(
    commitlintLoadRequire("es-toolkit/package.json").version,
    "1.53.1",
  );
});

test("GHSA-w4g8-mp59-hhc3 and GHSA-ph72-6qx5-m2gq require glob 15.0.14 across manifest and lock paths", () => {
  assert.equal(CANONICAL_WORKSPACE.overrides.glob, "15.0.14");
  assert.ok(
    CANONICAL_WORKSPACE.minimumReleaseAgeExclude.includes("glob@15.0.14"),
  );
  assert.ok(
    !CANONICAL_WORKSPACE.minimumReleaseAgeExclude.includes("glob@14.0.9"),
  );
  assert.deepEqual(validatePnpmSupplyChain(), []);

  const lockfile = parseYaml(
    readFileSync(new URL("../pnpm-lock.yaml", import.meta.url), "utf8"),
  );
  for (const section of ["packages", "snapshots"]) {
    const globEntries = Object.keys(lockfile[section] ?? {}).filter((key) =>
      key.startsWith("glob@"),
    );
    assert.deepEqual(globEntries, ["glob@15.0.14"], section);
  }

  const resolvedVersions = new Set();
  for (const section of ["importers", "snapshots"]) {
    for (const entry of Object.values(lockfile[section] ?? {})) {
      for (const group of [
        "dependencies",
        "devDependencies",
        "optionalDependencies",
      ]) {
        if (entry?.[group]?.glob !== undefined) {
          resolvedVersions.add(entry[group].glob);
        }
      }
    }
  }
  assert.ok(resolvedVersions.size > 0);
  assert.deepEqual([...resolvedVersions], ["15.0.14"]);
});

test("glob 15.0.14 fixes CVE-2026-162268 and CVE-2026-162270 for Jest consumers", () => {
  const consumerRequire = createRequire(
    new URL(
      "../node_modules/.pnpm/test-exclude@8.0.0/node_modules/test-exclude/package.json",
      import.meta.url,
    ),
  );
  const globPkg = JSON.parse(
    readFileSync(consumerRequire.resolve("glob/package.json"), "utf8"),
  );
  assert.equal(globPkg.version, "15.0.14");
  assert.match(globPkg.engines.node, /20 \|\| >=22/u);

  const { globSync } = consumerRequire("glob");
  const root = mkdtempSync(path.join(os.tmpdir(), "studio-glob-smoke-"));
  try {
    for (const dir of ["a[b]", "ab", "plain", "x{y,z}", "xy"]) {
      mkdirSync(path.join(root, dir, "sub"), { recursive: true });
      writeFileSync(path.join(root, dir, "child.txt"), "child");
      writeFileSync(path.join(root, dir, "sub", "deep.txt"), "deep");
    }
    assert.deepEqual(
      globSync("**/*", { cwd: root, includeChildMatches: false }).sort(),
      ["a[b]", "ab", "plain", "xy", "x{y,z}"],
    );
    assert.deepEqual(
      globSync("**/deep.txt", { cwd: root, posix: true }).sort(),
      [
        "a[b]/sub/deep.txt",
        "ab/sub/deep.txt",
        "plain/sub/deep.txt",
        "xy/sub/deep.txt",
        "x{y,z}/sub/deep.txt",
      ],
    );

    mkdirSync(path.join(root, "secret", "deep"), { recursive: true });
    writeFileSync(path.join(root, "secret", "canary.txt"), "canary");
    writeFileSync(path.join(root, "secret", "deep", "canary.txt"), "canary");
    const ignore = { childrenIgnored: (p) => p.isNamed("secret") };
    assert.deepEqual(
      globSync("secret/*", { cwd: root, ignore }),
      [],
      "childrenIgnored must exclude literal path prefixes",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#1124 the required CI gate cannot drop or soften the supply-chain check", () => {
  const softened = [
    (jobs) => {
      jobs.metadata.steps = [];
    },
    (jobs) => {
      jobs.metadata.steps[0].if = "github.event_name == 'push'";
    },
    (jobs) => {
      jobs.metadata.steps[0]["continue-on-error"] = true;
    },
    (jobs) => {
      jobs.metadata.steps[0].run += " || true";
    },
    (jobs) => {
      jobs.metadata["continue-on-error"] = true;
    },
  ];
  for (const mutate of softened) {
    const repoRoot = createFixture({ ciWorkflow: ciFixture(mutate) });
    try {
      assert.deepEqual(validatePnpmSupplyChain(repoRoot), [CI_GATE_ERROR]);
    } finally {
      rmSync(repoRoot, { recursive: true, force: true });
    }
  }

  const detached = createFixture({
    ciWorkflow: ciFixture((jobs) => {
      jobs.required.needs = ["ci-lanes"];
    }),
  });
  try {
    assert.deepEqual(validatePnpmSupplyChain(detached), [
      "ci.yml required job must depend on the metadata job",
    ]);
  } finally {
    rmSync(detached, { recursive: true, force: true });
  }
});
