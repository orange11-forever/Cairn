import { matchesComponentSchema, type components } from "@cairn/sdk";

import { checkedRequest, identityApiClient } from "./knowledgeRequest.ts";

export type AssistantSettings = components["schemas"]["AssistantSettingsResponse"];
export type AssistantSettingsInput = components["schemas"]["AssistantSettingsRequest"];
export type AssistantCatalog = components["schemas"]["AssistantCatalogResponse"];
export type SkillCatalog = components["schemas"]["KnowledgeSkillCatalogResponse"];
export type SkillPreview = components["schemas"]["KnowledgeSkillPreview"];
export type SkillImportInput = components["schemas"]["SkillImportRequest"];
export type SkillSource = SkillImportInput["source"];
export type ImportedSkill = components["schemas"]["KnowledgeSkillImportResponse"];

type Scope = { projectId: string; signal: AbortSignal };

export function fetchAssistantSettings({ projectId, signal }: Scope) {
  return checkedRequest({
    signal,
    context: "GET assistant settings",
    operation: () =>
      identityApiClient().GET("/api/v1/projects/{project_id}/knowledge/assistant-settings", {
        params: { path: { project_id: projectId } },
        signal,
        parseAs: "text",
      }),
    validate: (value): value is AssistantSettings =>
      matchesComponentSchema("AssistantSettingsResponse", value) &&
      new Set(value.enabledSkillIds).size === value.enabledSkillIds.length,
  });
}

export function fetchAssistants({ projectId, signal }: Scope) {
  return checkedRequest({
    signal,
    context: "GET assistants",
    operation: () =>
      identityApiClient().GET("/api/v1/projects/{project_id}/knowledge/assistants", {
        params: { path: { project_id: projectId } },
        signal,
        parseAs: "text",
      }),
    validate: (value): value is AssistantCatalog =>
      matchesComponentSchema("AssistantCatalogResponse", value) &&
      new Set(value.items.map(item => item.id)).size === value.items.length,
  });
}

export function createAssistant({
  projectId,
  signal,
  csrfToken,
  body,
}: Scope & { csrfToken: string; body: AssistantSettingsInput }) {
  return checkedRequest({
    signal,
    context: "POST assistant",
    statuses: [201],
    operation: () =>
      identityApiClient().POST("/api/v1/projects/{project_id}/knowledge/assistants", {
        params: { path: { project_id: projectId }, header: { "X-CSRF-Token": csrfToken } },
        body,
        signal,
        parseAs: "text",
      }),
    validate: (value): value is AssistantSettings =>
      matchesComponentSchema("AssistantSettingsResponse", value) &&
      typeof value.id === "string" &&
      value.name === body.name.trim() &&
      value.instructions === body.instructions &&
      (value.modelId ?? null) === (body.modelId ?? null) &&
      (body.avatarDataUrl === undefined || (value.avatarDataUrl ?? null) === body.avatarDataUrl) &&
      value.revision === body.expectedRevision + 1 &&
      JSON.stringify(value.enabledSkillIds) === JSON.stringify(body.enabledSkillIds),
  });
}

export function selectAssistant({
  projectId,
  assistantId,
  expectedRevision,
  signal,
  csrfToken,
}: Scope & { assistantId: string; expectedRevision: number; csrfToken: string }) {
  return checkedRequest({
    signal,
    context: "POST select assistant",
    operation: () =>
      identityApiClient().POST(
        "/api/v1/projects/{project_id}/knowledge/assistants/{assistant_id}/select",
        {
          params: {
            path: { project_id: projectId, assistant_id: assistantId },
            header: { "X-CSRF-Token": csrfToken },
          },
          body: { expectedRevision },
          signal,
          parseAs: "text",
        },
      ),
    validate: (value): value is AssistantSettings =>
      matchesComponentSchema("AssistantSettingsResponse", value) &&
      value.id === assistantId &&
      value.revision >= expectedRevision &&
      value.revision <= expectedRevision + 1,
  });
}

export function saveAssistantSettings({
  projectId,
  signal,
  csrfToken,
  body,
}: Scope & { csrfToken: string; body: AssistantSettingsInput }) {
  return checkedRequest({
    signal,
    context: "PUT assistant settings",
    operation: () =>
      identityApiClient().PUT("/api/v1/projects/{project_id}/knowledge/assistant-settings", {
        params: { path: { project_id: projectId }, header: { "X-CSRF-Token": csrfToken } },
        body,
        signal,
        parseAs: "text",
      }),
    validate: (value): value is AssistantSettings =>
      matchesComponentSchema("AssistantSettingsResponse", value) &&
      value.name === body.name.trim() &&
      value.instructions === body.instructions &&
      (value.modelId ?? null) === (body.modelId ?? null) &&
      (body.avatarDataUrl === undefined || (value.avatarDataUrl ?? null) === body.avatarDataUrl) &&
      value.revision >= body.expectedRevision &&
      value.revision <= body.expectedRevision + 1 &&
      JSON.stringify(value.enabledSkillIds) === JSON.stringify(body.enabledSkillIds),
  });
}

export function fetchSkillCatalog({ projectId, signal }: Scope) {
  return checkedRequest({
    signal,
    context: "GET skills",
    operation: () =>
      identityApiClient().GET("/api/v1/projects/{project_id}/knowledge/skills", {
        params: { path: { project_id: projectId } },
        signal,
        parseAs: "text",
      }),
    validate: (value): value is SkillCatalog =>
      matchesComponentSchema("KnowledgeSkillCatalogResponse", value) &&
      new Set(value.items.map(item => item.id)).size === value.items.length,
  });
}

export function previewSkill({
  projectId,
  signal,
  csrfToken,
  source,
}: Scope & { csrfToken: string; source: SkillSource }) {
  return checkedRequest({
    signal,
    context: "POST skill preview",
    operation: () =>
      identityApiClient().POST("/api/v1/projects/{project_id}/knowledge/skills/preview", {
        params: { path: { project_id: projectId }, header: { "X-CSRF-Token": csrfToken } },
        body: { source },
        signal,
        parseAs: "text",
      }),
    validate: (value): value is SkillPreview =>
      matchesComponentSchema("KnowledgeSkillPreview", value) &&
      /^[a-f0-9]{64}$/.test(value.digest),
  });
}

export function importSkill({
  projectId,
  signal,
  csrfToken,
  body,
}: Scope & { csrfToken: string; body: SkillImportInput }) {
  return checkedRequest({
    signal,
    context: "POST skill import",
    statuses: [200, 201],
    operation: () =>
      identityApiClient().POST("/api/v1/projects/{project_id}/knowledge/skills/import", {
        params: { path: { project_id: projectId }, header: { "X-CSRF-Token": csrfToken } },
        body,
        signal,
        parseAs: "text",
      }),
    validate: (value): value is ImportedSkill =>
      matchesComponentSchema("KnowledgeSkillImportResponse", value) &&
      value.id === body.id &&
      value.digest === body.expectedDigest,
  });
}
