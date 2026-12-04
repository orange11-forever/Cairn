import { afterEach } from "vitest";
import { cleanup, configure } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

// Give async findBy*/waitFor queries breathing room when many jsdom workers and lazy route chunks run concurrently.
configure({ asyncUtilTimeout: 5_000 });

// JSDOM has no layout observer. Geometry and resize delivery are checked in Chromium.
if (typeof ResizeObserver === "undefined") {
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
}

// JSDOM has scroll offsets but no Element.scrollTo or layout. Preserve the browser method's offset side effect.
if (HTMLElement.prototype.scrollTo === undefined) {
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: function (this: HTMLElement, options?: ScrollToOptions | number, y?: number) {
      if (typeof options === "number") {
        this.scrollLeft = options;
        this.scrollTop = y ?? 0;
      } else {
        if (options?.left !== undefined) this.scrollLeft = options.left;
        if (options?.top !== undefined) this.scrollTop = options.top;
      }
    },
  });
}

afterEach(() => {
  cleanup();
});
