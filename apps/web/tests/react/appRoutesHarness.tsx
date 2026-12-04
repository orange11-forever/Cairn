import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Profiler, StrictMode, useState } from "react";
import { MemoryRouter, useNavigate, type NavigateFunction } from "react-router-dom";
import { afterEach, beforeEach, expect, vi } from "vitest";

import type { IdentityContext } from "../../src/api/auth.ts";
import { ApiError } from "../../src/api/errors.ts";
import { AppRoutes } from "../../src/app/AppRoutes.tsx";
import { createAppQueryClient } from "../../src/app/queryClient.ts";
import {
  SessionProvider,
  type SessionApi,
  useSession,
} from "../../src/session/SessionContext.tsx";
import { ThemeProvider } from "../../src/theme/ThemeContext.tsx";
import { DEFAULT_IDENTITY, deferred, jsonResponse, stubMatchMedia } from "./helpers.ts";

export { deferred, jsonResponse };
export const IDENTITY: IdentityContext = DEFAULT_IDENTITY;

export const KNOWLEDGE_PROJECT_ID = "00000000-0000-4000-8000-000000004001";
export const OTHER_KNOWLEDGE_PROJECT_ID = "00000000-0000-4000-8000-000000004002";
export const UPLOAD_BATCH_ID = "00000000-0000-4000-8000-000000008001";
export const UPLOAD_ID_1 = "00000000-0000-4000-8000-000000009001";
export const UPLOAD_ID_2 = "00000000-0000-4000-8000-000000009002";
export const UPLOAD_ITEM_ID_1 = "00000000-0000-4000-8000-000000010001";
export const UPLOAD_ITEM_ID_2 = "00000000-0000-4000-8000-000000010002";

export const writableResourcePage = (nextCursor: string | null = null) => ({
  capabilities: { canWrite: true },
  items: [],
  nextCursor,
});

export const uploadInstruction = (uploadId: string, itemId: string, suffix: string) => ({
  uploadId,
  itemId,
  method: "PUT" as const,
  url: `https://objects.invalid/${suffix}?signature=route-private`,
  headers: {
    "Content-Type": "application/pdf",
    "x-upload-token": `route-token-${suffix}`,
  },
  expiresAt: "2026-09-04T10:00:00Z",
});

export const uploadCreateResponse = (count = 1) => ({
  batchId: UPLOAD_BATCH_ID,
  uploads: [
    uploadInstruction(UPLOAD_ID_1, UPLOAD_ITEM_ID_1, "upload-one"),
    ...(count === 2 ? [uploadInstruction(UPLOAD_ID_2, UPLOAD_ITEM_ID_2, "upload-two")] : []),
  ],
});

export const uploadCompleteResponse = (uploadId = UPLOAD_ID_1, itemId = UPLOAD_ITEM_ID_1) => ({
  uploadId,
  batchId: UPLOAD_BATCH_ID,
  itemId,
  resourceId: null,
  resourceVersionId: null,
  status: "queued" as const,
});

export const uploadBatchResponse = () => ({
  id: UPLOAD_BATCH_ID,
  status: "processing" as const,
  itemCount: 2,
  readyCount: 0,
  failedCount: 0,
  createdAt: "2026-09-04T09:00:00Z",
  completedAt: null,
  items: [
    {
      id: UPLOAD_ITEM_ID_1,
      parentItemId: null,
      normalizedPath: "first.pdf",
      mediaType: "application/pdf",
      sizeBytes: 5,
      status: "processing" as const,
      resourceId: null,
      resourceVersionId: null,
      errorCode: null,
      errorDetail: null,
      createdAt: "2026-09-04T09:00:00Z",
      completedAt: null,
    },
    {
      id: UPLOAD_ITEM_ID_2,
      parentItemId: null,
      normalizedPath: "second.pdf",
      mediaType: "application/pdf",
      sizeBytes: 6,
      status: "awaiting_upload" as const,
      resourceId: null,
      resourceVersionId: null,
      errorCode: null,
      errorDetail: null,
      createdAt: "2026-09-04T09:00:00Z",
      completedAt: null,
    },
  ],
});

type RouteXhrHandler = ((event: ProgressEvent) => void) | null;

export interface RouteXhr {
  status: number;
  responseText: string;
  withCredentials: boolean;
  upload: { onprogress: RouteXhrHandler };
  onload: RouteXhrHandler;
  onerror: RouteXhrHandler;
  onabort: RouteXhrHandler;
  open: ReturnType<typeof vi.fn>;
  setRequestHeader: ReturnType<typeof vi.fn>;
  send: ReturnType<typeof vi.fn>;
  abort: ReturnType<typeof vi.fn>;
}

export function installRouteXhr(): RouteXhr[] {
  const instances: RouteXhr[] = [];
  vi.stubGlobal(
    "XMLHttpRequest",
    vi.fn(function () {
      const xhr: RouteXhr = {
        status: 0,
        responseText: "",
        withCredentials: true,
        upload: { onprogress: null },
        onload: null,
        onerror: null,
        onabort: null,
        open: vi.fn(),
        setRequestHeader: vi.fn(),
        send: vi.fn(),
        abort: vi.fn(),
      };
      instances.push(xhr);
      return xhr;
    }),
  );
  return instances;
}

export function finishRouteXhr(xhr: RouteXhr, status = 200): void {
  xhr.status = status;
  xhr.onload?.(new ProgressEvent("load"));
}

export function knowledgeResource({
  id,
  mediaType,
  sizeBytes,
  status,
  title,
}: {
  id: string;
  mediaType: string;
  sizeBytes: number;
  status: "queued" | "processing" | "ready" | "failed";
  title: string;
}) {
  return {
    id,
    title,
    sourceType: "upload",
    createdAt: "2026-08-21T02:00:00Z",
    updatedAt: "2026-08-22T02:00:00Z",
    latestVersion: {
      id: id.replace(/.$/, "9"),
      sourceType: "upload",
      mediaType,
      sizeBytes,
      sha256: "a".repeat(64),
      status,
      errorCode: status === "failed" ? "parser_failed" : null,
      retryable: status === "failed",
      createdAt: "2026-08-21T02:00:00Z",
      processingStartedAt: status === "queued" ? null : "2026-08-21T02:01:00Z",
      readyAt: status === "ready" ? "2026-08-21T02:03:00Z" : null,
    },
  };
}

const pendingResponseCleanups = new Set<() => void>();

export function trackedResponse(fallback: () => Response) {
  const response = deferred<Response>();
  const settle = response.resolve;
  const cleanup = () => settle(fallback());
  const resolve = (value: Response) => {
    pendingResponseCleanups.delete(cleanup);
    settle(value);
  };
  pendingResponseCleanups.add(cleanup);
  return { promise: response.promise, resolve };
}

export const trackedBatchResponse = () => trackedResponse(() => jsonResponse(uploadBatchResponse()));

export const trackedResourceResponse = () =>
  trackedResponse(() => jsonResponse(writableResourcePage()));

export async function settleLateBatchResponse(
  response: ReturnType<typeof trackedBatchResponse>,
  forceRerender?: () => void,
): Promise<void> {
  await act(async () => {
    response.resolve(jsonResponse(uploadBatchResponse()));
    await Promise.resolve();
    await Promise.resolve();
  });
  forceRerender?.();
}

export function expectQueriesNotToContain(
  queryClient: ReturnType<typeof createAppQueryClient>,
  staleTexts: readonly string[],
): void {
  expect(
    queryClient
      .getQueryCache()
      .getAll()
      .every(query => {
        const data = JSON.stringify(query.state.data) ?? "";
        return staleTexts.every(text => !data.includes(text));
      }),
  ).toBe(true);
}

export function fakeSessionApi(overrides: Partial<SessionApi> = {}): SessionApi {
  return {
    restore: async () => {
      throw new ApiError("http", "无会话", { status: 401, code: "session_invalid" });
    },
    logout: async () => undefined,
    ...overrides,
  };
}

interface TestRouteControls {
  establishSession(identity: IdentityContext): void;
  forceRerender(): void;
  navigate: NavigateFunction;
}

function TestAppHarness({
  capture,
  onCommit,
}: {
  capture(controls: TestRouteControls): void;
  onCommit(): void;
}) {
  const navigate = useNavigate();
  const { establishSession } = useSession();
  const [renderCount, setRenderCount] = useState(0);
  void renderCount;
  capture({
    establishSession,
    forceRerender: () => setRenderCount(value => value + 1),
    navigate,
  });
  return (
    <Profiler id="test-app-routes" onRender={onCommit}>
      <AppRoutes />
    </Profiler>
  );
}

export function renderTestRoutes(
  path: string,
  options: {
    restoredIdentity?: IdentityContext;
    sessionApi?: SessionApi;
    strictMode?: boolean;
    projectName?: string;
    projectResponse?: (projectId: string, request: Request) => Promise<Response> | Response;
  } = {},
) {
  const configuredFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input as Request;
    const pathname = new URL(request.url).pathname;
    // Keep conversation bootstrap traffic distinct from each resource/search scenario.
    if (
      request.method === "GET" &&
      /\/knowledge\/(answer-model|assistant-settings|assistants|skills|conversations)$/.test(
        pathname,
      )
    ) {
      if (pathname.endsWith("/answer-model")) {
        return jsonResponse({
          configured: true,
          model: "route-fixture",
          protocol: "openai-compatible",
          defaultModelId: "default",
          models: [
            {
              id: "default",
              name: "route-fixture",
              model: "route-fixture",
              protocol: "openai-compatible",
            },
          ],
        });
      }
      if (pathname.endsWith("/assistant-settings")) {
        return jsonResponse({
          id: null,
          name: "岑宁",
          instructions: "",
          enabledSkillIds: [],
          modelId: null,
          revision: 0,
        });
      }
      return jsonResponse(
        pathname.endsWith("/conversations") ? { items: [], nextCursor: null } : { items: [] },
      );
    }
    const projectMatch = /^\/api\/v1\/projects\/([^/]+)$/.exec(pathname);
    if (projectMatch !== null && request.method === "GET") {
      if (options.projectResponse !== undefined) {
        return options.projectResponse(decodeURIComponent(projectMatch[1]!), request);
      }
      return jsonResponse({
        id: decodeURIComponent(projectMatch[1]!),
        name: options.projectName ?? "测试项目",
        description: null,
        createdAt: "2026-08-01T08:00:00Z",
        updatedAt: "2026-08-08T08:00:00Z",
      });
    }
    return configuredFetch(input, init);
  });
  const queryClient = createAppQueryClient();
  const commitSnapshots: string[] = [];
  let controls: TestRouteControls | null = null;

  const content = (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[path]}>
          <SessionProvider
            sessionApi={options.sessionApi ?? fakeSessionApi()}
            restoredIdentity={options.restoredIdentity}
          >
            <TestAppHarness
              capture={value => {
                controls = value;
              }}
              onCommit={() => {
                queueMicrotask(() => {
                  commitSnapshots.push(document.body.textContent ?? "");
                });
              }}
            />
          </SessionProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </ThemeProvider>
  );
  const result = render(options.strictMode ? <StrictMode>{content}</StrictMode> : content);
  function requireControls(): TestRouteControls {
    if (controls === null) throw new Error("测试路由控制器尚未挂载");
    return controls;
  }
  return {
    ...result,
    commitSnapshots,
    queryClient,
    establishSession(identity: IdentityContext) {
      act(() => requireControls().establishSession(identity));
    },
    forceRerender() {
      act(() => requireControls().forceRerender());
    },
    navigate(pathname: string) {
      act(() => requireControls().navigate(pathname));
    },
  };
}

export async function readyUploadInput(): Promise<HTMLInputElement> {
  const toggle = await screen.findByRole("button", { name: "上传资料" });
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
  return screen.getByLabelText("上传知识资料") as HTMLInputElement;
}

export function installAppRouteLifecycle(): void {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(IDENTITY)));
    stubMatchMedia(true);
  });

  afterEach(() => {
    for (const settle of pendingResponseCleanups) settle();
    pendingResponseCleanups.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}
