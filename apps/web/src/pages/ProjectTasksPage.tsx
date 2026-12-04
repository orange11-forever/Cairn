import { ChevronDown, ClipboardCheck, ListChecks, Waypoints } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useParams } from "react-router-dom";

import type { Project } from "../api/projects.ts";
import { writeLastProject } from "../app/lastProject.ts";
import { projectPath } from "../app/projectRoutes.ts";
import { ProjectAnalysis } from "../components/projects/ProjectAnalysis.tsx";
import { ProjectSchedule } from "../components/projects/ProjectSchedule.tsx";
import { ProjectStructure } from "../components/projects/ProjectStructure.tsx";
import { ProjectTaskGraph } from "../components/projects/ProjectTaskGraph.tsx";
import { TaskDetails } from "../components/projects/TaskDetails.tsx";
import { TaskEditor } from "../components/projects/TaskEditor.tsx";
import {
  errorMessage,
  PaginationAction,
  ProjectsLoading,
  RefreshError,
  TASK_STATUS_LABELS,
  TaskRow,
} from "../components/projects/TaskRow.tsx";
import { useToast } from "../components/toast/ToastContext.tsx";
import { CairnLoader } from "../components/trail/CairnLoader.tsx";
import { ProgressCairn } from "../components/trail/ProgressCairn.tsx";
import { TrailBreadcrumb } from "../components/trail/TrailBreadcrumb.tsx";
import {
  refreshProjectStructure,
  taskKeys,
  useMilestonesQuery,
  useProjectsQuery,
  useProjectTasksQuery,
  useStagesQuery,
  useTaskTransition,
} from "../queries/projects.ts";
import { useSession } from "../session/SessionContext.tsx";

function taskWorkspaceId(projectId: string): string {
  return `project-task-workspace-${projectId}`;
}

export function ProjectTasksPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { session } = useSession();
  if (projectId === undefined) return <Navigate replace to="/projects" />;
  if (session === null) return null;
  return (
    <ProjectTasks
      csrfToken={session.identity.csrfToken}
      key={`${session.identity.organization.id}:${projectId}`}
      membershipRole={session.identity.membership.role}
      organizationId={session.identity.organization.id}
      projectId={projectId}
      signal={session.signal}
    />
  );
}

function ProjectTasks({
  csrfToken,
  membershipRole,
  organizationId,
  projectId,
  signal,
}: {
  csrfToken: string;
  membershipRole: string;
  organizationId: string;
  projectId: string;
  signal: AbortSignal;
}) {
  const projects = useProjectsQuery(organizationId, signal);
  const items = projects.data?.pages.flatMap(page => page.items) ?? [];
  const project = items.find(item => item.id === projectId);
  const searching = project === undefined && projects.hasNextPage && !projects.isFetchNextPageError;
  useEffect(() => {
    if (searching && !projects.isFetchingNextPage) void projects.fetchNextPage();
  }, [searching, projects.isFetchingNextPage]);
  useEffect(() => {
    if (project !== undefined) writeLastProject(window.localStorage, organizationId, project.id);
  }, [project?.id, organizationId]);

  if (projects.isPending || searching) return <ProjectsLoading />;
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
  if (project === undefined) {
    const first = items[0];
    return (
      <section aria-label="项目工作区" className="projects-page">
        <div className="project-state project-state-error">
          <p role="alert">
            {projects.isFetchNextPageError
              ? errorMessage(projects.error, "更多项目暂时无法加载，请重试")
              : "项目不存在或你没有访问权限。"}
          </p>
          {projects.isFetchNextPageError ? (
            <button type="button" onClick={() => void projects.fetchNextPage()}>
              重新加载更多项目
            </button>
          ) : first !== undefined ? (
            <Link to={projectPath(first.id, "tasks")}>回到我的第一个项目</Link>
          ) : null}
        </div>
      </section>
    );
  }
  return (
    <section aria-label="项目工作区" className="projects-page">
      {projects.isRefetchError && !projects.isFetchNextPageError ? (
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
      <TaskWorkspace
        csrfToken={csrfToken}
        key={project.id}
        membershipRole={membershipRole}
        organizationId={organizationId}
        project={project}
        signal={signal}
        workspaceId={taskWorkspaceId(project.id)}
      />
    </section>
  );
}

function TaskWorkspace({
  csrfToken,
  membershipRole,
  organizationId,
  project,
  signal,
  workspaceId,
}: {
  csrfToken: string;
  membershipRole: string;
  organizationId: string;
  project: Project;
  signal: AbortSignal;
  workspaceId: string;
}) {
  const scopeSignal = signal;
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [creating, setCreating] = useState(false);
  const [taskView, setTaskView] = useState<"list" | "graph">("list");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const taskDetailsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selectedTaskId === null) return;
    taskDetailsRef.current?.scrollIntoView?.({ block: "start" });
    taskDetailsRef.current?.focus({ preventScroll: true });
  }, [selectedTaskId]);
  const [editorBusy, setEditorBusy] = useState(false);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [structureBusy, setStructureBusy] = useState(false);
  const [createRecovery, setCreateRecovery] = useState<"conflict" | "refresh_failed" | null>(null);
  const [createRereading, setCreateRereading] = useState(false);
  const [createGeneration, setCreateGeneration] = useState(0);
  const [createRecoveryError, setCreateRecoveryError] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const current = () => mounted.current && !scopeSignal.aborted;
  const createBlocked = createRecovery !== null || createRereading;
  const stages = useStagesQuery(organizationId, project.id, scopeSignal);
  const milestones = useMilestonesQuery(organizationId, project.id, scopeSignal);
  const tasks = useProjectTasksQuery(organizationId, project.id, scopeSignal);
  const transition = useTaskTransition({
    organizationId,
    csrfToken,
    sessionSignal: scopeSignal,
  });
  const canTransition =
    membershipRole === "owner" ||
    membershipRole === "admin" ||
    membershipRole === "member";
  const taskItems = tasks.data?.pages.flatMap(page => page.items) ?? [];
  const stageNames = new Map(
    stages.data?.pages.flatMap(page => page.items).map(row => [row.id, row.name]) ?? [],
  );
  const milestoneNames = new Map(
    milestones.data?.pages.flatMap(page => page.items).map(row => [row.id, row.name]) ?? [],
  );
  const hasTaskRefetchError = tasks.isRefetchError && !tasks.isFetchNextPageError;
  const transitionRefreshFailed = transition.recovery?.kind === "refresh_failed";
  const statusBlocked =
    transition.isPending || transition.rereading || transition.recovery !== null;
  const replacesDraft = selectedTaskId !== null || creating;
  const recoveryLabel = replacesDraft ? "重新读取最新版本（替换草稿）" : "重新读取最新任务";

  async function refreshCreateData() {
    await Promise.all([
      refreshProjectStructure(queryClient, organizationId, project.id),
      queryClient.refetchQueries(
        { queryKey: taskKeys.list(organizationId, project.id), exact: true },
        { throwOnError: true },
      ),
    ]);
  }

  async function reloadCreate() {
    if (!current() || createRereading || createRecovery !== "conflict") return;
    setCreateRereading(true);
    setCreateRecoveryError("");
    try {
      await refreshCreateData();
      if (!current()) return;
      setCreateRecovery(null);
      setCreateGeneration(value => value + 1);
    } catch (error) {
      if (current()) setCreateRecoveryError(errorMessage(error, "最新项目数据读取失败，请重试"));
    } finally {
      if (current()) setCreateRereading(false);
    }
  }

  return (
    <section aria-labelledby={`${workspaceId}-heading`} className="task-workspace" id={workspaceId}>
      <header className="task-workspace-heading">
        <div>
          <TrailBreadcrumb
            items={[{ label: project.name, to: projectPath(project.id, "tasks") }, { label: "任务" }]}
          />
          <h1 id={`${workspaceId}-heading`}>{project.name}</h1>
          <p>{project.description ?? "暂无项目说明"}</p>
        </div>
        <div className="task-workspace-tools">
          {tasks.data && <ProgressCairn tasks={taskItems} hasMore={Boolean(tasks.hasNextPage)} />}
          {canTransition && (
            <button
              className="btn-primary"
              type="button"
              disabled={scheduleBusy || editorBusy || structureBusy || statusBlocked || createBlocked}
              onClick={() => {
                setSelectedTaskId(null);
                setCreating(value => !value);
              }}
            >
              {creating ? "取消创建" : "创建任务"}
            </button>
          )}
        </div>
      </header>

      {creating && (
        <TaskEditor
          key={`${transition.rereadVersion}:${createGeneration}`}
          disabled={scheduleBusy || statusBlocked || structureBusy || createRereading}
          organizationId={organizationId}
          projectId={project.id}
          csrfToken={csrfToken}
          signal={scopeSignal}
          onBusy={setEditorBusy}
          rereading={createRereading}
          onConflict={conflict => {
            if (current()) setCreateRecovery(conflict ? "conflict" : null);
          }}
          onReload={() => void reloadCreate()}
          onSaved={async () => {
            if (!current()) return false;
            try {
              await refreshCreateData();
              if (!current()) return false;
              setCreating(false);
              setCreateRecovery(null);
              setCreateRecoveryError("");
              return true;
            } catch {
              if (current()) setCreateRecovery("refresh_failed");
              return false;
            }
          }}
        />
      )}
      {createRecoveryError && <p role="alert">{createRecoveryError}</p>}
      {selectedTaskId && (
        <div ref={taskDetailsRef} tabIndex={-1} className="task-detail-anchor">
          <TaskDetails
            key={selectedTaskId}
            taskId={selectedTaskId}
            projectId={project.id}
            organizationId={organizationId}
            csrfToken={csrfToken}
            signal={scopeSignal}
            canWrite={canTransition}
            statusBaseRevision={transition.variables?.expectedRevision}
            externalBlocked={scheduleBusy || statusBlocked || structureBusy || createBlocked}
            externalRereadVersion={transition.rereadVersion}
            statusRevision={
              transition.isSuccess &&
              transition.variables?.taskId === selectedTaskId &&
              transition.recovery === null
                ? transition.data?.revision
                : undefined
            }
            onBusy={setEditorBusy}
            onClose={() => setSelectedTaskId(null)}
          />
        </div>
      )}
      <div className="task-view-switch" role="group" aria-label="任务显示方式">
        <button
          type="button"
          aria-pressed={taskView === "list"}
          disabled={scheduleBusy || editorBusy || statusBlocked}
          onClick={() => setTaskView("list")}
        >
          <ListChecks size={16} aria-hidden="true" />
          任务列表
        </button>
        <button
          type="button"
          aria-pressed={taskView === "graph"}
          disabled={scheduleBusy || editorBusy || statusBlocked}
          onClick={() => setTaskView("graph")}
        >
          <Waypoints size={16} aria-hidden="true" />
          节点图
        </button>
        {tasks.data && tasks.hasNextPage ? (
          <span className="task-loaded-count">已加载 {taskItems.length} 项任务</span>
        ) : null}
      </div>
      {taskView === "graph" ? (
        <ProjectTaskGraph
          organizationId={organizationId}
          projectId={project.id}
          signal={scopeSignal}
          selectedTaskId={selectedTaskId}
          disabled={
            scheduleBusy || editorBusy || structureBusy || statusBlocked || createBlocked || creating
          }
          onOpenTask={setSelectedTaskId}
        />
      ) : (
        <>
          {tasks.isPending ? (
            <div className="task-loading" aria-busy="true">
              <CairnLoader label="正在加载任务" />
            </div>
          ) : null}

          {tasks.isError && tasks.data === undefined ? (
            <div className="project-state project-state-error task-state">
              <p role="alert">{errorMessage(tasks.error, "任务暂时无法加载，请重试")}</p>
              <button type="button" onClick={() => void tasks.refetch()}>
                重新加载任务
              </button>
            </div>
          ) : null}

          {hasTaskRefetchError ? (
            <RefreshError
              className="task-state"
              context={
                transitionRefreshFailed
                  ? "任务更新已提交，但列表刷新失败，当前数据可能不是最新。"
                  : "任务列表可能不是最新。"
              }
              error={tasks.error}
              errorFallback="任务列表刷新失败，请重试"
              idleLabel={transition.recovery && replacesDraft ? recoveryLabel : "重试刷新任务"}
              loadingLabel="正在刷新任务"
              pending={tasks.isRefetching || transition.rereading}
              onRetry={() => void (transition.recovery ? transition.reread() : tasks.refetch())}
            />
          ) : null}

          {tasks.data !== undefined && taskItems.length === 0 ? (
            <div className="project-state project-state-empty task-state">
              <ClipboardCheck aria-hidden="true" size={26} strokeWidth={1.8} />
              <div>
                <h2>这个项目还没有任务</h2>
                <p>任务创建后会显示在当前工作区。</p>
              </div>
            </div>
          ) : null}

          {transition.recovery && !hasTaskRefetchError && (
            <div className="project-state project-state-error task-state">
              <p role="alert">
                {transitionRefreshFailed
                  ? "任务更新已提交，但刷新失败，当前数据可能不是最新。"
                  : transition.recovery.message}{" "}
                {transitionRefreshFailed && transition.recovery.message}
              </p>
              <button
                type="button"
                disabled={transition.rereading || editorBusy}
                onClick={() => void transition.reread()}
              >
                {transition.rereading ? "正在重新读取" : recoveryLabel}
              </button>
            </div>
          )}
          {transition.recovery && replacesDraft && <p>重新读取会替换当前草稿。</p>}
          {transition.isError && !transition.recovery ? (
            <p className="task-transition-error" role="alert">
              {errorMessage(transition.error, "任务状态更新失败，请重试")}
            </p>
          ) : null}

          {taskItems.length > 0 ? (
            <div className="task-list" aria-label="任务列表">
              {taskItems.map(task => (
                <TaskRow
                  key={task.id}
                  task={task}
                  stageName={task.stageId ? stageNames.get(task.stageId) ?? "阶段尚未加载" : "未设置"}
                  milestoneName={
                    task.milestoneId
                      ? milestoneNames.get(task.milestoneId) ?? "里程碑尚未加载"
                      : "未设置"
                  }
                  canTransition={canTransition}
                  actionsDisabled={
                    scheduleBusy ||
                    statusBlocked ||
                    hasTaskRefetchError ||
                    editorBusy ||
                    structureBusy ||
                    createBlocked
                  }
                  pending={transition.isPending}
                  pendingTaskId={transition.variables?.taskId ?? null}
                  pendingStatus={transition.variables?.status ?? null}
                  onTransition={status =>
                    transition.mutate(
                      {
                        projectId: project.id,
                        taskId: task.id,
                        status,
                        expectedRevision: task.revision,
                      },
                      {
                        onSuccess: () =>
                          notify(
                            status === "done"
                              ? { title: "路标已放下", detail: `「${task.title}」已完成` }
                              : {
                                  title: "任务已更新",
                                  detail: `「${task.title}」${TASK_STATUS_LABELS[status]}`,
                                },
                          ),
                      },
                    )
                  }
                  onOpen={() => {
                    setCreating(false);
                    setSelectedTaskId(task.id);
                  }}
                />
              ))}
              {tasks.hasNextPage ? (
                <PaginationAction
                  className="task-pagination"
                  error={tasks.isFetchNextPageError ? tasks.error : null}
                  errorFallback="更多任务暂时无法加载，请重试"
                  idleLabel={tasks.isFetchNextPageError ? "重新加载更多任务" : "加载更多任务"}
                  loadingLabel="正在加载更多任务"
                  pending={tasks.isFetchingNextPage}
                  onLoadMore={() => void tasks.fetchNextPage()}
                />
              ) : null}
            </div>
          ) : null}
        </>
      )}
      <details className="project-tools-disclosure">
        <summary>
          <Waypoints size={19} aria-hidden="true" />
          <strong>规划与项目工具</strong>
          <span>项目分析、排期与里程碑</span>
          <ChevronDown size={17} aria-hidden="true" />
        </summary>
        <div className="project-tools-content">
          <ProjectAnalysis projectId={project.id} csrfToken={csrfToken} signal={scopeSignal} />
          <ProjectSchedule
            organizationId={organizationId}
            projectId={project.id}
            csrfToken={csrfToken}
            signal={scopeSignal}
            disabled={editorBusy || structureBusy || statusBlocked || createBlocked || creating}
            onBusy={setScheduleBusy}
            onOpenTask={id => {
              if (!editorBusy && !creating) setSelectedTaskId(id);
            }}
          />
          <ProjectStructure
            organizationId={organizationId}
            projectId={project.id}
            csrfToken={csrfToken}
            signal={scopeSignal}
            canWrite={canTransition}
            lifecycleDisabled={creating || selectedTaskId !== null}
            disabled={scheduleBusy || editorBusy || statusBlocked || createBlocked}
            onBusy={setStructureBusy}
          />
        </div>
      </details>
    </section>
  );
}
