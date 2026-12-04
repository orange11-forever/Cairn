import type { ProjectModule } from "./projectRoutes.ts";

// Page chunk loaders shared by the lazy routes and navigation prefetch.
export const loadProjectsPage = () => import("../pages/ProjectsPage.tsx");
export const loadProjectCreatePage = () => import("../pages/ProjectCreatePage.tsx");
export const loadProjectTasksPage = () => import("../pages/ProjectTasksPage.tsx");
export const loadKnowledgePage = () => import("../pages/KnowledgePage.tsx");
export const loadCodeWorkspacePage = () => import("../pages/CodeWorkspacePage.tsx");
export const loadAgentsPage = () => import("../pages/AgentsPage.tsx");

const MODULE_LOADERS: Record<ProjectModule, () => Promise<unknown>> = {
  tasks: loadProjectTasksPage,
  knowledge: loadKnowledgePage,
  code: loadCodeWorkspacePage,
  agents: loadAgentsPage,
};

// Prefetch only: a failure is reported by the route's Suspense load when the user navigates.
export function prefetchProjectModule(module: ProjectModule) {
  MODULE_LOADERS[module]().catch(() => undefined);
}
