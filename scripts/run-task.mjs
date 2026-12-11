import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { spawnInvocation } from "./spawn-command.mjs";

const REPOSITORY_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PNPM = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const UV = process.platform === "win32" ? "uv.exe" : "uv";

const TASKS = Object.freeze({
  "generate:sdk": [process.execPath, ["scripts/generate-sdk.mjs"]],
  "check:sdk": [process.execPath, ["scripts/generate-sdk.mjs", "--check"]],
  "test:sdk": [PNPM, ["--filter", "@cairn/sdk", "test"]],
  "typecheck:sdk": [PNPM, ["--filter", "@cairn/sdk", "typecheck"]],
  "dev:web": [PNPM, ["--filter", "cairn-web", "dev"]],
  "dev:core": [process.execPath, ["scripts/dev-core.mjs"]],
  "test:web": [PNPM, ["--filter", "cairn-web", "test"]],
  "typecheck:web": [PNPM, ["--filter", "cairn-web", "typecheck"]],
  "build:web": [PNPM, ["--filter", "cairn-web", "build"]],
  "verify:web": [PNPM, ["--filter", "cairn-web", "verify"]],
  "verify:auth-proxy": [process.execPath, ["scripts/verify-auth-proxy.mjs"]],
  "dev:api": [UV, ["run", "--package", "cairn-api", "cairn-api"]],
  "auth:cleanup": [UV, ["run", "--package", "cairn-api", "cairn-api", "auth-cleanup"]],
  "test:api": [UV, ["run", "--package", "cairn-api", "pytest", "apps/api/tests", "-q"]],
  "lint:api": [
    UV,
    ["run", "--package", "cairn-api", "ruff", "check", "apps/api/src", "apps/api/tests"],
  ],
  "typecheck:api": [
    UV,
    ["run", "--package", "cairn-api", "pyright", "apps/api/src", "apps/api/tests"],
  ],
  "build:api": [UV, ["build", "--package", "cairn-api"]],
  "db:migrate": [
    UV,
    ["run", "--package", "cairn-api", "alembic", "-c", "apps/api/alembic.ini", "upgrade", "head"],
  ],
  "db:seed": [UV, ["run", "--package", "cairn-api", "python", "-m", "cairn_api.seed"]],
  "object-store-bootstrap": [
    UV,
    ["run", "--package", "cairn-api", "cairn-api", "object-store-bootstrap"],
  ],
  "embedding-profile-bootstrap": [
    UV,
    ["run", "--package", "cairn-api", "cairn-api", "embedding-profile-bootstrap"],
  ],
  "dev:embedding": [process.execPath, ["scripts/fake-embedding.mjs"]],
  "dev:worker": [UV, ["run", "--package", "cairn-worker", "cairn-worker", "serve"]],
  "worker:once": [UV, ["run", "--package", "cairn-worker", "cairn-worker", "--once"]],
  "worker:preflight": [
    UV,
    ["run", "--package", "cairn-worker", "cairn-worker", "preflight"],
  ],
  "test:worker": [
    UV,
    ["run", "--package", "cairn-worker", "pytest", "apps/worker/tests", "-q"],
  ],
  "lint:worker": [
    UV,
    ["run", "--package", "cairn-worker", "ruff", "check", "apps/worker/src", "apps/worker/tests"],
  ],
  "typecheck:worker": [
    UV,
    ["run", "--package", "cairn-worker", "pyright", "apps/worker/src", "apps/worker/tests"],
  ],
  "test:desktop": [
    UV,
    [
      "run",
      "--package",
      "cairn-worker",
      "pytest",
      "apps/desktop/tests",
      "-q",
      "-m",
      "not integration",
    ],
  ],
  "lint:desktop": [
    UV,
    [
      "run",
      "--package",
      "cairn-worker",
      "ruff",
      "check",
      "apps/desktop/src",
      "apps/desktop/tests",
      "apps/desktop/tools",
    ],
  ],
  "typecheck:desktop": [
    UV,
    ["run", "--package", "cairn-worker", "pyright", "apps/desktop/src"],
  ],
  "infra:up": [process.execPath, ["scripts/infra.mjs", "up"]],
  "verify:core": [process.execPath, ["scripts/verify-core.mjs"]],
});

export function taskInvocation(taskName, platform = process.platform) {
  const task = TASKS[taskName];
  if (task === undefined) return undefined;
  const [command, args] = task;
  if (command === "uv" || command === "uv.exe") {
    return [platform === "win32" ? "uv.exe" : "uv", [...args]];
  }
  return [command, [...args]];
}

export function runTask(taskName, options = {}) {
  const { capture = false } = options;
  const task = taskInvocation(taskName);
  if (task === undefined) {
    const message = `Unknown task: ${taskName}\n`;
    if (capture) return Promise.resolve({ taskName, exitCode: 2, output: message });
    process.stderr.write(message);
    return Promise.resolve(2);
  }

  const [command, args] = task;
  return new Promise((resolveResult) => {
    const invocation = spawnInvocation(command, args);
    const child = spawn(invocation.command, invocation.args, {
      cwd: REPOSITORY_ROOT,
      shell: false,
      stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    });

    const chunks = [];
    if (capture) {
      child.stdout?.on("data", (chunk) => chunks.push(chunk));
      child.stderr?.on("data", (chunk) => chunks.push(chunk));
    }

    child.once("error", (error) => {
      const message = `Failed to start ${taskName}: ${error.message}\n`;
      if (capture) {
        chunks.push(Buffer.from(message));
        resolveResult({ taskName, exitCode: 1, output: Buffer.concat(chunks).toString("utf8") });
      } else {
        process.stderr.write(message);
        resolveResult(1);
      }
    });
    child.once("exit", (code, signal) => {
      const exitCode = signal === null ? (code ?? 1) : 1;
      if (capture) {
        resolveResult({ taskName, exitCode, output: Buffer.concat(chunks).toString("utf8") });
      } else {
        resolveResult(exitCode);
      }
    });
  });
}

const entryPath = process.argv[1];
const isMain = entryPath !== undefined && resolve(entryPath) === fileURLToPath(import.meta.url);

if (isMain) {
  const taskNames = process.argv.slice(2);
  if (taskNames.length !== 1) {
    console.error("Usage: node scripts/run-task.mjs <task>");
    process.exitCode = 2;
  } else {
    process.exitCode = await runTask(taskNames[0]);
  }
}
