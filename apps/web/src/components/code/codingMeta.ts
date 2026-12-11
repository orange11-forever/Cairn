import type { CodingRun } from "../../api/workspace.ts";

export const running = (run: Pick<CodingRun, "status">) =>
  ["queued", "running", "awaiting_approval", "cancelling"].includes(run.status);

export const statuses: Record<CodingRun["status"], string> = {
  queued: "排队中",
  blocked: "前置任务未成功",
  running: "正在执行",
  awaiting_approval: "等待命令确认",
  cancelling: "正在停止",
  cancelled: "已停止",
  succeeded: "已完成 · 已确认检查退出码 0",
  failed: "执行失败",
  interrupted: "运行已中断",
};

export const deliveryLabels: Record<NonNullable<CodingRun["delivery"]>["phase"], string> = {
  uncommitted: "尚未提交",
  committing: "提交处理中 · 可核对结果",
  commit_unknown: "提交结果待核对",
  committed: "已本地提交",
  pushing: "推送处理中 · 可核对结果",
  push_unknown: "推送结果待核对",
  pushed: "已确认推送",
  creating_pr: "PR 创建处理中 · 可核对结果",
  pr_unknown: "PR 结果待核对",
  pr_created: "已有 PR",
};

const SAFE_GITHUB_PULL_URL =
  /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*(?:\/files|\/commits)?$/;

export function isSafeGitHubPullUrl(url: string | null | undefined): url is string {
  return typeof url === "string" && SAFE_GITHUB_PULL_URL.test(url);
}
