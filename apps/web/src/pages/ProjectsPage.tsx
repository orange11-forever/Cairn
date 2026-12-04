import { useEffect, useState } from "react";
import { Link, Navigate } from "react-router-dom";

import { ApiError } from "../api/errors.ts";
import { clearLastProject, readLastProject } from "../app/lastProject.ts";
import { projectPath } from "../app/projectRoutes.ts";
import {
  CREATE_ROLES,
  errorMessage,
  ProjectsLoading,
  RefreshError,
} from "../components/projects/TaskRow.tsx";
import { EmptyState } from "../components/trail/EmptyState.tsx";
import { useProjectQuery, useProjectsQuery } from "../queries/projects.ts";
import { useSession } from "../session/SessionContext.tsx";

export function ProjectsPage() {
  const { session } = useSession();
  if (session === null) return null;
  return (
    <ProjectsIndex
      key={session.identity.organization.id}
      membershipRole={session.identity.membership.role}
      organizationId={session.identity.organization.id}
      signal={session.signal}
    />
  );
}

function ProjectsIndex({
  organizationId,
  membershipRole,
  signal,
}: {
  organizationId: string;
  membershipRole: string;
  signal: AbortSignal;
}) {
  const [remembered] = useState(() => readLastProject(window.localStorage, organizationId));
  const rememberedProject = useProjectQuery(
    organizationId,
    remembered ?? "",
    signal,
    remembered !== null,
  );
  const projects = useProjectsQuery(organizationId, signal);
  const rememberedUnavailable =
    rememberedProject.error instanceof ApiError &&
    (rememberedProject.error.status === 403 || rememberedProject.error.status === 404);
  useEffect(() => {
    if (rememberedUnavailable) clearLastProject(window.localStorage, organizationId);
  }, [rememberedUnavailable, organizationId]);

  if (remembered !== null) {
    if (rememberedProject.isSuccess) {
      return <Navigate replace to={projectPath(remembered, "tasks")} />;
    }
    if (rememberedProject.isPending) return <ProjectsLoading />;
    if (!rememberedUnavailable) {
      return (
        <section aria-label="项目工作区" className="projects-page">
          <div className="project-state project-state-error">
            <p role="alert">
              {errorMessage(rememberedProject.error, "上次打开的项目暂时无法读取，请重试")}
            </p>
            <button type="button" onClick={() => void rememberedProject.refetch()}>
              重新读取项目
            </button>
          </div>
        </section>
      );
    }
  }
  if (projects.isPending) return <ProjectsLoading />;
  if (projects.isError && projects.data === undefined) {
    return (
      <section aria-label="项目工作区" className="projects-page">
        <div className="project-state project-state-error">
          <p role="alert">{errorMessage(projects.error, "项目暂时无法加载，请重试")}</p>
          <button type="button" onClick={() => void projects.refetch()}>
            重新加载项目
          </button>
        </div>
      </section>
    );
  }
  const first = projects.data.pages[0]?.items[0];
  if (first !== undefined) return <Navigate replace to={projectPath(first.id, "tasks")} />;
  return (
    <section aria-label="项目工作区" className="projects-page">
      {projects.isRefetchError ? (
        <RefreshError
          className="project-refresh-error"
          context="项目列表可能不是最新。"
          error={projects.error}
          errorFallback="项目列表刷新失败，请重试"
          idleLabel="重试刷新项目"
          loadingLabel="正在刷新项目"
          pending={projects.isRefetching}
          onRetry={() => void projects.refetch()}
        />
      ) : null}
      <EmptyState
        action={
          CREATE_ROLES.includes(membershipRole as (typeof CREATE_ROLES)[number]) ? (
            <Link className="btn-primary project-first-create" to="/projects/new">
              创建第一个项目
            </Link>
          ) : undefined
        }
        description="项目创建后会显示在这里。"
        drawKey="projects-empty"
        title="还没有项目"
      />
    </section>
  );
}
