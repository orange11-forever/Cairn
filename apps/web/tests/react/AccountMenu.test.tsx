import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { expect, test } from "vitest";
import { AccountMenu } from "../../src/components/AccountMenu.tsx";
import type { IdentityContext } from "../../src/api/auth.ts";

const baseIdentity: IdentityContext = {
  user: { id: "00000000-0000-4000-8000-000000001001", email: null, displayName: null },
  organization: { id: "00000000-0000-4000-8000-000000002001", name: "个人空间", slug: "personal-test" },
  membership: { id: "00000000-0000-4000-8000-000000003001", role: "owner" },
  csrfToken: "csrf-test",
};

test("passwordless user without a name or email retains an account label", () => {
  render(<MemoryRouter><AccountMenu identity={baseIdentity} onLogout={async () => undefined} logoutError={null} /></MemoryRouter>);
  expect(screen.getByText("Cairn 用户")).toBeInTheDocument();
  expect(screen.getByText("未提供邮箱")).toBeInTheDocument();
});

test("account menu closes on Escape, outside pointerdown, and route pathname change", async () => {
  const user = userEvent.setup();
  const { container } = render(
    <MemoryRouter initialEntries={["/projects"]}>
      <div>
        <button type="button">外部区域</button>
        <AccountMenu identity={baseIdentity} onLogout={async () => undefined} logoutError={null} />
      </div>
    </MemoryRouter>,
  );
  const details = container.querySelector("details.account-menu") as HTMLDetailsElement;
  const summary = details.querySelector("summary")!;

  await user.click(summary);
  expect(details.open).toBe(true);

  await user.keyboard("{Escape}");
  expect(details.open).toBe(false);
  expect(summary).toHaveFocus();

  await user.click(summary);
  expect(details.open).toBe(true);
  fireEvent.pointerDown(screen.getByText("个人空间"));
  expect(details.open).toBe(true);
  fireEvent.pointerDown(screen.getByRole("button", { name: "外部区域" }));
  expect(details.open).toBe(false);

  await user.click(summary);
  expect(details.open).toBe(true);
  await user.click(screen.getByRole("link", { name: "登录方式" }));
  expect(details.open).toBe(false);
});
