import { useEffect, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import type { IdentityContext } from "../api/auth.ts";
import type { ApiError } from "../api/errors.ts";
import { LogOut, UserRound } from "lucide-react";
import { DesktopSettings } from "./DesktopSettings.tsx";

export function AccountMenu({
  identity,
  onLogout,
  logoutError,
  appearance,
}: {
  identity: IdentityContext;
  onLogout: () => Promise<void>;
  logoutError: ApiError | null;
  appearance?: React.ReactNode;
}) {
  const accountName = identity.user.displayName ?? identity.user.email ?? "Cairn 用户";
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const { pathname } = useLocation();

  useEffect(() => {
    if (detailsRef.current) detailsRef.current.open = false;
  }, [pathname]);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const details = detailsRef.current;
      if (!details?.open) return;
      if (!details.contains(event.target as Node)) details.open = false;
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      const details = detailsRef.current;
      if (event.key !== "Escape" || !details?.open) return;
      details.open = false;
      details.querySelector("summary")?.focus();
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  return (
    <details className="account-menu" ref={detailsRef}>
      <summary title={accountName}>
        <UserRound aria-hidden="true" size={18} strokeWidth={1.8} />
        <span className="current-user account-label-full">{accountName}</span>
        <span className="account-label-short">账户</span>
      </summary>
      <div className="account-menu-panel">
        <p className="account-email">{identity.user.email ?? "未提供邮箱"}</p>
        <p className="account-organization">{identity.organization.name}</p>
        {logoutError !== null && <p role="alert">{logoutError.message}</p>}
        <Link to="/account/identities">登录方式</Link>
        <DesktopSettings />
        {appearance}
        <button type="button" className="logout-btn" onClick={() => void onLogout()}>
          <LogOut aria-hidden="true" size={16} strokeWidth={1.8} />
          退出
        </button>
      </div>
    </details>
  );
}
