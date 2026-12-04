import { matchesComponentSchema, type components } from "@cairn/sdk";

import { checkedRequest, identityApiClient } from "./knowledgeRequest.ts";

export type ProjectPlanPreviewResponse = components["schemas"]["ProjectPlanPreviewResponse"];
export type ProposedTask = components["schemas"]["ProposedTask"];
export type ProjectPlanApplication = components["schemas"]["ProjectPlanApplicationResponse"];
export type ProjectPlanApplicationPage = components["schemas"]["ProjectPlanApplicationPage"];
export type ProjectPlanApplyRequest = components["schemas"]["ProjectPlanApplyRequest"];

function validPlan(response: ProjectPlanPreviewResponse, projectId: string): boolean {
  const { plan, snapshot, citations } = response;
  if (
    response.projectId.toLowerCase() !== projectId.toLowerCase() ||
    snapshot.project.id.toLowerCase() !== projectId.toLowerCase()
  ) {
    return false;
  }
  if (
    [...snapshot.tasks, ...snapshot.stages, ...snapshot.milestones].some(
      item => item.projectId.toLowerCase() !== projectId.toLowerCase(),
    )
  ) {
    return false;
  }
  const evidence = new Set(["S1", ...citations.map(item => item.id)]);
  if (evidence.size !== citations.length + 1) return false;
  if (
    [plan, ...plan.stages, ...plan.milestones, ...plan.tasks].some(
      item =>
        new Set(item.citationIds).size !== item.citationIds.length ||
        item.citationIds.some(id => !evidence.has(id)),
    )
  ) {
    return false;
  }
  if (plan.status === "insufficient_evidence") {
    return plan.stages.length + plan.milestones.length + plan.tasks.length === 0;
  }
  if (!plan.stages.length || !plan.milestones.length || !plan.tasks.length || !plan.citationIds.length) {
    return false;
  }
  const stages = new Set(plan.stages.map(item => item.id));
  const milestones = new Map(plan.milestones.map(item => [item.id, item]));
  const tasks = new Set(plan.tasks.map(item => item.id));
  if (
    stages.size !== plan.stages.length ||
    milestones.size !== plan.milestones.length ||
    tasks.size !== plan.tasks.length
  ) {
    return false;
  }
  if (plan.milestones.some(item => !stages.has(item.stageId))) return false;
  if (
    plan.tasks.some(
      item =>
        !stages.has(item.stageId) ||
        (item.milestoneId !== null && milestones.get(item.milestoneId)?.stageId !== item.stageId) ||
        item.dependsOn.includes(item.id) ||
        new Set(item.dependsOn).size !== item.dependsOn.length ||
        item.dependsOn.some(id => !tasks.has(id)),
    )
  ) {
    return false;
  }
  const resolved = new Set<string>();
  while (resolved.size < tasks.size) {
    const ready = plan.tasks.filter(
      task => !resolved.has(task.id) && task.dependsOn.every(id => resolved.has(id)),
    );
    if (!ready.length) return false;
    ready.forEach(task => resolved.add(task.id));
  }
  return true;
}

function validApplication(value: ProjectPlanApplication, projectId: string): boolean {
  if (value.projectId !== projectId || value.plan.status !== "planned") return false;
  const groups = [
    [value.plan.stages, value.stageIds],
    [value.plan.milestones, value.milestoneIds],
    [value.plan.tasks, value.taskIds],
  ] as const;
  const ids: string[] = [];
  for (const [items, mapping] of groups) {
    if (Object.keys(mapping).length !== items.length || items.some(item => !mapping[item.id])) {
      return false;
    }
    ids.push(...Object.values(mapping));
  }
  return new Set(ids).size === ids.length;
}

export function applyProjectPlan({
  projectId,
  csrfToken,
  payload,
  signal,
}: {
  projectId: string;
  csrfToken: string;
  payload: ProjectPlanApplyRequest;
  signal: AbortSignal;
}): Promise<ProjectPlanApplication> {
  return checkedRequest({
    signal,
    context: "POST /api/v1/projects/{project_id}/plans",
    statuses: [200, 201],
    operation: () =>
      identityApiClient().POST("/api/v1/projects/{project_id}/plans", {
        params: { path: { project_id: projectId }, header: { "X-CSRF-Token": csrfToken } },
        body: payload,
        parseAs: "text",
        signal,
      }),
    validate: (parsed): parsed is ProjectPlanApplication =>
      matchesComponentSchema("ProjectPlanApplicationResponse", parsed) &&
      validApplication(parsed, projectId) &&
      parsed.operationId === payload.operationId,
  });
}

export function fetchAppliedProjectPlan({
  projectId,
  operationId,
  signal,
}: {
  projectId: string;
  operationId: string;
  signal: AbortSignal;
}): Promise<ProjectPlanApplication> {
  return checkedRequest({
    signal,
    context: "GET /api/v1/projects/{project_id}/plans/{operation_id}",
    operation: () =>
      identityApiClient().GET("/api/v1/projects/{project_id}/plans/{operation_id}", {
        params: { path: { project_id: projectId, operation_id: operationId } },
        parseAs: "text",
        signal,
      }),
    validate: (parsed): parsed is ProjectPlanApplication =>
      matchesComponentSchema("ProjectPlanApplicationResponse", parsed) &&
      validApplication(parsed, projectId) &&
      parsed.operationId === operationId,
  });
}

export function fetchAppliedProjectPlans({
  projectId,
  cursor,
  signal,
}: {
  projectId: string;
  cursor?: string | null;
  signal: AbortSignal;
}): Promise<ProjectPlanApplicationPage> {
  return checkedRequest({
    signal,
    context: "GET /api/v1/projects/{project_id}/plans",
    operation: () =>
      identityApiClient().GET("/api/v1/projects/{project_id}/plans", {
        params: {
          path: { project_id: projectId },
          query: { cursor: cursor ?? undefined, limit: 10 },
        },
        parseAs: "text",
        signal,
      }),
    validate: (parsed): parsed is ProjectPlanApplicationPage =>
      matchesComponentSchema("ProjectPlanApplicationPage", parsed) &&
      parsed.items.every(item => validApplication(item, projectId)),
  });
}

export function previewProjectPlan({
  projectId,
  csrfToken,
  signal,
}: {
  projectId: string;
  csrfToken: string;
  signal: AbortSignal;
}): Promise<ProjectPlanPreviewResponse> {
  return checkedRequest({
    signal,
    context: "POST /api/v1/projects/{project_id}/plan-preview",
    operation: () =>
      identityApiClient().POST("/api/v1/projects/{project_id}/plan-preview", {
        params: { path: { project_id: projectId }, header: { "X-CSRF-Token": csrfToken } },
        parseAs: "text",
        signal,
      }),
    validate: (parsed): parsed is ProjectPlanPreviewResponse =>
      matchesComponentSchema("ProjectPlanPreviewResponse", parsed) &&
      validPlan(parsed, projectId),
  });
}
