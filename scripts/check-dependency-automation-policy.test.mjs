import assert from "node:assert/strict";
import {
  cpSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { validateDependencyAutomationPolicy } from "./check-dependency-automation-policy.mjs";
import { scanForbiddenReferences } from "./check-no-forbidden-refs.mjs";

const relevant = [
  ".github/retired-dependency-manifests.json",
  "docs/security.md",
  "docs/dependency-lifecycle.md",
  "package.json",
  "renovate.json",
];
function fixture() {
  const root = mkdtempSync(
    path.join(os.tmpdir(), "kicad-dependency-automation-"),
  );
  for (const file of relevant) {
    const destination = path.join(root, file);
    mkdirSync(path.dirname(destination), { recursive: true });
    cpSync(file, destination);
  }
  return root;
}
function usingFixture(fn) {
  const root = fixture();
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
function mutateJson(root, file, fn) {
  const destination = path.join(root, file);
  const data = JSON.parse(readFileSync(destination, "utf8"));
  fn(data);
  writeFileSync(destination, JSON.stringify(data, null, 2) + "\n");
}

test("#728 current Renovate-only ownership and retired-manifest policy pass", () => {
  assert.deepEqual(validateDependencyAutomationPolicy(), []);
});
test("#728 legacy Dependabot updater config cannot return", () => {
  usingFixture((root) => {
    writeFileSync(
      path.join(root, ".github/dependabot.yml"),
      "version: 2\nupdates: []\n",
    );
    assert.ok(
      validateDependencyAutomationPolicy(root).some((error) =>
        error.includes("must remain absent"),
      ),
    );
  });
});
test("#728 disabling Renovate vulnerability alerts fails closed", () => {
  usingFixture((root) => {
    mutateJson(root, "renovate.json", (config) => {
      config.vulnerabilityAlerts.enabled = false;
    });
    assert.ok(
      validateDependencyAutomationPolicy(root).some((error) =>
        error.includes("vulnerabilityAlerts"),
      ),
    );
  });
});
test("#728 disabling Renovate dependency dashboard fails closed", () => {
  usingFixture((root) => {
    mutateJson(root, "renovate.json", (config) => {
      config.dependencyDashboard = false;
    });
    assert.ok(
      validateDependencyAutomationPolicy(root).some((error) =>
        error.includes("dependencyDashboard"),
      ),
    );
  });
});
test("Renovate config migration preserves the enabled dependency dashboard", () => {
  usingFixture((root) => {
    mutateJson(root, "renovate.json", (config) => {
      config.dependencyDashboard = {
        enabled: true,
        title: "Dependency Dashboard",
        labels: ["dependencies", "dependency-lifecycle"],
      };
      delete config.dependencyDashboardTitle;
      delete config.dependencyDashboardLabels;
    });
    assert.deepEqual(validateDependencyAutomationPolicy(root), []);
  });
});

test("repository governance accepts the migrated Renovate dashboard", () => {
  const output = execFileSync(
    process.execPath,
    ["scripts/check-repo-governance.mjs"],
    { cwd: process.cwd(), encoding: "utf8" },
  );
  assert.match(output, /Repository governance check passed/);
});

test("Renovate migrated dependency dashboard cannot be disabled", () => {
  usingFixture((root) => {
    mutateJson(root, "renovate.json", (config) => {
      config.dependencyDashboard = { enabled: false };
    });
    assert.ok(
      validateDependencyAutomationPolicy(root).some((error) =>
        error.includes("dependencyDashboard"),
      ),
    );
  });
});

test("#728 root check cannot silently drop automation policy", () => {
  usingFixture((root) => {
    mutateJson(root, "package.json", (pkg) => {
      delete pkg.scripts["check:dependency-automation-policy"];
      pkg.scripts.check = pkg.scripts.check.replace(
        " && pnpm run check:dependency-automation-policy",
        "",
      );
    });
    assert.ok(
      validateDependencyAutomationPolicy(root).some((error) =>
        error.includes("Root check"),
      ),
    );
  });
});
test("#728 security docs cannot silently drift to stale ownership", () => {
  usingFixture((root) => {
    const filename = path.join(root, "docs/security.md");
    writeFileSync(
      filename,
      readFileSync(filename, "utf8").replace(
        "Renovate is the sole dependency-update PR author",
        "Unowned dependency PRs",
      ),
    );
    assert.ok(
      validateDependencyAutomationPolicy(root).some((error) =>
        error.includes("docs/security.md"),
      ),
    );
  });
});
test("#728 forbidden-reference scanner retains its unrelated protection", () => {
  const root = mkdtempSync(
    path.join(os.tmpdir(), "kicad-forbidden-dependency-"),
  );
  try {
    mkdirSync(path.join(root, "docs"), { recursive: true });
    writeFileSync(
      path.join(root, "docs/security.md"),
      "Dependabot alert service\n",
    );
    assert.deepEqual(scanForbiddenReferences(root), []);
    writeFileSync(
      path.join(root, "README.md"),
      "Dependabot must not become PR author.\n",
    );
    assert.ok(
      scanForbiddenReferences(root).some(
        (hit) => hit.file === "README.md" && hit.pattern === "dependabot",
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#728 CLI reports the canonical Renovate policy as passing", () => {
  const output = execFileSync(
    process.execPath,
    ["scripts/check-dependency-automation-policy.mjs"],
    {
      encoding: "utf8",
    },
  );
  assert.match(output, /Renovate-only dependency automation policy passed/);
});

test("GitHub auto-merge scope is protected, bounded and squash-only", () => {
  usingFixture((root) => {
    const policy = JSON.parse(
      readFileSync(path.join(root, "renovate.json"), "utf8"),
    );
    assert.equal(policy.automerge, true);
    assert.equal(policy.platformAutomerge, true);
    assert.equal(policy.automergeStrategy, "squash");
    assert.equal(policy.commitHourlyLimit, 2);
    assert.deepEqual(validateDependencyAutomationPolicy(root), []);
  });
});

test("branch merging or unlimited commits are rejected", () => {
  usingFixture((root) => {
    mutateJson(root, "renovate.json", (config) => {
      config.automergeType = "branch";
      config.commitHourlyLimit = 99;
    });
    const errors = validateDependencyAutomationPolicy(root);
    assert.ok(errors.some((error) => error.includes("protected GitHub squash auto-merge")));
    assert.ok(errors.some((error) => error.includes("frequency/concurrency")));
  });
});

test("turning global auto-merge off is rejected", () => {
  usingFixture((root) => {
    mutateJson(root, "renovate.json", (config) => {
      config.automerge = false;
    });
    assert.ok(
      validateDependencyAutomationPolicy(root).some((error) =>
        error.includes("protected GitHub squash auto-merge"),
      ),
    );
  });
});

test("dashboard approval cannot hold green updates again", () => {
  usingFixture((root) => {
    mutateJson(root, "renovate.json", (config) => {
      config.packageRules.push({
        matchManagers: ["github-actions"],
        dependencyDashboardApproval: true,
      });
    });
    assert.ok(
      validateDependencyAutomationPolicy(root).some((error) =>
        error.includes("manual approval"),
      ),
    );
  });
});

test("a review-only automerge=false lane is rejected", () => {
  usingFixture((root) => {
    mutateJson(root, "renovate.json", (config) => {
      config.packageRules.push({
        matchUpdateTypes: ["minor"],
        automerge: false,
      });
    });
    assert.ok(
      validateDependencyAutomationPolicy(root).some((error) =>
        error.includes("manual approval"),
      ),
    );
  });
});

test("major upgrades keep the 14-day wait", () => {
  usingFixture((root) => {
    mutateJson(root, "renovate.json", (config) => {
      const rule = config.packageRules.find(
        (item) =>
          item.matchUpdateTypes?.length === 1 &&
          item.matchUpdateTypes[0] === "major" &&
          !item.matchPackageNames &&
          !item.matchDepNames,
      );
      delete rule.minimumReleaseAge;
    });
    assert.ok(
      validateDependencyAutomationPolicy(root).some((error) =>
        error.includes("14 days"),
      ),
    );
  });
});

test("lockfile maintenance must use protected squash PRs", () => {
  usingFixture((root) => {
    mutateJson(root, "renovate.json", (config) => {
      config.lockFileMaintenance.platformAutomerge = false;
    });
    assert.ok(
      validateDependencyAutomationPolicy(root).some((error) =>
        error.includes("Lockfile maintenance"),
      ),
    );
  });
});
