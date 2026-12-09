import { render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import type { ProposedTask } from "../../src/api/projectPlanning.ts";
import { PlanDependencyGraph } from "../../src/components/projects/PlanDependencyGraph.tsx";

function makeTask(id: string, title: string, dependsOn: string[]): ProposedTask {
  return {
    id,
    stageId: "P1",
    milestoneId: "M1",
    title,
    description: "desc",
    acceptanceCriteria: "done",
    priority: "medium",
    dependsOn,
    citationIds: ["S1"],
  };
}

test("PlanDependencyGraph handles an empty task list with finite positive SVG dimensions", () => {
  render(<PlanDependencyGraph tasks={[]} selectedId={null} onSelect={vi.fn()} />);

  const svg = screen.getByRole("group", { name: "规划任务依赖图" });
  const width = Number(svg.getAttribute("width"));
  const height = Number(svg.getAttribute("height"));
  expect(Number.isFinite(width) && width > 0).toBe(true);
  expect(Number.isFinite(height) && height > 0).toBe(true);
});

test("PlanDependencyGraph renders cyclic and dangling dependencies without crashing", () => {
  const cyclicTasks = [
    makeTask("T1", "互相依赖 A", ["T2"]),
    makeTask("T2", "互相依赖 B", ["T1"]),
    makeTask("T3", "自依赖 C", ["T3"]),
    makeTask("T4", "缺失前置 D", ["T_MISSING"]),
  ];

  render(<PlanDependencyGraph tasks={cyclicTasks} selectedId="T1" onSelect={vi.fn()} />);

  const svg = screen.getByRole("group", { name: "规划任务依赖图" });
  expect(Number.isFinite(Number(svg.getAttribute("width")))).toBe(true);
  expect(Number.isFinite(Number(svg.getAttribute("height")))).toBe(true);
  expect(screen.getByRole("button", { name: "查看建议任务：互相依赖 A" })).toBeVisible();
  expect(screen.getByRole("button", { name: "查看建议任务：互相依赖 B" })).toBeVisible();
  expect(screen.getByRole("button", { name: "查看建议任务：自依赖 C" })).toBeVisible();
  expect(screen.getByRole("button", { name: "查看建议任务：缺失前置 D" })).toBeVisible();
});
