import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { load } from "js-yaml";

const REPOSITORY_ROOT = join(import.meta.dirname, "../../../..");
const WORKFLOW_PATH = join(REPOSITORY_ROOT, ".github/workflows/ci.yml");

const ALLOWED_ACTIONS = new Set([
  "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
  "pnpm/action-setup@0977fd99725f1db4007ccb2928dbb4e90d06cc86",
  "actions/setup-node@820762786026740c76f36085b0efc47a31fe5020",
  "actions/setup-python@5fda3b95a4ea91299a34e894583c3862153e4b97",
  "astral-sh/setup-uv@c771a70e6277c0a99b617c7a806ffedaca235ff9",
]);

const EXPECTED_WORKER_JOBS = ["static", "web", "python", "core"];

const REQUIRED_VERIFY_CHECKS = [
  "test:sdk",
  "typecheck:sdk",
  "check:sdk",
  "test:web",
  "typecheck:web",
  "pytest apps/api/tests",
  "lint:api",
  "typecheck:api",
  "build:api",
  "pytest apps/worker/tests",
  "lint:worker",
  "typecheck:worker",
  "verify:core",
];

async function readWorkflow() {
  return readFile(WORKFLOW_PATH, "utf8");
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

function validateWorkflow(source) {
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

  assertExactKeys(workflow.jobs, [...EXPECTED_WORKER_JOBS, "verify"], "job");

  const runCommands = [];
  for (const jobName of EXPECTED_WORKER_JOBS) {
    const job = workflow.jobs[jobName];
    assertExactKeys(job, ["name", "runs-on", "timeout-minutes", "env", "steps"], `${jobName} job`);
    assert.equal(job["runs-on"], "ubuntu-24.04");
    assert.ok(
      Number.isInteger(job["timeout-minutes"]) &&
        job["timeout-minutes"] > 0 &&
        job["timeout-minutes"] <= 30,
      `${jobName} job must have a bounded timeout`,
    );
    assert.deepEqual(job.env, { CI: "true" });
    assert.ok(Array.isArray(job.steps) && job.steps.length > 0);

    const checkout = job.steps[0];
    assert.equal(
      checkout.uses,
      "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      `${jobName} job must start with pinned checkout`,
    );
    assert.deepEqual(checkout.with, { "persist-credentials": false });

    for (const step of job.steps) {
      if ("uses" in step) {
        assert.match(
          step.uses,
          /^[^@]+@[0-9a-f]{40}$/,
          `action must use a full commit SHA: ${step.uses}`,
        );
        assert.ok(ALLOWED_ACTIONS.has(step.uses), `action is not allowlisted: ${step.uses}`);
      }
      if (typeof step.run === "string") {
        runCommands.push(step.run);
      }
    }
  }

  const verify = workflow.jobs.verify;
  assertExactKeys(
    verify,
    ["name", "runs-on", "timeout-minutes", "needs", "steps"],
    "verify job",
  );
  assert.equal(verify.name, "Full verification");
  assert.equal(verify["runs-on"], "ubuntu-24.04");
  assert.deepEqual(verify.needs, EXPECTED_WORKER_JOBS);

  const combinedRuns = runCommands.join("\n");
  for (const check of REQUIRED_VERIFY_CHECKS) {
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
  validateWorkflow(await readWorkflow());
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
