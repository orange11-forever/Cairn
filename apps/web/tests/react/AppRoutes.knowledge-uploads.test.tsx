import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";

import {
  installAppRouteLifecycle,
  IDENTITY,
  KNOWLEDGE_PROJECT_ID,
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
  trackedResourceResponse,
  trackedResponse,
  uploadBatchResponse,
  uploadCompleteResponse,
  uploadCreateResponse,
  writableResourcePage,
} from "./appRoutesHarness.tsx";

installAppRouteLifecycle();

test("a writable project creates an upload with the exact session and file contract", async () => {
  const requests: Request[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    requests.push(request);
    const pathname = new URL(request.url).pathname;
    if (request.method === "GET" && pathname.endsWith("/knowledge/resources")) {
      return jsonResponse(writableResourcePage());
    }
    if (request.method === "POST" && pathname.endsWith("/knowledge/uploads")) {
      return jsonResponse(uploadCreateResponse(), 201);
    }
    throw new Error(`Unexpected request: ${request.method} ${pathname}`);
  }));
  const xhrs = installRouteXhr();
  const user = userEvent.setup();
  renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, {
    restoredIdentity: IDENTITY,
  });

  const input = await readyUploadInput();
  await user.upload(
    input,
    new File(["route-upload"], "route-upload.pdf", { type: "application/pdf" }),
  );
  await user.click(screen.getByRole("button", { name: "开始上传" }));

  const createRequest = await waitFor(() => {
    const request = requests.find((candidate) =>
      candidate.method === "POST" &&
      new URL(candidate.url).pathname.endsWith("/knowledge/uploads")
    );
    expect(request).toBeDefined();
    return request!;
  });
  expect(createRequest.credentials).toBe("include");
  expect(createRequest.headers.get("X-CSRF-Token")).toBe("csrf-test-token");
  expect(createRequest.headers.get("Content-Type")).toContain("application/json");
  expect(new URL(createRequest.url).pathname).toBe(
    `/api/v1/projects/${KNOWLEDGE_PROJECT_ID}/knowledge/uploads`,
  );
  await expect(createRequest.clone().json()).resolves.toEqual({
    files: [{
      fileName: "route-upload.pdf",
      mediaType: "application/pdf",
      sizeBytes: 12,
      sha256: "79b61a7c915771540d733b359e806cceff41fcad0734aa75454f272a45f24ebe",
    }],
  });
  await waitFor(() => expect(xhrs).toHaveLength(1));
  expect(xhrs[0]?.open).toHaveBeenCalledWith(
    "PUT",
    "https://objects.invalid/upload-one?signature=route-private",
    true,
  );
  expect(xhrs[0]?.withCredentials).toBe(false);
});

test("an upload-create 404 conceals the whole project knowledge workspace", async () => {
  const requests: Request[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    requests.push(request);
    if (request.method === "GET") return jsonResponse(writableResourcePage());
    return jsonResponse({
      code: "not_found",
      message: "项目或知识资料不存在",
      traceId: "trace-route-upload-create-404",
    }, 404);
  }));
  const user = userEvent.setup();
  const { queryClient } = renderTestRoutes(
    `/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`,
    { restoredIdentity: IDENTITY },
  );

  await user.upload(
    await readyUploadInput(),
    new File(["create"], "create.pdf", { type: "application/pdf" }),
  );
  await user.click(screen.getByRole("button", { name: "开始上传" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("项目或知识资料不存在");
  expect(screen.queryByLabelText("上传知识资料")).toBeNull();
  expect(screen.queryByLabelText("搜索项目知识")).toBeNull();
  expect(screen.queryByText("route-private")).toBeNull();
  expect(queryClient.getQueryData([
    "project-knowledge",
    IDENTITY.organization.id,
    KNOWLEDGE_PROJECT_ID,
    "resources",
  ])).toBeUndefined();
  expect(requests).toHaveLength(2);
});

test("an upload-complete 404 stays local when a fresh resource check still succeeds", async () => {
  const requests: Request[] = [];
  let resourceRequests = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    requests.push(request);
    const pathname = new URL(request.url).pathname;
    if (request.method === "GET" && pathname.endsWith("/knowledge/resources")) {
      resourceRequests += 1;
      return jsonResponse(writableResourcePage());
    }
    if (pathname.endsWith("/knowledge/uploads")) {
      return jsonResponse(uploadCreateResponse(), 201);
    }
    if (pathname.endsWith(`/knowledge/uploads/${UPLOAD_ID_1}/complete`)) {
      return jsonResponse({
        code: "not_found",
        message: "项目或知识资料不存在",
        traceId: "trace-route-upload-complete-local",
      }, 404);
    }
    throw new Error(`Unexpected request: ${request.method} ${pathname}`);
  }));
  const xhrs = installRouteXhr();
  const user = userEvent.setup();
  renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, {
    restoredIdentity: IDENTITY,
  });

  await user.upload(
    await readyUploadInput(),
    new File(["complete"], "complete.pdf", { type: "application/pdf" }),
  );
  await user.click(screen.getByRole("button", { name: "开始上传" }));
  const xhr = await waitFor(() => {
    expect(xhrs).toHaveLength(1);
    return xhrs[0]!;
  });
  act(() => finishRouteXhr(xhr));

  expect((await screen.findByText("项目或知识资料不存在")).closest("[role=alert]"))
    .not.toBeNull();
  expect(screen.getByText("请求编号：trace-route-upload-complete-local")).toBeInTheDocument();
  expect(screen.getByLabelText("上传知识资料")).toBeInTheDocument();
  expect(screen.getByLabelText("搜索项目知识")).toBeInTheDocument();
  expect(screen.getByText("可维护资料")).toBeInTheDocument();
  expect(resourceRequests).toBe(2);
  const completeRequest = requests.find((request) =>
    new URL(request.url).pathname.endsWith(`/${UPLOAD_ID_1}/complete`)
  );
  expect(completeRequest?.credentials).toBe("include");
  expect(completeRequest?.headers.get("X-CSRF-Token")).toBe("csrf-test-token");
  await expect(completeRequest?.clone().text()).resolves.toBe("");
});

test("an upload-complete 404 conceals when the fresh resource boundary is also gone", async () => {
  let resourceRequests = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    const pathname = new URL(request.url).pathname;
    if (request.method === "GET" && pathname.endsWith("/knowledge/resources")) {
      resourceRequests += 1;
      return resourceRequests === 1
        ? jsonResponse(writableResourcePage())
        : jsonResponse({
            code: "not_found",
            message: "项目或知识资料不存在",
            traceId: "trace-route-resource-recheck-404",
          }, 404);
    }
    if (pathname.endsWith("/knowledge/uploads")) {
      return jsonResponse(uploadCreateResponse(), 201);
    }
    if (pathname.endsWith(`/${UPLOAD_ID_1}/complete`)) {
      return jsonResponse({
        code: "not_found",
        message: "项目或知识资料不存在",
        traceId: "trace-route-upload-complete-conceal",
      }, 404);
    }
    throw new Error(`Unexpected request: ${request.method} ${pathname}`);
  }));
  const xhrs = installRouteXhr();
  const user = userEvent.setup();
  const { queryClient } = renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, {
    restoredIdentity: IDENTITY,
  });

  await readyUploadInput();
  const projectKey = [
    "project-knowledge",
    IDENTITY.organization.id,
    KNOWLEDGE_PROJECT_ID,
  ] as const;
  queryClient.setQueryData([...projectKey, "search", "seeded", 10], {
    retrievalMode: "hybrid",
    results: [],
  });
  queryClient.setQueryData(
    [...projectKey, "batch", "00000000-0000-4000-8000-000000008099"],
    uploadBatchResponse(),
  );
  await user.upload(
    screen.getByLabelText("上传知识资料"),
    new File(["conceal"], "conceal.pdf", { type: "application/pdf" }),
  );
  await user.click(screen.getByRole("button", { name: "开始上传" }));
  await waitFor(() => expect(xhrs).toHaveLength(1));
  act(() => finishRouteXhr(xhrs[0]!));

  expect(await screen.findByRole("alert")).toHaveTextContent("项目或知识资料不存在");
  expect(screen.queryByLabelText("上传知识资料")).toBeNull();
  expect(screen.queryByLabelText("搜索项目知识")).toBeNull();
  expect(screen.queryByText("请求编号：trace-route-upload-complete-conceal")).toBeNull();
  expect(screen.queryByText("trace-route-resource-recheck-404")).toBeNull();
  expect(screen.queryByText("route-private")).toBeNull();
  expect(resourceRequests).toBe(2);
  expect(queryClient.getQueryCache().findAll({ queryKey: projectKey })).toHaveLength(0);
});

test("a batch 404 conceals after a fresh resource 404 and removes the project cache prefix", async () => {
  const batchNotFound = trackedResponse(() => jsonResponse({
    code: "not_found",
    message: "项目或知识资料不存在",
    traceId: "trace-route-batch-cleanup",
  }, 404));
  let resourceRequests = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    const pathname = new URL(request.url).pathname;
    if (request.method === "GET" && pathname.endsWith("/knowledge/resources")) {
      resourceRequests += 1;
      return resourceRequests < 3
        ? jsonResponse({
            capabilities: { canWrite: true },
            items: [knowledgeResource({
              id: "00000000-0000-4000-8000-000000005095",
              title: "批次撤权前资料.pdf",
              mediaType: "application/pdf",
              sizeBytes: 1024,
              status: "ready",
            })],
            nextCursor: null,
          })
        : jsonResponse({
            code: "not_found",
            message: "项目或知识资料不存在",
            traceId: "trace-route-batch-resource-404",
          }, 404);
    }
    if (request.method === "GET" && pathname.includes(`/knowledge/batches/${UPLOAD_BATCH_ID}`)) {
      return batchNotFound.promise;
    }
    if (pathname.endsWith("/knowledge/uploads")) {
      return jsonResponse(uploadCreateResponse(), 201);
    }
    if (pathname.endsWith(`/${UPLOAD_ID_1}/complete`)) {
      return jsonResponse(uploadCompleteResponse());
    }
    throw new Error(`Unexpected request: ${request.method} ${pathname}`);
  }));
  const xhrs = installRouteXhr();
  const user = userEvent.setup();
  const { queryClient } = renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, {
    restoredIdentity: IDENTITY,
  });
  const projectKey = [
    "project-knowledge",
    IDENTITY.organization.id,
    KNOWLEDGE_PROJECT_ID,
  ] as const;

  expect(await screen.findByText("批次撤权前资料.pdf")).toBeInTheDocument();
  queryClient.setQueryData([...projectKey, "search", "batch-seed", 10], {
    retrievalMode: "hybrid",
    results: [],
  });
  queryClient.setQueryData(
    [...projectKey, "batch", "00000000-0000-4000-8000-000000008098"],
    uploadBatchResponse(),
  );
  await user.upload(
    await readyUploadInput(),
    new File(["batch"], "batch-404.pdf", { type: "application/pdf" }),
  );
  await user.click(screen.getByRole("button", { name: "开始上传" }));
  await waitFor(() => expect(xhrs).toHaveLength(1));
  act(() => finishRouteXhr(xhrs[0]!));
  await waitFor(() => expect(resourceRequests).toBe(2));

  await act(async () => {
    batchNotFound.resolve(jsonResponse({
      code: "not_found",
      message: "项目或知识资料不存在",
      traceId: "trace-route-batch-404",
    }, 404));
    await Promise.resolve();
  });

  expect(await screen.findByRole("alert")).toHaveTextContent("项目或知识资料不存在");
  expect(resourceRequests).toBe(3);
  expect(screen.queryByLabelText("上传知识资料")).toBeNull();
  expect(screen.queryByLabelText("搜索项目知识")).toBeNull();
  expect(screen.queryByText("批次撤权前资料.pdf")).toBeNull();
  expect(screen.queryByText("batch-404.pdf")).toBeNull();
  expect(screen.queryByText("trace-route-batch-404")).toBeNull();
  expect(screen.queryByText("trace-route-batch-resource-404")).toBeNull();
  expect(screen.queryByText("route-private")).toBeNull();
  expect(queryClient.getQueryCache().findAll({ queryKey: projectKey })).toHaveLength(0);
});

test.each(["create", "complete"] as const)(
  "a session-invalid upload %s clears private data and navigates to login",
  async (stage) => {
    const requests: Request[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const request = input as Request;
      requests.push(request);
      const pathname = new URL(request.url).pathname;
      if (request.method === "GET" && pathname.endsWith("/knowledge/resources")) {
        return jsonResponse(writableResourcePage());
      }
      if (pathname.endsWith("/knowledge/uploads")) {
        return stage === "create"
          ? jsonResponse({
              code: "session_invalid",
              message: "会话已过期",
              traceId: "trace-route-upload-create-401",
            }, 401)
          : jsonResponse(uploadCreateResponse(), 201);
      }
      if (pathname.endsWith(`/${UPLOAD_ID_1}/complete`)) {
        return jsonResponse({
          code: "session_invalid",
          message: "会话已过期",
          traceId: "trace-route-upload-complete-401",
        }, 401);
      }
      throw new Error(`Unexpected request: ${request.method} ${pathname}`);
    }));
    const xhrs = installRouteXhr();
    const user = userEvent.setup();
    const { queryClient } = renderTestRoutes(
      `/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`,
      { restoredIdentity: IDENTITY },
    );

    await user.upload(
      await readyUploadInput(),
      new File([stage], `${stage}.pdf`, { type: "application/pdf" }),
    );
    await user.click(screen.getByRole("button", { name: "开始上传" }));
    if (stage === "complete") {
      await waitFor(() => expect(xhrs).toHaveLength(1));
      act(() => finishRouteXhr(xhrs[0]!));
    }

    expect(await screen.findByRole("heading", { name: "登录 Cairn" }))
      .toBeInTheDocument();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
    expect(screen.queryByLabelText("上传知识资料")).toBeNull();
    expect(screen.queryByText(`${stage}.pdf`)).toBeNull();
    expect(requests.every((request) => request.signal.aborted)).toBe(true);
  },
);


test("the project knowledge route safely renders an RFC3339 leap second", async () => {
  const projectId = "00000000-0000-4000-8000-000000004001";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => jsonResponse({
      capabilities: { canWrite: true },
      items: [{
        ...knowledgeResource({
          id: "00000000-0000-4000-8000-000000005006",
          title: "闰秒记录.pdf",
          mediaType: "application/pdf",
          sizeBytes: 1024,
          status: "ready",
        }),
        updatedAt: "1990-12-31T23:59:60Z",
      }],
      nextCursor: null,
    })),
  );

  renderTestRoutes(`/projects/${projectId}/knowledge`, { restoredIdentity: IDENTITY });

  const resource = (await screen.findByText("闰秒记录.pdf")).closest("li");
  expect(resource).not.toBeNull();
  expect(resource?.querySelector("time")).toHaveAttribute(
    "datetime",
    "1990-12-31T23:59:60Z",
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the project knowledge route appends cursor pages without replacing loaded resources", async () => {
  const projectId = "00000000-0000-4000-8000-000000004001";
  const requests: Request[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const request = input as Request;
      requests.push(request);
      const cursor = new URL(request.url).searchParams.get("cursor");
      return cursor === null
        ? jsonResponse({
            capabilities: { canWrite: true },
            items: [knowledgeResource({
              id: "00000000-0000-4000-8000-000000005011",
              title: "第一页.pdf",
              mediaType: "application/pdf",
              sizeBytes: 1024,
              status: "ready",
            })],
            nextCursor: "cursor-second-page",
          })
        : jsonResponse({
            capabilities: { canWrite: true },
            items: [knowledgeResource({
              id: "00000000-0000-4000-8000-000000005012",
              title: "第二页.csv",
              mediaType: "text/csv",
              sizeBytes: 2048,
              status: "processing",
            })],
            nextCursor: null,
          });
    }),
  );
  const user = userEvent.setup();

  renderTestRoutes(`/projects/${projectId}/knowledge`, { restoredIdentity: IDENTITY });

  expect(await screen.findByText("第一页.pdf")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "加载更多知识资料" }));

  expect(await screen.findByText("第二页.csv")).toBeInTheDocument();
  expect(screen.getByText("第一页.pdf")).toBeInTheDocument();
  expect(screen.getByText("已加载 2 项")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "加载更多知识资料" })).toBeNull();
  expect(requests).toHaveLength(2);
  expect(new URL(requests[1]?.url ?? "").searchParams.get("cursor")).toBe(
    "cursor-second-page",
  );
});

test("a pagination capability downgrade removes upload UI and aborts active transfer state", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname.endsWith("/knowledge/resources")) {
      return url.searchParams.get("cursor") === null
        ? jsonResponse({
            capabilities: { canWrite: true },
            items: [knowledgeResource({
              id: "00000000-0000-4000-8000-000000005091",
              title: "权限切换资料.pdf",
              mediaType: "application/pdf",
              sizeBytes: 1024,
              status: "ready",
            })],
            nextCursor: "cursor-read-only",
          })
        : jsonResponse({
            capabilities: { canWrite: false },
            items: [],
            nextCursor: null,
          });
    }
    if (url.pathname.endsWith("/knowledge/uploads")) {
      return jsonResponse(uploadCreateResponse(), 201);
    }
    throw new Error(`Unexpected request: ${request.method} ${url.pathname}`);
  }));
  const xhrs = installRouteXhr();
  const user = userEvent.setup();
  renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, {
    restoredIdentity: IDENTITY,
  });

  await user.upload(
    await readyUploadInput(),
    new File(["pending"], "pending-capability.pdf", { type: "application/pdf" }),
  );
  await user.click(screen.getByRole("button", { name: "开始上传" }));
  await waitFor(() => expect(xhrs).toHaveLength(1));
  await user.click(screen.getByRole("button", { name: "加载更多知识资料" }));

  expect(await screen.findByText("只读访问")).toBeInTheDocument();
  expect(screen.queryByLabelText("上传知识资料")).toBeNull();
  expect(screen.queryByText("pending-capability.pdf")).toBeNull();
  expect(screen.getByLabelText("搜索项目知识")).toBeInTheDocument();
  expect(xhrs[0]?.abort).toHaveBeenCalledTimes(1);
});

test("an upload-driven resource refetch revokes capability and stops upload and batch work", async () => {
  const resourceRefetch = trackedResourceResponse();
  const batchResponse = trackedBatchResponse();
  const requests: Request[] = [];
  let resourceRequests = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    requests.push(request);
    const pathname = new URL(request.url).pathname;
    if (request.method === "GET" && pathname.endsWith("/knowledge/resources")) {
      resourceRequests += 1;
      if (resourceRequests > 1) return resourceRefetch.promise;
      return jsonResponse({
        capabilities: { canWrite: true },
        items: [knowledgeResource({
          id: "00000000-0000-4000-8000-000000005092",
          title: "仍可只读检索.pdf",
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
  const { forceRerender, queryClient } = renderTestRoutes(`/projects/${KNOWLEDGE_PROJECT_ID}/knowledge`, {
    restoredIdentity: IDENTITY,
  });

  expect(await screen.findByText("仍可只读检索.pdf")).toBeInTheDocument();
  await user.upload(await readyUploadInput(), [
    new File(["first"], "refetch-first.pdf", { type: "application/pdf" }),
    new File(["second"], "refetch-second.pdf", { type: "application/pdf" }),
  ]);
  await user.click(screen.getByRole("button", { name: "开始上传" }));
  await waitFor(() => expect(xhrs).toHaveLength(2));
  act(() => finishRouteXhr(xhrs[0]!));
  const batchRequest = await waitFor(() => {
    expect(resourceRequests).toBe(2);
    const request = requests.find((candidate) =>
      new URL(candidate.url).pathname.includes(`/knowledge/batches/${UPLOAD_BATCH_ID}`)
    );
    expect(request).toBeDefined();
    return request!;
  });

  resourceRefetch.resolve(jsonResponse({
    capabilities: { canWrite: false },
    items: [knowledgeResource({
      id: "00000000-0000-4000-8000-000000005092",
      title: "仍可只读检索.pdf",
      mediaType: "application/pdf",
      sizeBytes: 1024,
      status: "ready",
    })],
    nextCursor: null,
  }));

  expect(await screen.findByText("只读访问")).toBeInTheDocument();
  expect(screen.getByText("仍可只读检索.pdf")).toBeInTheDocument();
  expect(screen.getByLabelText("搜索项目知识")).toBeInTheDocument();
  expect(screen.queryByLabelText("上传知识资料")).toBeNull();
  expect(screen.queryByText("refetch-first.pdf")).toBeNull();
  expect(screen.queryByText("refetch-second.pdf")).toBeNull();
  expect(xhrs[1]?.abort).toHaveBeenCalledTimes(1);
  expect(batchRequest.signal.aborted).toBe(true);

  await settleLateBatchResponse(batchResponse, forceRerender);
  expect(screen.queryByText("refetch-first.pdf")).toBeNull();
  expect(screen.queryByText("refetch-second.pdf")).toBeNull();
  expectQueriesNotToContain(queryClient, [
    "refetch-first.pdf",
    "refetch-second.pdf",
    "first.pdf",
    "second.pdf",
  ]);
});

test.each([
  [true, false, "可维护资料", "只读访问"],
  [false, true, "只读访问", "可维护资料"],
] as const)(
  "knowledge pagination updates access from canWrite=%s to canWrite=%s",
  async (initialCanWrite, nextCanWrite, initialLabel, nextLabel) => {
    const projectId = "00000000-0000-4000-8000-000000004001";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const cursor = new URL((input as Request).url).searchParams.get("cursor");
        return cursor === null
          ? jsonResponse({
              capabilities: { canWrite: initialCanWrite },
              items: [knowledgeResource({
                id: "00000000-0000-4000-8000-000000005013",
                title: "权限变化前.pdf",
                mediaType: "application/pdf",
                sizeBytes: 1024,
                status: "ready",
              })],
              nextCursor: "cursor-capability-change",
            })
          : jsonResponse({
              capabilities: { canWrite: nextCanWrite },
              items: [knowledgeResource({
                id: "00000000-0000-4000-8000-000000005014",
                title: "权限变化后.pdf",
                mediaType: "application/pdf",
                sizeBytes: 2048,
                status: "ready",
              })],
              nextCursor: null,
            });
      }),
    );
    const user = userEvent.setup();

    renderTestRoutes(`/projects/${projectId}/knowledge`, { restoredIdentity: IDENTITY });

    expect(await screen.findByText(initialLabel)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "加载更多知识资料" }));

    expect(await screen.findByText("权限变化后.pdf")).toBeInTheDocument();
    expect(screen.getByText(nextLabel)).toBeInTheDocument();
    expect(screen.queryByText(initialLabel)).toBeNull();
  },
);

test("a retryable knowledge pagination failure keeps loaded resources and recovers in place", async () => {
  const projectId = "00000000-0000-4000-8000-000000004001";
  const nextPage = deferred<Response>();
  let paginationAttempts = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const cursor = new URL((input as Request).url).searchParams.get("cursor");
      if (cursor === null) {
        return jsonResponse({
          capabilities: { canWrite: true },
          items: [knowledgeResource({
            id: "00000000-0000-4000-8000-000000005021",
            title: "已加载资料.pdf",
            mediaType: "application/pdf",
            sizeBytes: 4096,
            status: "ready",
          })],
          nextCursor: "cursor-retry-page",
        });
      }
      paginationAttempts += 1;
      if (paginationAttempts === 1) return nextPage.promise;
      if (paginationAttempts === 2) {
        return jsonResponse({
          code: "database_unavailable",
          message: "更多知识资料暂时无法加载",
          traceId: "trace-knowledge-page-503-retry",
        }, 503);
      }
      return jsonResponse({
        capabilities: { canWrite: true },
        items: [knowledgeResource({
          id: "00000000-0000-4000-8000-000000005022",
          title: "恢复后的资料.csv",
          mediaType: "text/csv",
          sizeBytes: 8192,
          status: "ready",
        })],
        nextCursor: null,
      });
    }),
  );
  const user = userEvent.setup();

  renderTestRoutes(`/projects/${projectId}/knowledge`, { restoredIdentity: IDENTITY });

  expect(await screen.findByText("已加载资料.pdf")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "加载更多知识资料" }));
  expect(screen.getByRole("button", { name: "正在加载更多知识资料" })).toBeDisabled();
  nextPage.resolve(jsonResponse({
    code: "database_unavailable",
    message: "更多知识资料暂时无法加载",
    traceId: "trace-knowledge-page-503",
  }, 503));

  expect(
    await screen.findByRole("alert", undefined, { timeout: 3_000 }),
  ).toHaveTextContent("更多知识资料暂时无法加载");
  expect(screen.getByText("已加载资料.pdf")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "重新加载更多知识资料" }));

  expect(await screen.findByText("恢复后的资料.csv")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(paginationAttempts).toBe(3);
});

test("a retryable network pagination failure keeps loaded resources and recovers in place", async () => {
  const projectId = "00000000-0000-4000-8000-000000004001";
  let paginationAttempts = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const cursor = new URL((input as Request).url).searchParams.get("cursor");
      if (cursor === null) {
        return jsonResponse({
          capabilities: { canWrite: true },
          items: [knowledgeResource({
            id: "00000000-0000-4000-8000-000000005023",
            title: "网络中断前.pdf",
            mediaType: "application/pdf",
            sizeBytes: 4096,
            status: "ready",
          })],
          nextCursor: "cursor-network-retry-page",
        });
      }
      paginationAttempts += 1;
      if (paginationAttempts <= 2) throw new TypeError("socket closed");
      return jsonResponse({
        capabilities: { canWrite: true },
        items: [knowledgeResource({
          id: "00000000-0000-4000-8000-000000005024",
          title: "网络恢复后的资料.csv",
          mediaType: "text/csv",
          sizeBytes: 8192,
          status: "ready",
        })],
        nextCursor: null,
      });
    }),
  );
  const user = userEvent.setup();

  renderTestRoutes(`/projects/${projectId}/knowledge`, { restoredIdentity: IDENTITY });

  expect(await screen.findByText("网络中断前.pdf")).toBeInTheDocument();
  expect(screen.getByText("可维护资料")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "加载更多知识资料" }));

  expect(
    await screen.findByRole("alert", undefined, { timeout: 3_000 }),
  ).toHaveTextContent("无法连接服务器，请检查网络");
  expect(screen.getByText("网络中断前.pdf")).toBeInTheDocument();
  expect(screen.getByText("可维护资料")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "重新加载更多知识资料" }));

  expect(await screen.findByText("网络恢复后的资料.csv")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(paginationAttempts).toBe(3);
});

test.each([
  [false, "只读访问"],
  [true, "可维护资料"],
] as const)(
  "a concealed knowledge pagination 404 clears previously authorized resources with canWrite=%s",
  async (canWrite, capabilityLabel) => {
    const projectId = "00000000-0000-4000-8000-000000004001";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const cursor = new URL((input as Request).url).searchParams.get("cursor");
        if (cursor === null) {
          return jsonResponse({
            capabilities: { canWrite },
            items: [knowledgeResource({
              id: "00000000-0000-4000-8000-000000005031",
              title: "仍然可见的资料.pdf",
              mediaType: "application/pdf",
              sizeBytes: 4096,
              status: "ready",
            })],
            nextCursor: "cursor-forbidden-page",
          });
        }
        return jsonResponse({
          code: "not_found",
          message: "项目或知识资料不存在",
          traceId: "trace-knowledge-page-404",
        }, 404);
      }),
    );
    const user = userEvent.setup();

    renderTestRoutes(`/projects/${projectId}/knowledge`, { restoredIdentity: IDENTITY });

    expect(await screen.findByText("仍然可见的资料.pdf")).toBeInTheDocument();
    expect(screen.getByText(capabilityLabel)).toBeInTheDocument();
    expect(screen.getByText("已加载 1 项")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "加载更多知识资料" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("项目或知识资料不存在");
    expect(screen.queryByText("仍然可见的资料.pdf")).toBeNull();
    expect(screen.queryByText(capabilityLabel)).toBeNull();
    expect(screen.queryByText("已加载 1 项")).toBeNull();
    expect(screen.queryByRole("list", { name: "知识资料" })).toBeNull();
    expect(screen.queryByRole("button", { name: /加载更多知识资料/ })).toBeNull();
  },
);

test("a session-invalid knowledge pagination response clears loaded resources and ends the session", async () => {
  const projectId = "00000000-0000-4000-8000-000000004001";
  const requests: Request[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const request = input as Request;
      requests.push(request);
      const cursor = new URL(request.url).searchParams.get("cursor");
      if (cursor === null) {
        return jsonResponse({
          capabilities: { canWrite: true },
          items: [knowledgeResource({
            id: "00000000-0000-4000-8000-000000005041",
            title: "会话过期前的资料.pdf",
            mediaType: "application/pdf",
            sizeBytes: 4096,
            status: "ready",
          })],
          nextCursor: "cursor-expired-session",
        });
      }
      return jsonResponse({
        code: "session_invalid",
        message: "会话已过期",
        traceId: "trace-knowledge-page-session-401",
      }, 401);
    }),
  );
  const user = userEvent.setup();

  const { queryClient } = renderTestRoutes(
    `/projects/${projectId}/knowledge`,
    { restoredIdentity: IDENTITY },
  );

  expect(await screen.findByText("会话过期前的资料.pdf")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "加载更多知识资料" }));

  expect(await screen.findByRole("heading", { name: "登录 Cairn" })).toBeInTheDocument();
  expect(requests).toHaveLength(2);
  expect(requests.every((request) => request.signal.aborted)).toBe(true);
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  expect(screen.queryByText("会话过期前的资料.pdf")).toBeNull();
});

