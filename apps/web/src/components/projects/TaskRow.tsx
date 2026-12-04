import { CalendarDays, Flag } from "lucide-react";

import type { Task, TaskStatus } from "../../api/projects.ts";
import { formatCalendarDate } from "../../lib/dateTime.ts";
import { PRIORITY_CODES, PRIORITY_LABELS } from "../../lib/priority.ts";
import { CairnLoader, CairnStack } from "../trail/CairnLoader.tsx";
import { StatusStone } from "../trail/Stone.tsx";

export const CREATE_ROLES = ["owner", "admin", "member"] as const;

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  backlog: "待规划",
  todo: "待处理",
  in_progress: "进行中",
  blocked: "已阻塞",
  done: "已完成",
  cancelled: "已取消",
};

const ACTION_CLASS: Partial<Record<TaskStatus, string>> = {
  done: "btn-primary",
  cancelled: "btn-danger",
};

const TASK_TRANSITIONS: Record<
  TaskStatus,
  ReadonlyArray<{ status: TaskStatus; label: string }>
> = {
  backlog: [{ status: "todo", label: "移至待处理" }],
  todo: [{ status: "in_progress", label: "开始任务" }],
  in_progress: [
    { status: "done", label: "完成任务" },
    { status: "blocked", label: "标记阻塞" },
    { status: "cancelled", label: "取消任务" },
  ],
  blocked: [{ status: "in_progress", label: "继续任务" }],
  done: [],
  cancelled: [],
};

const DUE_DATE_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "long",
  day: "numeric",
});

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

export function ProjectsLoading() {
  return (
    <section aria-busy="true" aria-label="项目工作区" className="projects-page">
      <CairnLoader label="正在加载项目" />
    </section>
  );
}

export function PaginationAction({
  className,
  error,
  errorFallback,
  idleLabel,
  loadingLabel,
  pending,
  onLoadMore,
}: {
  className: string;
  error: unknown;
  errorFallback: string;
  idleLabel: string;
  loadingLabel: string;
  pending: boolean;
  onLoadMore(): void;
}) {
  return (
    <div className={className}>
      {error !== null ? <p role="alert">{errorMessage(error, errorFallback)}</p> : null}
      <button type="button" disabled={pending} onClick={onLoadMore}>
        {pending ? loadingLabel : idleLabel}
      </button>
    </div>
  );
}

export function RefreshError({
  className,
  context,
  error,
  errorFallback,
  idleLabel,
  loadingLabel,
  pending,
  onRetry,
}: {
  className: string;
  context: string;
  error: unknown;
  errorFallback: string;
  idleLabel: string;
  loadingLabel: string;
  pending: boolean;
  onRetry(): void;
}) {
  return (
    <div className={`project-state project-state-error ${className}`}>
      <p role="alert">
        <strong>{context}</strong> {errorMessage(error, errorFallback)}
      </p>
      <button type="button" disabled={pending} onClick={onRetry}>
        {pending ? loadingLabel : idleLabel}
      </button>
    </div>
  );
}

export function TaskRow({
  task,
  stageName,
  milestoneName,
  canTransition,
  actionsDisabled,
  pending,
  pendingTaskId,
  pendingStatus,
  onTransition,
  onOpen,
}: {
  task: Task;
  stageName: string;
  milestoneName: string;
  canTransition: boolean;
  actionsDisabled: boolean;
  pending: boolean;
  pendingTaskId: string | null;
  pendingStatus: TaskStatus | null;
  onTransition(status: TaskStatus): void;
  onOpen(): void;
}) {
  return (
    <article className="task-row" aria-label={task.title} data-status={task.status}>
      <div className="task-row-main">
        <div className="task-title-line">
          <h3>
            <button
              type="button"
              disabled={actionsDisabled}
              aria-label={`查看任务：${task.title}`}
              onClick={onOpen}
            >
              {task.title}
            </button>
          </h3>
          <span className="task-status" data-status={task.status}>
            <StatusStone label={TASK_STATUS_LABELS[task.status]} status={task.status} />
            <span aria-hidden="true">{TASK_STATUS_LABELS[task.status]}</span>
          </span>
        </div>
        <dl className="task-metadata">
          {task.stageId && (
            <div>
              <dt>阶段</dt>
              <dd>{stageName}</dd>
            </div>
          )}
          {task.milestoneId && (
            <div>
              <dt>里程碑</dt>
              <dd>{milestoneName}</dd>
            </div>
          )}
          <div data-priority={task.priority} title={PRIORITY_LABELS[task.priority]}>
            <dt>
              <Flag aria-hidden="true" size={15} strokeWidth={1.8} />
              优先级
            </dt>
            <dd>
              <span aria-hidden="true" className="mono priority-code">
                {PRIORITY_CODES[task.priority]}
              </span>
              <span className="visually-hidden">{PRIORITY_LABELS[task.priority]}</span>
            </dd>
          </div>
          {task.dueAt !== null && (
            <div>
              <dt>
                <CalendarDays aria-hidden="true" size={15} strokeWidth={1.8} />
                到期日
              </dt>
              <dd>{formatCalendarDate(task.dueAt, DUE_DATE_FORMAT)}</dd>
            </div>
          )}
        </dl>
        {task.acceptanceCriteria && (
          <div className="task-acceptance">
            <h4>验收标准</h4>
            <p>{task.acceptanceCriteria}</p>
          </div>
        )}
      </div>
      {!canTransition ? (
        <p className="task-terminal-state">只读权限</p>
      ) : TASK_TRANSITIONS[task.status].length > 0 ? (
        <div className="task-actions" aria-label="状态操作">
          {TASK_TRANSITIONS[task.status].map(action => {
            const busy = pending && pendingTaskId === task.id && pendingStatus === action.status;
            return (
              <button
                aria-busy={busy ? "true" : undefined}
                className={ACTION_CLASS[action.status] ?? "btn-secondary"}
                disabled={actionsDisabled}
                key={action.status}
                onClick={() => onTransition(action.status)}
                type="button"
              >
                {busy ? <CairnStack size="sm" /> : null}
                {action.label}
              </button>
            );
          })}
        </div>
      ) : (
        <p className="task-terminal-state">当前状态无需操作</p>
      )}
    </article>
  );
}
