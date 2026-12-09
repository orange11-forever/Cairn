import { createCairnClient } from "@cairn/sdk";

import { apiOrigins } from "./config.ts";
import { ApiError } from "./errors.ts";
import { parseApiErrorResponse } from "./parseApiErrorResponse.ts";

export function identityApiClient() {
  return createCairnClient({ baseUrl: apiOrigins.identity });
}

export function parseJsonPayload(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

export async function checkedRequest<T>({
  signal,
  context,
  operation,
  statuses = [200],
  validate,
}: {
  signal: AbortSignal;
  context: string;
  operation: () => Promise<{ data?: unknown; error?: unknown; response: Response }>;
  statuses?: readonly number[];
  validate: (value: unknown) => value is T;
}): Promise<T> {
  try {
    signal.throwIfAborted();
    const { data, error, response } = await operation();
    signal.throwIfAborted();
    if (!statuses.includes(response.status)) {
      throw knowledgeResponseError(parseJsonPayload(error), response, context);
    }
    const parsed = parseJsonPayload(data);
    if (!validate(parsed)) {
      throw knowledgeContractError(context);
    }
    return parsed;
  } catch (error) {
    if (signal.aborted) {
      throw new ApiError("aborted", "请求已被取消", { context, cause: error });
    }
    throw knowledgeRequestError(error, context, signal);
  }
}

function retryAfterSeconds(response: Response): number | null {
  const value = response.headers.get("Retry-After");
  if (value === null || !/^\d+$/.test(value)) return null;
  const seconds = Number(value);
  return Number.isSafeInteger(seconds) && seconds >= 1 ? seconds : null;
}

export function knowledgeResponseError(
  error: unknown,
  response: Response,
  context: string,
): ApiError {
  const detail = parseApiErrorResponse(error, {
    message: `服务器返回 ${response.status}`,
    code: "http_error",
    traceId: response.headers.get("X-Request-ID"),
  });
  return new ApiError("http", detail.message, {
    status: response.status,
    code: detail.code,
    traceId: detail.traceId,
    retryAfterSeconds: retryAfterSeconds(response),
    context,
  });
}

export function knowledgeContractError(context: string): ApiError {
  console.error(`[contract] ${context} 响应不符合生成的 OpenAPI 契约`);
  return new ApiError("contract", "服务器返回的数据格式不正确，请联系管理员", {
    context,
  });
}

export function knowledgeRequestError(
  error: unknown,
  context: string,
  signal: AbortSignal,
): ApiError {
  if (signal.aborted) {
    if (error instanceof ApiError && error.kind === "aborted") return error;
    return new ApiError("aborted", "请求已被取消", { context, cause: error });
  }
  if (error instanceof ApiError) return error;
  return new ApiError("network", "无法连接服务器，请检查网络", {
    context,
    cause: error,
  });
}
