import { QueryClient } from "@tanstack/react-query";
import { vi } from "vitest";

import type { IdentityContext } from "../../src/api/auth.ts";

export const DEFAULT_IDENTITY: IdentityContext = {
  user: {
    id: "00000000-0000-4000-8000-000000001001",
    email: "demo@cairn.dev",
    displayName: "演示用户",
  },
  organization: {
    id: "00000000-0000-4000-8000-000000002001",
    slug: "cairn-demo",
    name: "Cairn Demo",
  },
  membership: {
    id: "00000000-0000-4000-8000-000000003001",
    role: "owner",
  },
  csrfToken: "csrf-test-token",
};

export function makeIdentity(overrides: Partial<IdentityContext> = {}): IdentityContext {
  return {
    ...DEFAULT_IDENTITY,
    ...overrides,
    user: { ...DEFAULT_IDENTITY.user, ...overrides.user },
    organization: { ...DEFAULT_IDENTITY.organization, ...overrides.organization },
    membership: { ...DEFAULT_IDENTITY.membership, ...overrides.membership },
  };
}

export function jsonResponse(
  body: unknown,
  status = 200,
  headers?: HeadersInit,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((next, fail) => {
    resolve = next;
    reject = fail;
  });
  return { promise, resolve, reject };
}

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

export function stubDesktopWebview(
  overrides: Partial<{
    postMessage: ReturnType<typeof vi.fn>;
    addEventListener: ReturnType<typeof vi.fn>;
    removeEventListener: ReturnType<typeof vi.fn>;
  }> = {},
) {
  const webview = {
    postMessage: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    ...overrides,
  };
  vi.stubGlobal("chrome", { webview });
  return webview;
}

export function stubMatchMedia(reducedMotion = true) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: reducedMotion && query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}
