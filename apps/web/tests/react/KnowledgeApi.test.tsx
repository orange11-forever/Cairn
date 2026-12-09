import { afterEach, expect, test, vi } from "vitest";

import { ApiError } from "../../src/api/errors.ts";
import {
  buildKnowledgeDownloadUrl,
  fetchKnowledgeChunkContext,
  fetchKnowledgeResources,
} from "../../src/api/knowledge.ts";
import {
  knowledgeContractError,
  knowledgeRequestError,
  knowledgeResponseError,
} from "../../src/api/knowledgeRequest.ts";

const PROJECT_ID = "00000000-0000-4000-8000-000000004001";
const RESOURCE_ID = "00000000-0000-4000-8000-000000005001";
const RESOURCE_VERSION_ID = "00000000-0000-4000-8000-000000006001";
const CHUNK_ID = "00000000-0000-4000-8000-000000007001";

const validContext = {
  resourceId: RESOURCE_ID,
  resourceVersionId: RESOURCE_VERSION_ID,
  before: null,
  hit: {
    id: CHUNK_ID,
    ordinal: 3,
    text: "命中原文",
    locator: { type: "pdf", page: 4 },
  },
  after: null,
} as const;

function requestDetails(input: RequestInfo | URL) {
  const request = input as Request;
  return { url: new URL(request.url), method: request.method, headers: request.headers, request };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

test("shared knowledge response errors preserve normalized HTTP metadata", () => {
  const response = new Response(null, {
    status: 503,
    headers: { "X-Request-ID": "trace-helper", "Retry-After": "23" },
  });

  expect(knowledgeResponseError({
    code: "database_unavailable",
    message: "知识服务暂时不可用",
    traceId: "trace-body-helper",
  }, response, "GET /knowledge/helper")).toMatchObject({
    kind: "http",
    status: 503,
    code: "database_unavailable",
    message: "知识服务暂时不可用",
    traceId: "trace-body-helper",
    retryAfterSeconds: 23,
    context: "GET /knowledge/helper",
  });
});

test("shared knowledge request and contract errors retain safe established messages", () => {
  const controller = new AbortController();
  controller.abort();

  expect(knowledgeRequestError({ secret: "hidden" }, "GET /knowledge/helper", controller.signal))
    .toMatchObject({ kind: "aborted", message: "请求已被取消" });
  expect(knowledgeRequestError({ secret: "hidden" }, "GET /knowledge/helper", new AbortController().signal))
    .toMatchObject({ kind: "network", message: "无法连接服务器，请检查网络" });

  vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect(knowledgeContractError("GET /knowledge/helper")).toMatchObject({
    kind: "contract",
    message: "服务器返回的数据格式不正确，请联系管理员",
    context: "GET /knowledge/helper",
  });
});

test("fetches a schema-valid citation context from the generated client", async () => {
  const requests: Request[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    requests.push(input as Request);
    return Response.json(validContext);
  }));

  await expect(fetchKnowledgeChunkContext({
    projectId: PROJECT_ID,
    resourceId: RESOURCE_ID,
    resourceVersionId: RESOURCE_VERSION_ID,
    chunkId: CHUNK_ID,
    signal: new AbortController().signal,
  })).resolves.toEqual(validContext);

  expect(requests).toHaveLength(1);
  expect(requests[0]!.method).toBe("GET");
  expect(new URL(requests[0]!.url).pathname).toBe(
    `/api/v1/projects/${PROJECT_ID}/knowledge/resources/${RESOURCE_ID}/chunks/${CHUNK_ID}`,
  );
  expect(requests[0]!.credentials).toBe("include");
});

test("builds only the trusted Identity API download entry URL", () => {
  const url = new URL(buildKnowledgeDownloadUrl("project/with slash", "resource?query"));
  expect(url.origin).toBe("http://localhost:8080");
  expect(url.pathname).toBe(
    "/api/v1/projects/project%2Fwith%20slash/knowledge/resources/resource%3Fquery/download",
  );
  expect(url.search).toBe("");
  expect(url.hash).toBe("");
});

test("builds the download entry from the configured Identity API origin", async () => {
  vi.stubEnv("VITE_IDENTITY_API_URL", "https://identity.customer.test:9443");
  vi.resetModules();
  const { buildKnowledgeDownloadUrl: buildConfiguredDownloadUrl } = await import(
    "../../src/api/knowledge.ts"
  );

  const url = new URL(buildConfiguredDownloadUrl("project/with slash", "resource?query"));

  expect(url.origin).toBe("https://identity.customer.test:9443");
  expect(url.pathname).toBe(
    "/api/v1/projects/project%2Fwith%20slash/knowledge/resources/resource%3Fquery/download",
  );
  expect(url.search).toBe("");
  expect(url.hash).toBe("");
});

test.each([
  ["schema", { resourceId: RESOURCE_ID }],
  ["resource", { ...validContext, resourceId: "00000000-0000-4000-8000-000000005099" }],
  ["version", {
    ...validContext,
    resourceVersionId: "00000000-0000-4000-8000-000000006099",
  }],
  ["hit", {
    ...validContext,
    hit: { ...validContext.hit, id: "00000000-0000-4000-8000-000000007099" },
  }],
])("rejects %s citation-context contract mismatch", async (_caseName, body) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(body)));
  vi.spyOn(console, "error").mockImplementation(() => undefined);

  await expect(fetchKnowledgeChunkContext({
    projectId: PROJECT_ID,
    resourceId: RESOURCE_ID,
    resourceVersionId: RESOURCE_VERSION_ID,
    chunkId: CHUNK_ID,
    signal: new AbortController().signal,
  })).rejects.toMatchObject({
    kind: "contract",
    context:
      "GET /api/v1/projects/{project_id}/knowledge/resources/{resource_id}/chunks/{chunk_id}",
    retryable: false,
  });
});

test.each([401, 404, 503])("preserves citation-context HTTP %s details", async (status) => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
    code: status === 401 ? "session_invalid" : status === 404
      ? "not_found" : "database_unavailable",
    message: `安全错误 ${status}`,
    traceId: `trace-context-${status}`,
  }), {
    status,
    headers: { "Content-Type": "application/json" },
  })));

  await expect(fetchKnowledgeChunkContext({
    projectId: PROJECT_ID,
    resourceId: RESOURCE_ID,
    resourceVersionId: RESOURCE_VERSION_ID,
    chunkId: CHUNK_ID,
    signal: new AbortController().signal,
  })).rejects.toMatchObject({
    kind: "http",
    status,
    message: `安全错误 ${status}`,
    traceId: `trace-context-${status}`,
  });
});

test("forwards session cancellation to the citation request", async () => {
  let requestSignal: AbortSignal | undefined;
  let rejectFetch: ((reason?: unknown) => void) | undefined;
  const session = new AbortController();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    requestSignal = (input as Request).signal;
    return await new Promise<Response>((_resolve, reject) => {
      rejectFetch = reject;
      requestSignal?.addEventListener(
        "abort",
        () => reject(requestSignal?.reason ?? new DOMException("Aborted", "AbortError")),
        { once: true },
      );
    });
  }));
  const pending = fetchKnowledgeChunkContext({
    projectId: PROJECT_ID,
    resourceId: RESOURCE_ID,
    resourceVersionId: RESOURCE_VERSION_ID,
    chunkId: CHUNK_ID,
    signal: session.signal,
  });
  const handled = pending.catch(() => undefined);

  try {
    await vi.waitFor(() => expect(requestSignal).toBeDefined());
    expect(requestSignal?.aborted).toBe(false);
    session.abort("session-ended");

    expect(requestSignal?.aborted).toBe(true);
    await expect(pending).rejects.toMatchObject({
      kind: "aborted",
      message: "请求已被取消",
      context:
        "GET /api/v1/projects/{project_id}/knowledge/resources/{resource_id}/chunks/{chunk_id}",
    });
  } finally {
    rejectFetch?.(new Error("test cleanup"));
    await handled;
  }
});

test("maps an unexpected citation transport failure to a safe network error", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw { secret: "hidden-network-cause" }; }));
  await expect(fetchKnowledgeChunkContext({
    projectId: PROJECT_ID,
    resourceId: RESOURCE_ID,
    resourceVersionId: RESOURCE_VERSION_ID,
    chunkId: CHUNK_ID,
    signal: new AbortController().signal,
  })).rejects.toMatchObject({
    kind: "network",
    message: "无法连接服务器，请检查网络",
  });
});

test("knowledge resource pages reject malformed successful responses", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ items: [], nextCursor: null })),
  );
  vi.spyOn(console, "error").mockImplementation(() => undefined);

  await expect(fetchKnowledgeResources({
    projectId: "00000000-0000-4000-8000-000000004001",
    cursor: null,
    signal: new AbortController().signal,
  })).rejects.toMatchObject({
    kind: "contract",
    context: "GET /api/v1/projects/{project_id}/knowledge/resources",
  });
});

test("knowledge resource pages reject invalid OpenAPI date-time values", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({
      capabilities: { canWrite: true },
      items: [{
        id: "00000000-0000-4000-8000-000000005001",
        title: "损坏日期.pdf",
        sourceType: "upload",
        createdAt: "2026-08-21T02:00:00Z",
        updatedAt: "not-a-date",
        latestVersion: null,
      }],
      nextCursor: null,
    })),
  );
  vi.spyOn(console, "error").mockImplementation(() => undefined);

  await expect(fetchKnowledgeResources({
    projectId: "00000000-0000-4000-8000-000000004001",
    cursor: null,
    signal: new AbortController().signal,
  })).rejects.toMatchObject({
    kind: "contract",
    context: "GET /api/v1/projects/{project_id}/knowledge/resources",
  });
});

test("knowledge resource pages reject a leap second outside the UTC month-end minute", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({
      capabilities: { canWrite: true },
      items: [{
        id: "00000000-0000-4000-8000-000000005002",
        title: "伪造闰秒.pdf",
        sourceType: "upload",
        createdAt: "2026-08-21T02:00:00Z",
        updatedAt: "2026-08-10T09:30:60Z",
        latestVersion: null,
      }],
      nextCursor: null,
    })),
  );
  vi.spyOn(console, "error").mockImplementation(() => undefined);

  await expect(fetchKnowledgeResources({
    projectId: "00000000-0000-4000-8000-000000004001",
    cursor: null,
    signal: new AbortController().signal,
  })).rejects.toMatchObject({
    kind: "contract",
    context: "GET /api/v1/projects/{project_id}/knowledge/resources",
  });
});

test("knowledge resource failures preserve the normalized API error", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({
      code: "database_unavailable",
      message: "知识服务暂时不可用",
      traceId: "trace-knowledge-503",
    }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    })),
  );

  await expect(fetchKnowledgeResources({
    projectId: "00000000-0000-4000-8000-000000004001",
    cursor: null,
    signal: new AbortController().signal,
  })).rejects.toMatchObject({
    kind: "http",
    status: 503,
    code: "database_unavailable",
    message: "知识服务暂时不可用",
    traceId: "trace-knowledge-503",
    context: "GET /api/v1/projects/{project_id}/knowledge/resources",
  });
});

test("knowledge resource requests preserve session cancellation", async () => {
  let requestSignal: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      requestSignal = (input as Request).signal;
      return await new Promise<Response>((_resolve, reject) => {
        requestSignal?.addEventListener(
          "abort",
          () => reject(requestSignal?.reason ?? new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      });
    }),
  );
  const controller = new AbortController();

  const pending = fetchKnowledgeResources({
    projectId: "00000000-0000-4000-8000-000000004001",
    cursor: null,
    signal: controller.signal,
  });
  await vi.waitFor(() => expect(requestSignal).toBeDefined());
  controller.abort();

  await expect(pending).rejects.toMatchObject({
    kind: "aborted",
    context: "GET /api/v1/projects/{project_id}/knowledge/resources",
  });
});

test("knowledge resource requests normalize infrastructure failures", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => { throw new TypeError("socket closed"); }),
  );

  await expect(fetchKnowledgeResources({
    projectId: "00000000-0000-4000-8000-000000004001",
    cursor: null,
    signal: new AbortController().signal,
  })).rejects.toMatchObject({
    kind: "network",
    message: "无法连接服务器，请检查网络",
    context: "GET /api/v1/projects/{project_id}/knowledge/resources",
  });
});

test("knowledge search posts the generated request with session CSRF", async () => {
  const calls: Request[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      calls.push(input as Request);
      return Response.json({
        retrievalMode: "hybrid",
        results: [{
          chunkId: "00000000-0000-4000-8000-000000006001",
          excerpt: "原子发布只暴露完整索引。",
          locator: { type: "pdf", page: 3 },
          mediaType: "application/pdf",
          resourceId: "00000000-0000-4000-8000-000000007001",
          resourceVersionId: "00000000-0000-4000-8000-000000008001",
          score: 0.92,
          title: "索引设计",
        }],
      });
    }),
  );
  const knowledgeApi = await import("../../src/api/knowledge.ts");
  const maybeSearch = Reflect.get(knowledgeApi, "searchKnowledge");
  expect(maybeSearch).toBeTypeOf("function");
  const searchKnowledge = maybeSearch as (input: {
    projectId: string;
    query: string;
    limit: number;
    csrfToken: string;
    signal: AbortSignal;
  }) => Promise<{ retrievalMode: string; results: unknown[] }>;

  const response = await searchKnowledge({
    projectId: "00000000-0000-4000-8000-000000004001",
    query: "原子索引",
    limit: 12,
    csrfToken: "csrf-knowledge-token",
    signal: new AbortController().signal,
  });

  expect(response.retrievalMode).toBe("hybrid");
  expect(response.results).toHaveLength(1);
  expect(calls).toHaveLength(1);
  const { url, method, headers, request } = requestDetails(calls[0] as Request);
  expect(url.pathname).toBe(
    "/api/v1/projects/00000000-0000-4000-8000-000000004001/knowledge/search",
  );
  expect(method).toBe("POST");
  expect(headers.get("X-CSRF-Token")).toBe("csrf-knowledge-token");
  await expect(request.json()).resolves.toEqual({ query: "原子索引", limit: 12 });
});

test("knowledge search rejects unsupported retrieval modes", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ retrievalMode: "semantic", results: [] })),
  );
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { searchKnowledge } = await import("../../src/api/knowledge.ts");

  await expect(searchKnowledge({
    projectId: "00000000-0000-4000-8000-000000004001",
    query: "发布边界",
    limit: 8,
    csrfToken: "csrf-knowledge-token",
    signal: new AbortController().signal,
  })).rejects.toMatchObject({
    kind: "contract",
    context: "POST /api/v1/projects/{project_id}/knowledge/search",
  });
});

test("knowledge search preserves rate-limit errors", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({
      code: "rate_limited",
      message: "搜索请求过于频繁",
      traceId: "trace-search-429",
    }), {
      status: 429,
      headers: { "Content-Type": "application/json", "Retry-After": "17" },
    })),
  );
  const { searchKnowledge } = await import("../../src/api/knowledge.ts");

  await expect(searchKnowledge({
    projectId: "00000000-0000-4000-8000-000000004001",
    query: "租约",
    limit: 8,
    csrfToken: "csrf-knowledge-token",
    signal: new AbortController().signal,
  })).rejects.toMatchObject({
    kind: "http",
    status: 429,
    code: "rate_limited",
    message: "搜索请求过于频繁",
    traceId: "trace-search-429",
    retryAfterSeconds: 17,
    context: "POST /api/v1/projects/{project_id}/knowledge/search",
  });
});

test.each(["0", "00", "17.5"])(
  "knowledge search ignores invalid retry-after value %s",
  async (retryAfter) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({
        code: "rate_limited",
        message: "搜索请求过于频繁",
        traceId: "trace-search-invalid-retry",
      }), {
        status: 429,
        headers: { "Content-Type": "application/json", "Retry-After": retryAfter },
      })),
    );
    const { searchKnowledge } = await import("../../src/api/knowledge.ts");

    await expect(searchKnowledge({
      projectId: "00000000-0000-4000-8000-000000004001",
      query: "租约",
      limit: 8,
      csrfToken: "csrf-knowledge-token",
      signal: new AbortController().signal,
    })).rejects.toMatchObject({
      kind: "http",
      status: 429,
      retryAfterSeconds: null,
    });
  },
);

test("knowledge search preserves session cancellation", async () => {
  let requestSignal: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      requestSignal = (input as Request).signal;
      return await new Promise<Response>((_resolve, reject) => {
        requestSignal?.addEventListener(
          "abort",
          () => reject(requestSignal?.reason ?? new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      });
    }),
  );
  const { searchKnowledge } = await import("../../src/api/knowledge.ts");
  const controller = new AbortController();

  const pending = searchKnowledge({
    projectId: "00000000-0000-4000-8000-000000004001",
    query: "权限撤销",
    limit: 8,
    csrfToken: "csrf-knowledge-token",
    signal: controller.signal,
  });
  await vi.waitFor(() => expect(requestSignal).toBeDefined());
  controller.abort();

  await expect(pending).rejects.toMatchObject({
    kind: "aborted",
    context: "POST /api/v1/projects/{project_id}/knowledge/search",
  });
});

test("aborted signal converts a late 401 session_invalid ApiError into aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  const late401 = new ApiError("http", "会话已失效", {
    status: 401,
    code: "session_invalid",
    context: "GET /knowledge/helper",
  });

  expect(knowledgeRequestError(late401, "GET /knowledge/helper", controller.signal)).toMatchObject({
    kind: "aborted",
    message: "请求已被取消",
    context: "GET /knowledge/helper",
  });

  let resolveFetch!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => await new Promise<Response>((resolve) => { resolveFetch = resolve; })),
  );
  const requestController = new AbortController();
  const pending = fetchKnowledgeResources({
    projectId: PROJECT_ID,
    cursor: null,
    signal: requestController.signal,
  });
  await vi.waitFor(() => expect(resolveFetch).toBeDefined());
  requestController.abort();
  resolveFetch(
    new Response(
      JSON.stringify({ code: "session_invalid", message: "会话已过期", traceId: "trace-late-401" }),
      { status: 401, headers: { "Content-Type": "application/json" } },
    ),
  );

  await expect(pending).rejects.toMatchObject({
    kind: "aborted",
    message: "请求已被取消",
  });
});
