import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";

import { ErrorBoundary } from "../../src/components/ErrorBoundary.tsx";

afterEach(() => {
  vi.restoreAllMocks();
});

function Broken({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) throw new Error("boom");
  return <p>页面正常内容</p>;
}

test("ErrorBoundary catches render errors and recovers via retry", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  let shouldThrow = true;

  function FlakyChild() {
    if (shouldThrow) throw new Error("boom");
    return <p>页面正常内容</p>;
  }

  render(
    <ErrorBoundary scope="route">
      <FlakyChild />
    </ErrorBoundary>,
  );
  expect(screen.getByRole("alert")).toHaveTextContent("当前页面渲染失败或资源已更新");
  expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "重新加载" })).toBeInTheDocument();

  shouldThrow = false;
  await userEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(screen.getByText("页面正常内容")).toBeVisible();
});

test("ErrorBoundary resets automatically when resetKey changes", () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);

  const { rerender } = render(
    <ErrorBoundary resetKey="/projects/1/code" scope="route">
      <Broken shouldThrow />
    </ErrorBoundary>,
  );
  expect(screen.getByRole("alert")).toBeVisible();

  rerender(
    <ErrorBoundary resetKey="/projects/1/tasks" scope="route">
      <Broken shouldThrow={false} />
    </ErrorBoundary>,
  );
  expect(screen.getByText("页面正常内容")).toBeVisible();
});
