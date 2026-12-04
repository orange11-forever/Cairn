import { matchesComponentSchema, type components } from "@cairn/sdk";

import { checkedRequest, identityApiClient } from "./knowledgeRequest.ts";
import type { ProjectOperation } from "./projectOperations.ts";

export type CreationPreview = components["schemas"]["ProjectCreationPreviewResponse"];
export type CreationRequest = components["schemas"]["ProjectCreationApplyRequest"];

export function previewProjectCreation({
  organizationId,
  intent,
  csrfToken,
  signal,
}: {
  organizationId: string;
  intent: string;
  csrfToken: string;
  signal: AbortSignal;
}): Promise<CreationPreview> {
  return checkedRequest({
    signal,
    context: "POST /api/v1/project-creations/preview",
    operation: () =>
      identityApiClient().POST("/api/v1/project-creations/preview", {
        params: { header: { "X-CSRF-Token": csrfToken } },
        body: { intent },
        parseAs: "text",
        signal,
      }),
    validate: (value): value is CreationPreview =>
      matchesComponentSchema("ProjectCreationPreviewResponse", value) &&
      value.organizationId === organizationId &&
      value.intent === intent &&
      (value.suggestion.action === null || value.suggestion.action.type === "create_project"),
  });
}

export function applyProjectCreation({
  payload,
  csrfToken,
  signal,
}: {
  payload: CreationRequest;
  csrfToken: string;
  signal: AbortSignal;
}): Promise<ProjectOperation> {
  return checkedRequest({
    signal,
    context: "POST /api/v1/project-creations",
    statuses: [200, 201],
    operation: () =>
      identityApiClient().POST("/api/v1/project-creations", {
        params: { header: { "X-CSRF-Token": csrfToken } },
        body: payload,
        parseAs: "text",
        signal,
      }),
    validate: (value): value is ProjectOperation =>
      matchesComponentSchema("ProjectOperationResponse", value) &&
      value.operationId === payload.operationId &&
      value.action.type === "create_project" &&
      value.result.id === value.projectId,
  });
}

export function fetchProjectCreation({
  operationId,
  signal,
}: {
  operationId: string;
  signal: AbortSignal;
}): Promise<ProjectOperation> {
  return checkedRequest({
    signal,
    context: "GET /api/v1/project-creations/{operation_id}",
    operation: () =>
      identityApiClient().GET("/api/v1/project-creations/{operation_id}", {
        params: { path: { operation_id: operationId } },
        parseAs: "text",
        signal,
      }),
    validate: (value): value is ProjectOperation =>
      matchesComponentSchema("ProjectOperationResponse", value) &&
      value.operationId === operationId &&
      value.action.type === "create_project" &&
      value.result.id === value.projectId,
  });
}
