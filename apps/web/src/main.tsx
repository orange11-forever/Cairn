import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App.tsx";
import { AppProviders } from "./app/AppProviders.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";

const container = document.getElementById("root");
if (container === null) {
  throw new Error("页面缺少必需的元素 #root：HTML 与脚本不匹配");
}

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary scope="app">
      <AppProviders>
        <App />
      </AppProviders>
    </ErrorBoundary>
  </StrictMode>,
);
