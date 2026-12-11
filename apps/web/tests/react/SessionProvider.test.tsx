import { QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";

import type { IdentityContext } from "../../src/api/auth.ts";
import { ApiError } from "../../src/api/errors.ts";
import { createAppQueryClient, shouldRetry } from "../../src/app/queryClient.ts";
import { SessionProvider, useSession } from "../../src/session/SessionContext.tsx";
import { useAbortableAction } from "../../src/hooks/useAbortableAction.ts";

const IDENTITY = {
  user: { id: "00000000-0000-4000-8000-000000001001", email: "demo@cairn.dev", displayName: "演示用户" },
  organization: { id: "00000000-0000-4000-8000-000000002001", slug: "cairn-demo", name: "Cairn Demo" },
  membership: { id: "00000000-0000-4000-8000-000000003001", role: "owner" },
  csrfToken: "csrf-test-token",
} satisfies IdentityContext;
const PRIVATE_PROJECT_KEY = ["projects", IDENTITY.organization.id, "page", null] as const;

afterEach(() => vi.restoreAllMocks());

test("a direct action started by the old subject cannot expire a newly established session", async () => {
  const queryClient=createAppQueryClient();
  const nextIdentity:IdentityContext={...IDENTITY,user:{...IDENTITY.user,id:"00000000-0000-4000-8000-000000001002",email:"next@cairn.dev"},membership:{...IDENTITY.membership,id:"00000000-0000-4000-8000-000000003002"}};
  let reject!:(error:unknown)=>void;
  const pending=new Promise<void>((_resolve,rejectPromise)=>{reject=rejectPromise;});
  let actionSignal:AbortSignal|undefined;
  const observed:AbortSignal[]=[];
  function Harness(){
    const {session,status,establishSession}=useSession();const location=useLocation();
    if(session && observed.at(-1)!==session.signal)observed.push(session.signal);
    const action=useAbortableAction(async(signal:AbortSignal)=>{actionSignal=signal;await pending;});
    return <><button onClick={()=>void action.run()}>start direct action</button><button onClick={()=>{establishSession(nextIdentity);queryClient.setQueryData(["session-private"],"new-user-secret");}}>establish new subject</button><output data-testid="direct-status">{status}</output><output data-testid="direct-subject">{session?.user.id}</output><output data-testid="direct-path">{location.pathname}</output><output data-testid="direct-phase">{action.state.phase}</output></>;
  }
  render(<QueryClientProvider client={queryClient}><MemoryRouter initialEntries={["/projects"]}><SessionProvider restoredIdentity={IDENTITY} sessionApi={{restore:async()=>IDENTITY,logout:async()=>undefined}}><Harness/></SessionProvider></MemoryRouter></QueryClientProvider>);
  await userEvent.click(screen.getByRole("button",{name:"start direct action"}));
  await userEvent.click(screen.getByRole("button",{name:"establish new subject"}));
  expect(actionSignal?.aborted).toBe(false);
  expect(observed[0]!.aborted).toBe(true);
  reject(new ApiError("http","old session expired",{status:401,code:"session_invalid"}));
  await waitFor(()=>expect(screen.getByTestId("direct-phase")).toHaveTextContent("error"));
  expect(screen.getByTestId("direct-status")).toHaveTextContent("authenticated");
  expect(screen.getByTestId("direct-subject")).toHaveTextContent(nextIdentity.user.id);
  expect(screen.getByTestId("direct-path")).toHaveTextContent("/projects");
  expect(observed.at(-1)!.aborted).toBe(false);
  expect(queryClient.getQueryData(["session-private"])).toBe("new-user-secret");
});

test("query retry policy retries one transient ApiError and never retries contracts", () => {
  expect(shouldRetry(0, new ApiError("http", "暂时失败", { status: 503 }))).toBe(true);
  expect(shouldRetry(1, new ApiError("http", "暂时失败", { status: 503 }))).toBe(false);
  expect(shouldRetry(0, new ApiError("http", "请求无效", { status: 400 }))).toBe(false);
  expect(shouldRetry(0, new ApiError("contract", "格式不正确"))).toBe(false);
  expect(shouldRetry(0, new Error("network"))).toBe(false);
});

test("logout aborts the session, clears queries, and replaces the URL", async () => {
  const queryClient = createAppQueryClient();
  queryClient.setQueryData(PRIVATE_PROJECT_KEY, { items: [{ name: "私有项目" }], nextCursor: null });
  const observedSignal = { current: null as AbortSignal | null };
  const events: string[] = [];
  const originalCancelQueries = queryClient.cancelQueries.bind(queryClient);
  const cancelQueries = vi.spyOn(queryClient, "cancelQueries").mockImplementation(async (...args) => {
    events.push("queries:cancel");
    return originalCancelQueries(...args);
  });
  const originalClear = queryClient.clear.bind(queryClient);
  const clear = vi.spyOn(queryClient, "clear").mockImplementation(() => {
    events.push("queries:clear");
    originalClear();
  });

  function Harness() {
    const { session, logout } = useSession();
    const location = useLocation();
    const query = useQueryClient();
    if (session !== null && observedSignal.current === null) {
      observedSignal.current = session.signal;
      session.signal.addEventListener("abort", () => events.push("session:abort"), { once: true });
    }
    return (
      <>
        <button onClick={() => void logout()}>logout</button>
        <output>{location.pathname}</output>
        <output>{query.getQueryData(PRIVATE_PROJECT_KEY) === undefined ? "empty" : "filled"}</output>
      </>
    );
  }

  const user = userEvent.setup();
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/projects"]}>
        <SessionProvider restoredIdentity={IDENTITY} sessionApi={{ restore: async () => IDENTITY, logout: async () => undefined }}>
          <Harness />
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  await user.click(screen.getByRole("button", { name: "logout" }));
  await waitFor(() => expect(screen.getByText("/login")).toBeInTheDocument());

  expect(observedSignal.current?.aborted).toBe(true);
  expect(events.slice(0, 3)).toEqual(["queries:cancel", "session:abort", "queries:clear"]);
  expect(queryClient.getQueryData(PRIVATE_PROJECT_KEY)).toBeUndefined();
  cancelQueries.mockRestore();
  clear.mockRestore();
});

test("establishing a new subject synchronously isolates private state before publishing it", async () => {
  const queryClient = createAppQueryClient();
  queryClient.setQueryData(["session-private-query"], "user-a-private-query");
  queryClient.getMutationCache().build(queryClient, {
    mutationKey: ["session-private-mutation"],
    mutationFn: async () => "user-a-private-mutation",
  });
  const nextIdentity: IdentityContext = {
    ...IDENTITY,
    user: {
      id: "00000000-0000-4000-8000-000000001002",
      email: "next@cairn.dev",
      displayName: "下一位用户",
    },
    membership: {
      id: "00000000-0000-4000-8000-000000003002",
      role: "member",
    },
    csrfToken: "csrf-next-user",
  };
  const events: string[] = [];
  const sessions: Array<{ email: string | null; generation: number; signal: AbortSignal }> = [];
  const originalClear = queryClient.clear.bind(queryClient);
  vi.spyOn(queryClient, "clear").mockImplementation(() => {
    events.push("cache:clear");
    originalClear();
  });

  function Harness() {
    const { establishSession, session } = useSession();
    if (
      session !== null &&
      sessions.at(-1)?.signal !== session.signal
    ) {
      sessions.push({
        email: session.user.email,
        generation: session.generation,
        signal: session.signal,
      });
      events.push(`session:publish:${session.user.email}`);
      session.signal.addEventListener(
        "abort",
        () => events.push(`session:abort:${session.user.email}`),
        { once: true },
      );
    }
    return (
      <button type="button" onClick={() => establishSession(nextIdentity)}>
        switch subject
      </button>
    );
  }

  const user = userEvent.setup();
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <SessionProvider restoredIdentity={IDENTITY} sessionApi={{ restore: async () => IDENTITY, logout: async () => undefined }}>
          <Harness />
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(sessions).toHaveLength(1);
  const firstSession = sessions[0]!;
  await user.click(screen.getByRole("button", { name: "switch subject" }));

  expect(firstSession.signal.aborted).toBe(true);
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
  expect(sessions).toHaveLength(2);
  expect(sessions[1]).toMatchObject({
    email: "next@cairn.dev",
    generation: firstSession.generation + 1,
  });
  expect(events).toEqual([
    "session:publish:demo@cairn.dev",
    "session:abort:demo@cairn.dev",
    "cache:clear",
    "session:publish:next@cairn.dev",
  ]);
});

test("session invalidation still closes locally when query cancellation fails", async () => {
  const queryClient = createAppQueryClient();
  queryClient.setQueryData(["session-private"], "private");
  vi.spyOn(queryClient, "cancelQueries").mockRejectedValue(new Error("cancel failed"));
  const capturedSession = { signal: null as AbortSignal | null };

  function Harness() {
    const { status, session } = useSession();
    const location = useLocation();
    if (session !== null) capturedSession.signal = session.signal;
    return (
      <>
        <output>{status}</output>
        <output>{session?.user.email ?? "no-session"}</output>
        <output>{location.pathname}</output>
      </>
    );
  }

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/projects"]}>
        <SessionProvider restoredIdentity={IDENTITY} sessionApi={{ restore: async () => IDENTITY, logout: async () => undefined }}>
          <Harness />
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(screen.getByText("authenticated")).toBeInTheDocument();
  await expect(queryClient.fetchQuery({
    queryKey: ["expired-session"],
    queryFn: async () => {
      throw new ApiError("http", "会话已过期", {
        status: 401,
        code: "session_invalid",
      });
    },
  })).rejects.toMatchObject({ status: 401, code: "session_invalid" });

  expect(await screen.findByText("anonymous")).toBeInTheDocument();
  expect(screen.getByText("no-session")).toBeInTheDocument();
  expect(await screen.findByText("/login")).toBeInTheDocument();
  expect(capturedSession.signal?.aborted).toBe(true);
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
});

test("restore outages expose a retry state instead of becoming anonymous", async () => {
  const queryClient = createAppQueryClient();
  let attempts = 0;

  function Harness() {
    const { status, session, restoreError, retryRestore } = useSession();
    return (
      <>
        <output>{status}</output>
        <output>{session?.user.email ?? "no-session"}</output>
        <output>{restoreError?.message ?? "no-error"}</output>
        <button onClick={retryRestore}>retry</button>
      </>
    );
  }

  const user = userEvent.setup();
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <SessionProvider
          sessionApi={{
            restore: async () => {
              attempts += 1;
              if (attempts === 1) {
                throw new ApiError("http", "服务暂时不可用", {
                  status: 503,
                  code: "database_unavailable",
                });
              }
              return IDENTITY;
            },
            logout: async () => undefined,
          }}
        >
          <Harness />
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(await screen.findByText("restore-error")).toBeInTheDocument();
  expect(screen.getByText("no-session")).toBeInTheDocument();
  expect(screen.getByText("服务暂时不可用")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "retry" }));

  expect(await screen.findByText("authenticated")).toBeInTheDocument();
  expect(screen.getByText("demo@cairn.dev")).toBeInTheDocument();
  expect(attempts).toBe(2);
});


test("logout waits for login preparation before publishing anonymous state", async () => {
  let finish!: () => void;
  const prepared = new Promise<void>((resolve) => { finish = resolve; });
  function Harness() {
    const { status, logout, session } = useSession();
    return <><output>{status}</output><output>{session ? "private" : "empty"}</output><button onClick={() => void logout()}>leave</button></>;
  }
  render(<QueryClientProvider client={createAppQueryClient()}><MemoryRouter>
    <SessionProvider restoredIdentity={IDENTITY} sessionApi={{ restore: async () => IDENTITY, logout: async () => undefined, prepareLogin: async () => prepared }}><Harness /></SessionProvider>
  </MemoryRouter></QueryClientProvider>);
  await userEvent.click(screen.getByRole("button", { name: "leave" }));
  expect(screen.getByText("restoring")).toBeInTheDocument();
  expect(screen.getByText("empty")).toBeInTheDocument();
  expect(screen.queryByText("anonymous")).not.toBeInTheDocument();
  finish();
  expect(await screen.findByText("anonymous")).toBeInTheDocument();
});

test("failed login preparation blocks anonymous sign-in and offers restore retry", async () => {
  function Harness() {
    const { status, restoreError } = useSession();
    return <><output>{status}</output><output>{restoreError?.message}</output></>;
  }
  render(<QueryClientProvider client={createAppQueryClient()}><MemoryRouter>
    <SessionProvider sessionApi={{ restore: async () => { throw new ApiError("http", "expired", { status: 401, code: "session_invalid" }); }, logout: async () => undefined, prepareLogin: async () => { throw new ApiError("network", "无法准备登录"); } }}><Harness /></SessionProvider>
  </MemoryRouter></QueryClientProvider>);
  expect(await screen.findByText("restore-error")).toBeInTheDocument();
  expect(screen.getByText("无法准备登录")).toBeInTheDocument();
  expect(screen.queryByText("anonymous")).not.toBeInTheDocument();
});

test("a new session established before expireSession settles is not clobbered", async () => {
  const queryClient = createAppQueryClient();
  const nextIdentity: IdentityContext = {
    ...IDENTITY,
    user: {
      id: "00000000-0000-4000-8000-000000001002",
      email: "next@cairn.dev",
      displayName: "新用户",
    },
    membership: {
      id: "00000000-0000-4000-8000-000000003002",
      role: "member",
    },
    csrfToken: "csrf-next",
  };
  let finishCancel!: () => void;
  vi.spyOn(queryClient, "cancelQueries").mockImplementation(
    () => new Promise<void>((resolve) => { finishCancel = resolve; }),
  );
  const observedSignals: AbortSignal[] = [];

  function Harness() {
    const { status, session, establishSession } = useSession();
    const location = useLocation();
    if (session && observedSignals.at(-1) !== session.signal) observedSignals.push(session.signal);
    return (
      <>
        <button
          type="button"
          onClick={() => {
            establishSession(nextIdentity);
            queryClient.setQueryData(["next-session-data"], "keep-me");
          }}
        >
          establish next
        </button>
        <output data-testid="race-status">{status}</output>
        <output data-testid="race-user">{session?.user.id ?? "none"}</output>
        <output data-testid="race-path">{location.pathname}</output>
      </>
    );
  }

  const user = userEvent.setup();
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/projects"]}>
        <SessionProvider
          restoredIdentity={IDENTITY}
          sessionApi={{ restore: async () => IDENTITY, logout: async () => undefined }}
        >
          <Harness />
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  await expect(
    queryClient.fetchQuery({
      queryKey: ["trigger-expiry"],
      queryFn: async () => {
        throw new ApiError("http", "会话已过期", { status: 401, code: "session_invalid" });
      },
    }),
  ).rejects.toMatchObject({ status: 401, code: "session_invalid" });
  await waitFor(() => expect(finishCancel).toBeDefined());

  await user.click(screen.getByRole("button", { name: "establish next" }));
  finishCancel();
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(screen.getByTestId("race-status")).toHaveTextContent("authenticated");
  expect(screen.getByTestId("race-user")).toHaveTextContent(nextIdentity.user.id);
  expect(screen.getByTestId("race-path")).toHaveTextContent("/projects");
  expect(observedSignals.at(-1)?.aborted).toBe(false);
  expect(queryClient.getQueryData(["next-session-data"])).toBe("keep-me");
});

test("logout clears local session cleanly when server responds with 401 session_invalid", async () => {
  const queryClient = createAppQueryClient();
  queryClient.setQueryData(PRIVATE_PROJECT_KEY, { items: [{ name: "私有项目" }], nextCursor: null });

  function Harness() {
    const { status, session, logout, logoutError } = useSession();
    const location = useLocation();
    return (
      <>
        <button type="button" onClick={() => void logout()}>logout</button>
        <output data-testid="logout-status">{status}</output>
        <output data-testid="logout-user">{session?.user.email ?? "none"}</output>
        <output data-testid="logout-error">{logoutError?.message ?? "no-error"}</output>
        <output data-testid="logout-path">{location.pathname}</output>
      </>
    );
  }

  const user = userEvent.setup();
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/projects"]}>
        <SessionProvider
          restoredIdentity={IDENTITY}
          sessionApi={{
            restore: async () => IDENTITY,
            logout: async () => {
              throw new ApiError("http", "会话已过期", { status: 401, code: "session_invalid" });
            },
          }}
        >
          <Harness />
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  await user.click(screen.getByRole("button", { name: "logout" }));
  await waitFor(() => expect(screen.getByTestId("logout-path")).toHaveTextContent("/login"));
  expect(screen.getByTestId("logout-status")).toHaveTextContent("anonymous");
  expect(screen.getByTestId("logout-user")).toHaveTextContent("none");
  expect(screen.getByTestId("logout-error")).toHaveTextContent("no-error");
  expect(queryClient.getQueryData(PRIVATE_PROJECT_KEY)).toBeUndefined();
});
