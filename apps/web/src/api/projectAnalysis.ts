import { matchesComponentSchema, type components } from "@cairn/sdk";

import { checkedRequest, identityApiClient } from "./knowledgeRequest.ts";

export type ProjectAnalysisResponse = components["schemas"]["ProjectAnalysisResponse"];

export function analyzeProject({
  projectId,
  csrfToken,
  signal,
}: {
  projectId: string;
  csrfToken: string;
  signal: AbortSignal;
}): Promise<ProjectAnalysisResponse> {
  return checkedRequest({
    signal,
    context: "POST /api/v1/projects/{project_id}/analysis",
    operation: () =>
      identityApiClient().POST("/api/v1/projects/{project_id}/analysis", {
        params: { path: { project_id: projectId }, header: { "X-CSRF-Token": csrfToken } },
        parseAs: "text",
        signal,
      }),
    validate: (parsed): parsed is ProjectAnalysisResponse => {
      if (!matchesComponentSchema("ProjectAnalysisResponse", parsed)) return false;
      const ids = parsed.citations.map(citation => citation.id);
      const known = new Set(["S1", ...ids]);
      return !(
        parsed.projectId.toLowerCase() !== projectId.toLowerCase() ||
        parsed.snapshot.project.id.toLowerCase() !== projectId.toLowerCase() ||
        [...parsed.snapshot.tasks, ...parsed.snapshot.stages, ...parsed.snapshot.milestones].some(
          item => item.projectId.toLowerCase() !== projectId.toLowerCase(),
        ) ||
        ids.includes("S1") ||
        new Set(ids).size !== ids.length ||
        (parsed.status === "answered"
          ? parsed.paragraphs.length === 0
          : parsed.paragraphs.length !== 0) ||
        parsed.paragraphs.some(
          paragraph =>
            new Set(paragraph.citationIds).size !== paragraph.citationIds.length ||
            paragraph.citationIds.some(id => !known.has(id)),
        )
      );
    },
  });
}
