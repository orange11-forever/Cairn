import { Navigate, useNavigate } from "react-router-dom";

import type { Project } from "../api/projects.ts";
import { projectPath } from "../app/projectRoutes.ts";
import { ProjectCreator } from "../components/projects/ProjectCreator.tsx";
import { CREATE_ROLES } from "../components/projects/TaskRow.tsx";
import { useToast } from "../components/toast/ToastContext.tsx";
import { TrailBreadcrumb } from "../components/trail/TrailBreadcrumb.tsx";
import { useProjectsQuery } from "../queries/projects.ts";
import { useSession } from "../session/SessionContext.tsx";

export function ProjectCreatePage() {
  const { session } = useSession();
  if (session === null) return null;
  if (!CREATE_ROLES.includes(session.identity.membership.role as (typeof CREATE_ROLES)[number])) {
    return <Navigate replace to="/projects" />;
  }
  return (
    <ProjectCreate
      csrfToken={session.identity.csrfToken}
      key={session.identity.organization.id}
      organizationId={session.identity.organization.id}
      signal={session.signal}
    />
  );
}

function ProjectCreate({
  csrfToken,
  organizationId,
  signal,
}: {
  csrfToken: string;
  organizationId: string;
  signal: AbortSignal;
}) {
  const projects = useProjectsQuery(organizationId, signal);
  const navigate = useNavigate();
  const { notify } = useToast();

  async function rereadProjects(targetId?: string) {
    let result = await projects.refetch();
    if (result.isError) throw result.error;
    while (
      !signal.aborted &&
      result.data?.pages.at(-1)?.nextCursor != null &&
      (!targetId ||
        !result.data?.pages.some(page => page.items.some(project => project.id === targetId)))
    ) {
      result = await projects.fetchNextPage({ cancelRefetch: false });
      if (result.isError) throw result.error;
    }
    if (signal.aborted) return [];
    if (
      targetId &&
      !result.data?.pages.some(page => page.items.some(project => project.id === targetId))
    ) {
      throw new Error("完整列表中仍未找到已创建的项目，请重新读取项目；无需再次创建。");
    }
    return result.data!.pages.flatMap(page => page.items);
  }

  async function enterCreatedProject(project: Project) {
    await rereadProjects(project.id);
    if (signal.aborted) return;
    notify({ title: "项目已创建", detail: project.name });
    navigate(projectPath(project.id, "tasks"));
  }

  return (
    <section aria-label="新建项目" className="projects-page">
      <TrailBreadcrumb items={[{ label: "项目", to: "/projects" }, { label: "新建项目" }]} />
      <h1 className="projects-create-title">新建项目</h1>
      <ProjectCreator
        csrfToken={csrfToken}
        onCancel={() => navigate("/projects")}
        onCreated={enterCreatedProject}
        onInspect={() => rereadProjects()}
        signal={signal}
      />
    </section>
  );
}
