import { execFile as execFileCallback } from "node:child_process";
import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import {
  DockerClientNotFoundError,
  dockerEnvironment,
  resolveDockerCommand,
} from "./docker-command.mjs";

const execFile = promisify(execFileCallback);
const REPOSITORY_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const COMPOSE_FILE = resolve(REPOSITORY_ROOT, "deploy/compose/core.yml");
const UV = process.platform === "win32" ? "uv.exe" : "uv";

export const MINIO_RELEASE = "RELEASE.2025-10-15T17-29-55Z";
const REUSE_PROJECT_PATTERN = /^cairn-(?:verify|test)-[a-z0-9-]+$/;
const REUSE_ENDPOINT_PATTERN = /^http:\/\/127\.0\.0\.1:(\d+)$/;

function resolveReuseTarget(environment) {
  const projectName = environment.CAIRN_MINIO_SMOKE_PROJECT;
  const endpoint = environment.CAIRN_MINIO_SMOKE_ENDPOINT;
  if (!projectName && !endpoint) return null;
  if (!projectName || !endpoint) {
    throw new Error(
      "CAIRN_MINIO_SMOKE_PROJECT and CAIRN_MINIO_SMOKE_ENDPOINT must both be set to reuse a running MinIO container",
    );
  }
  if (!REUSE_PROJECT_PATTERN.test(projectName)) {
    throw new Error(
      `CAIRN_MINIO_SMOKE_PROJECT must match ${REUSE_PROJECT_PATTERN.source}`,
    );
  }
  const endpointMatch = REUSE_ENDPOINT_PATTERN.exec(endpoint);
  const port = endpointMatch === null ? NaN : Number(endpointMatch[1]);
  if (endpointMatch === null || !Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(
      "CAIRN_MINIO_SMOKE_ENDPOINT must match ^http://127.0.0.1:<port>$ with port 1-65535",
    );
  }
  return { projectName, endpoint };
}

function defaultRunCommand(command, args, options) {
  return execFile(command, args, {
    cwd: REPOSITORY_ROOT,
    maxBuffer: 4 * 1024 * 1024,
    ...options,
  });
}

function parsePublishedPort(output) {
  for (const line of output.trim().split(/\r?\n/)) {
    const match = line.match(/:(\d+)$/);
    if (match !== null) return Number(match[1]);
  }
  throw new Error(`Could not parse MinIO published port from: ${output.trim() || "<empty>"}`);
}

function verifyReleaseVersion(output) {
  const release = output.match(/(?:^|\n)minio version ([^\s]+)/)?.[1];
  if (release !== MINIO_RELEASE || output.includes("DEVELOPMENT.GOGET")) {
    throw new Error(`expected MinIO release ${MINIO_RELEASE}, received: ${output.trim()}`);
  }
}

export async function runMinioSmokeCli({
  resolveDocker = resolveDockerCommand,
  smoke = runMinioSmoke,
  log = console.log,
  reportError = console.error,
  environment = process.env,
} = {}) {
  try {
    const dockerCommand = await resolveDocker({ env: environment });
    await smoke({ dockerCommand, environment });
    log(`MinIO smoke passed for ${MINIO_RELEASE}`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof DockerClientNotFoundError && environment.CI !== "true") {
      log(`SKIP: MinIO smoke unavailable: ${message}`);
      return 0;
    }
    reportError(message);
    return 1;
  }
}

export function createMinioSmokeProjectName({
  pid = process.pid,
  makeRandomBytes = randomBytes,
} = {}) {
  return `cairn-minio-smoke-${pid}-${makeRandomBytes(4).toString("hex")}`;
}

export async function runMinioSmoke({
  projectName = createMinioSmokeProjectName(),
  environment = process.env,
  dockerCommand = "docker",
  platform = process.platform,
  uvCommand = UV,
  runCommand = defaultRunCommand,
} = {}) {
  const reuseTarget = resolveReuseTarget(environment);
  const effectiveProjectName = reuseTarget ? reuseTarget.projectName : projectName;
  if (!reuseTarget && !/^cairn-minio-smoke-[a-z0-9-]+$/.test(effectiveProjectName)) {
    throw new Error("MinIO smoke project must match ^cairn-minio-smoke-[a-z0-9-]+$");
  }

  const smokeEnvironment = reuseTarget
    ? { ...environment }
    : {
        ...environment,
        CAIRN_MINIO_CONSOLE_PORT: "0",
        CAIRN_MINIO_PORT: "0",
        CAIRN_OBJECT_STORE_ACCESS_KEY: "cairn-smoke-access",
        CAIRN_OBJECT_STORE_SECRET_KEY: "cairn-smoke-secret-change-me",
      };
  const composeEnvironment = dockerEnvironment({
    dockerCommand,
    env: smokeEnvironment,
    platform,
  });
  const composePrefix = ["compose", "-f", COMPOSE_FILE, "-p", effectiveProjectName];
  let failure;

  try {
    if (!reuseTarget) {
      await runCommand(
        dockerCommand,
        [...composePrefix, "up", "-d", "--build", "--wait", "minio"],
        { env: composeEnvironment },
      );
    }
    const version = await runCommand(
      dockerCommand,
      [...composePrefix, "exec", "-T", "minio", "minio", "--version"],
      { env: composeEnvironment },
    );
    verifyReleaseVersion(version.stdout);

    let endpoint = reuseTarget?.endpoint;
    if (endpoint === undefined) {
      const publishedPort = await runCommand(
        dockerCommand,
        [...composePrefix, "port", "minio", "9000"],
        { env: composeEnvironment },
      );
      endpoint = `http://127.0.0.1:${parsePublishedPort(publishedPort.stdout)}`;
    }
    await runCommand(
      uvCommand,
      [
        "run",
        "--package",
        "cairn-api",
        "python",
        "scripts/minio-object-smoke.py",
        endpoint,
      ],
      { env: smokeEnvironment },
    );
  } catch (error) {
    failure = error;
  }

  if (!reuseTarget) {
    try {
      await runCommand(
        dockerCommand,
        [...composePrefix, "down", "--volumes", "--remove-orphans"],
        { env: composeEnvironment },
      );
    } catch (cleanupError) {
      if (failure === undefined) throw cleanupError;
      failure = new Error(
        `${failure instanceof Error ? failure.message : String(failure)}; ` +
          `cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
        { cause: failure },
      );
    }
  }

  if (failure !== undefined) throw failure;
}

const entryPath = process.argv[1];
const isMain = entryPath !== undefined && resolve(entryPath) === fileURLToPath(import.meta.url);

if (isMain) {
  process.exitCode = await runMinioSmokeCli();
}
