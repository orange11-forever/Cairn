import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

import { AssistantAvatar } from "../../src/components/knowledge/AssistantAvatar.tsx";

test.each([
  ["remote https tracking URL", "https://evil.example/a.png"],
  ["remote http URL", "http://evil.example/a.png"],
  ["svg data URI", "data:image/svg+xml;base64,PHN2Zy8+"],
  ["javascript URI", "javascript:alert(1)"],
])("AssistantAvatar rejects %s and falls back to the default avatar", (_label, unsafeUrl) => {
  const { container } = render(<AssistantAvatar name="岑宁" avatarDataUrl={unsafeUrl} />);

  expect(container.querySelector("img.assistant-avatar")).toBeNull();
  expect(container.querySelector(`img[src="${unsafeUrl}"]`)).toBeNull();
  expect(screen.queryByRole("img", { name: "岑宁的头像" })).toBeNull();
});

test("AssistantAvatar renders a valid PNG base64 data URI", () => {
  const validPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
  render(<AssistantAvatar name="岑宁" avatarDataUrl={validPng} />);

  const image = screen.getByRole("img", { name: "岑宁的头像" });
  expect(image).toHaveAttribute("src", validPng);
});
