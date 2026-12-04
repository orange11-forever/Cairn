import { BookOpenText, Bot, Code2, ListChecks, Settings2, type LucideIcon } from "lucide-react";
import { NavLink, useLocation } from "react-router-dom";

import { prefetchProjectModule } from "../app/routeModules.ts";
import { projectModuleFromPath, projectPath, type ProjectModule } from "../app/projectRoutes.ts";
import { getDesktopHost } from "../lib/desktopHost.ts";
import { Stone } from "./trail/Stone.tsx";

const MODULES: readonly { module: ProjectModule; label: string; icon: LucideIcon; desktopOnly: boolean }[] = [
  { module: "tasks", label: "任务", icon: ListChecks, desktopOnly: false },
  { module: "knowledge", label: "知识", icon: BookOpenText, desktopOnly: false },
  { module: "code", label: "代码", icon: Code2, desktopOnly: true },
  { module: "agents", label: "智能体", icon: Bot, desktopOnly: false },
];

export function PrimaryNavigation({ projectId }: { projectId: string | null }) {
  const { pathname, search } = useLocation();
  const currentModule = projectModuleFromPath(pathname);
  const host = getDesktopHost();
  const items = MODULES.filter((item) => !item.desktopOnly || host !== undefined);
  const currentIndex = projectId === null ? -1 : items.findIndex((item) => item.module === currentModule);

  return (
    <nav aria-label="主导航" className="primary-nav">
      {currentIndex >= 0 ? (
        <span aria-hidden="true" className="nav-indicator" data-index={currentIndex}>
          {/* key 让落地动画在每次换项时重播。 */}
          <Stone key={currentIndex} />
        </span>
      ) : null}
      <ul>
        {items.map(({ module, label, icon: Icon }) => {
          const keepConversation = (currentModule === "knowledge" || currentModule === "agents") &&
            (module === "knowledge" || module === "agents");
          const content = (
            <>
              <Icon aria-hidden="true" size={18} strokeWidth={1.8} />
              <span className="nav-label-full">{label}</span>
              <span className="nav-label-short">{label}</span>
            </>
          );
          return (
            <li key={module}>
              {projectId === null
                ? <span aria-disabled="true" className="nav-item-disabled">{content}</span>
                : <NavLink aria-label={label} onFocus={() => prefetchProjectModule(module)} onPointerEnter={() => prefetchProjectModule(module)} to={projectPath(projectId, module) + (keepConversation ? search : "")}>{content}</NavLink>}
            </li>
          );
        })}
      </ul>
      {host === undefined ? null : (
        <button className="nav-settings" onClick={() => host.postMessage("cairn:settings:models")} type="button">
          <Settings2 aria-hidden="true" size={18} strokeWidth={1.8} />
          <span>设置</span>
        </button>
      )}
    </nav>
  );
}
