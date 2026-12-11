import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { load } from "js-yaml";

const REPOSITORY_ROOT = join(import.meta.dirname, "../../../..");
const WORKFLOW_PATH = join(REPOSITORY_ROOT, ".github/workflows/ci.yml");
const SETUP_ACTION_REF = "./.github/actions/setup-env";
const SETUP_ACTION_PATH = join(REPOSITORY_ROOT, ".github/actions/setup-env/action.yml");
const PYTHON_RUNNER_PATH = join(REPOSITORY_ROOT, "scripts/run-python-tests.py");

const CHECKOUT_ACTION = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";

const ALLOWED_ACTIONS = new Set([
  CHECKOUT_ACTION,
  "pnpm/action-setup@0977fd99725f1db4007ccb2928dbb4e90d06cc86",
  "actions/setup-node@820762786026740c76f36085b0efc47a31fe5020",
  "actions/setup-python@5fda3b95a4ea91299a34e894583c3862153e4b97",
  "astral-sh/setup-uv@c771a70e6277c0a99b617c7a806ffedaca235ff9",
]);

const ALLOWED_RUNNERS = new Set(["ubuntu-24.04", "windows-latest"]);
const CONDITIONAL_JOBS = ["integration", "e2e", "windows"];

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
  "pnpm verify:core",
  "apps/desktop/tests/windows_owned_files.ps1",
  "apps/desktop/tests/windows_prerequisites.ps1",
];

const REQUIRED_PYTHON_RUNNER_SUITES = [
  { name: "api", pkg: "cairn-api", target: "apps/api/tests" },
  { name: "worker", pkg: "cairn-worker", target: "apps/worker/tests" },
  { name: "desktop", pkg: "cairn-worker", target: "apps/desktop/tests" },
  { name: "scripts", pkg: "cairn-api", target: "scripts/tests" },
];

async function readInputs() {
  const [workflow, setupAction, pythonRunner] = await Promise.all([
    readFile(WORKFLOW_PATH, "utf8"),
    readFile(SETUP_ACTION_PATH, "utf8"),
    readFile(PYTHON_RUNNER_PATH, "utf8"),
  ]);
  return {
    workflow,
    localActions: { [SETUP_ACTION_REF]: setupAction },
    pythonRunner,
  };
}

function assertRecord(value, label) {
  assert.ok(
    value !== null && typeof value === "object" && !Array.isArray(value),
    `${label} must be a mapping`,
  );
}

function hasKey(value, key) {
  if (Array.isArray(value)) return value.some((item) => hasKey(item, key));
  if (value === null || typeof value !== "object") return false;
  return Object.entries(value).some(
    ([entryKey, entryValue]) => entryKey === key || hasKey(entryValue, key),
  );
}

function assertPinnedExternalAction(uses, context) {
  assert.match(
    uses,
    /^[^@]+@[0-9a-f]{40}$/,
    `${context}: action must use a full commit SHA: ${uses}`,
  );
  assert.ok(ALLOWED_ACTIONS.has(uses), `${context}: action is not allowlisted: ${uses}`);
}

function validateCompositeAction(ref, source) {
  const action = load(source);
  assertRecord(action, ref);
  assertRecord(action.runs, `${ref} runs`);
  assert.equal(action.runs.using, "composite", `${ref} must be a composite action`);
  assert.ok(Array.isArray(action.runs.steps) && action.runs.steps.length > 0, `${ref} must define steps`);
  assert.equal(hasKey(action, "continue-on-error"), false, `${ref} must not use continue-on-error`);

  for (const step of action.runs.steps) {
    if ("uses" in step) {
      assertPinnedExternalAction(step.uses, ref);
    }
    if ("run" in step) {
      assert.equal(typeof step.shell, "string", `${ref} run steps must specify shell`);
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

function validateWorkflow(source, { localActions = {}, pythonRunner } = {}) {
  const workflow = load(source);
  assertRecord(workflow, "workflow");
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
  assert.equal(hasKey(workflow, "continue-on-error"), false, "workflow must not use continue-on-error");

  assertRecord(workflow.jobs, "jobs");
  const validatedActions = new Set();
  const runCommands = [];

  for (const [jobName, job] of Object.entries(workflow.jobs)) {
    assertRecord(job, `${jobName} job`);
    assert.equal("permissions" in job, false, `${jobName} job must not override permissions`);
    assert.ok(ALLOWED_RUNNERS.has(job["runs-on"]), `${jobName} uses unapproved runner: ${job["runs-on"]}`);
    assert.ok(
      Number.isInteger(job["timeout-minutes"]) &&
        job["timeout-minutes"] > 0 &&
        job["timeout-minutes"] <= 30,
      `${jobName} job must have a bounded timeout <= 30 minutes`,
    );
    assert.ok(Array.isArray(job.steps) && job.steps.length > 0, `${jobName} must define steps`);

    let checkedOut = false;
    for (const step of job.steps) {
      if ("uses" in step) {
        if (step.uses.startsWith("./.github/actions/")) {
          assert.ok(checkedOut, `${jobName} must checkout before calling local action ${step.uses}`);
          assert.ok(step.uses in localActions, `unknown local action: ${step.uses}`);
          if (!validatedActions.has(step.uses)) {
            validateCompositeAction(step.uses, localActions[step.uses]);
            validatedActions.add(step.uses);
          }
        } else {
          assertPinnedExternalAction(step.uses, jobName);
          if (step.uses === CHECKOUT_ACTION) {
            assert.equal(
              step.with?.["persist-credentials"],
              false,
              `${jobName} checkout must disable persist-credentials`,
            );
            checkedOut = true;
          }
        }
      }
      if (typeof step.run === "string") {
        runCommands.push(step.run);
      }
    }
  }

  const changes = workflow.jobs.changes;
  assertRecord(changes, "changes job");
  assert.equal(changes.steps[0].with?.["fetch-depth"], 2, "changes checkout needs fetch-depth: 2");
  for (const scope of CONDITIONAL_JOBS) {
    assert.equal(changes.outputs?.[scope], `\${{ steps.detect.outputs.${scope} }}`);
    const conditionalJob = workflow.jobs[scope];
    assertRecord(conditionalJob, `${scope} job`);
    assert.ok(conditionalJob.needs?.includes("changes"), `${scope} must depend on changes`);
    assert.equal(conditionalJob.if, `needs.changes.outputs.${scope} == 'true'`);
  }

  assert.equal(workflow.jobs.integration.env?.CAIRN_VERIFY_CORE_MODE, "integration");
  assert.equal(
    workflow.jobs.integration.steps.some((step) => step.run?.includes("playwright install")),
    false,
    "integration job should not install Playwright Chromium",
  );
  assert.equal(workflow.jobs.e2e.env?.CAIRN_VERIFY_CORE_MODE, "e2e");

  assert.equal(workflow.jobs.windows["runs-on"], "windows-latest");
  assert.deepEqual(
    workflow.jobs.windows.steps.filter((step) => "uses" in step).map((step) => step.uses),
    [CHECKOUT_ACTION],
    "windows job must remain lightweight with only checkout",
  );

  const verify = workflow.jobs.verify;
  assertRecord(verify, "verify job");
  assert.equal(verify.name, "Full verification");
  assert.equal(verify.if, "always()");
  const upstreamJobs = Object.keys(workflow.jobs).filter((name) => name !== "verify");
  assert.deepEqual(
    [...(verify.needs ?? [])].sort(),
    [...upstreamJobs].sort(),
    "verify job must depend on every upstream job",
  );
  const verifyEnvValues = Object.values(verify.steps[0]?.env ?? {});
  for (const jobName of upstreamJobs) {
    assert.ok(
      verifyEnvValues.includes(`\${{ needs.${jobName}.result }}`),
      `verify job must inspect ${jobName} result`,
    );
  }
  for (const scope of CONDITIONAL_JOBS) {
    assert.ok(
      verifyEnvValues.includes(`\${{ needs.changes.outputs.${scope} }}`),
      `verify job must inspect ${scope} scope output`,
    );
  }

  const combinedRuns = runCommands.join("\n");
  for (const check of REQUIRED_WORKFLOW_CHECKS) {
    assert.ok(
      combinedRuns.includes(check),
      `CI jobs must cover required verification check: ${check}`,
    );
  }

  if (pythonRunner !== undefined) {
    validatePythonRunner(pythonRunner);
  }
}

function replaceOnce(source, target, replacement) {
  assert.ok(source.includes(target), `mutation target not found: ${target}`);
  return source.replace(target, replacement);
}

test("CI workflow and composite action satisfy security and coverage invariants", async () => {
  const { workflow, localActions, pythonRunner } = await readInputs();
  validateWorkflow(workflow, { localActions, pythonRunner });
});

test("CI workflow rejects malformed YAML", async () => {
  const { workflow, localActions } = await readInputs();
  assert.throws(() => validateWorkflow(`${workflow}\nmalformed: [\n`, { localActions }), {
    name: "YAMLException",
  });
});

test("CI workflow rejects job-level permission overrides", async () => {
  const { workflow, localActions } = await readInputs();
  const mutated = replaceOnce(
    workflow,
    "    timeout-minutes: 20\n",
    "    timeout-minutes: 20\n    permissions:\n      contents: write\n",
  );
  assert.throws(() => validateWorkflow(mutated, { localActions }), /must not override permissions/);
});

test("CI workflow rejects unpinned third-party actions", async () => {
  const { workflow, localActions } = await readInputs();
  const mutated = replaceOnce(
    workflow,
    "      - name: Run browser E2E and auth proxy verification\n        run: pnpm verify:core\n",
    "      - name: Run browser E2E and auth proxy verification\n        run: pnpm verify:core\n\n      - name: Upload artifact\n        uses: actions/upload-artifact@main\n",
  );
  assert.throws(() => validateWorkflow(mutated, { localActions }), /must use a full commit SHA/);
});

test("CI workflow rejects unpinned actions inside local composite actions", async () => {
  const { workflow, localActions } = await readInputs();
  const mutatedAction = replaceOnce(
    localActions[SETUP_ACTION_REF],
    "uses: astral-sh/setup-uv@c771a70e6277c0a99b617c7a806ffedaca235ff9 # v9.0.0",
    "uses: astral-sh/setup-uv@v9",
  );
  assert.throws(
    () =>
      validateWorkflow(workflow, {
        localActions: { [SETUP_ACTION_REF]: mutatedAction },
      }),
    /must use a full commit SHA/,
  );
});

test("CI workflow rejects jobs omitted from verify gate", async () => {
  const { workflow, localActions } = await readInputs();
  const mutated = `${workflow}\n  publish:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 5\n    steps:\n      - run: echo publish\n`;
  assert.throws(
    () => validateWorkflow(mutated, { localActions }),
    /verify job must depend on every upstream job/,
  );
});

test("CI workflow rejects continue-on-error", async () => {
  const { workflow, localActions } = await readInputs();
  const mutated = replaceOnce(
    workflow,
    "      - name: Run web tests\n",
    "      - name: Run web tests\n        continue-on-error: true\n",
  );
  assert.throws(() => validateWorkflow(mutated, { localActions }), /continue-on-error/);
});
