import { matchesComponentSchema, type components } from "@cairn/sdk";

import { checkedRequest, identityApiClient } from "./knowledgeRequest.ts";
import type { OperationPage, ProjectOperation } from "./projectOperations.ts";

export type DialogueAgent = components["schemas"]["AgentDialogueContext"];
export type DialoguePreview = components["schemas"]["AgentDialoguePreviewResponse"];
export type DialogueRequest = components["schemas"]["AgentDialogueApplyRequest"];

const query = (agent: DialogueAgent) => ({
  origin_project_id: agent.originProjectId,
  assistant_id: agent.assistantId ?? undefined,
});

export function previewAgentDialogue({
  agent,
  targetProjectId,
  intent,
  history,
  csrfToken,
  signal,
}: {
  history: { role: "user" | "assistant"; text: string }[];
  agent: DialogueAgent;
  targetProjectId: string;
  intent: string;
  csrfToken: string;
  signal: AbortSignal;
}) {
  return checkedRequest({
    signal,
    context: "POST agent dialogue preview",
    operation: () =>
      identityApiClient().POST("/api/v1/agent-dialogue/preview", {
        body: { agent, targetProjectId, intent, history },
        params: { header: { "X-CSRF-Token": csrfToken } },
        signal,
        parseAs: "text",
      }),
    validate: (value): value is DialoguePreview =>
      matchesComponentSchema("AgentDialoguePreviewResponse", value) &&
      value.agent.originProjectId === agent.originProjectId &&
      value.agent.assistantId === agent.assistantId &&
      value.targetProjectId === targetProjectId &&
      value.preview.intent === intent,
  });
}

export function applyAgentDialogue({
  payload,
  csrfToken,
  signal,
}: {
  payload: DialogueRequest;
  csrfToken: string;
  signal: AbortSignal;
}) {
  return checkedRequest({
    signal,
    context: "POST agent dialogue operation",
    statuses: [200, 201],
    operation: () =>
      identityApiClient().POST("/api/v1/agent-dialogue/operations", {
        body: payload,
        params: { header: { "X-CSRF-Token": csrfToken } },
        signal,
        parseAs: "text",
      }),
    validate: (value): value is ProjectOperation =>
      matchesComponentSchema("ProjectOperationResponse", value) &&
      value.operationId === payload.operationId &&
      (value.action.type === "create_project"
        ? value.result.id === value.projectId
        : value.projectId === payload.preview.targetProjectId),
  });
}

export function fetchAgentDialogueOperation({
  agent,
  targetProjectId,
  operationId,
  signal,
}: {
  agent: DialogueAgent;
  targetProjectId: string;
  operationId: string;
  signal: AbortSignal;
}) {
  return checkedRequest({
    signal,
    context: "GET agent dialogue operation",
    operation: () =>
      identityApiClient().GET("/api/v1/agent-dialogue/operations/{operation_id}", {
        params: {
          path: { operation_id: operationId },
          query: { ...query(agent), target_project_id: targetProjectId },
        },
        signal,
        parseAs: "text",
      }),
    validate: (value): value is ProjectOperation =>
      matchesComponentSchema("ProjectOperationResponse", value) &&
      value.operationId === operationId &&
      (value.action.type === "create_project" || value.projectId === targetProjectId),
  });
}

export function fetchAgentDialogueOperations({
  agent,
  targetProjectId,
  cursor,
  signal,
}: {
  agent: DialogueAgent;
  targetProjectId: string;
  cursor: string | null;
  signal: AbortSignal;
}) {
  return checkedRequest({
    signal,
    context: "GET agent dialogue operations",
    operation: () =>
      identityApiClient().GET("/api/v1/agent-dialogue/operations", {
        params: {
          query: {
            ...query(agent),
            target_project_id: targetProjectId,
            cursor: cursor ?? undefined,
            limit: 10,
          },
        },
        signal,
        parseAs: "text",
      }),
    validate: (value): value is OperationPage =>
      matchesComponentSchema("ProjectOperationPage", value) &&
      value.items.every(item => item.projectId === targetProjectId),
  });
}
