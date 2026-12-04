import { matchesComponentSchema, type components } from "@cairn/sdk";

import { checkedRequest, identityApiClient } from "./knowledgeRequest.ts";

export type OperationPreview = components["schemas"]["ProjectOperationPreviewResponse"];
export type OperationRequest = components["schemas"]["ProjectOperationApplyRequest"];
export type ProjectOperation = components["schemas"]["ProjectOperationResponse"];
export type OperationPage = components["schemas"]["ProjectOperationPage"];
export type ProjectAction = ProjectOperation["action"];

export function previewProjectOperation({
  projectId,
  csrfToken,
  intent,
  signal,
}: {
  projectId: string;
  csrfToken: string;
  intent: string;
  signal: AbortSignal;
}): Promise<OperationPreview> {
  return checkedRequest({
    signal,
    context: "POST /api/v1/projects/{project_id}/operation-preview",
    operation: () =>
      identityApiClient().POST("/api/v1/projects/{project_id}/operation-preview", {
        params: { path: { project_id: projectId }, header: { "X-CSRF-Token": csrfToken } },
        body: { intent },
        parseAs: "text",
        signal,
      }),
    validate: (parsed): parsed is OperationPreview =>
      matchesComponentSchema("ProjectOperationPreviewResponse", parsed) &&
      parsed.projectId === projectId &&
      parsed.snapshot.project.id === projectId &&
      parsed.intent === intent,
  });
}

export function applyProjectOperation({
  projectId,
  csrfToken,
  payload,
  signal,
}: {
  projectId: string;
  csrfToken: string;
  payload: OperationRequest;
  signal: AbortSignal;
}): Promise<ProjectOperation> {
  return checkedRequest({
    signal,
    context: "POST /api/v1/projects/{project_id}/operations",
    statuses: [200, 201],
    operation: () =>
      identityApiClient().POST("/api/v1/projects/{project_id}/operations", {
        params: { path: { project_id: projectId }, header: { "X-CSRF-Token": csrfToken } },
        body: payload,
        parseAs: "text",
        signal,
      }),
    validate: (parsed): parsed is ProjectOperation =>
      matchesComponentSchema("ProjectOperationResponse", parsed) &&
      parsed.projectId === projectId &&
      parsed.operationId === payload.operationId,
  });
}

export function fetchProjectOperation({
  projectId,
  operationId,
  signal,
}: {
  projectId: string;
  operationId: string;
  signal: AbortSignal;
}): Promise<ProjectOperation> {
  return checkedRequest({
    signal,
    context: "GET /api/v1/projects/{project_id}/operations/{operation_id}",
    operation: () =>
      identityApiClient().GET("/api/v1/projects/{project_id}/operations/{operation_id}", {
        params: { path: { project_id: projectId, operation_id: operationId } },
        parseAs: "text",
        signal,
      }),
    validate: (parsed): parsed is ProjectOperation =>
      matchesComponentSchema("ProjectOperationResponse", parsed) &&
      parsed.projectId === projectId &&
      parsed.operationId === operationId,
  });
}

export function fetchProjectOperations({
  projectId,
  cursor,
  signal,
}: {
  projectId: string;
  cursor?: string | null;
  signal: AbortSignal;
}): Promise<OperationPage> {
  return checkedRequest({
    signal,
    context: "GET /api/v1/projects/{project_id}/operations",
    operation: () =>
      identityApiClient().GET("/api/v1/projects/{project_id}/operations", {
        params: {
          path: { project_id: projectId },
          query: { cursor: cursor ?? undefined, limit: 10 },
        },
        parseAs: "text",
        signal,
      }),
    validate: (parsed): parsed is OperationPage =>
      matchesComponentSchema("ProjectOperationPage", parsed) &&
      parsed.items.every(item => item.projectId === projectId),
  });
}
