import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";

import {
  installAppRouteLifecycle,
  IDENTITY,
  KNOWLEDGE_PROJECT_ID,
  OTHER_KNOWLEDGE_PROJECT_ID,
  installRouteXhr,
  jsonResponse,
  knowledgeResource,
  readyUploadInput,
  renderTestRoutes,
  trackedResponse,
  uploadCreateResponse,
  writableResourcePage,
} from "./appRoutesHarness.tsx";

installAppRouteLifecycle();

test("the project knowledge route renders resource metadata and every processing state", async () => {
  const projectId = "00000000-0000-4000-8000-000000004001";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => jsonResponse({
      capabilities: { canWrite: false },
      items: [
        knowledgeResource({
          id: "00000000-0000-4000-8000-000000005001",
          title: "架构决策.pdf",
          mediaType: "application/pdf",
          sizeBytes: 1536,
          status: "queued",
        }),
        knowledgeResource({
          id: "00000000-0000-4000-8000-000000005002",
          title: "交付清单.docx",
          mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          sizeBytes: 2 * 1024 * 1024,
          status: "processing",
        }),
        knowledgeResource({
          id: "00000000-0000-4000-8000-000000005003",
          title: "值班说明.txt",
          mediaType: "text/plain",
          sizeBytes: 512,
          status: "ready",
        }),
        knowledgeResource({
          id: "00000000-0000-4000-8000-000000005004",
          title: "损坏报告.pdf",
          mediaType: "application/pdf",
          sizeBytes: 10 * 1024 * 1024,
          status: "failed",
        }),
        {
          id: "00000000-0000-4000-8000-000000005005",
          title: "等待版本.md",
          sourceType: "zip_entry",
          createdAt: "2026-08-21T02:00:00Z",
          updatedAt: "2026-08-22T02:00:00Z",
          latestVersion: null,
        },
        {
          id: "00000000-0000-4000-8000-000000005015",
          title: "等待上传版本.txt",
          sourceType: "upload",
          createdAt: "2026-08-21T02:00:00Z",
          updatedAt: "2026-08-22T02:00:00Z",
          latestVersion: null,
        },
      ],
      nextCursor: null,
    })),
  );

  renderTestRoutes(`/projects/${projectId}/knowledge`, { restoredIdentity: IDENTITY });

  expect(await screen.findByText("只读访问")).toBeInTheDocument();
  const list = screen.getByRole("list", { name: "知识资料" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(6);
  for (const [title, state] of [
    ["架构决策.pdf", "等待处理"], ["交付清单.docx", "处理中"],
    ["值班说明.txt", "可检索"], ["损坏报告.pdf", "处理失败"],
    ["等待版本.md", "等待版本"], ["等待上传版本.txt", "等待版本"],
  ] as const) {
    expect(within(within(list).getByText(title).closest("li") as HTMLElement)
      .getByText(state, { selector: ".knowledge-resource-status .workbench-sr-only" })).toBeInTheDocument();
  }
  expect(within(list).getByText("架构决策.pdf").closest("li")?.querySelector(".knowledge-resource-metadata")).toHaveTextContent(
    "PDF1.5 KB2026年8月22日",
  );
  expect(within(list).getByText("交付清单.docx").closest("li")?.querySelector(".knowledge-resource-metadata")).toHaveTextContent(
    "DOCX2.0 MB",
  );
  expect(within(list).getByText("值班说明.txt").closest("li")?.querySelector(".knowledge-resource-metadata")).toHaveTextContent(
    "纯文本512 B",
  );
  expect(within(list).getByText("损坏报告.pdf").closest("li")?.querySelector(".knowledge-resource-metadata")).toHaveTextContent(
    "PDF10.0 MB",
  );
  expect(within(list).getByText("等待版本.md").closest("li")?.querySelector(".knowledge-resource-metadata")).toHaveTextContent(
    "文件类型待生成文件大小待生成ZIP 内文件",
  );
  const uploadWithoutVersion = within(list).getByText("等待上传版本.txt").closest("li");
  expect(uploadWithoutVersion?.querySelector(".knowledge-resource-metadata")).toHaveTextContent(
    "文件类型待生成文件大小待生成",
  );
  expect(within(uploadWithoutVersion as HTMLElement).queryByText("ZIP 内文件")).toBeNull();
});

test("resource details abort on collapse and reauthorize on every reopen", async () => {
  const resourceId = "00000000-0000-4000-8000-000000005021";
  const detail = knowledgeResource({
    id: resourceId,
    title: "重开授权手册.pdf",
    mediaType: "application/pdf",
    sizeBytes: 2048,
    status: "ready",
  });
  const firstDetail = trackedResponse(() => jsonResponse(detail));
  const detailRequests: Request[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    const pathname = new URL(request.url).pathname;
    if (pathname.endsWith("/knowledge/resources")) {
      return jsonResponse({ capabilities: { canWrite: false }, items: [detail], nextCursor: null });
    }
    if (pathname.endsWith(`/knowledge/resources/${resourceId}`)) {
      detailRequests.push(request);
      return detailRequests.length === 1 ? firstDetail.promise : jsonResponse(detail);
    }
    throw new Error(`Unexpected request: ${request.method} ${pathname}`);
  }));
  const user = userEvent.setup();

  renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, { restoredIdentity: IDENTITY });

  const row = (await screen.findByText(detail.title)).closest("li");
  const toggle = within(row as HTMLElement).getByRole("button", { name: /^查看.*资料详情$/ });
  expect(toggle).toHaveAttribute("aria-pressed", "false");
  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-pressed", "true");
  expect(toggle.getAttribute("aria-controls")).toMatch(/^knowledge-center-resource-/);
  expect(screen.getByText("正在读取资料详情…")).toBeVisible();

  await user.click(screen.getByRole("button", { name: `关闭${detail.title}标签` }));

  await waitFor(() => expect(toggle).toHaveAttribute("aria-pressed", "false"));
  expect(screen.queryByText("正在读取资料详情…")).toBeNull();
  expect(detailRequests[0]?.signal.aborted).toBe(true);
  expect(screen.queryByRole("tab", { name: detail.title })).toBeNull();
  await user.click(toggle);
  expect(await screen.findByRole("region", { name: `${detail.title} 资料详情` })).toBeVisible();
  expect(detailRequests).toHaveLength(2);
});

test("a session-invalid resource detail expires the real session boundary", async () => {
  const resourceId = "00000000-0000-4000-8000-000000005022";
  const detail = knowledgeResource({
    id: resourceId,
    title: "会话失效详情.pdf",
    mediaType: "application/pdf",
    sizeBytes: 1024,
    status: "ready",
  });
  const requests: Request[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    requests.push(request);
    const pathname = new URL(request.url).pathname;
    if (pathname.endsWith("/knowledge/resources")) {
      return jsonResponse({ capabilities: { canWrite: false }, items: [detail], nextCursor: null });
    }
    return jsonResponse({
      code: "session_invalid",
      message: "会话已过期",
      traceId: "trace-detail-session-401",
    }, 401);
  }));
  const user = userEvent.setup();
  const { queryClient } = renderTestRoutes(
    `/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`,
    { restoredIdentity: IDENTITY },
  );

  const row = (await screen.findByText(detail.title)).closest("li");
  await user.click(within(row as HTMLElement).getByRole("button", { name: /^查看.*资料详情$/ }));

  expect(await screen.findByRole("heading", { name: "登录 Cairn" })).toBeInTheDocument();
  expect(requests).toHaveLength(2);
  expect(requests.every((request) => request.signal.aborted)).toBe(true);
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  expect(screen.queryByText(detail.title)).toBeNull();
});

test("a writer retry refreshes the exact list and only marks existing search results stale", async () => {
  const resourceId = "00000000-0000-4000-8000-000000005031";
  const failed = knowledgeResource({
    id: resourceId,
    title: "等待人工重试.pdf",
    mediaType: "application/pdf",
    sizeBytes: 1024,
    status: "failed",
  });
  const queued = { ...failed, updatedAt: "2026-09-06T05:00:00Z", latestVersion: {
    ...failed.latestVersion!, status: "queued" as const, processingStartedAt: null,
    errorCode: null, retryable: false,
  } };
  let listRequests = 0;
  let searchRequests = 0;
  const retryRequests: Request[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    const pathname = new URL(request.url).pathname;
    if (request.method === "POST" && pathname.endsWith("/knowledge/search")) {
      searchRequests += 1;
      return jsonResponse({ retrievalMode: "hybrid", results: [{
        resourceId,
        resourceVersionId: failed.latestVersion!.id,
        chunkId: "00000000-0000-4000-8000-000000007031",
        title: failed.title,
        mediaType: "application/pdf",
        excerpt: "重试前仍可见的搜索结果",
        locator: { type: "pdf", page: 1 },
        score: 0.8,
      }] });
    }
    if (request.method === "POST" && pathname.endsWith("/retry")) {
      retryRequests.push(request);
      return jsonResponse(queued);
    }
    if (pathname.endsWith(`/knowledge/resources/${resourceId}`)) return jsonResponse(failed);
    if (pathname.endsWith("/knowledge/resources")) {
      listRequests += 1;
      return jsonResponse({ capabilities: { canWrite: true }, items: [
        listRequests === 1 ? failed : queued,
      ], nextCursor: null });
    }
    throw new Error(`Unexpected request: ${request.method} ${pathname}`);
  }));
  const user = userEvent.setup();
  const { queryClient } = renderTestRoutes(
    `/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`,
    { restoredIdentity: IDENTITY },
  );

  const row = (await screen.findByText(failed.title)).closest("li")!;
  await user.type(screen.getByLabelText("搜索项目知识"), "人工重试");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  expect(await screen.findByText("重试前仍可见的搜索结果")).toBeVisible();
  await user.click(within(row).getByRole("button", { name: /^查看.*资料详情$/ }));
  await user.click(await screen.findByRole("button", { name: "重新处理失败版本" }));

  await waitFor(() => expect(listRequests).toBe(2));
  expect(retryRequests).toHaveLength(1);
  expect(retryRequests[0]!.headers.get("X-CSRF-Token")).toBe(IDENTITY.csrfToken);
  expect(searchRequests).toBe(1);
  expect(screen.getByText("等待处理", { selector: "dd" })).toBeVisible();
  expect(queryClient.getQueryState([
    "project-knowledge", IDENTITY.organization.id, KNOWLEDGE_PROJECT_ID,
    "search", "人工重试", 10,
  ])).toMatchObject({ isInvalidated: true, fetchStatus: "idle" });
});

test("confirmed delete cancels reads before purging facts, resets visible search, and focuses its notice", async () => {
  const resourceId = "00000000-0000-4000-8000-000000005032";
  const survivorId = "00000000-0000-4000-8000-000000005033";
  const target = knowledgeResource({
    id: resourceId, title: "需要删除的资料.pdf", mediaType: "application/pdf",
    sizeBytes: 1024, status: "failed",
  });
  const survivor = knowledgeResource({
    id: survivorId, title: "继续保留的资料.pdf", mediaType: "application/pdf",
    sizeBytes: 2048, status: "ready",
  });
  let listRequests = 0;
  let searchRequests = 0;
  let deleteRequests = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    const pathname = new URL(request.url).pathname;
    if (request.method === "POST" && pathname.endsWith("/knowledge/search")) {
      searchRequests += 1;
      return jsonResponse({ retrievalMode: "hybrid", results: [{
        resourceId,
        resourceVersionId: target.latestVersion!.id,
        chunkId: "00000000-0000-4000-8000-000000007032",
        title: target.title,
        mediaType: "application/pdf",
        excerpt: "删除前可见搜索摘录",
        locator: { type: "pdf", page: 2 },
        score: 0.9,
      }] });
    }
    if (request.method === "DELETE") {
      deleteRequests += 1;
      return new Response(null, { status: 204 });
    }
    if (pathname.endsWith(`/knowledge/resources/${resourceId}`)) return jsonResponse(target);
    if (pathname.endsWith("/knowledge/resources")) {
      listRequests += 1;
      return jsonResponse({ capabilities: { canWrite: true }, items: [target, survivor], nextCursor: null });
    }
    throw new Error(`Unexpected request: ${request.method} ${pathname}`);
  }));
  const user = userEvent.setup();
  const { queryClient } = renderTestRoutes(
    `/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`,
    { restoredIdentity: IDENTITY },
  );
  const row = (await screen.findByText(target.title)).closest("li")!;
  await user.type(screen.getByLabelText("搜索项目知识"), "删除前查询");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  expect(await screen.findByText("删除前可见搜索摘录")).toBeVisible();
  queryClient.setQueryData([
    "project-knowledge", IDENTITY.organization.id, KNOWLEDGE_PROJECT_ID,
    "citation-context", resourceId, target.latestVersion!.id,
    "00000000-0000-4000-8000-000000007032",
  ], { private: "target citation" });
  queryClient.setQueryData([
    "project-knowledge", IDENTITY.organization.id, OTHER_KNOWLEDGE_PROJECT_ID,
    "resource", resourceId,
  ], { private: "unrelated project" });
  await user.click(within(row).getByRole("button", { name: /^查看.*资料详情$/ }));
  await user.click(await screen.findByRole("button", { name: "删除资料" }));
  await user.click(screen.getByRole("button", { name: "确认删除资料" }));

  const notice = await screen.findByRole("status", { name: "资料删除结果" });
  expect(notice).toHaveTextContent(`已删除资料：${target.title}`);
  await waitFor(() => expect(notice).toHaveFocus());
  expect(screen.queryByText(target.title)).toBeNull();
  expect(screen.getByText(survivor.title)).toBeVisible();
  expect(screen.queryByText("删除前可见搜索摘录")).toBeNull();
  expect(screen.getByLabelText("搜索项目知识")).toHaveValue("");
  expect(deleteRequests).toBe(1);
  expect(listRequests).toBe(1);
  expect(searchRequests).toBe(1);
  expect(queryClient.getQueryData([
    "project-knowledge", IDENTITY.organization.id, KNOWLEDGE_PROJECT_ID,
    "resource", resourceId,
  ])).toBeUndefined();
  expect(queryClient.getQueryData([
    "project-knowledge", IDENTITY.organization.id, KNOWLEDGE_PROJECT_ID,
    "citation-context", resourceId, target.latestVersion!.id,
    "00000000-0000-4000-8000-000000007032",
  ])).toBeUndefined();
  expect(queryClient.getQueryData([
    "project-knowledge", IDENTITY.organization.id, OTHER_KNOWLEDGE_PROJECT_ID,
    "resource", resourceId,
  ])).toEqual({ private: "unrelated project" });
});

test.each([
  [200, true],
  [404, false],
] as const)("a mutation 404 rechecks the list and keeps only a still-readable workspace: list %s",
  async (listStatus, workspaceRemains) => {
    const resourceId = "00000000-0000-4000-8000-000000005034";
    const target = knowledgeResource({
      id: resourceId, title: "删除时权限变化.pdf", mediaType: "application/pdf",
      sizeBytes: 1024, status: "failed",
    });
    let listRequests = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const request = input as Request;
      const pathname = new URL(request.url).pathname;
      if (request.method === "DELETE") return jsonResponse({
        code: "not_found", message: "资料不存在", traceId: "trace-delete-404",
      }, 404);
      if (pathname.endsWith(`/knowledge/resources/${resourceId}`)) return jsonResponse(target);
      if (pathname.endsWith("/knowledge/resources")) {
        listRequests += 1;
        if (listRequests > 1 && listStatus === 404) return jsonResponse({
          code: "not_found", message: "项目不存在", traceId: "trace-list-404",
        }, 404);
        return jsonResponse({ capabilities: { canWrite: listRequests === 1 }, items: [target], nextCursor: null });
      }
      throw new Error(`Unexpected request: ${request.method} ${pathname}`);
    }));
    const user = userEvent.setup();
    renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, { restoredIdentity: IDENTITY });
    const row = (await screen.findByText(target.title)).closest("li")!;
    await user.click(within(row).getByRole("button", { name: /^查看.*资料详情$/ }));
    await user.click(await screen.findByRole("button", { name: "删除资料" }));
    await user.click(screen.getByRole("button", { name: "确认删除资料" }));

    await waitFor(() => expect(listRequests).toBe(2));
    if (workspaceRemains) {
      expect(screen.getByRole("region", { name: "项目知识工作区" })).toBeVisible();
      expect(screen.getByText("只读访问")).toBeVisible();
      expect(screen.getByText("该资料已不可用，正在重新检查项目知识访问权限。")).toBeVisible();
      expect(screen.queryByRole("button", { name: "删除资料" })).toBeNull();
    } else {
      expect(await screen.findByRole("alert")).toHaveTextContent("项目不存在");
      expect(screen.queryByText(target.title)).toBeNull();
    }
  });

test("a 409 retry conflict refreshes the resource before another action is possible", async () => {
  const resourceId = "00000000-0000-4000-8000-000000005035";
  const failed = knowledgeResource({
    id: resourceId, title: "冲突后刷新.pdf", mediaType: "application/pdf",
    sizeBytes: 1024, status: "failed",
  });
  const refreshed = { ...failed, latestVersion: { ...failed.latestVersion!, retryable: false } };
  let detailReads = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    const pathname = new URL(request.url).pathname;
    if (request.method === "POST" && pathname.endsWith("/retry")) return jsonResponse({
      code: "version_not_retryable", message: "该版本当前不能重试", traceId: "trace-retry-409",
    }, 409);
    if (pathname.endsWith(`/knowledge/resources/${resourceId}`)) {
      detailReads += 1;
      return jsonResponse(detailReads === 1 ? failed : refreshed);
    }
    if (pathname.endsWith("/knowledge/resources")) return jsonResponse({
      capabilities: { canWrite: true }, items: [failed], nextCursor: null,
    });
    throw new Error(`Unexpected request: ${request.method} ${pathname}`);
  }));
  const user = userEvent.setup();
  renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, { restoredIdentity: IDENTITY });
  const row = (await screen.findByText(failed.title)).closest("li")!;
  await user.click(within(row).getByRole("button", { name: /^查看.*资料详情$/ }));
  await user.click(await screen.findByRole("button", { name: "重新处理失败版本" }));

  await waitFor(() => expect(detailReads).toBe(2));
  expect(screen.getByText("该版本当前不能重试")).toBeVisible();
  expect(screen.getByText("请求编号：trace-retry-409")).toBeVisible();
  expect(screen.queryByRole("button", { name: "重新处理失败版本" })).toBeNull();
  expect(screen.getByRole("button", { name: "删除资料" })).toBeEnabled();
});

test.each(["retry", "delete"] as const)(
  "a session-invalid %s mutation expires the real SessionProvider boundary",
  async (operation) => {
    const resourceId = operation === "retry"
      ? "00000000-0000-4000-8000-000000005036"
      : "00000000-0000-4000-8000-000000005037";
    const target = knowledgeResource({
      id: resourceId, title: `${operation}-会话失效.pdf`, mediaType: "application/pdf",
      sizeBytes: 1024, status: "failed",
    });
    const mutationRequests: Request[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const request = input as Request;
      const pathname = new URL(request.url).pathname;
      if (request.method === "POST" || request.method === "DELETE") {
        mutationRequests.push(request);
        return jsonResponse({
          code: "session_invalid", message: "会话已过期", traceId: `trace-${operation}-401`,
        }, 401);
      }
      if (pathname.endsWith(`/knowledge/resources/${resourceId}`)) return jsonResponse(target);
      return jsonResponse({ capabilities: { canWrite: true }, items: [target], nextCursor: null });
    }));
    const user = userEvent.setup();
    const { queryClient } = renderTestRoutes(
      `/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, { restoredIdentity: IDENTITY },
    );
    const row = (await screen.findByText(target.title)).closest("li")!;
    await user.click(within(row).getByRole("button", { name: /^查看.*资料详情$/ }));
    if (operation === "retry") {
      await user.click(await screen.findByRole("button", { name: "重新处理失败版本" }));
    } else {
      await user.click(await screen.findByRole("button", { name: "删除资料" }));
      await user.click(screen.getByRole("button", { name: "确认删除资料" }));
    }

    expect(await screen.findByRole("heading", { name: "登录 Cairn" })).toBeVisible();
    expect(mutationRequests).toHaveLength(1);
    expect(mutationRequests[0]!.signal.aborted).toBe(true);
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
  },
);

test("a project change aborts a pending delete and its late response cannot purge the new workspace", async () => {
  const oldTarget = knowledgeResource({
    id: "00000000-0000-4000-8000-000000005038", title: "旧项目待删除.pdf",
    mediaType: "application/pdf", sizeBytes: 1024, status: "failed",
  });
  const newTarget = knowledgeResource({
    id: "00000000-0000-4000-8000-000000005039", title: "新项目保留.pdf",
    mediaType: "application/pdf", sizeBytes: 1024, status: "ready",
  });
  const lateDelete = trackedResponse(() => new Response(null, { status: 204 }));
  let deleteRequest: Request | null = null;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    const pathname = new URL(request.url).pathname;
    if (request.method === "DELETE") {
      deleteRequest = request;
      return lateDelete.promise;
    }
    if (pathname.endsWith(`/knowledge/resources/${oldTarget.id}`)) return jsonResponse(oldTarget);
    const selected = pathname.includes(OTHER_KNOWLEDGE_PROJECT_ID) ? newTarget : oldTarget;
    return jsonResponse({ capabilities: { canWrite: true }, items: [selected], nextCursor: null });
  }));
  const user = userEvent.setup();
  const rendered = renderTestRoutes(
    `/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, { restoredIdentity: IDENTITY },
  );
  const row = (await screen.findByText(oldTarget.title)).closest("li")!;
  await user.click(within(row).getByRole("button", { name: /^查看.*资料详情$/ }));
  await user.click(await screen.findByRole("button", { name: "删除资料" }));
  await user.click(screen.getByRole("button", { name: "确认删除资料" }));
  await waitFor(() => expect(deleteRequest).not.toBeNull());

  rendered.navigate(`/projects/${OTHER_KNOWLEDGE_PROJECT_ID}/knowledge`);
  expect(await screen.findByText(newTarget.title)).toBeVisible();
  expect((deleteRequest as Request | null)?.signal.aborted).toBe(true);
  await act(async () => lateDelete.resolve(new Response(null, { status: 204 })));
  expect(screen.getByText(newTarget.title)).toBeVisible();
  expect(screen.queryByRole("status", { name: "资料删除结果" })).toBeNull();
});

test("a same-project session generation change aborts retry and ignores its late success", async () => {
  const oldTarget = knowledgeResource({
    id: "00000000-0000-4000-8000-000000005040", title: "旧会话待重试.pdf",
    mediaType: "application/pdf", sizeBytes: 1024, status: "failed",
  });
  const newTarget = knowledgeResource({
    id: "00000000-0000-4000-8000-000000005041", title: "新会话同项目资料.pdf",
    mediaType: "application/pdf", sizeBytes: 1024, status: "ready",
  });
  const queuedOld = { ...oldTarget, latestVersion: {
    ...oldTarget.latestVersion!, status: "queued" as const, errorCode: null, retryable: false,
  } };
  const lateRetry = trackedResponse(() => jsonResponse(queuedOld));
  let retryRequest: Request | null = null;
  let listRequests = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    const pathname = new URL(request.url).pathname;
    if (request.method === "POST" && pathname.endsWith("/retry")) {
      retryRequest = request;
      return lateRetry.promise;
    }
    if (pathname.endsWith(`/knowledge/resources/${oldTarget.id}`)) return jsonResponse(oldTarget);
    listRequests += 1;
    return jsonResponse({
      capabilities: { canWrite: true },
      items: [listRequests === 1 ? oldTarget : newTarget],
      nextCursor: null,
    });
  }));
  const user = userEvent.setup();
  const rendered = renderTestRoutes(
    `/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, { restoredIdentity: IDENTITY },
  );
  const row = (await screen.findByText(oldTarget.title)).closest("li")!;
  await user.click(within(row).getByRole("button", { name: /^查看.*资料详情$/ }));
  await user.click(await screen.findByRole("button", { name: "重新处理失败版本" }));
  await waitFor(() => expect(retryRequest).not.toBeNull());

  rendered.establishSession({
    ...IDENTITY,
    user: { ...IDENTITY.user, id: "00000000-0000-4000-8000-000000001098" },
  });

  expect(await screen.findByText(newTarget.title)).toBeVisible();
  expect((retryRequest as Request | null)?.signal.aborted).toBe(true);
  await act(async () => lateRetry.resolve(jsonResponse(queuedOld)));
  expect(screen.getByText(newTarget.title)).toBeVisible();
  expect(screen.queryByText(oldTarget.title)).toBeNull();
  expect(screen.queryByRole("status", { name: "资料删除结果" })).toBeNull();
});

test("closing and reopening the same resource aborts a mutation and never reveals its late result", async () => {
  const target = knowledgeResource({
    id: "00000000-0000-4000-8000-000000005042", title: "重开后重新授权.pdf",
    mediaType: "application/pdf", sizeBytes: 1024, status: "failed",
  });
  const queued = { ...target, latestVersion: {
    ...target.latestVersion!, status: "queued" as const, errorCode: null, retryable: false,
  } };
  const lateRetry = trackedResponse(() => jsonResponse(queued));
  let retryRequest: Request | null = null;
  let detailReads = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    const pathname = new URL(request.url).pathname;
    if (request.method === "POST" && pathname.endsWith("/retry")) {
      retryRequest = request;
      return lateRetry.promise;
    }
    if (pathname.endsWith(`/knowledge/resources/${target.id}`)) {
      detailReads += 1;
      return jsonResponse(target);
    }
    return jsonResponse({ capabilities: { canWrite: true }, items: [target], nextCursor: null });
  }));
  const user = userEvent.setup();
  renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, { restoredIdentity: IDENTITY });
  const row = (await screen.findByText(target.title)).closest("li")!;
  const toggle = within(row).getByRole("button", { name: /^查看.*资料详情$/ });
  await user.click(toggle);
  await user.click(await screen.findByRole("button", { name: "重新处理失败版本" }));
  await waitFor(() => expect(retryRequest).not.toBeNull());

  await user.click(screen.getByRole("button", { name: `关闭${target.title}标签` }));
  expect((retryRequest as Request | null)?.signal.aborted).toBe(true);
  await user.click(within(row).getByRole("button", { name: /^查看.*资料详情$/ }));
  expect(await screen.findByText("文件解析失败，请刷新状态或联系管理员。")).toBeVisible();
  expect(detailReads).toBe(2);
  await act(async () => lateRetry.resolve(jsonResponse(queued)));
  expect(screen.getByText("处理失败", { selector: "dd" })).toBeVisible();
  expect(screen.queryByText("等待处理", { selector: "dd" })).toBeNull();
  expect(screen.getByRole("button", { name: "重新处理失败版本" })).toBeEnabled();
});

test.each(["retry", "delete"] as const)(
  "StrictMode keeps a successful %s callback live after its setup probe",
  async (operation) => {
    const target = knowledgeResource({
      id: operation === "retry"
        ? "00000000-0000-4000-8000-000000005043"
        : "00000000-0000-4000-8000-000000005044",
      title: `StrictMode-${operation}.pdf`,
      mediaType: "application/pdf",
      sizeBytes: 1024,
      status: "failed",
    });
    const queued = { ...target, latestVersion: {
      ...target.latestVersion!, status: "queued" as const, processingStartedAt: null,
      errorCode: null, retryable: false,
    } };
    const mutationRequests: Request[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const request = input as Request;
      const pathname = new URL(request.url).pathname;
      if (request.method === "POST" || request.method === "DELETE") {
        mutationRequests.push(request);
        return request.method === "POST"
          ? jsonResponse(queued)
          : new Response(null, { status: 204 });
      }
      if (pathname.endsWith(`/knowledge/resources/${target.id}`)) return jsonResponse(target);
      return jsonResponse({ capabilities: { canWrite: true }, items: [target], nextCursor: null });
    }));
    const user = userEvent.setup();
    renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, {
      restoredIdentity: IDENTITY,
      strictMode: true,
    });
    const row = (await screen.findByText(target.title)).closest("li")!;
    await user.click(within(row).getByRole("button", { name: /^查看.*资料详情$/ }));
    if (operation === "retry") {
      await user.click(await screen.findByRole("button", { name: "重新处理失败版本" }));
      expect(await screen.findByText("等待处理", { selector: "dd" })).toBeVisible();
    } else {
      await user.click(await screen.findByRole("button", { name: "删除资料" }));
      await user.click(screen.getByRole("button", { name: "确认删除资料" }));
      expect(await screen.findByRole("status", { name: "资料删除结果" })).toHaveTextContent(
        `已删除资料：${target.title}`,
      );
      expect(screen.queryByText(target.title)).toBeNull();
    }
    expect(mutationRequests).toHaveLength(1);
  },
);

test.each(["retry", "delete"] as const)(
  "a delayed old-session 401 from %s cannot expire the replacement session",
  async (operation) => {
    const oldTarget = knowledgeResource({
      id: operation === "retry"
        ? "00000000-0000-4000-8000-000000005045"
        : "00000000-0000-4000-8000-000000005046",
      title: `旧会话延迟401-${operation}.pdf`,
      mediaType: "application/pdf",
      sizeBytes: 1024,
      status: "failed",
    });
    const newTarget = knowledgeResource({
      id: operation === "retry"
        ? "00000000-0000-4000-8000-000000005047"
        : "00000000-0000-4000-8000-000000005048",
      title: `替换会话保留-${operation}.pdf`,
      mediaType: "application/pdf",
      sizeBytes: 1024,
      status: "ready",
    });
    const late401 = trackedResponse(() => jsonResponse({
      code: "session_invalid", message: "旧会话已失效", traceId: `trace-old-${operation}-401`,
    }, 401));
    let mutationRequest: Request | null = null;
    let listRequests = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const request = input as Request;
      const pathname = new URL(request.url).pathname;
      if (request.method === "POST" || request.method === "DELETE") {
        mutationRequest = request;
        return late401.promise;
      }
      if (pathname.endsWith(`/knowledge/resources/${oldTarget.id}`)) return jsonResponse(oldTarget);
      listRequests += 1;
      return jsonResponse({
        capabilities: { canWrite: true },
        items: [listRequests === 1 ? oldTarget : newTarget],
        nextCursor: null,
      });
    }));
    const user = userEvent.setup();
    const rendered = renderTestRoutes(
      `/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, { restoredIdentity: IDENTITY },
    );
    const row = (await screen.findByText(oldTarget.title)).closest("li")!;
    await user.click(within(row).getByRole("button", { name: /^查看.*资料详情$/ }));
    if (operation === "retry") {
      await user.click(await screen.findByRole("button", { name: "重新处理失败版本" }));
    } else {
      await user.click(await screen.findByRole("button", { name: "删除资料" }));
      await user.click(screen.getByRole("button", { name: "确认删除资料" }));
    }
    await waitFor(() => expect(mutationRequest).not.toBeNull());
    rendered.establishSession({
      ...IDENTITY,
      user: { ...IDENTITY.user, id: "00000000-0000-4000-8000-000000001097" },
    });
    expect(await screen.findByText(newTarget.title)).toBeVisible();
    expect((mutationRequest as Request | null)?.signal.aborted).toBe(true);

    await act(async () => late401.resolve(jsonResponse({
      code: "session_invalid", message: "旧会话已失效", traceId: `trace-old-${operation}-401`,
    }, 401)));

    expect(screen.getByText(newTarget.title)).toBeVisible();
    expect(screen.queryByRole("heading", { name: "登录 Cairn" })).toBeNull();
    expect(screen.queryByText(oldTarget.title)).toBeNull();
  },
);

test.each([
  [200, true],
  [404, false],
])("a detail 404 rechecks the exact resource list and keeps the workspace only when it returns %s",
  async (listRecheckStatus, workspaceRemains) => {
    const resourceId = "00000000-0000-4000-8000-000000005023";
    const detail = knowledgeResource({
      id: resourceId,
      title: "本地消失详情.pdf",
      mediaType: "application/pdf",
      sizeBytes: 1024,
      status: "ready",
    });
    let listRequests = 0;
    let searchRequests = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const request = input as Request;
      const pathname = new URL(request.url).pathname;
      if (request.method === "POST") {
        searchRequests += 1;
        return jsonResponse({
          retrievalMode: "hybrid",
          results: [{
            resourceId,
            resourceVersionId: detail.latestVersion?.id,
            chunkId: "00000000-0000-4000-8000-000000007023",
            title: "详情撤销前结果",
            mediaType: "application/pdf",
            excerpt: "详情撤销前搜索摘录",
            locator: { type: "pdf", page: 1 },
            score: 0.9,
          }],
        });
      }
      if (pathname.endsWith(`/knowledge/resources/${resourceId}`)) {
        return jsonResponse({
          code: "not_found",
          message: "资料不存在",
          traceId: "trace-route-detail-404",
        }, 404);
      }
      listRequests += 1;
      if (listRequests > 1 && listRecheckStatus === 404) {
        return jsonResponse({
          code: "not_found",
          message: "项目或知识资料不存在",
          traceId: "trace-route-list-404",
        }, 404);
      }
      return jsonResponse({ capabilities: { canWrite: false }, items: [detail], nextCursor: null });
    }));
    const user = userEvent.setup();

    const { queryClient } = renderTestRoutes(
      `/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`,
      { restoredIdentity: IDENTITY },
    );
    const row = (await screen.findByText(detail.title)).closest("li");
    await user.type(screen.getByLabelText("搜索项目知识"), "详情撤销前搜索");
    await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
    expect(await screen.findByText("详情撤销前搜索摘录")).toBeVisible();
    await user.click(within(row as HTMLElement).getByRole("button", { name: /^查看.*资料详情$/ }));
    await waitFor(() => expect(listRequests).toBe(2));

    expect(searchRequests).toBe(1);
    const searchState = queryClient.getQueryState([
      "project-knowledge", IDENTITY.organization.id, KNOWLEDGE_PROJECT_ID,
      "search", "详情撤销前搜索", 10,
    ]);
    expect(searchState).toMatchObject({ isInvalidated: true, fetchStatus: "idle" });
    if (workspaceRemains) {
      expect(await screen.findByText("该资料已不可用，正在重新检查项目知识访问权限。"))
        .toBeVisible();
      expect(screen.getByRole("region", { name: "项目知识工作区" })).toBeVisible();
      expect(screen.getByText(detail.title, { selector: ".knowledge-resource-select strong" })).toBeVisible();
    } else {
      expect(await screen.findByRole("alert")).toHaveTextContent("项目或知识资料不存在");
      expect(screen.queryByText(detail.title)).toBeNull();
      expect(screen.queryByLabelText("搜索项目知识")).toBeNull();
    }
  });

test("a project transition aborts a pending detail and cannot reveal its late response", async () => {
  const oldResource = knowledgeResource({
    id: "00000000-0000-4000-8000-000000005024",
    title: "旧项目详情.pdf",
    mediaType: "application/pdf",
    sizeBytes: 1024,
    status: "ready",
  });
  const newResource = knowledgeResource({
    id: "00000000-0000-4000-8000-000000005025",
    title: "新项目资料.pdf",
    mediaType: "application/pdf",
    sizeBytes: 2048,
    status: "queued",
  });
  const oldDetail = trackedResponse(() => jsonResponse(oldResource));
  let oldDetailRequest: Request | null = null;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    const pathname = new URL(request.url).pathname;
    if (pathname.endsWith(`/knowledge/resources/${oldResource.id}`)) {
      oldDetailRequest = request;
      return oldDetail.promise;
    }
    const selected = pathname.includes(OTHER_KNOWLEDGE_PROJECT_ID) ? newResource : oldResource;
    return jsonResponse({ capabilities: { canWrite: false }, items: [selected], nextCursor: null });
  }));
  const user = userEvent.setup();
  const rendered = renderTestRoutes(
    `/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`,
    { restoredIdentity: IDENTITY },
  );
  const oldRow = (await screen.findByText(oldResource.title)).closest("li");
  await user.click(within(oldRow as HTMLElement).getByRole("button", { name: /^查看.*资料详情$/ }));
  expect(screen.getByText("正在读取资料详情…")).toBeVisible();

  rendered.navigate(`/projects/${OTHER_KNOWLEDGE_PROJECT_ID}/knowledge`);

  expect(await screen.findByText(newResource.title)).toBeVisible();
  expect((oldDetailRequest as Request | null)?.signal.aborted).toBe(true);
  await act(async () => oldDetail.resolve(jsonResponse(oldResource)));
  expect(screen.queryByText("旧项目详情.pdf", { selector: "strong" })).toBeNull();
  expect(screen.queryByRole("link", { name: /下载资料/ })).toBeNull();
});

test("a same-project session generation change destroys authorized detail state", async () => {
  const oldResource = knowledgeResource({
    id: "00000000-0000-4000-8000-000000005026",
    title: "旧会话授权详情.pdf",
    mediaType: "application/pdf",
    sizeBytes: 1024,
    status: "ready",
  });
  const newResource = knowledgeResource({
    id: "00000000-0000-4000-8000-000000005027",
    title: "新会话资料.pdf",
    mediaType: "application/pdf",
    sizeBytes: 2048,
    status: "queued",
  });
  let listRequests = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    const pathname = new URL(request.url).pathname;
    if (pathname.endsWith(`/knowledge/resources/${oldResource.id}`)) {
      return jsonResponse(oldResource);
    }
    listRequests += 1;
    return jsonResponse({
      capabilities: { canWrite: false },
      items: [listRequests === 1 ? oldResource : newResource],
      nextCursor: null,
    });
  }));
  const user = userEvent.setup();
  const rendered = renderTestRoutes(
    `/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`,
    { restoredIdentity: IDENTITY },
  );
  const oldRow = (await screen.findByText(oldResource.title)).closest("li");
  await user.click(within(oldRow as HTMLElement).getByRole("button", { name: /^查看.*资料详情$/ }));
  expect(await screen.findByRole("link", { name: /下载资料.*新标签页/ })).toBeVisible();

  rendered.establishSession({
    ...IDENTITY,
    user: { ...IDENTITY.user, id: "00000000-0000-4000-8000-000000001099" },
  });

  expect(await screen.findByText(newResource.title)).toBeVisible();
  expect(screen.queryByText(oldResource.title)).toBeNull();
  expect(screen.queryByRole("region", { name: `${oldResource.title} 资料详情` })).toBeNull();
  expect(screen.queryByRole("link", { name: /下载资料/ })).toBeNull();
  expect(listRequests).toBe(2);
});


test("the project knowledge assistant keeps its context with a trailing slash", async () => {
  const projectId = "00000000-0000-4000-8000-000000004001";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => jsonResponse({
      capabilities: { canWrite: true },
      items: [],
      nextCursor: null,
    })),
  );
  renderTestRoutes(`/projects/${projectId}/knowledge/`, { restoredIdentity: IDENTITY });

  expect(await screen.findByRole("heading", { level: 1, name: "测试项目" })).toBeInTheDocument();
  expect(await screen.findByRole("complementary", { name: "岑宁问答面板" }))
    .toHaveTextContent("岑宁项目问答 · 助手独立对话");
});

test("account menu exposes identity and logout without duplicating session state", async () => {
  const user = userEvent.setup();
  renderTestRoutes("/documents", { restoredIdentity: IDENTITY });

  await user.click(await screen.findByText("演示用户"));
  expect(screen.getByText("demo@cairn.dev")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "退出" }));
  expect(await screen.findByRole("heading", { name: "登录 Cairn" })).toBeInTheDocument();
});

test("a direct knowledge link shows its exact project and opens resource details in the center", async () => {
  const resource = knowledgeResource({
    id: "00000000-0000-4000-8000-000000005081",
    title: "入职手册.pdf", mediaType: "application/pdf", sizeBytes: 1024, status: "ready",
  });
  const requests: Request[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    requests.push(request);
    const pathname = new URL(request.url).pathname;
    if (pathname === `/api/v1/projects/${KNOWLEDGE_PROJECT_ID}`) return jsonResponse({
      id: KNOWLEDGE_PROJECT_ID, name: "核心攫取验收", description: null,
      createdAt: "2026-08-01T08:00:00Z", updatedAt: "2026-08-08T08:00:00Z",
    });
    if (pathname.endsWith("/knowledge/resources")) return jsonResponse({
      capabilities: { canWrite: false }, items: [resource], nextCursor: null,
    });
    if (pathname.endsWith(`/knowledge/resources/${resource.id}`)) return jsonResponse(resource);
    throw new Error(`Unexpected ${pathname}`);
  }));
  const user = userEvent.setup();
  renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, {
    restoredIdentity: IDENTITY, projectName: "核心攫取验收",
  });

  expect(await screen.findByRole("heading", { level: 1, name: "核心攫取验收" })).toBeInTheDocument();
  expect(screen.getByRole("contentinfo", { name: "工作台状态" }))
    .toHaveTextContent("核心攫取验收");
  await waitFor(() => expect(screen.getByRole("contentinfo", { name: "工作台状态" }))
    .toHaveTextContent("已加载 1 项资料"));
  await user.click(await screen.findByRole("button", { name: "查看入职手册.pdf资料详情" }));
  expect(await screen.findByRole("region", { name: `${resource.title} 资料详情` }))
    .toBeInTheDocument();
  expect(screen.getByRole("region", { name: "知识内容" }))
    .toContainElement(screen.getByRole("region", { name: `${resource.title} 资料详情` }));
  await user.click(screen.getByRole("button", { name: `关闭${resource.title}标签` }));
  expect(screen.queryByRole("region", { name: `${resource.title} 资料详情` })).toBeNull();
  await user.click(screen.getByRole("button", { name: "查看入职手册.pdf资料详情" }));
  expect(await screen.findByRole("region", { name: `${resource.title} 资料详情` }))
    .toBeInTheDocument();
  expect(requests.filter((request) => new URL(request.url).pathname.endsWith(`/knowledge/resources/${resource.id}`)))
    .toHaveLength(2);
  expect(screen.queryByLabelText("上传知识资料")).toBeNull();
});

test("a project-detail 404 conceals all knowledge controls", async () => {
  const resourceFetch = vi.fn(async () => jsonResponse(writableResourcePage()));
  vi.stubGlobal("fetch", resourceFetch);
  renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, {
    restoredIdentity: IDENTITY,
    projectResponse: () => jsonResponse({
      code: "not_found", message: "项目不可用", traceId: "trace-project-missing",
    }, 404),
  });

  expect(await screen.findByRole("alert")).toHaveTextContent("项目不可用");
  expect(screen.getByText("请求编号：trace-project-missing")).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "知识内容" })).toBeNull();
  expect(screen.queryByRole("button", { name: "上传资料" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "向项目知识提问" })).toBeNull();
  expect(resourceFetch).not.toHaveBeenCalled();
});

test("project-detail network failure keeps knowledge hidden and offers explicit recovery", async () => {
  let attempts = 0;
  vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(writableResourcePage())));
  const user = userEvent.setup();
  renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, {
    restoredIdentity: IDENTITY,
    projectResponse: () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError("temporary network issue");
      return jsonResponse({ id: KNOWLEDGE_PROJECT_ID, name: "恢复后的项目", description: null,
        createdAt: "2026-08-01T08:00:00Z", updatedAt: "2026-08-08T08:00:00Z" });
    },
  });

  expect(await screen.findByRole("alert")).toHaveTextContent("无法连接服务器");
  expect(screen.queryByRole("region", { name: "知识内容" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "重新加载项目" }));
  expect(await screen.findByRole("heading", { level: 1, name: "恢复后的项目" })).toBeInTheDocument();
  expect(attempts).toBe(2);
});

test.each(["project", "session"] as const)(
  "a late metadata 401 from the old %s cannot expire a newer knowledge workspace",
  async (change) => {
    const oldResponse = trackedResponse(() => jsonResponse({
      code: "session_invalid", message: "旧请求会话已过期", traceId: "late-metadata",
    }, 401));
    let metadataCalls = 0;
    let oldRequest: Request | null = null;
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({
      capabilities: { canWrite: false }, items: [], nextCursor: null,
    })));
    const workspace = renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, {
      restoredIdentity: IDENTITY,
      projectResponse: (id, request) => {
        metadataCalls += 1;
        if (metadataCalls === 1) {
          oldRequest = request;
          return oldResponse.promise;
        }
        return jsonResponse({ id, name: "新的已授权项目", description: null,
          createdAt: "2026-08-01T08:00:00Z", updatedAt: "2026-08-08T08:00:00Z" });
      },
    });
    await waitFor(() => expect(oldRequest).not.toBeNull());
    if (change === "project") {
      workspace.navigate(`/projects/${OTHER_KNOWLEDGE_PROJECT_ID}/knowledge`);
    } else {
      workspace.establishSession({
        ...IDENTITY,
        user: { ...IDENTITY.user, id: "00000000-0000-4000-8000-000000001099" },
      });
    }
    expect(await screen.findByRole("heading", { level: 1, name: "新的已授权项目" }))
      .toBeInTheDocument();
    expect((oldRequest as Request | null)?.signal.aborted).toBe(true);
    await act(async () => oldResponse.resolve(jsonResponse({
      code: "session_invalid", message: "旧请求会话已过期", traceId: "late-metadata",
    }, 401)));
    expect(screen.getByRole("link", { name: "Cairn" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "新的已授权项目" }))
      .toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "登录 Cairn" })).toBeNull();
  },
);

test("collapsing an active upload keeps its live summary and browser transfer", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    const pathname = new URL(request.url).pathname;
    if (pathname.endsWith("/knowledge/resources")) return jsonResponse(writableResourcePage());
    if (pathname.endsWith("/knowledge/uploads")) return jsonResponse(uploadCreateResponse(), 201);
    throw new Error(`Unexpected ${pathname}`);
  }));
  const xhrs = installRouteXhr();
  const user = userEvent.setup();
  renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, { restoredIdentity: IDENTITY });
  await user.upload(await readyUploadInput(), new File(["file"], "live.pdf", { type: "application/pdf" }));
  await user.click(screen.getByRole("button", { name: "开始上传" }));
  await waitFor(() => expect(xhrs).toHaveLength(1));
  await user.click(screen.getByRole("button", { name: "上传资料" }));

  expect(screen.getByRole("status", { name: "上传进度摘要" })).toHaveTextContent("正在上传");
  expect(xhrs[0]!.abort).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "上传资料" }));
  expect(screen.getByText("live.pdf")).toBeInTheDocument();
});

test("search citations open authorized context in the center and reauthorize after close", async () => {
  const resourceId = "00000000-0000-4000-8000-000000005091";
  const versionId = "00000000-0000-4000-8000-000000006091";
  const chunkId = "00000000-0000-4000-8000-000000007091";
  const citation = { resourceId, resourceVersionId: versionId, chunkId,
    title: "来源手册.pdf", mediaType: "application/pdf", excerpt: "真实搜索摘录",
    locator: { type: "pdf", page: 2 }, score: 0.8 };
  const contextRequests: Request[] = [];
  const searchRequests: Request[] = [];
  const focusFrames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {
    focusFrames.push(callback);
    return focusFrames.length;
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    const pathname = new URL(request.url).pathname;
    if (pathname.endsWith("/knowledge/resources")) return jsonResponse({
      capabilities: { canWrite: false }, items: [], nextCursor: null,
    });
    if (pathname.endsWith("/knowledge/search")) {
      searchRequests.push(request);
      return jsonResponse({ retrievalMode: "hybrid", results: [citation] });
    }
    if (pathname.endsWith(`/knowledge/resources/${resourceId}/content`)) {
      contextRequests.push(request);
      return jsonResponse({ resourceId, resourceVersionId: versionId, title: citation.title,
        mediaType: "text/markdown", format: "markdown", content: "# 来源手册\n\n服务器授权原文\n\nEOF",
        lineCount: 5, highlight: { chunkId, lineStart: 3, lineEnd: 3, text: "服务器授权原文", matchType: "exact" } });
    }
    throw new Error(`Unexpected ${pathname}`);
  }));
  const user = userEvent.setup();
  renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, { restoredIdentity: IDENTITY });
  await user.type(await screen.findByLabelText("搜索项目知识"), "来源手册");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  expect(await screen.findByText("真实搜索摘录")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "查看引用上下文" }));
  expect(await screen.findByText("服务器授权原文")).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "知识内容" }))
    .toContainElement(screen.getByRole("region", { name: `${citation.title} 正文` }));
  expect(screen.getByText("EOF")).toBeInTheDocument();
  expect(screen.getByText("服务器授权原文")).toHaveAttribute("data-citation-hit", "true");
  await user.click(screen.getByRole("button", { name: `关闭${citation.title} · 引用上下文标签` }));
  expect(screen.queryByRole("region", { name: `${citation.title} 正文` })).toBeNull();
  const reopenedInput = screen.getByLabelText("搜索项目知识");
  await user.click(reopenedInput);
  // Simulate a delayed paint after the user has already moved on to typing.
  act(() => { for (const callback of focusFrames.splice(0)) callback(performance.now()); });
  expect(reopenedInput).toHaveFocus();
  await user.type(reopenedInput, "来源手册", { skipClick: true });
  expect(reopenedInput).toHaveValue("来源手册");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  await screen.findByText("真实搜索摘录");
  expect(searchRequests).toHaveLength(2);
  expect(await searchRequests[1]!.clone().json()).toEqual({ query: "来源手册", limit: 10 });
  await user.click(screen.getByRole("button", { name: "查看引用上下文" }));
  expect(await screen.findByText("服务器授权原文")).toBeInTheDocument();
  expect(contextRequests).toHaveLength(2);
});

test("mobile pane switches preserve the unsent assistant draft and hide inactive controls", async () => {
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
    matches: query.includes("max-width"), media: query, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  })));
  vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({
    capabilities: { canWrite: false }, items: [], nextCursor: null,
  })));
  const user = userEvent.setup();
  renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, { restoredIdentity: IDENTITY });
  await screen.findByRole("textbox", { name: "向项目知识提问" });
  await user.type(screen.getByLabelText("向项目知识提问"), "我的未发送问题");
  await user.click(screen.getByRole("button", { name: "阅读" }));
  expect(screen.queryByRole("textbox", { name: "向项目知识提问" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "对话" }));
  expect(screen.getByLabelText("向项目知识提问")).toHaveValue("我的未发送问题");
});

test("the assistant toggle restores a collapsed assistant without losing its draft", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({
    capabilities: { canWrite: false }, items: [], nextCursor: null,
  })));
  const user = userEvent.setup();
  renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, { restoredIdentity: IDENTITY });
  await user.type(await screen.findByRole("textbox", { name: "向项目知识提问" }), "保留这个项目的问题");
  await user.click(screen.getByRole("button", { name: "收起助手" }));
  expect(screen.queryByRole("textbox", { name: "向项目知识提问" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "展开助手" }));
  expect(screen.getByRole("textbox", { name: "向项目知识提问" })).toHaveValue("保留这个项目的问题");
});

test("the docked assistant shows the submitted question and opens answer citations in the reader", async () => {
  const resourceId = "00000000-0000-4000-8000-000000005092";
  const versionId = "00000000-0000-4000-8000-000000006092";
  const chunkId = "00000000-0000-4000-8000-000000007092";
  const citation = { id: "S1", resourceId, resourceVersionId: versionId, chunkId,
    title: "架构说明.md", mediaType: "text/markdown", excerpt: "架构来源摘录",
    locator: { type: "text", lineStart: 3, lineEnd: 4 }, score: 0.9 };
  const requests: Request[] = [];
  let conversation: unknown = null;
  const stamp = "2026-10-14T12:00:00Z";
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    requests.push(request);
    const pathname = new URL(request.url).pathname;
    if (pathname.endsWith("/knowledge/resources")) return jsonResponse({
      capabilities: { canWrite: false }, items: [], nextCursor: null,
    });
    if (pathname.endsWith("/knowledge/conversations") && request.method === "POST") {
      const body = await request.clone().json();
      conversation = { id: body.id, title: "新对话", revision: 1, createdAt: stamp, updatedAt: stamp, turns: [] };
      return jsonResponse(conversation, 201);
    }
    if (pathname.endsWith("/turns") && request.method === "POST") {
      const body = await request.clone().json();
      conversation = {
        id: pathname.split("/").at(-2), title: body.question, revision: 2, createdAt: stamp, updatedAt: stamp,
        turns: [{
          id: body.id, sequence: 1, question: body.question, assistantName: "岑宁",
          assistantRevision: body.assistantRevision, skillId: null,
          answerUnavailable: false, contextTruncated: false, createdAt: stamp,
          answer: {
            status: "answered", retrievalMode: "hybrid",
            paragraphs: [{ text: "真实生成回答", citationIds: ["S1"] }], citations: [citation],
          },
        }],
      };
      return jsonResponse(conversation);
    }
    if (pathname.includes("/knowledge/conversations/") && request.method === "GET") return jsonResponse(conversation);
    if (pathname.endsWith(`/knowledge/resources/${resourceId}/content`)) {
      return jsonResponse({ resourceId, resourceVersionId: versionId, title: citation.title,
        mediaType: "text/markdown", format: "markdown", content: "# 架构\n\n答案引用原文\n\nEOF",
        lineCount: 5, highlight: { chunkId, lineStart: 3, lineEnd: 3, text: "答案引用原文", matchType: "exact" } });
    }
    throw new Error(`Unexpected ${pathname}`);
  }));
  const user = userEvent.setup();
  renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, { restoredIdentity: IDENTITY });
  await user.type(await screen.findByLabelText("向项目知识提问"), "这个项目怎么部署？");
  await user.click(screen.getByRole("button", { name: "生成回答" }));
  expect(await screen.findByText("真实生成回答")).toBeInTheDocument();
  expect(screen.getByLabelText("向项目知识提问")).toHaveValue("");
  expect(screen.getByText("这个项目怎么部署?", { selector: ".knowledge-answer-question span" }))
    .toBeInTheDocument();
  await user.click(within(screen.getByRole("region", { name: "第1轮问答" }))
    .getByRole("button", { name: "查看引用上下文" }));
  expect(await screen.findByText("答案引用原文")).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "知识内容" }))
    .toContainElement(screen.getByRole("region", { name: `${citation.title} 正文` }));
  expect(screen.getByText("EOF")).toBeInTheDocument();
  expect(screen.getByText("答案引用原文")).toHaveAttribute("data-citation-hit", "true");
  expect(requests.filter((request) => request.method === "POST" &&
    new URL(request.url).pathname.endsWith("/turns"))).toHaveLength(1);
});
