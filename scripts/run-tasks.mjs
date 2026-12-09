import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { runTask } from "./run-task.mjs";

// Stage 1: fast read-only static checks run concurrently so lint/type/SDK issues fail fast.
const PARALLEL_STATIC_TASKS = new Set([
  "test:sdk",
  "typecheck:sdk",
  "check:sdk",
  "typecheck:web",
  "lint:api",
  "typecheck:api",
  "lint:worker",
  "typecheck:worker",
  "lint:desktop",
  "typecheck:desktop",
]);

// Stage 2: isolated unit test suites and package builds share no ports or Docker state.
const PARALLEL_SUITE_TASKS = new Set([
  "test:web",
  "test:api",
  "test:worker",
  "test:desktop",
  "build:api",
  "build:web",
]);

export function planTaskBatches(taskNames) {
  const staticTasks = [];
  const suiteTasks = [];
  const exclusiveTasks = [];
  for (const name of taskNames) {
    if (PARALLEL_STATIC_TASKS.has(name)) {
      staticTasks.push(name);
    } else if (PARALLEL_SUITE_TASKS.has(name)) {
      suiteTasks.push(name);
    } else {
      exclusiveTasks.push(name);
    }
  }
  const batches = [];
  if (staticTasks.length > 0) {
    batches.push({ parallel: staticTasks.length > 1, maxConcurrency: 4, tasks: staticTasks });
  }
  if (suiteTasks.length > 0) {
    batches.push({ parallel: suiteTasks.length > 1, maxConcurrency: 3, tasks: suiteTasks });
  }
  for (const task of exclusiveTasks) {
    batches.push({ parallel: false, maxConcurrency: 1, tasks: [task] });
  }
  return batches;
}

async function runParallelBatch(tasks, maxConcurrency) {
  const concurrency = Math.max(1, Math.min(maxConcurrency, availableParallelism(), tasks.length));
  const queue = [...tasks];
  let firstFailure = 0;

  async function worker() {
    while (queue.length > 0) {
      const taskName = queue.shift();
      if (taskName === undefined) return;
      const result = await runTask(taskName, { capture: true });
      process.stdout.write(`\n==> ${taskName} (exit ${result.exitCode})\n`);
      if (result.output) process.stdout.write(result.output);
      if (result.exitCode !== 0 && firstFailure === 0) {
        firstFailure = result.exitCode;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return firstFailure;
}

export async function runTasks(taskNames) {
  for (const batch of planTaskBatches(taskNames)) {
    const exitCode = batch.parallel
      ? await runParallelBatch(batch.tasks, batch.maxConcurrency)
      : await runTask(batch.tasks[0]);
    if (exitCode !== 0) return exitCode;
  }
  return 0;
}

const entryPath = process.argv[1];
const isMain = entryPath !== undefined && resolve(entryPath) === fileURLToPath(import.meta.url);

if (isMain) {
  const taskNames = process.argv.slice(2);
  if (taskNames.length === 0) {
    console.error("Usage: node scripts/run-tasks.mjs <task> [task...]");
    process.exitCode = 2;
  } else {
    process.exitCode = await runTasks(taskNames);
  }
}
