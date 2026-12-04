import { matchesComponentSchema, type components } from "@cairn/sdk";

import { checkedRequest, identityApiClient } from "./knowledgeRequest.ts";
import type { Project } from "./projects.ts";

export type ScheduleScenario = components["schemas"]["ProjectScheduleResponse"];
export type CapacityRequest = components["schemas"]["ProjectCapacityUpdateRequest"];

export function fetchScheduleScenario({
  projectId,
  startDate,
  signal,
}: {
  projectId: string;
  startDate: string;
  signal: AbortSignal;
}): Promise<ScheduleScenario> {
  return checkedRequest({
    signal,
    context: "GET /api/v1/projects/{project_id}/schedule-scenario",
    operation: () =>
      identityApiClient().GET("/api/v1/projects/{project_id}/schedule-scenario", {
        params: { path: { project_id: projectId }, query: { startDate } },
        parseAs: "text",
        signal,
      }),
    validate: (parsed): parsed is ScheduleScenario =>
      matchesComponentSchema("ProjectScheduleResponse", parsed) &&
      parsed.project.id === projectId &&
      parsed.startDate === startDate &&
      !(
        parsed.gaps.length > 0 &&
        (parsed.completionDate !== null ||
          parsed.schedule.length > 0 ||
          parsed.criticalChain !== null)
      ),
  });
}

export function updateProjectCapacity({
  projectId,
  csrfToken,
  payload,
  signal,
}: {
  projectId: string;
  csrfToken: string;
  payload: CapacityRequest;
  signal: AbortSignal;
}): Promise<Project> {
  return checkedRequest({
    signal,
    context: "PATCH /api/v1/projects/{project_id}/capacity",
    operation: () =>
      identityApiClient().PATCH("/api/v1/projects/{project_id}/capacity", {
        params: { path: { project_id: projectId }, header: { "X-CSRF-Token": csrfToken } },
        body: payload,
        parseAs: "text",
        signal,
      }),
    validate: (parsed): parsed is Project =>
      matchesComponentSchema("ProjectResponse", parsed) &&
      parsed.id === projectId &&
      parsed.revision === payload.expectedProjectRevision + 1,
  });
}
