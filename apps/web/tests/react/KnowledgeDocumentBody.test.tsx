import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import { KnowledgeDocumentBody } from "../../src/components/knowledge/KnowledgeDocumentBody.tsx";
import {
  ProjectConversationsProvider,
  useHasProjectConversations,
  useProjectConversations,
} from "../../src/components/knowledge/ProjectConversationsContext.tsx";
import { createTestQueryClient, jsonResponse } from "./helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("renders Markdown structure and EOF with trusted line positions while blocking remote media and dangerous URLs", () => {
  const { container } = render(<KnowledgeDocumentBody format="markdown" content={'# Heading\n\n- first\n- second\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n<img src="https://invalid.example/x">\n\n![tracker](https://invalid.example/pixel)\n\n[bad](javascript:alert(1))\n\nEOF'} highlight={null} />);
  expect(screen.getByRole("heading", { name: "Heading" })).toHaveAttribute("data-line-start", "1");
  expect(screen.getByRole("table")).toBeVisible();
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getByText("EOF")).toBeVisible();
  expect(container.querySelectorAll("img,iframe,script")).toHaveLength(0);
  expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
});

test("preserves TXT whitespace and highlights only trusted citation lines", () => {
  const { container } = render(<KnowledgeDocumentBody format="text" content={'  first\n\nhit\nEOF\n'} highlight={{ chunkId: "chunk", lineStart: 3, lineEnd: 3, text: "hit", matchType: "exact" }} />);
  const hit = container.querySelector('[data-citation-hit="true"]');
  expect(hit).toHaveTextContent("hit");
  expect(hit).toHaveAttribute("data-line-start", "3");
  expect(container.querySelectorAll('[data-citation-hit="true"]')).toHaveLength(1);
  expect(container.textContent).toBe("  first\n\nhit\nEOF\n");
});

test("copies parsed fenced code and offers recovery when clipboard fails", async () => {
  const user = userEvent.setup();
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
  render(<KnowledgeDocumentBody format="markdown" content={'```sh\necho hi\n```'} highlight={null} />);
  await user.click(screen.getByRole("button", { name: "复制代码" }));
  expect(copy).toHaveBeenCalledWith("echo hi\n");
  expect(await screen.findByRole("status")).toHaveTextContent("复制失败");
});

test("preserves fenced code copied state across parent re-renders with equivalent highlight ranges", async () => {
  const user = userEvent.setup();
  vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  function Host() {
    const [tick, setTick] = useState(0);
    return (
      <div>
        <button type="button" onClick={() => setTick(value => value + 1)}>重渲染 {tick}</button>
        <KnowledgeDocumentBody
          format="markdown"
          content={'```ts\nconst answer = 42;\n```'}
          highlight={{ chunkId: "chunk-1", lineStart: 1, lineEnd: 3, text: "answer", matchType: "exact" }}
        />
      </div>
    );
  }
  render(<Host />);
  await user.click(screen.getByRole("button", { name: "复制代码" }));
  expect(screen.getByRole("button", { name: "复制代码" })).toHaveTextContent("已复制");
  await user.click(screen.getByRole("button", { name: /重渲染/ }));
  await user.click(screen.getByRole("button", { name: /重渲染/ }));
  expect(screen.getByRole("button", { name: "复制代码" })).toHaveTextContent("已复制");
});

test("chat draft typing does not re-render consumers subscribed only to useHasProjectConversations", () => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const pathname = new URL(input instanceof Request ? input.url : String(input)).pathname;
    if (pathname.endsWith("/assistant-settings")) return jsonResponse({ id: null, name: "岑宁", instructions: "", enabledSkillIds: [], revision: 0, modelId: null, avatarDataUrl: null });
    if (pathname.endsWith("/assistants")) return jsonResponse({ items: [] });
    if (pathname.endsWith("/skills")) return jsonResponse({ items: [] });
    if (pathname.endsWith("/answer-model")) return jsonResponse({ configured: true, model: "test", protocol: "openai-compatible", defaultModelId: "default", models: [{ id: "default", name: "测试模型", model: "test", protocol: "openai-compatible" }] });
    return jsonResponse({ items: [], nextCursor: null });
  }));
  let documentRenders = 0;
  function ChatInput() {
    const conversations = useProjectConversations()!;
    return (
      <input
        aria-label="聊天草稿"
        value={conversations.draft}
        onChange={event => conversations.setDraft(event.target.value)}
      />
    );
  }
  function DocumentPane() {
    const hasConversations = useHasProjectConversations();
    documentRenders += 1;
    return (
      <div>
        <output data-testid="has-conversations">{String(hasConversations)}</output>
        <KnowledgeDocumentBody format="markdown" content={"# 文档标题\n\n正文内容"} highlight={null} />
      </div>
    );
  }
  const client = createTestQueryClient();
  const controller = new AbortController();
  const layout = (
    <>
      <ChatInput />
      <DocumentPane />
    </>
  );
  render(
    <MemoryRouter initialEntries={["/projects/00000000-0000-4000-8000-000000004001/knowledge"]}>
      <QueryClientProvider client={client}>
        <ProjectConversationsProvider
          organizationId="00000000-0000-4000-8000-000000002001"
          userId="00000000-0000-4000-8000-000000001001"
          projectId="00000000-0000-4000-8000-000000004001"
          generation={1}
          csrfToken="csrf"
          sessionSignal={controller.signal}
        >
          {layout}
        </ProjectConversationsProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  expect(screen.getByTestId("has-conversations")).toHaveTextContent("true");
  const initialRenders = documentRenders;
  const input = screen.getByLabelText("聊天草稿");
  fireEvent.change(input, { target: { value: "h" } });
  fireEvent.change(input, { target: { value: "he" } });
  fireEvent.change(input, { target: { value: "hello" } });
  expect(input).toHaveValue("hello");
  expect(documentRenders).toBe(initialRenders);
  controller.abort();
  client.clear();
});
