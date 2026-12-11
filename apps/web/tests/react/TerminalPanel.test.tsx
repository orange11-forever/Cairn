import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";

import { SessionProvider, useSession } from "../../src/session/SessionContext.tsx";
import { createTestQueryClient, jsonResponse, makeIdentity } from "./helpers.ts";

let keyHandler: ((event: KeyboardEvent) => boolean) | null = null;
let lastTerminalOptions: { disableStdin?: boolean } = {};

vi.mock("@xterm/xterm", () => ({
  Terminal: class MockTerminal {
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      this.options = { ...options };
      lastTerminalOptions = this.options as { disableStdin?: boolean };
    }
    loadAddon() {}
    open() {}
    onData() { return { dispose() {} }; }
    onResize() { return { dispose() {} }; }
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
      keyHandler = handler;
    }
    getSelection() { return "selected-output"; }
    reset() {}
    writeln() {}
    write(_text: string, cb?: () => void) { cb?.(); }
    clear() {}
    focus() {}
    dispose() {}
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class MockFitAddon {
    fit() {}
  },
}));

import { TerminalPanel } from "../../src/components/code/TerminalPanel.tsx";

const identity = makeIdentity({ csrfToken: "csrf" });
const projectId = "00000000-0000-4000-8000-000000004001";

afterEach(() => {
  keyHandler = null;
  lastTerminalOptions = {};
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("terminal polling forwards 401 session_invalid to expire the session", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn(async () =>
    jsonResponse({ code: "session_invalid", message: "会话已过期", traceId: "t-401" }, 401),
  ));

  function Probe() {
    const { status } = useSession();
    const location = useLocation();
    return <output data-testid="terminal-session">{status}:{location.pathname}</output>;
  }

  const client = createTestQueryClient();
  render(
    <MemoryRouter initialEntries={[`/projects/${projectId}/code`]}>
      <QueryClientProvider client={client}>
        <SessionProvider
          restoredIdentity={identity}
          sessionApi={{ restore: async () => identity, logout: async () => undefined }}
        >
          <TerminalPanel projectId={projectId} workspaceId={"a".repeat(64)} localPath="/repo" />
          <Probe />
        </SessionProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );

  await waitFor(() =>
    expect(screen.getByTestId("terminal-session")).toHaveTextContent("anonymous:/login"),
  );
  client.clear();
});

test("Ctrl+Shift+C clipboard rejection shows a non-fatal notice without suspending the live terminal", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    if (request.url.endsWith("/resize")) return new Response(null, { status: 204 });
    return jsonResponse({
      id: "00000000-0000-4000-8000-000000005555",
      localPath: "/repo",
      shell: "bash",
      status: "running",
      exitCode: null,
      error: null,
      output: "",
      startOffset: 0,
      nextOffset: 0,
    });
  }));
  const writeText = vi.fn().mockRejectedValue(new Error("clipboard denied"));
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });

  const client = createTestQueryClient();
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <SessionProvider
          restoredIdentity={identity}
          sessionApi={{ restore: async () => identity, logout: async () => undefined }}
        >
          <TerminalPanel projectId={projectId} workspaceId={"a".repeat(64)} localPath="/repo" />
        </SessionProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );

  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("运行中"));
  expect(lastTerminalOptions.disableStdin).toBe(false);
  expect(keyHandler).not.toBeNull();

  await act(async () => {
    const handled = keyHandler!(
      new KeyboardEvent("keydown", { ctrlKey: true, shiftKey: true, code: "KeyC" }),
    );
    expect(handled).toBe(false);
    await Promise.resolve();
  });

  expect(writeText).toHaveBeenCalledWith("selected-output");
  expect(await screen.findByRole("alert")).toHaveTextContent("无法复制到剪贴板");
  expect(screen.getByRole("status")).toHaveTextContent("运行中");
  expect(lastTerminalOptions.disableStdin).toBe(false);

  await userEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect(screen.queryByRole("alert")).toBeNull();
  client.clear();
});

test("terminal does not poll while collapsed without a session and pauses active polling while hidden", async () => {
  const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
  let visibility: DocumentVisibilityState = "visible";
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });

  // 1. Collapsed with no terminal session (snapshot === null): fetches once on mount, does NOT poll every 1s.
  const idleFetch = vi.fn(async () => jsonResponse(null));
  vi.stubGlobal("fetch", idleFetch);
  const idleClient = createTestQueryClient();
  try {
    const first = render(
      <MemoryRouter>
        <QueryClientProvider client={idleClient}>
          <SessionProvider restoredIdentity={identity}>
            <TerminalPanel projectId={projectId} workspaceId={"a".repeat(64)} localPath="/repo" />
          </SessionProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(screen.getByRole("status")).toHaveTextContent("未启动");
    expect(idleFetch).toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(idleFetch).toHaveBeenCalledTimes(1);
    first.unmount();
    idleClient.clear();

    // 2. Active running terminal: pauses polling when hidden and resumes immediately on visible.
    let terminalPolls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const request = input as Request;
      if (request.url.endsWith("/resize")) return new Response(null, { status: 204 });
      terminalPolls += 1;
      return jsonResponse({
        id: "00000000-0000-4000-8000-000000005556",
        localPath: "/repo",
        shell: "bash",
        status: "running",
        exitCode: null,
        error: null,
        output: "",
        startOffset: 0,
        nextOffset: 0,
      });
    }));
    const activeClient = createTestQueryClient();
    const second = render(
      <MemoryRouter>
        <QueryClientProvider client={activeClient}>
          <SessionProvider restoredIdentity={identity}>
            <TerminalPanel projectId={projectId} workspaceId={"a".repeat(64)} localPath="/repo" />
          </SessionProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(terminalPolls).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(terminalPolls).toBe(2);

    visibility = "hidden";
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    const countWhenHidden = terminalPolls;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(terminalPolls).toBe(countWhenHidden);

    visibility = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(terminalPolls).toBeGreaterThan(countWhenHidden);

    second.unmount();
    activeClient.clear();
  } finally {
    vi.useRealTimers();
    if (originalVisibility) Object.defineProperty(document, "visibilityState", originalVisibility);
    else delete (document as unknown as Record<string, unknown>).visibilityState;
  }
});
