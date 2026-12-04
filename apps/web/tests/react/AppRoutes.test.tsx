import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";

import type { IdentityContext } from "../../src/api/auth.ts";
import { ApiError } from "../../src/api/errors.ts";
import {
  installAppRouteLifecycle,
  IDENTITY,
  deferred,
  fakeSessionApi,
  jsonResponse,
  knowledgeResource,
  readyUploadInput,
  renderTestRoutes,
} from "./appRoutesHarness.tsx";

installAppRouteLifecycle();

test.each(["/documents", "/ask"])(
  "unauthenticated legacy route %s redirects to login without loading obsolete APIs",
  async (path) => {
  const fetchSpy = vi.mocked(fetch);
  renderTestRoutes(path);

  expect(await screen.findByRole("heading", { name: "登录 Cairn" })).toBeInTheDocument();
  expect(screen.getByRole("img", { name: "岑宁，Cairn 知识向导" })).toBeInTheDocument();
  expect(fetchSpy).not.toHaveBeenCalled();
  },
);

test("unauthenticated project route redirects to login", async () => {
  renderTestRoutes("/projects");

  expect(await screen.findByRole("heading", { name: "登录 Cairn" })).toBeInTheDocument();
});

test("unauthenticated project knowledge route redirects without loading resources", async () => {
  const fetchSpy = vi.mocked(fetch);

  renderTestRoutes("/projects/00000000-0000-4000-8000-000000004001/knowledge");

  expect(await screen.findByRole("heading", { name: "登录 Cairn" })).toBeInTheDocument();
  expect(fetchSpy).not.toHaveBeenCalled();
});

test("login reaches the real project workbench without exposing legacy navigation", async () => {
  const requests: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    requests.push(input instanceof Request ? input.url : String(input));
    if (requests.length === 1) return jsonResponse(IDENTITY);
    return jsonResponse({ items: [], nextCursor: null });
  }));
  const user = userEvent.setup();
  renderTestRoutes("/login");

  await user.type(await screen.findByLabelText("邮箱"), "demo@cairn.dev");
  await user.type(screen.getByLabelText("密码"), "cairn-demo-2026");
  await user.click(screen.getByRole("button", { name: "登录" }));

  expect(await screen.findByRole("region", { name: "项目工作区" })).toBeInTheDocument();
  expect(within(screen.getByRole("navigation", { name: "主导航" })).queryAllByRole("link")).toHaveLength(0);
  expect(screen.queryByRole("link", { name: "知识文档" })).toBeNull();
  expect(screen.queryByRole("link", { name: "知识问答" })).toBeNull();
  expect(requests.filter((url) => /\/api\/v1\/(?:documents|uploads|ask)(?:\/|\?|$)/.test(url))).toEqual([]);
});

test("protected routes wait for restoration instead of flashing login", async () => {
  const restore = deferred<IdentityContext>();
  renderTestRoutes("/documents", { sessionApi: fakeSessionApi({ restore: () => restore.promise }) });

  expect(screen.getByText("正在恢复会话…")).toHaveAttribute("aria-busy", "true");
  expect(screen.queryByRole("heading", { name: "登录 Cairn" })).toBeNull();
  expect(screen.queryByRole("region", { name: "项目工作区" })).toBeNull();

  restore.resolve(IDENTITY);
  expect(await screen.findByRole("region", { name: "项目工作区" })).toBeInTheDocument();
});

test("restore outages show a retry action and recover without a blank route", async () => {
  let attempts = 0;
  const user = userEvent.setup();
  renderTestRoutes("/documents", {
    sessionApi: fakeSessionApi({
      restore: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new ApiError("http", "身份服务暂时不可用", {
            status: 503,
            code: "database_unavailable",
          });
        }
        return IDENTITY;
      },
    }),
  });

  expect(await screen.findByRole("alert")).toHaveTextContent("身份服务暂时不可用");
  await user.click(screen.getByRole("button", { name: "重试" }));

  expect(await screen.findByRole("region", { name: "项目工作区" })).toBeInTheDocument();
  expect(attempts).toBe(2);
});

test("logout failure keeps the authenticated session and cached identity", async () => {
  const api = fakeSessionApi({ logout: async () => { throw new ApiError("network", "断网"); } });
  const user = userEvent.setup();
  renderTestRoutes("/documents", { sessionApi: api, restoredIdentity: IDENTITY });

  await user.click(await screen.findByText("演示用户"));
  await user.click(screen.getByRole("button", { name: "退出" }));

  expect(await screen.findByText("断网")).toHaveAttribute("role", "alert");
  expect(screen.getByRole("region", { name: "项目工作区" })).toBeInTheDocument();
});

test.each(["/login", "/not-a-route", "/documents", "/ask"])(
  "authenticated route %s resolves to projects without obsolete API requests",
  async (path) => {
  const requests: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    requests.push(input instanceof Request ? input.url : String(input));
    return jsonResponse({ items: [], nextCursor: null });
  }));
  const first = renderTestRoutes(path, { restoredIdentity: IDENTITY });
  expect(await screen.findByRole("region", { name: "项目工作区" })).toBeInTheDocument();
  expect(requests.filter((url) => /\/api\/v1\/(?:documents|uploads|ask)(?:\/|\?|$)/.test(url))).toEqual([]);
  first.unmount();
  },
);

test("authenticated unknown routes resolve to projects", async () => {
  const first = renderTestRoutes("/login", { restoredIdentity: IDENTITY });
  expect(await screen.findByRole("region", { name: "项目工作区" })).toBeInTheDocument();
  first.unmount();

  renderTestRoutes("/not-a-route", { restoredIdentity: IDENTITY });
  expect(await screen.findByRole("region", { name: "项目工作区" })).toBeInTheDocument();
});

test("authenticated routes use one stable application shell", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ items: [], nextCursor: null })));
  const user = userEvent.setup();
  renderTestRoutes("/projects", { restoredIdentity: IDENTITY });

  expect(document.querySelector("header.product-header")).toBeInTheDocument();
  const navigation = screen.getByRole("navigation", { name: "主导航" });
  expect(within(navigation).getByText("任务", { selector: ".nav-label-full" }).closest(".nav-item-disabled")).toHaveAttribute("aria-disabled", "true");
  expect(await screen.findByRole("heading", { name: "还没有项目" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "创建第一个项目" })).toHaveAttribute("href", "/projects/new");
  expect(screen.queryByRole("button", { name: "AI / API 配置" })).toBeNull();

  const assistantTrigger = screen.getByRole("button", { name: "打开岑宁助手" });
  await user.click(assistantTrigger);
  expect(screen.getByRole("dialog", { name: "岑宁助手" })).toHaveTextContent("项目任务助手");
});

test("authenticated shell presents the dedicated Cairn wordmark once", async () => {
  renderTestRoutes("/projects", { restoredIdentity: IDENTITY });

  const brandLink = await screen.findByRole("link", { name: "Cairn" });
  const mark = within(brandLink).getByRole("img", { name: "Cairn" });
  expect(mark.querySelectorAll("svg path")).toHaveLength(3);
  expect(mark).toHaveTextContent("Cairn");
  expect(mark.querySelector("img")).toBeNull();
  expect(brandLink).toHaveAttribute("href", "/projects");
});

test("authenticated shell's vector brand stays readable without an image request", async () => {
  renderTestRoutes("/projects", { restoredIdentity: IDENTITY });

  const brandLink = await screen.findByRole("link", { name: "Cairn" });
  const mark = within(brandLink).getByRole("img", { name: "Cairn" });
  fireEvent.error(mark.querySelector("svg")!);
  expect(within(brandLink).getByRole("img", { name: "Cairn" })).toHaveTextContent("Cairn");
  expect(brandLink.querySelector("img")).toBeNull();
});


test.each([
  ["contract", () => jsonResponse({
    capabilities: { canWrite: true },
    items: [{
      id: "00000000-0000-4000-8000-000000005099",
      title: "损坏日期.pdf",
      sourceType: "upload",
      createdAt: "2026-08-21T02:00:00Z",
      updatedAt: "not-a-date",
      latestVersion: null,
    }],
    nextCursor: null,
  })],
  ["HTTP 404", () => jsonResponse({
    code: "not_found",
    message: "项目不存在或不可访问",
    traceId: "trace-knowledge-404",
  }, 404)],
])("project knowledge %s errors do not offer an ineffective retry", async (_kind, response) => {
  vi.stubGlobal("fetch", vi.fn(async () => response()));
  vi.spyOn(console, "error").mockImplementation(() => undefined);

  renderTestRoutes(
    "/projects/00000000-0000-4000-8000-000000004001/knowledge",
    { restoredIdentity: IDENTITY },
  );

  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "重新加载知识资料" })).toBeNull();
});

test("an initial session-invalid knowledge response clears the session without retrying", async () => {
  const requests: Request[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      requests.push(input as Request);
      return jsonResponse({
        code: "session_invalid",
        message: "会话已过期",
        traceId: "trace-knowledge-session-401",
      }, 401);
    }),
  );

  const { queryClient } = renderTestRoutes(
    "/projects/00000000-0000-4000-8000-000000004001/knowledge",
    { restoredIdentity: IDENTITY },
  );

  expect(await screen.findByRole("heading", { name: "登录 Cairn" })).toBeInTheDocument();
  expect(requests).toHaveLength(1);
  expect(requests[0]?.signal.aborted).toBe(true);
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
});

test.each(["503", "network"])(
  "project knowledge %s errors offer retry and recover",
  async (failureKind) => {
    let attempts = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      attempts += 1;
      if (attempts > 2) {
        return jsonResponse({
          capabilities: { canWrite: true },
          items: [],
          nextCursor: null,
        });
      }
      if (failureKind === "network") throw new TypeError("socket closed");
      return jsonResponse({
        code: "database_unavailable",
        message: "知识服务暂时不可用",
        traceId: "trace-knowledge-503",
      }, 503);
    }));
    const user = userEvent.setup();

    renderTestRoutes(
      "/projects/00000000-0000-4000-8000-000000004001/knowledge",
      { restoredIdentity: IDENTITY },
    );

    expect(await screen.findByRole("alert", undefined, { timeout: 3_000 })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重新加载知识资料" }));
    expect(await screen.findByRole("heading", { name: "还没有知识资料" })).toBeInTheDocument();
    expect(attempts).toBe(3);
  },
);

test("the project knowledge route exposes its initial loading state until resources arrive", async () => {
  const resourcePage = deferred<Response>();
  vi.stubGlobal("fetch", vi.fn(async () => resourcePage.promise));

  renderTestRoutes(
    "/projects/00000000-0000-4000-8000-000000004001/knowledge",
    { restoredIdentity: IDENTITY },
  );

  const workspace = screen.getByRole("region", { name: "项目知识工作区" });
  expect(workspace).toHaveAttribute("aria-busy", "true");
  expect(screen.getByText("正在确认项目访问权限…")).toBeInTheDocument();

  resourcePage.resolve(jsonResponse({
    capabilities: { canWrite: true },
    items: [],
    nextCursor: null,
  }));

  expect(await screen.findByRole("heading", { name: "还没有知识资料" })).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "项目知识工作区" })).not.toHaveAttribute("aria-busy");
  expect(screen.queryByText("正在连接项目知识")).toBeNull();
});

test("the project knowledge route loads the selected project inside the shared knowledge shell", async () => {
  const projectId = "00000000-0000-4000-8000-000000004001";
  const requests: Request[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      requests.push(input as Request);
      return jsonResponse({
        capabilities: { canWrite: true },
        items: [],
        nextCursor: null,
      });
    }),
  );
  renderTestRoutes(`/projects/${projectId}/knowledge`, { restoredIdentity: IDENTITY });

  expect(await screen.findByRole("heading", { level: 1, name: "测试项目" })).toBeInTheDocument();
  expect(await screen.findByRole("heading", { name: "还没有知识资料" })).toBeInTheDocument();
  expect(await readyUploadInput()).toBeVisible();
  expect(screen.queryByText("上传入口将在后续任务接入")).toBeNull();
  expect(screen.getByText("可维护资料")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Cairn" })).toHaveAttribute("href", `/projects/${projectId}/tasks`);
  // 知识工作台 sidebar link assertions deferred to Task 8.
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(new URL(requests[0]?.url ?? "").pathname).toBe(
    `/api/v1/projects/${projectId}/knowledge/resources`,
  );
  expect(requests[0]?.credentials).toBe("include");

  expect(screen.getByRole("button", { name: "打开岑宁助手" })).toBeInTheDocument();
  expect(await screen.findByRole("complementary", { name: "岑宁问答面板" }))
    .toHaveTextContent("岑宁项目问答 · 助手独立对话");
});

test("a read-only project reader can search real project knowledge", async () => {
  const projectId = "00000000-0000-4000-8000-000000004001";
  const resourceId = "00000000-0000-4000-8000-000000005001";
  const resourceVersionId = "00000000-0000-4000-8000-000000006001";
  const chunkId = "00000000-0000-4000-8000-000000007001";
  const requests: Request[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    requests.push(request);
    const pathname = new URL(request.url).pathname;
    if (request.method === "POST") {
      return jsonResponse({
        retrievalMode: "hybrid",
        results: [{
          resourceId,
          resourceVersionId,
          chunkId,
          title: "只读资料",
          mediaType: "application/pdf",
          excerpt: "只读权限仍可检索",
          locator: { type: "pdf", page: 2 },
          score: 0.8,
        }],
      });
    }
    if (pathname ===
      `/api/v1/projects/${projectId}/knowledge/resources/${resourceId}/chunks/${chunkId}`
    ) {
      return jsonResponse({
        resourceId,
        resourceVersionId,
        before: null,
        hit: {
          id: chunkId,
          ordinal: 1,
          text: "只读权限仍可阅读引用原文",
          locator: { type: "pdf", page: 2 },
        },
        after: null,
      });
    }
    return jsonResponse({
      capabilities: { canWrite: false },
      items: [knowledgeResource({
        id: resourceId,
        title: "只读资料.pdf",
        mediaType: "application/pdf",
        sizeBytes: 1024,
        status: "ready",
      })],
      nextCursor: null,
    });
  }));
  const user = userEvent.setup();
  renderTestRoutes(`/projects/${projectId}/knowledge`, { restoredIdentity: IDENTITY });

  expect(await screen.findByText("只读访问")).toBeInTheDocument();
  expect(screen.queryByLabelText("上传知识资料")).toBeNull();
  await user.type(screen.getByLabelText("搜索项目知识"), "只读检索");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  expect(await screen.findByText("只读权限仍可检索")).toBeInTheDocument();
  const searchRequest = requests.find((request) => request.method === "POST");
  expect(searchRequest).toBeDefined();
  expect(searchRequest!.headers.get("X-CSRF-Token")).toBe("csrf-test-token");
  await expect(searchRequest!.clone().json()).resolves.toEqual({ query: "只读检索", limit: 10 });

  await user.click(screen.getByRole("button", { name: "查看引用上下文" }));
  expect(await screen.findByText("只读权限仍可阅读引用原文")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "下载原文件（新标签页）" })).toHaveAttribute(
    "href",
    `http://localhost:8080/api/v1/projects/${projectId}/knowledge/resources/${resourceId}/download`,
  );
  expect(screen.getByText("只读访问")).toBeInTheDocument();
  expect(requests.some((request) => new URL(request.url).pathname.endsWith("/download")))
    .toBe(false);
});

