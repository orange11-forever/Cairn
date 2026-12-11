import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { CodingOverview } from '../../src/components/code/CodingOverview.tsx';
import { SessionProvider, useSession } from '../../src/session/SessionContext.tsx';
import { createTestQueryClient, jsonResponse, makeIdentity, stubDesktopWebview } from './helpers.ts';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test('overview links each project result and changes the shared concurrency limit', async () => {
  const identity = makeIdentity({ user: { id: '00000000-0000-4000-8000-000000001001', email: 'demo@cairn.dev', displayName: '用户' }, csrfToken: 'csrf' });
  const projectId = '00000000-0000-4000-8000-000000004001';
  const id = '00000000-0000-4000-8000-000000005001';
  let limit = 2;
  stubDesktopWebview();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    if (request.method === 'PUT') {
      expect(request.headers.get('X-CSRF-Token')).toBe('csrf');
      limit = (await request.json()).limit;
      return jsonResponse({ limit });
    }
    return jsonResponse({ concurrency: limit, items: [{ id, projectId, projectName: '后端项目', assistantName: '测试 Agent', task: '修复查询', modelName: '本地测试模型', status: 'queued', updatedAt: '2026-10-31T10:00:00Z', progress: '等待可用名额', changedFiles: 0, dependsOn: null }] });
  }));
  const client = createTestQueryClient();
  render(<MemoryRouter><QueryClientProvider client={client}><SessionProvider restoredIdentity={identity}><CodingOverview /></SessionProvider></QueryClientProvider></MemoryRouter>);
  await userEvent.click(screen.getByText('Agent 运行', { selector: 'summary span' }));
  expect(await screen.findByText('后端项目 · 测试 Agent')).toBeVisible();
  expect(screen.getByRole('link', { name: '查看运行与差异' })).toHaveAttribute('href', `/projects/${projectId}/code?run=${id}`);
  await userEvent.selectOptions(screen.getByLabelText('本机同时运行'), '1');
  await waitFor(() => expect(screen.getByLabelText('本机同时运行')).toHaveValue('1'));
  expect(screen.getByText('等待可用名额')).toBeVisible();
  expect(document.querySelector('.coding-overview-count')).toHaveAttribute('data-active', 'true');
  expect(document.querySelector('.coding-overview-count .odometer-digit')).toHaveAttribute('data-digit', '1');
  client.clear();
});

test('overview rejects unsafe prUrl at the SDK contract layer and blocks unsafe URLs in the component', async () => {
  const identity = makeIdentity({ csrfToken: 'csrf' });
  const projectId = '00000000-0000-4000-8000-000000004001';
  stubDesktopWebview();
  const unsafePayload = {
    concurrency: 2,
    items: [
      {
        id: '00000000-0000-4000-8000-000000005010',
        projectId,
        projectName: '恶意项',
        assistantName: 'Agent',
        task: '检查 XSS',
        modelName: '本地模型',
        status: 'succeeded' as const,
        updatedAt: '2026-10-31T10:00:00Z',
        progress: '已完成',
        changedFiles: 1,
        dependsOn: null,
        deliveryPhase: 'pr_created' as const,
        prUrl: 'javascript:alert(1)',
      },
      {
        id: '00000000-0000-4000-8000-000000005011',
        projectId,
        projectName: '非 GitHub',
        assistantName: 'Agent',
        task: '检查域名',
        modelName: '本地模型',
        status: 'succeeded' as const,
        updatedAt: '2026-10-31T10:00:00Z',
        progress: '已完成',
        changedFiles: 1,
        dependsOn: null,
        deliveryPhase: 'pr_created' as const,
        prUrl: 'https://evil.example/org/repo/pull/1',
      },
      {
        id: '00000000-0000-4000-8000-000000005012',
        projectId,
        projectName: '正常项',
        assistantName: 'Agent',
        task: '正常 PR',
        modelName: '本地模型',
        status: 'succeeded' as const,
        updatedAt: '2026-10-31T10:00:00Z',
        progress: '已完成',
        changedFiles: 1,
        dependsOn: null,
        deliveryPhase: 'pr_created' as const,
        prUrl: 'https://github.com/test-owner/fixture/pull/42',
      },
    ],
  };

  // Layer 1: SDK contract validation rejects unsafe prUrl from the API response.
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(unsafePayload)));
  const sdkClient = createTestQueryClient();
  const first = render(<MemoryRouter><QueryClientProvider client={sdkClient}><SessionProvider restoredIdentity={identity}><CodingOverview /></SessionProvider></QueryClientProvider></MemoryRouter>);
  await userEvent.click(screen.getByText('Agent 运行', { selector: 'summary span' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('仓库响应格式无效');
  expect(document.querySelector('a[href^="javascript:"]')).toBeNull();
  first.unmount();
  sdkClient.clear();

  // Layer 2: Component defense-in-depth blocks unsafe prUrl even if seeded directly in cache.
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
  const defenseClient = createTestQueryClient();
  defenseClient.setQueryData(['coding-overview', 1], unsafePayload);
  render(<MemoryRouter><QueryClientProvider client={defenseClient}><SessionProvider restoredIdentity={identity}><CodingOverview /></SessionProvider></QueryClientProvider></MemoryRouter>);
  await userEvent.click(screen.getByText('Agent 运行', { selector: 'summary span' }));
  expect(await screen.findByText('恶意项 · Agent')).toBeVisible();
  const prLinks = screen.getAllByRole('link', { name: '打开 PR' });
  expect(prLinks).toHaveLength(1);
  expect(prLinks[0]).toHaveAttribute('href', 'https://github.com/test-owner/fixture/pull/42');
  expect(document.querySelector('a[href^="javascript:"]')).toBeNull();
  defenseClient.clear();
});

test('overview forwards 401 session_invalid on concurrency update to expire the session', async () => {
  const identity = makeIdentity({ csrfToken: 'csrf' });
  stubDesktopWebview();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    if (request.method === 'PUT') {
      return jsonResponse({ code: 'session_invalid', message: '会话已过期', traceId: 't-401' }, 401);
    }
    return jsonResponse({ concurrency: 2, items: [] });
  }));
  function StatusProbe() {
    const { status } = useSession();
    const location = useLocation();
    return <output data-testid="overview-session">{status}:{location.pathname}</output>;
  }
  const client = createTestQueryClient();
  render(
    <MemoryRouter initialEntries={['/projects']}>
      <QueryClientProvider client={client}>
        <SessionProvider restoredIdentity={identity} sessionApi={{ restore: async () => identity, logout: async () => undefined }}>
          <CodingOverview />
          <StatusProbe />
        </SessionProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await userEvent.click(screen.getByText('Agent 运行', { selector: 'summary span' }));
  await waitFor(() => expect(screen.getByLabelText('本机同时运行')).toBeEnabled());
  await userEvent.selectOptions(screen.getByLabelText('本机同时运行'), '1');
  await waitFor(() => expect(screen.getByTestId('overview-session')).toHaveTextContent('anonymous:/login'));
  client.clear();
});

test('overview backs off to 10s when idle, pauses while hidden, and refetches immediately on visible', async () => {
  const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  let visibility: DocumentVisibilityState = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
  vi.useFakeTimers();
  const identity = makeIdentity({ csrfToken: 'csrf' });
  stubDesktopWebview();
  const fetchSpy = vi.fn(async () => jsonResponse({ concurrency: 2, items: [] }));
  vi.stubGlobal('fetch', fetchSpy);
  const client = createTestQueryClient();
  try {
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <SessionProvider restoredIdentity={identity}>
            <CodingOverview />
          </SessionProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Idle (0 active runs): should NOT poll at 2s/5s, should poll at 10s.
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(5500); });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Pause while hidden.
    visibility = 'hidden';
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(25000); });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Resume and refetch immediately when visible again.
    visibility = 'visible';
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  } finally {
    client.clear();
    vi.useRealTimers();
    if (originalVisibility) Object.defineProperty(document, 'visibilityState', originalVisibility);
    else delete (document as unknown as Record<string, unknown>).visibilityState;
  }
});
