import { matchesComponentSchema, type components } from "@cairn/sdk";

import { consumeConversationStream, type StreamParagraph } from "./conversationStreaming.ts";
import { apiOrigins } from "./config.ts";
import { ApiError } from "./errors.ts";
import { hasValidAnswerInvariants } from "./knowledgeAnswers.ts";
import {
  checkedRequest,
  identityApiClient,
  knowledgeRequestError,
  knowledgeResponseError,
  parseJsonPayload,
} from "./knowledgeRequest.ts";

export type KnowledgeConversation = components["schemas"]["KnowledgeConversationResponse"];
export type KnowledgeConversationSummary = components["schemas"]["KnowledgeConversationSummary"];
export type KnowledgeConversationPage = components["schemas"]["KnowledgeConversationPage"];
export type KnowledgeAnswerModelStatus = components["schemas"]["KnowledgeAnswerModelStatus"];

type Scope = { projectId: string; signal: AbortSignal };
type DetailRequest = Scope & { conversationId: string };
type CreateRequest = Scope & { id: string; csrfToken: string };
type TurnRequest = DetailRequest & {
  id: string;
  expectedRevision: number;
  question: string;
  csrfToken: string;
  assistantRevision?: number;
  skillId?: string | null;
};

export const isConversationId = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

function validDetail(value: KnowledgeConversation): boolean {
  return (
    isConversationId(value.id) &&
    value.revision === value.turns.length + 1 &&
    new Set(value.turns.map(turn => turn.id)).size === value.turns.length &&
    value.turns.every(
      (turn, index) =>
        isConversationId(turn.id) &&
        turn.sequence === index + 1 &&
        turn.answerUnavailable === (turn.answer === null) &&
        (turn.answer === null || hasValidAnswerInvariants(turn.answer)),
    )
  );
}

const detailValidator =
  (id: string) =>
  (value: unknown): value is KnowledgeConversation =>
    matchesComponentSchema("KnowledgeConversationResponse", value) &&
    value.id === id &&
    validDetail(value);

export function fetchKnowledgeConversation({ projectId, conversationId, signal }: DetailRequest) {
  return checkedRequest({
    signal,
    context: "GET conversation",
    operation: () =>
      identityApiClient().GET(
        "/api/v1/projects/{project_id}/knowledge/conversations/{conversation_id}",
        {
          params: { path: { project_id: projectId, conversation_id: conversationId } },
          signal,
          parseAs: "text",
        },
      ),
    validate: detailValidator(conversationId),
  });
}

export function createKnowledgeConversation({ projectId, id, csrfToken, signal }: CreateRequest) {
  return checkedRequest({
    signal,
    context: "POST conversation",
    statuses: [200, 201],
    operation: () =>
      identityApiClient().POST("/api/v1/projects/{project_id}/knowledge/conversations", {
        params: { path: { project_id: projectId }, header: { "X-CSRF-Token": csrfToken } },
        body: { id },
        signal,
        parseAs: "text",
      }),
    validate: detailValidator(id),
  });
}

export function appendKnowledgeConversationTurn({
  projectId,
  conversationId,
  id,
  expectedRevision,
  question,
  csrfToken,
  signal,
  assistantRevision = 0,
  skillId = null,
}: TurnRequest) {
  return checkedRequest({
    signal,
    context: "POST conversation turn",
    operation: () =>
      identityApiClient().POST(
        "/api/v1/projects/{project_id}/knowledge/conversations/{conversation_id}/turns",
        {
          params: {
            path: { project_id: projectId, conversation_id: conversationId },
            header: { "X-CSRF-Token": csrfToken },
          },
          body: { id, expectedRevision, question, assistantRevision, skillId },
          signal,
          parseAs: "text",
        },
      ),
    validate: (value): value is KnowledgeConversation =>
      detailValidator(conversationId)(value) &&
      value.turns.some(
        turn =>
          turn.id === id &&
          turn.question === question &&
          (turn.assistantRevision ?? 0) === assistantRevision &&
          (turn.skillId ?? null) === skillId,
      ),
  });
}

export function fetchKnowledgeConversations({
  projectId,
  cursor,
  signal,
  currentAssistant = false,
}: Scope & { cursor: string | null; currentAssistant?: boolean }) {
  return checkedRequest({
    signal,
    context: "GET conversations",
    operation: () =>
      identityApiClient().GET("/api/v1/projects/{project_id}/knowledge/conversations", {
        params: {
          path: { project_id: projectId },
          query: { limit: 20, currentAssistant, ...(cursor === null ? {} : { cursor }) },
        },
        signal,
        parseAs: "text",
      }),
    validate: (value): value is KnowledgeConversationPage =>
      matchesComponentSchema("KnowledgeConversationPage", value) &&
      value.items.every(item => isConversationId(item.id)) &&
      new Set(value.items.map(item => item.id)).size === value.items.length,
  });
}

export function fetchKnowledgeAnswerModel({ projectId, signal }: Scope) {
  return checkedRequest({
    signal,
    context: "GET answer model",
    operation: () =>
      identityApiClient().GET("/api/v1/projects/{project_id}/knowledge/answer-model", {
        params: { path: { project_id: projectId } },
        signal,
        parseAs: "text",
      }),
    validate: (value): value is KnowledgeAnswerModelStatus =>
      matchesComponentSchema("KnowledgeAnswerModelStatus", value),
  });
}

export async function streamKnowledgeConversationTurn({
  projectId,
  conversationId,
  id,
  expectedRevision,
  question,
  csrfToken,
  signal,
  assistantRevision = 0,
  skillId = null,
  onParagraph,
}: TurnRequest & {
  onParagraph(paragraph: StreamParagraph): void;
}): Promise<KnowledgeConversation> {
  const context = "POST conversation stream";
  try {
    signal.throwIfAborted();
    const response = await fetch(
      new Request(
        `${apiOrigins.identity}/api/v1/projects/${encodeURIComponent(projectId)}/knowledge/conversations/${encodeURIComponent(conversationId)}/turns/stream`,
        {
          method: "POST",
          credentials: "include",
          signal,
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
            "X-CSRF-Token": csrfToken,
          },
          body: JSON.stringify({ id, expectedRevision, question, assistantRevision, skillId }),
        },
      ),
    );
    signal.throwIfAborted();
    if (response.status !== 200) {
      const text = await response.text();
      signal.throwIfAborted();
      throw knowledgeResponseError(parseJsonPayload(text), response, context);
    }
    return await consumeConversationStream(response, {
      conversationId,
      turnId: id,
      signal,
      onParagraph,
      validateComplete: value =>
        detailValidator(conversationId)(value) &&
        value.turns.some(
          turn =>
            turn.id === id &&
            turn.question === question &&
            (turn.assistantRevision ?? 0) === assistantRevision &&
            (turn.skillId ?? null) === skillId,
        ),
    });
  } catch (error) {
    if (signal.aborted) throw new ApiError("aborted", "请求已被取消", { context, cause: error });
    throw knowledgeRequestError(error, context, signal);
  }
}
