import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { load } from "js-yaml";

const REPOSITORY_ROOT = join(import.meta.dirname, "../../../..");
const WORKFLOW_PATH = join(REPOSITORY_ROOT, ".github/workflows/ci.yml");
const PYTHON_RUNNER_PATH = join(REPOSITORY_ROOT, "scripts/run-python-tests.py");

const CHECKOUT_ACTION = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";

const ALLOWED_ACTIONS = new Set([
  CHECKOUT_ACTION,
  "pnpm/action-setup@0977fd99725f1db4007ccb2928dbb4e90d06cc86",
  "actions/setup-node@820762786026740c76f36085b0efc47a31fe5020",
  "actions/setup-python@5fda3b95a4ea91299a34e894583c3862153e4b97",
  "astral-sh/setup-uv@c771a70e6277c0a99b617c7a806ffedaca235ff9",
]);

const EXPECTED_UPSTREAM_JOBS = ["changes", "static", "web", "python", "core", "windows"];

const JOB_CONTRACTS = {
  changes: {
    keys: ["name", "runs-on", "timeout-minutes", "env", "outputs", "steps"],
    runsOn: "ubuntu-24.04",
    env: { CI: "true" },
    checkoutWith: { "persist-credentials": false, "fetch-depth": 2 },
  },
  static: {
    keys: ["name", "runs-on", "timeout-minutes", "env", "steps"],
    runsOn: "ubuntu-24.04",
    env: { CI: "true" },
    checkoutWith: { "persist-credentials": false },
  },
  web: {
    keys: ["name", "runs-on", "timeout-minutes", "env", "steps"],
    runsOn: "ubuntu-24.04",
    env: { CI: "true", CAIRN_VERIFY_SKIP_SDK: "1" },
    checkoutWith: { "persist-credentials": false },
  },
  python: {
    keys: ["name", "runs-on", "timeout-minutes", "env", "steps"],
    runsOn: "ubuntu-24.04",
    env: { CI: "true" },
    checkoutWith: { "persist-credentials": false },
  },
  core: {
    keys: ["name", "runs-on", "timeout-minutes", "needs", "if", "env", "steps"],
    runsOn: "ubuntu-24.04",
    env: { CI: "true", CAIRN_VERIFY_SKIP_SDK: "1" },
    needs: ["changes"],
    ifExpression: "needs.changes.outputs.core == 'true'",
    checkoutWith: { "persist-credentials": false },
  },
  windows: {
    keys: ["name", "runs-on", "timeout-minutes", "needs", "if", "env", "steps"],
    runsOn: "windows-latest",
    env: { CI: "true" },
    needs: ["changes"],
    ifExpression: "needs.changes.outputs.windows == 'true'",
    checkoutWith: { "persist-credentials": false },
  },
};

const REQUIRED_WORKFLOW_CHECKS = [
  "test:sdk",
  "typecheck:sdk",
  "check:sdk",
  "test:web",
  "typecheck:web",
  "lint:api",
  "typecheck:api",
  "build:api",
  "lint:worker",
  "typecheck:worker",
  "lint:desktop",
  "typecheck:desktop",
  "python3 scripts/run-python-tests.py",
  "verify:core",
  "apps/desktop/tests/windows_owned_files.ps1",
  "apps/desktop/tests/windows_prerequisites.ps1",
];

const REQUIRED_PYTHON_RUNNER_SUITES = [
  { name: "api", pkg: "cairn-api", target: "apps/api/tests" },
  { name: "worker", pkg: "cairn-worker", target: "apps/worker/tests" },
  { name: "desktop", pkg: "cairn-worker", target: "apps/desktop/tests" },
  { name: "scripts", pkg: "cairn-api", target: "scripts/tests" },
];

async function readWorkflow() {
  return readFile(WORKFLOW_PATH, "utf8");
}

async function readPythonRunner() {
  return readFile(PYTHON_RUNNER_PATH, "utf8");
}

function assertRecord(value, label) {
  assert.ok(
    value !== null && typeof value === "object" && !Array.isArray(value),
    `${label} must be a mapping`,
  );
}

function assertExactKeys(value, expectedKeys, label) {
  assertRecord(value, label);
  assert.deepEqual(
    Object.keys(value).sort(),
    [...expectedKeys].sort(),
    `${label} keys must be exact`,
  );
}

function hasKey(value, key) {
  if (Array.isArray(value)) return value.some((item) => hasKey(item, key));
  if (value === null || typeof value !== "object") return false;
  return Object.entries(value).some(
    ([entryKey, entryValue]) => entryKey === key || hasKey(entryValue, key),
  );
}

function assertPinnedAllowedActions(steps, jobName) {
  assert.ok(Array.isArray(steps) && steps.length > 0, `${jobName} must define steps`);
  for (const step of steps) {
    if ("uses" in step) {
      assert.match(
        step.uses,
        /^[^@]+@[0-9a-f]{40}$/,
        `action must use a full commit SHA: ${step.uses}`,
      );
      assert.ok(ALLOWED_ACTIONS.has(step.uses), `action is not allowlisted: ${step.uses}`);
    }
  }
}

function validatePythonRunner(source) {
  assert.ok(source.includes("ThreadPoolExecutor"), "Python runner must execute suites in parallel");
  assert.ok(source.includes("cache_dir="), "Python runner must isolate pytest cache_dir");
  assert.ok(source.includes("--basetemp="), "Python runner must isolate pytest --basetemp");
  assert.ok(source.includes("not integration"), "Python runner must exclude desktop integration tests");
  for (const suite of REQUIRED_PYTHON_RUNNER_SUITES) {
    assert.ok(
      source.includes(`name="${suite.name}"`) &&
        source.includes(`package="${suite.pkg}"`) &&
        source.includes(`"${suite.target}"`),
      `scripts/run-python-tests.py must cover suite ${suite.name} (${suite.target})`,
    );
  }
}

function validateWorkflow(source, pythonRunnerSource) {
  const workflow = load(source);
  assertExactKeys(
    workflow,
    ["name", "on", "permissions", "concurrency", "jobs"],
    "workflow",
  );
  assert.equal(workflow.name, "CI");
  assert.deepEqual(workflow.on, {
    pull_request: { branches: ["main"] },
    push: { branches: ["main"] },
  });
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(workflow.concurrency, {
    group: "${{ github.workflow }}-${{ github.event.pull_request.number || github.run_id }}",
    "cancel-in-progress": "${{ github.event_name == 'pull_request' }}",
  });

  assertExactKeys(workflow.jobs, [...EXPECTED_UPSTREAM_JOBS, "verify"], "job");

  const runCommands = [];
  for (const jobName of EXPECTED_UPSTREAM_JOBS) {
    const job = workflow.jobs[jobName];
    const contract = JOB_CONTRACTS[jobName];
    assertExactKeys(job, contract.keys, `${jobName} job`);
    assert.equal(job["runs-on"], contract.runsOn);
    assert.ok(
      Number.isInteger(job["timeout-minutes"]) &&
        job["timeout-minutes"] > 0 &&
        job["timeout-minutes"] <= 30,
      `${jobName} job must have a bounded timeout`,
    );
    assert.deepEqual(job.env, contract.env);
    if (contract.needs !== undefined) {
      assert.deepEqual(job.needs, contract.needs);
    }
    if (contract.ifExpression !== undefined) {
      assert.equal(job.if, contract.ifExpression);
    }

    assertPinnedAllowedActions(job.steps, jobName);
    const checkout = job.steps[0];
    assert.equal(
      checkout.uses,
      CHECKOUT_ACTION,
      `${jobName} job must start with pinned checkout`,
    );
    assert.deepEqual(checkout.with, contract.checkoutWith);

    for (const step of job.steps) {
      if (typeof step.run === "string") {
        runCommands.push(step.run);
      }
    }
  }

  const changes = workflow.jobs.changes;
  assert.deepEqual(changes.outputs, {
    core: "${{ steps.detect.outputs.core }}",
    windows: "${{ steps.detect.outputs.windows }}",
  });
  const changesRun = changes.steps.map((step) => step.run ?? "").join("\n");
  assert.ok(changesRun.includes("diff --name-only HEAD^1 HEAD"));
  assert.ok(changesRun.includes("^(docs/.*|.*\\.md|LICENSE|\\.gitignore)$"));
  assert.ok(changesRun.includes("^(apps/desktop/|\\.github/workflows/ci\\.yml$)"));

  const web = workflow.jobs.web;
  const webUses = web.steps.map((step) => step.uses ?? "").join("\n");
  const webRuns = web.steps.map((step) => step.run ?? "").join("\n");
  assert.equal(webUses.includes("setup-python"), false, "web job must not set up Python");
  assert.equal(webUses.includes("setup-uv"), false, "web job must not set up uv");
  assert.equal(webRuns.includes("uv sync"), false, "web job must not run uv sync");

  const pythonJob = workflow.jobs.python;
  const pythonRuns = pythonJob.steps.map((step) => step.run ?? "").join("\n");
  assert.ok(
    pythonRuns.includes("python3 scripts/run-python-tests.py"),
    "python job must invoke scripts/run-python-tests.py",
  );
  if (pythonRunnerSource !== undefined) {
    validatePythonRunner(pythonRunnerSource);
  }

  const windowsJob = workflow.jobs.windows;
  const windowsActions = windowsJob.steps.filter((step) => "uses" in step).map((step) => step.uses);
  assert.deepEqual(
    windowsActions,
    [CHECKOUT_ACTION],
    "windows job must remain lightweight with only checkout",
  );

  const verify = workflow.jobs.verify;
  assertExactKeys(
    verify,
    ["name", "runs-on", "timeout-minutes", "needs", "if", "steps"],
    "verify job",
  );
  assert.equal(verify.name, "Full verification");
  assert.equal(verify["runs-on"], "ubuntu-24.04");
  assert.ok(
    Number.isInteger(verify["timeout-minutes"]) &&
      verify["timeout-minutes"] > 0 &&
      verify["timeout-minutes"] <= 30,
    "verify job must have a bounded timeout",
  );
  assert.deepEqual(verify.needs, EXPECTED_UPSTREAM_JOBS);
  assert.equal(verify.if, "always()");
  assertPinnedAllowedActions(verify.steps, "verify");

  const verifyStep = verify.steps[0];
  assertRecord(verifyStep.env, "verify step env");
  assert.deepEqual(verifyStep.env, {
    CHANGES_RESULT: "${{ needs.changes.result }}",
    STATIC_RESULT: "${{ needs.static.result }}",
    WEB_RESULT: "${{ needs.web.result }}",
    PYTHON_RESULT: "${{ needs.python.result }}",
    CORE_RESULT: "${{ needs.core.result }}",
    WINDOWS_RESULT: "${{ needs.windows.result }}",
    CORE_REQUIRED: "${{ needs.changes.outputs.core }}",
    WINDOWS_REQUIRED: "${{ needs.changes.outputs.windows }}",
  });
  assert.equal(typeof verifyStep.run, "string");
  for (const check of [
    'check_required "changes" "$CHANGES_RESULT"',
    'check_required "static" "$STATIC_RESULT"',
    'check_required "web" "$WEB_RESULT"',
    'check_required "python" "$PYTHON_RESULT"',
    'check_conditional "core" "$CORE_REQUIRED" "$CORE_RESULT"',
    'check_conditional "windows" "$WINDOWS_REQUIRED" "$WINDOWS_RESULT"',
  ]) {
    assert.ok(
      verifyStep.run.includes(check),
      `verify job must check upstream result: ${check}`,
    );
  }

  const combinedRuns = runCommands.join("\n");
  for (const check of REQUIRED_WORKFLOW_CHECKS) {
    assert.ok(
      combinedRuns.includes(check),
      `CI jobs must cover required verification check: ${check}`,
    );
  }
  assert.equal(hasKey(workflow, "continue-on-error"), false);
}

function replaceOnce(source, target, replacement) {
  assert.ok(source.includes(target), `mutation target not found: ${target}`);
  return source.replace(target, replacement);
}

test("CI workflow has the exact secure parallel verification structure", async () => {
  validateWorkflow(await readWorkflow(), await readPythonRunner());
});

test("CI workflow rejects malformed YAML", async () => {
  const workflow = await readWorkflow();
  assert.throws(() => validateWorkflow(`${workflow}\nmalformed: [\n`), {
    name: "YAMLException",
  });
});

test("CI workflow rejects job-level permission overrides", async () => {
  const workflow = await readWorkflow();
  const mutated = replaceOnce(
    workflow,
    "    timeout-minutes: 30\n",
    "    timeout-minutes: 30\n    permissions:\n      contents: write\n",
  );
  assert.throws(() => validateWorkflow(mutated), /core job keys must be exact/);
});

test("CI workflow rejects extra unpinned actions", async () => {
  const workflow = await readWorkflow();
  const mutated = replaceOnce(
    workflow,
    "      - name: Run core integration and browser verification\n        run: pnpm verify:core\n",
    "      - name: Run core integration and browser verification\n        run: pnpm verify:core\n\n      - name: Upload artifact\n        uses: actions/upload-artifact@main\n",
  );
  assert.throws(() => validateWorkflow(mutated), /action must use a full commit SHA/);
});

test("CI workflow rejects extra jobs", async () => {
  const workflow = await readWorkflow();
  const mutated = `${workflow}\n  publish:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: echo publish\n`;
  assert.throws(() => validateWorkflow(mutated), /job keys must be exact/);
});

test("CI workflow rejects continue-on-error", async () => {
  const workflow = await readWorkflow();
  const mutated = replaceOnce(
    workflow,
    "      - name: Run web tests\n        run: pnpm test:web\n",
    "      - name: Run web tests\n        continue-on-error: true\n        run: pnpm test:web\n",
  );
  assert.throws(() => validateWorkflow(mutated));
});
