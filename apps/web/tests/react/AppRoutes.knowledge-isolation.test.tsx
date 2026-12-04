import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";

import type { IdentityContext } from "../../src/api/auth.ts";
import {
  installAppRouteLifecycle,
  IDENTITY,
  KNOWLEDGE_PROJECT_ID,
  OTHER_KNOWLEDGE_PROJECT_ID,
  UPLOAD_BATCH_ID,
  UPLOAD_ID_1,
  deferred,
  expectQueriesNotToContain,
  finishRouteXhr,
  installRouteXhr,
  jsonResponse,
  knowledgeResource,
  readyUploadInput,
  renderTestRoutes,
  settleLateBatchResponse,
  trackedBatchResponse,
  uploadCompleteResponse,
  uploadCreateResponse,
  writableResourcePage,
} from "./appRoutesHarness.tsx";

installAppRouteLifecycle();

test("a citation-only 404 keeps the project workspace and refreshes only resources", async () => {
  const projectId = "00000000-0000-4000-8000-000000004001";
  const resourceId = "00000000-0000-4000-8000-000000005001";
  const resourceVersionId = "00000000-0000-4000-8000-000000006001";
  const chunkId = "00000000-0000-4000-8000-000000007001";
  let searchRequests = 0;
  let resourceListRequests = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    const pathname = new URL(request.url).pathname;
    if (request.method === "POST") {
      searchRequests += 1;
      return jsonResponse({
        retrievalMode: "hybrid",
        results: [{
          resourceId,
          resourceVersionId,
          chunkId,
          title: "撤销前结果",
          mediaType: "application/pdf",
          excerpt: "撤销前搜索摘录",
          locator: { type: "pdf", page: 1 },
          score: 0.9,
        }],
      });
    }
    if (pathname ===
      `/api/v1/projects/${projectId}/knowledge/resources/${resourceId}/chunks/${chunkId}`
    ) {
      return jsonResponse({
        code: "not_found",
        message: "不可见资源",
        traceId: "trace-context-resource-404",
      }, 404);
    }
    resourceListRequests += 1;
    return jsonResponse({
      capabilities: { canWrite: false },
      items: resourceListRequests === 1
        ? [knowledgeResource({
            id: resourceId,
            title: "撤销前资料.pdf",
            mediaType: "application/pdf",
            sizeBytes: 1024,
            status: "ready",
          })]
        : [],
      nextCursor: null,
    });
  }));
  const user = userEvent.setup();

  renderTestRoutes(`/projects/${projectId}/knowledge`, { restoredIdentity: IDENTITY });

  expect(await screen.findByText("撤销前资料.pdf")).toBeInTheDocument();
  await user.type(screen.getByLabelText("搜索项目知识"), "资源撤销");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  expect(await screen.findByText("撤销前搜索摘录")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "查看引用上下文" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "该引用已不可用，请重新搜索",
  );
  expect(await screen.findByRole("heading", { name: "还没有知识资料" }))
    .toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "搜索" })).toBeInTheDocument();
  await user.click(screen.getByRole("tab", { name: "搜索" }));
  expect(screen.getByLabelText("搜索项目知识")).toBeInTheDocument();
  expect(screen.queryByText("撤销前搜索摘录")).toBeNull();
  expect(searchRequests).toBe(1);
  expect(resourceListRequests).toBe(2);
  expect(screen.queryByRole("link", { name: "下载原文件（新标签页）" })).toBeNull();
});

test("a citation 404 followed by a resource-list 404 removes revoked project knowledge", async () => {
  const projectId = "00000000-0000-4000-8000-000000004001";
  const resourceId = "00000000-0000-4000-8000-000000005001";
  const resourceVersionId = "00000000-0000-4000-8000-000000006001";
  const chunkId = "00000000-0000-4000-8000-000000007001";
  let resourceListRequests = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    const pathname = new URL(request.url).pathname;
    if (request.method === "POST") {
      return jsonResponse({
        retrievalMode: "hybrid",
        results: [{
          resourceId,
          resourceVersionId,
          chunkId,
          title: "撤权前结果",
          mediaType: "application/pdf",
          excerpt: "撤权前搜索摘录",
          locator: { type: "pdf", page: 1 },
          score: 0.9,
        }],
      });
    }
    if (pathname ===
      `/api/v1/projects/${projectId}/knowledge/resources/${resourceId}/chunks/${chunkId}`
    ) {
      return jsonResponse({
        code: "not_found",
        message: "不可见资源",
        traceId: "trace-context-project-404",
      }, 404);
    }
    resourceListRequests += 1;
    if (resourceListRequests > 1) {
      return jsonResponse({
        code: "not_found",
        message: "项目或知识资料不存在",
        traceId: "trace-resources-project-404",
      }, 404);
    }
    return jsonResponse({
      capabilities: { canWrite: true },
      items: [knowledgeResource({
        id: resourceId,
        title: "撤权前资料.pdf",
        mediaType: "application/pdf",
        sizeBytes: 1024,
        status: "ready",
      })],
      nextCursor: null,
    });
  }));
  const user = userEvent.setup();

  renderTestRoutes(`/projects/${projectId}/knowledge`, { restoredIdentity: IDENTITY });

  expect(await screen.findByText("撤权前资料.pdf")).toBeInTheDocument();
  await user.type(screen.getByLabelText("搜索项目知识"), "项目撤权");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  expect(await screen.findByText("撤权前搜索摘录")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "查看引用上下文" }));

  expect(await screen.findByText("项目或知识资料不存在")).toHaveAttribute(
    "role",
    "alert",
  );
  for (const staleText of [
    "撤权前资料.pdf",
    "撤权前搜索摘录",
    "可维护资料",
    "该引用已不可用，请重新搜索",
  ]) {
    expect(screen.queryByText(staleText)).toBeNull();
  }
  expect(screen.queryByLabelText("搜索项目知识")).toBeNull();
  expect(screen.queryByRole("region", { name: "引用上下文" })).toBeNull();
  expect(resourceListRequests).toBe(2);
});

test("a session-invalid citation context clears the authenticated page boundary", async () => {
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
          title: "会话失效前结果",
          mediaType: "application/pdf",
          excerpt: "会话失效前搜索摘录",
          locator: { type: "pdf", page: 1 },
          score: 0.9,
        }],
      });
    }
    if (pathname ===
      `/api/v1/projects/${projectId}/knowledge/resources/${resourceId}/chunks/${chunkId}`
    ) {
      return jsonResponse({
        code: "session_invalid",
        message: "会话已过期",
        traceId: "trace-context-session-401",
      }, 401);
    }
    return jsonResponse({
      capabilities: { canWrite: true },
      items: [knowledgeResource({
        id: resourceId,
        title: "会话失效前资料.pdf",
        mediaType: "application/pdf",
        sizeBytes: 1024,
        status: "ready",
      })],
      nextCursor: null,
    });
  }));
  const user = userEvent.setup();
  const { queryClient } = renderTestRoutes(
    `/projects/${projectId}/knowledge`,
    { restoredIdentity: IDENTITY },
  );

  expect(await screen.findByText("会话失效前资料.pdf")).toBeInTheDocument();
  await user.type(screen.getByLabelText("搜索项目知识"), "会话失效");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  expect(await screen.findByText("会话失效前搜索摘录")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "查看引用上下文" }));

  expect(await screen.findByRole("heading", { name: "登录 Cairn" })).toBeInTheDocument();
  expect(requests).toHaveLength(3);
  expect(requests.every((request) => request.signal.aborted)).toBe(true);
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  expect(screen.queryByText("会话失效前资料.pdf")).toBeNull();
  expect(screen.queryByText("会话失效前搜索摘录")).toBeNull();
  expect(screen.queryByRole("region", { name: "引用上下文" })).toBeNull();
});

test("a concealed search 404 clears all previously authorized project knowledge", async () => {
  const projectId = "00000000-0000-4000-8000-000000004001";
  const projectKey = ["project-knowledge", IDENTITY.organization.id, projectId] as const;
  const latePage = deferred<Response>();
  const requests: Request[] = [];
  let searches = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    requests.push(request);
    if (request.method === "GET") {
      const cursor = new URL(request.url).searchParams.get("cursor");
      if (cursor !== null) return latePage.promise;
      return jsonResponse({
        capabilities: { canWrite: true },
        items: [knowledgeResource({
          id: "00000000-0000-4000-8000-000000005001",
          title: "撤权前资料.pdf",
          mediaType: "application/pdf",
          sizeBytes: 1024,
          status: "ready",
        })],
        nextCursor: "cursor-revoked-sibling",
      });
    }
    searches += 1;
    if (searches === 1) {
      return jsonResponse({
        retrievalMode: "hybrid",
        results: [{
          resourceId: "00000000-0000-4000-8000-000000005001",
          resourceVersionId: "00000000-0000-4000-8000-000000006001",
          chunkId: "00000000-0000-4000-8000-000000007001",
          title: "撤权前结果",
          mediaType: "application/pdf",
          excerpt: "随后 ACL 被撤销",
          locator: { type: "pdf", page: 1 },
          score: 0.9,
        }],
      });
    }
    return jsonResponse({
      code: "not_found",
      message: "项目或知识资料不存在",
      traceId: "trace-search-revoked",
    }, 404);
  }));
  const user = userEvent.setup();
  const { commitSnapshots, forceRerender, queryClient } = renderTestRoutes(
    `/projects/${projectId}/knowledge`,
    { restoredIdentity: IDENTITY },
  );
  expect(await screen.findByText("撤权前资料.pdf")).toBeInTheDocument();
  await user.type(screen.getByLabelText("搜索项目知识"), "第一轮查询");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  expect(await screen.findByText("撤权前结果")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "加载更多知识资料" }));
  const paginationRequest = await waitFor(() => {
    const request = requests.find((candidate) =>
      candidate.method === "GET" &&
      new URL(candidate.url).searchParams.get("cursor") === "cursor-revoked-sibling"
    );
    expect(request).toBeDefined();
    return request!;
  });
  expect(paginationRequest.signal.aborted).toBe(false);
  await user.clear(screen.getByLabelText("搜索项目知识"));
  await user.type(screen.getByLabelText("搜索项目知识"), "第二轮查询");
  const revocationCommitStart = commitSnapshots.length;
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("项目或知识资料不存在");
  const accessErrorCommits = commitSnapshots
    .slice(revocationCommitStart)
    .filter((snapshot) => snapshot.includes("项目或知识资料不存在"));
  expect(accessErrorCommits.length).toBeGreaterThan(0);
  expect(accessErrorCommits.every((snapshot) =>
    !snapshot.includes("撤权前资料.pdf") &&
    !snapshot.includes("撤权前结果") &&
    !snapshot.includes("可维护资料")
  )).toBe(true);
  for (const staleText of ["撤权前资料.pdf", "撤权前结果", "可维护资料"]) {
    expect(screen.queryByText(staleText)).toBeNull();
  }
  expect(screen.queryByRole("list", { name: "知识资料" })).toBeNull();
  expect(screen.queryByLabelText("搜索项目知识")).toBeNull();
  expect(paginationRequest.signal.aborted).toBe(true);
  await waitFor(() => {
    expect(queryClient.getQueryCache().findAll({ queryKey: projectKey })).toHaveLength(0);
  });

  latePage.resolve(jsonResponse({
    capabilities: { canWrite: true },
    items: [knowledgeResource({
      id: "00000000-0000-4000-8000-000000005002",
      title: "撤权后迟到资料.pdf",
      mediaType: "application/pdf",
      sizeBytes: 2048,
      status: "ready",
    })],
    nextCursor: null,
  }));
  await act(async () => Promise.resolve());
  forceRerender();

  expect(screen.getByRole("alert")).toHaveTextContent("项目或知识资料不存在");
  expect(screen.queryByText("撤权后迟到资料.pdf")).toBeNull();
  expect(screen.queryByText("撤权前资料.pdf")).toBeNull();
  // Mounted conversation observers may recreate empty entries, but no private data may return.
  expect(queryClient.getQueriesData({ queryKey: projectKey })
    .filter(([, data]) => data !== undefined)).toHaveLength(0);
});

test("project navigation aborts the old search and starts the new scope without replay", async () => {
  const projectA = "00000000-0000-4000-8000-000000004001";
  const projectB = "00000000-0000-4000-8000-000000004002";
  const lateSearch = deferred<Response>();
  const requests: Request[] = [];
  let projectASearches = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    requests.push(request);
    const pathname = new URL(request.url).pathname;
    if (request.method === "GET") {
      const isProjectA = pathname.includes(projectA);
      return jsonResponse({
        capabilities: { canWrite: true },
        items: [knowledgeResource({
          id: isProjectA
            ? "00000000-0000-4000-8000-000000005011"
            : "00000000-0000-4000-8000-000000005012",
          title: isProjectA ? "项目甲资料.pdf" : "项目乙资料.pdf",
          mediaType: "application/pdf",
          sizeBytes: 1024,
          status: "ready",
        })],
        nextCursor: null,
      });
    }
    if (pathname.includes(projectA)) {
      projectASearches += 1;
      if (projectASearches > 1) return lateSearch.promise;
      return jsonResponse({
        retrievalMode: "hybrid",
        results: [{
          resourceId: "00000000-0000-4000-8000-000000005011",
          resourceVersionId: "00000000-0000-4000-8000-000000006011",
          chunkId: "00000000-0000-4000-8000-000000007011",
          title: "项目甲结果",
          mediaType: "application/pdf",
          excerpt: "只属于项目甲",
          locator: { type: "pdf", page: 1 },
          score: 0.9,
        }],
      });
    }
    return jsonResponse({
      retrievalMode: "hybrid",
      results: [{
        resourceId: "00000000-0000-4000-8000-000000005012",
        resourceVersionId: "00000000-0000-4000-8000-000000006012",
        chunkId: "00000000-0000-4000-8000-000000007012",
        title: "项目乙结果",
        mediaType: "application/pdf",
        excerpt: "只属于项目乙",
        locator: { type: "pdf", page: 1 },
        score: 0.8,
      }],
    });
  }));
  const user = userEvent.setup();
  const { forceRerender, navigate, queryClient } = renderTestRoutes(
    `/projects/${projectA}/knowledge`,
    { restoredIdentity: IDENTITY },
  );

  expect(await screen.findByText("项目甲资料.pdf")).toBeInTheDocument();
  await user.type(screen.getByLabelText("搜索项目知识"), "项目甲查询");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  expect(await screen.findByText("项目甲结果")).toBeInTheDocument();
  await user.clear(screen.getByLabelText("搜索项目知识"));
  await user.type(screen.getByLabelText("搜索项目知识"), "项目甲未完成查询");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  const pendingRequest = await waitFor(() => {
    const projectAPosts = requests.filter((request) =>
      request.method === "POST" && new URL(request.url).pathname.includes(projectA)
    );
    expect(projectAPosts).toHaveLength(2);
    return projectAPosts[1]!;
  });
  queryClient.setQueryData(
    ["project-knowledge", IDENTITY.organization.id, projectB, "resources"],
    {
      pages: [{
        capabilities: { canWrite: true },
        items: [knowledgeResource({
          id: "00000000-0000-4000-8000-000000005012",
          title: "项目乙资料.pdf",
          mediaType: "application/pdf",
          sizeBytes: 1024,
          status: "ready",
        })],
        nextCursor: null,
      }],
      pageParams: [null],
    },
  );

  navigate(`/projects/${projectB}/knowledge`);

  expect(await screen.findByText("项目乙资料.pdf")).toBeInTheDocument();
  expect(pendingRequest.signal.aborted).toBe(true);
  expect(screen.getByLabelText("搜索项目知识")).toHaveValue("");
  for (const projectAText of ["项目甲资料.pdf", "项目甲结果", "项目甲未完成查询"]) {
    expect(screen.queryByText(projectAText)).toBeNull();
  }
  expect(requests.filter((request) =>
    request.method === "POST" && new URL(request.url).pathname.includes(projectB)
  )).toHaveLength(0);

  lateSearch.resolve(jsonResponse({
    retrievalMode: "hybrid",
    results: [{
      resourceId: "00000000-0000-4000-8000-000000005011",
      resourceVersionId: "00000000-0000-4000-8000-000000006011",
      chunkId: "00000000-0000-4000-8000-000000007013",
      title: "项目甲迟到结果",
      mediaType: "application/pdf",
      excerpt: "不应进入项目乙",
      locator: { type: "pdf", page: 2 },
      score: 0.7,
    }],
  }));
  await act(async () => Promise.resolve());
  forceRerender();

  expect(screen.queryByText("项目甲迟到结果")).toBeNull();
  expect(requests.filter((request) =>
    request.method === "POST" && new URL(request.url).pathname.includes(projectB)
  )).toHaveLength(0);
  const projectBCache = queryClient.getQueryCache().findAll({
    queryKey: ["project-knowledge", IDENTITY.organization.id, projectB],
  });
  expect(projectBCache.length).toBeGreaterThan(0);
  expect(projectBCache.every((query) =>
    !(JSON.stringify(query.state.data) ?? "").includes("项目甲")
  )).toBe(true);
});

test("project navigation aborts an active upload and its batch query without reusing files", async () => {
  const batchResponse = trackedBatchResponse();
  const requests: Request[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    requests.push(request);
    const pathname = new URL(request.url).pathname;
    if (request.method === "GET" && pathname.endsWith("/knowledge/resources")) {
      return jsonResponse(writableResourcePage());
    }
    if (request.method === "GET" && pathname.includes("/knowledge/batches/")) {
      return batchResponse.promise;
    }
    if (pathname.endsWith("/knowledge/uploads")) {
      return jsonResponse(uploadCreateResponse(2), 201);
    }
    if (pathname.endsWith(`/${UPLOAD_ID_1}/complete`)) {
      return jsonResponse(uploadCompleteResponse());
    }
    throw new Error(`Unexpected request: ${request.method} ${pathname}`);
  }));
  const xhrs = installRouteXhr();
  const user = userEvent.setup();
  const { forceRerender, navigate, queryClient } = renderTestRoutes(
    `/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`,
    { restoredIdentity: IDENTITY },
  );

  const input = await readyUploadInput();
  await user.upload(input, [
    new File(["first"], "first.pdf", { type: "application/pdf" }),
    new File(["second"], "second.pdf", { type: "application/pdf" }),
  ]);
  await user.click(screen.getByRole("button", { name: "开始上传" }));
  await waitFor(() => expect(xhrs).toHaveLength(2));
  act(() => finishRouteXhr(xhrs[0]!));
  const batchRequest = await waitFor(() => {
    const request = requests.find((candidate) =>
      new URL(candidate.url).pathname.includes(`/knowledge/batches/${UPLOAD_BATCH_ID}`)
    );
    expect(request).toBeDefined();
    return request!;
  });

  navigate(`/projects/${OTHER_KNOWLEDGE_PROJECT_ID}/knowledge`);

  await waitFor(() => expect(batchRequest.signal.aborted).toBe(true));
  expect(xhrs[1]?.abort).toHaveBeenCalledTimes(1);
  expect(await readyUploadInput()).toBeInTheDocument();
  expect(screen.queryByText("first.pdf")).toBeNull();
  expect(screen.queryByText("second.pdf")).toBeNull();
  expect(requests.some((request) =>
    new URL(request.url).pathname.includes(OTHER_KNOWLEDGE_PROJECT_ID)
  )).toBe(true);

  await settleLateBatchResponse(batchResponse, forceRerender);
  expect(screen.queryByText("first.pdf")).toBeNull();
  expect(screen.queryByText("second.pdf")).toBeNull();
  expectQueriesNotToContain(queryClient, ["first.pdf", "second.pdf"]);
});

test("logout aborts an active upload and its batch query and clears private state", async () => {
  const batchResponse = trackedBatchResponse();
  const requests: Request[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    requests.push(request);
    const pathname = new URL(request.url).pathname;
    if (request.method === "GET" && pathname.endsWith("/knowledge/resources")) {
      return jsonResponse(writableResourcePage());
    }
    if (request.method === "GET" && pathname.includes("/knowledge/batches/")) {
      return batchResponse.promise;
    }
    if (pathname.endsWith("/knowledge/uploads")) {
      return jsonResponse(uploadCreateResponse(2), 201);
    }
    if (pathname.endsWith(`/${UPLOAD_ID_1}/complete`)) {
      return jsonResponse(uploadCompleteResponse());
    }
    throw new Error(`Unexpected request: ${request.method} ${pathname}`);
  }));
  const xhrs = installRouteXhr();
  const user = userEvent.setup();
  const { forceRerender, queryClient } = renderTestRoutes(
    `/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`,
    { restoredIdentity: IDENTITY },
  );

  await user.upload(await readyUploadInput(), [
    new File(["first"], "logout-first.pdf", { type: "application/pdf" }),
    new File(["second"], "logout-second.pdf", { type: "application/pdf" }),
  ]);
  await user.click(screen.getByRole("button", { name: "开始上传" }));
  await waitFor(() => expect(xhrs).toHaveLength(2));
  act(() => finishRouteXhr(xhrs[0]!));
  const batchRequest = await waitFor(() => {
    const request = requests.find((candidate) =>
      new URL(candidate.url).pathname.includes(`/knowledge/batches/${UPLOAD_BATCH_ID}`)
    );
    expect(request).toBeDefined();
    return request!;
  });

  await user.click(screen.getByText("演示用户"));
  await user.click(screen.getByRole("button", { name: "退出" }));

  expect(await screen.findByRole("heading", { name: "登录 Cairn" })).toBeInTheDocument();
  expect(batchRequest.signal.aborted).toBe(true);
  expect(xhrs[1]?.abort).toHaveBeenCalledTimes(1);
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
  expect(screen.queryByText("logout-first.pdf")).toBeNull();
  expect(screen.queryByText("logout-second.pdf")).toBeNull();

  await settleLateBatchResponse(batchResponse, forceRerender);
  expect(screen.queryByText("logout-first.pdf")).toBeNull();
  expect(screen.queryByText("logout-second.pdf")).toBeNull();
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
});

test.each([
  {
    boundary: "authenticated session",
    nextIdentity: {
      ...IDENTITY,
      user: {
        id: "00000000-0000-4000-8000-000000001002",
        email: "next-session@cairn.dev",
        displayName: "新会话用户",
      },
      membership: {
        id: "00000000-0000-4000-8000-000000003002",
        role: "member" as const,
      },
      csrfToken: "csrf-next-session",
    },
  },
  {
    boundary: "organization session",
    nextIdentity: {
      ...IDENTITY,
      user: {
        id: "00000000-0000-4000-8000-000000001003",
        email: "next-org@cairn.dev",
        displayName: "新组织用户",
      },
      organization: {
        id: "00000000-0000-4000-8000-000000002002",
        slug: "cairn-next-upload",
        name: "Cairn Next Upload",
      },
      membership: {
        id: "00000000-0000-4000-8000-000000003003",
        role: "member" as const,
      },
      csrfToken: "csrf-next-organization",
    },
  },
] satisfies Array<{ boundary: string; nextIdentity: IdentityContext }>)(
  "$boundary transition aborts active upload work and exposes no prior session state",
  async ({ nextIdentity }) => {
    const batchResponse = trackedBatchResponse();
    const requests: Request[] = [];
    let transitioned = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const request = input as Request;
      requests.push(request);
      const pathname = new URL(request.url).pathname;
      if (request.method === "GET" && pathname.endsWith("/knowledge/resources")) {
        return jsonResponse({
          capabilities: { canWrite: true },
          items: [knowledgeResource({
            id: transitioned
              ? "00000000-0000-4000-8000-000000005094"
              : "00000000-0000-4000-8000-000000005093",
            title: transitioned ? "新会话资料.pdf" : "旧会话资料.pdf",
            mediaType: "application/pdf",
            sizeBytes: 1024,
            status: "ready",
          })],
          nextCursor: null,
        });
      }
      if (request.method === "GET" && pathname.includes("/knowledge/batches/")) {
        return batchResponse.promise;
      }
      if (pathname.endsWith("/knowledge/uploads")) {
        return jsonResponse(uploadCreateResponse(2), 201);
      }
      if (pathname.endsWith(`/${UPLOAD_ID_1}/complete`)) {
        return jsonResponse(uploadCompleteResponse());
      }
      throw new Error(`Unexpected request: ${request.method} ${pathname}`);
    }));
    const xhrs = installRouteXhr();
    const user = userEvent.setup();
    const { establishSession, forceRerender, queryClient } = renderTestRoutes(
      `/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`,
      { restoredIdentity: IDENTITY },
    );

    expect(await screen.findByText("旧会话资料.pdf")).toBeInTheDocument();
    await user.upload(await readyUploadInput(), [
      new File(["first"], "old-session-first.pdf", { type: "application/pdf" }),
      new File(["second"], "old-session-second.pdf", { type: "application/pdf" }),
    ]);
    await user.click(screen.getByRole("button", { name: "开始上传" }));
    await waitFor(() => expect(xhrs).toHaveLength(2));
    act(() => finishRouteXhr(xhrs[0]!));
    const batchRequest = await waitFor(() => {
      const request = requests.find((candidate) =>
        new URL(candidate.url).pathname.includes(`/knowledge/batches/${UPLOAD_BATCH_ID}`)
      );
      expect(request).toBeDefined();
      return request!;
    });

    transitioned = true;
    establishSession(nextIdentity);

    expect(await screen.findByText("新会话资料.pdf")).toBeInTheDocument();
    expect(batchRequest.signal.aborted).toBe(true);
    expect(xhrs[1]?.abort).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("上传知识资料")).toBeInTheDocument();
    expect(screen.queryByText("old-session-first.pdf")).toBeNull();
    expect(screen.queryByText("old-session-second.pdf")).toBeNull();
    expect(screen.queryByText("旧会话资料.pdf")).toBeNull();
    expect(queryClient.getQueryCache().getAll().every((query) =>
      !(JSON.stringify(query.state.data) ?? "").includes("旧会话")
    )).toBe(true);
    expect(queryClient.getQueryCache().findAll({
      queryKey: [
        "project-knowledge",
        nextIdentity.organization.id,
        KNOWLEDGE_PROJECT_ID,
      ],
    }).length).toBeGreaterThan(0);

    await settleLateBatchResponse(batchResponse, forceRerender);
    expect(screen.queryByText("old-session-first.pdf")).toBeNull();
    expect(screen.queryByText("old-session-second.pdf")).toBeNull();
    expectQueriesNotToContain(queryClient, [
      "old-session-first.pdf",
      "old-session-second.pdf",
      "first.pdf",
      "second.pdf",
    ]);
  },
);

test("organization transition clears an old search 404 without replaying its scope", async () => {
  const projectId = "00000000-0000-4000-8000-000000004001";
  const nextIdentity: IdentityContext = {
    ...IDENTITY,
    organization: {
      id: "00000000-0000-4000-8000-000000002002",
      slug: "cairn-next",
      name: "Cairn Next",
    },
    membership: {
      id: "00000000-0000-4000-8000-000000003002",
      role: "member",
    },
    csrfToken: "csrf-next-token",
  };
  const requests: Request[] = [];
  let resourceLoads = 0;
  let searches = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    requests.push(request);
    if (request.method === "GET") {
      resourceLoads += 1;
      const nextOrganization = resourceLoads > 1;
      return jsonResponse({
        capabilities: { canWrite: !nextOrganization },
        items: [knowledgeResource({
          id: nextOrganization
            ? "00000000-0000-4000-8000-000000005022"
            : "00000000-0000-4000-8000-000000005021",
          title: nextOrganization ? "新组织资料.pdf" : "旧组织资料.pdf",
          mediaType: "application/pdf",
          sizeBytes: 1024,
          status: "ready",
        })],
        nextCursor: null,
      });
    }
    searches += 1;
    if (searches === 1) {
      return jsonResponse({
        code: "not_found",
        message: "旧组织项目不可用",
        traceId: "trace-old-organization-404",
      }, 404);
    }
    return jsonResponse({
      retrievalMode: "hybrid",
      results: [{
        resourceId: "00000000-0000-4000-8000-000000005022",
        resourceVersionId: "00000000-0000-4000-8000-000000006022",
        chunkId: "00000000-0000-4000-8000-000000007022",
        title: "新组织结果",
        mediaType: "application/pdf",
        excerpt: "只属于新组织",
        locator: { type: "pdf", page: 3 },
        score: 0.8,
      }],
    });
  }));
  const user = userEvent.setup();
  const { establishSession, queryClient } = renderTestRoutes(
    `/projects/${projectId}/knowledge`,
    { restoredIdentity: IDENTITY },
  );

  expect(await screen.findByText("旧组织资料.pdf")).toBeInTheDocument();
  await user.type(screen.getByLabelText("搜索项目知识"), "触发旧组织撤权");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("旧组织项目不可用");
  const oldSearchRequest = requests.find((request) => request.method === "POST")!;
  expect(queryClient.getQueryCache().findAll({
    queryKey: ["project-knowledge", IDENTITY.organization.id, projectId],
  })).toHaveLength(0);

  establishSession(nextIdentity);

  expect(await screen.findByText("新组织资料.pdf")).toBeInTheDocument();
  expect(oldSearchRequest.signal.aborted).toBe(true);
  expect(screen.queryByText("旧组织项目不可用")).toBeNull();
  expect(screen.queryByText("旧组织资料.pdf")).toBeNull();
  expect(screen.getByLabelText("搜索项目知识")).toHaveValue("");
  expect(requests.filter((request) => request.method === "POST")).toHaveLength(1);
  expect(queryClient.getQueryCache().findAll({
    queryKey: ["project-knowledge", IDENTITY.organization.id, projectId],
  })).toHaveLength(0);
  const nextOrganizationCache = queryClient.getQueryCache().findAll({
    queryKey: ["project-knowledge", nextIdentity.organization.id, projectId],
  });
  expect(nextOrganizationCache.length).toBeGreaterThan(0);
  expect(nextOrganizationCache.every((query) =>
    !(JSON.stringify(query.state.data) ?? "").includes("旧组织")
  )).toBe(true);

  await user.type(screen.getByLabelText("搜索项目知识"), "新组织显式查询");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  expect(await screen.findByText("新组织结果")).toBeInTheDocument();
  const searchRequests = requests.filter((request) => request.method === "POST");
  expect(searchRequests).toHaveLength(2);
  expect(searchRequests[1]!.headers.get("X-CSRF-Token")).toBe("csrf-next-token");
});

test("same-project subject transition hard-isolates resources, search state, and in-flight work", async () => {
  const projectId = "00000000-0000-4000-8000-000000004001";
  const nextIdentity: IdentityContext = {
    ...IDENTITY,
    user: {
      id: "00000000-0000-4000-8000-000000001002",
      email: "next@cairn.dev",
      displayName: "用户乙",
    },
    membership: {
      id: "00000000-0000-4000-8000-000000003002",
      role: "member",
    },
    csrfToken: "csrf-next-subject",
  };
  const lateSearch = deferred<Response>();
  const requests: Request[] = [];
  let resourceLoads = 0;
  let searches = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    requests.push(request);
    if (request.method === "GET") {
      resourceLoads += 1;
      const nextSubject = resourceLoads > 1;
      return jsonResponse({
        capabilities: { canWrite: !nextSubject },
        items: [knowledgeResource({
          id: nextSubject
            ? "00000000-0000-4000-8000-000000005032"
            : "00000000-0000-4000-8000-000000005031",
          title: nextSubject ? "用户乙资料.pdf" : "用户甲私有资料.pdf",
          mediaType: "application/pdf",
          sizeBytes: 1024,
          status: "ready",
        })],
        nextCursor: null,
      });
    }
    searches += 1;
    if (searches === 1) {
      return jsonResponse({
        retrievalMode: "hybrid",
        results: [{
          resourceId: "00000000-0000-4000-8000-000000005031",
          resourceVersionId: "00000000-0000-4000-8000-000000006031",
          chunkId: "00000000-0000-4000-8000-000000007031",
          title: "用户甲私有结果",
          mediaType: "application/pdf",
          excerpt: "仅用户甲可以看到的片段",
          locator: { type: "pdf", page: 1 },
          score: 0.9,
        }],
      });
    }
    if (searches === 2) return lateSearch.promise;
    return jsonResponse({
      retrievalMode: "hybrid",
      results: [{
        resourceId: "00000000-0000-4000-8000-000000005032",
        resourceVersionId: "00000000-0000-4000-8000-000000006032",
        chunkId: "00000000-0000-4000-8000-000000007032",
        title: "用户乙结果",
        mediaType: "application/pdf",
        excerpt: "只属于用户乙",
        locator: { type: "pdf", page: 2 },
        score: 0.8,
      }],
    });
  }));
  const user = userEvent.setup();
  const {
    commitSnapshots,
    establishSession,
    forceRerender,
    queryClient,
  } = renderTestRoutes(
    `/projects/${projectId}/knowledge`,
    { restoredIdentity: IDENTITY },
  );

  expect(await screen.findByText("用户甲私有资料.pdf")).toBeInTheDocument();
  await user.type(screen.getByLabelText("搜索项目知识"), "用户甲显式查询");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  expect(await screen.findByText("用户甲私有结果")).toBeInTheDocument();
  await user.clear(screen.getByLabelText("搜索项目知识"));
  await user.type(screen.getByLabelText("搜索项目知识"), "用户甲未完成查询");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  const oldPendingRequest = await waitFor(() => {
    const posts = requests.filter((request) => request.method === "POST");
    expect(posts).toHaveLength(2);
    return posts[1]!;
  });
  queryClient.getMutationCache().build(queryClient, {
    mutationKey: ["user-a-private-mutation"],
    mutationFn: async () => "用户甲私有变更",
  });
  await act(async () => Promise.resolve());
  const transitionCommitStart = commitSnapshots.length;

  establishSession(nextIdentity);

  expect(await screen.findByText("用户乙资料.pdf")).toBeInTheDocument();
  expect(oldPendingRequest.signal.aborted).toBe(true);
  expect(screen.getByLabelText("搜索项目知识")).toHaveValue("");
  expect(requests.filter((request) => request.method === "POST")).toHaveLength(2);
  expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
  const postTransitionCommits = commitSnapshots.slice(transitionCommitStart);
  expect(postTransitionCommits.length).toBeGreaterThan(0);
  expect(postTransitionCommits.every((snapshot) =>
    !snapshot.includes("用户甲私有资料.pdf") &&
    !snapshot.includes("用户甲私有结果") &&
    !snapshot.includes("仅用户甲可以看到的片段")
  )).toBe(true);
  for (const staleText of [
    "用户甲私有资料.pdf",
    "用户甲私有结果",
    "仅用户甲可以看到的片段",
  ]) {
    expect(screen.queryByText(staleText)).toBeNull();
  }
  expect(queryClient.getQueryCache().getAll().every((query) =>
    !(JSON.stringify(query.state.data) ?? "").includes("用户甲")
  )).toBe(true);

  await user.type(screen.getByLabelText("搜索项目知识"), "用户乙显式查询");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  expect(await screen.findByText("用户乙结果")).toBeInTheDocument();
  const nextSearchRequest = requests.filter((request) => request.method === "POST")[2]!;
  expect(nextSearchRequest.headers.get("X-CSRF-Token")).toBe("csrf-next-subject");
  await expect(nextSearchRequest.clone().json()).resolves.toEqual({
    query: "用户乙显式查询",
    limit: 10,
  });

  lateSearch.resolve(jsonResponse({
    retrievalMode: "hybrid",
    results: [{
      resourceId: "00000000-0000-4000-8000-000000005031",
      resourceVersionId: "00000000-0000-4000-8000-000000006031",
      chunkId: "00000000-0000-4000-8000-000000007033",
      title: "用户甲迟到结果",
      mediaType: "application/pdf",
      excerpt: "迟到的用户甲私有片段",
      locator: { type: "pdf", page: 3 },
      score: 0.7,
    }],
  }));
  await act(async () => Promise.resolve());
  forceRerender();

  expect(screen.queryByText("用户甲迟到结果")).toBeNull();
  expect(screen.queryByText("迟到的用户甲私有片段")).toBeNull();
  expect(queryClient.getQueryCache().getAll().every((query) =>
    !(JSON.stringify(query.state.data) ?? "").includes("用户甲")
  )).toBe(true);
});

test("same-project subject transition remounts a concealed 404 boundary", async () => {
  const projectId = "00000000-0000-4000-8000-000000004001";
  const nextIdentity: IdentityContext = {
    ...IDENTITY,
    user: {
      id: "00000000-0000-4000-8000-000000001002",
      email: "next@cairn.dev",
      displayName: "用户乙",
    },
    membership: {
      id: "00000000-0000-4000-8000-000000003002",
      role: "member",
    },
    csrfToken: "csrf-next-subject",
  };
  let resourceLoads = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    if (request.method === "POST") {
      return jsonResponse({
        code: "not_found",
        message: "用户甲项目不可用",
        traceId: "trace-user-a-concealed",
      }, 404);
    }
    resourceLoads += 1;
    const nextSubject = resourceLoads > 1;
    return jsonResponse({
      capabilities: { canWrite: !nextSubject },
      items: [knowledgeResource({
        id: nextSubject
          ? "00000000-0000-4000-8000-000000005042"
          : "00000000-0000-4000-8000-000000005041",
        title: nextSubject ? "用户乙恢复资料.pdf" : "用户甲撤权前资料.pdf",
        mediaType: "application/pdf",
        sizeBytes: 1024,
        status: "ready",
      })],
      nextCursor: null,
    });
  }));
  const user = userEvent.setup();
  const { commitSnapshots, establishSession } = renderTestRoutes(
    `/projects/${projectId}/knowledge`,
    { restoredIdentity: IDENTITY },
  );

  expect(await screen.findByText("用户甲撤权前资料.pdf")).toBeInTheDocument();
  await user.type(screen.getByLabelText("搜索项目知识"), "触发用户甲撤权");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("用户甲项目不可用");
  await act(async () => Promise.resolve());
  const transitionCommitStart = commitSnapshots.length;

  establishSession(nextIdentity);

  expect(await screen.findByText("用户乙恢复资料.pdf")).toBeInTheDocument();
  expect(screen.queryByText("用户甲项目不可用")).toBeNull();
  expect(screen.queryByText("用户甲撤权前资料.pdf")).toBeNull();
  expect(screen.getByLabelText("搜索项目知识")).toHaveValue("");
  expect(commitSnapshots.slice(transitionCommitStart).every((snapshot) =>
    !snapshot.includes("用户甲项目不可用") &&
    !snapshot.includes("用户甲撤权前资料.pdf")
  )).toBe(true);
});

test("a session-invalid knowledge search clears resources and ends the session", async () => {
  const projectId = "00000000-0000-4000-8000-000000004001";
  const requests: Request[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    requests.push(request);
    if (request.method === "POST") {
      return jsonResponse({
        code: "session_invalid",
        message: "会话已过期",
        traceId: "trace-search-session-401",
      }, 401);
    }
    return jsonResponse({
      capabilities: { canWrite: true },
      items: [knowledgeResource({
        id: "00000000-0000-4000-8000-000000005001",
        title: "会话过期前资料.pdf",
        mediaType: "application/pdf",
        sizeBytes: 1024,
        status: "ready",
      })],
      nextCursor: null,
    });
  }));
  const user = userEvent.setup();
  const { queryClient } = renderTestRoutes(
    `/projects/${projectId}/knowledge`,
    { restoredIdentity: IDENTITY },
  );
  expect(await screen.findByText("会话过期前资料.pdf")).toBeInTheDocument();
  await user.type(screen.getByLabelText("搜索项目知识"), "会话失效边界");
  await user.click(screen.getByRole("button", { name: "搜索项目知识" }));

  expect(await screen.findByRole("heading", { name: "登录 Cairn" })).toBeInTheDocument();
  expect(requests).toHaveLength(2);
  expect(requests.every((request) => request.signal.aborted)).toBe(true);
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  expect(screen.queryByText("会话过期前资料.pdf")).toBeNull();
});

