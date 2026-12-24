import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { MFA_ENROLLMENT_PATH, STAFF_LOGIN_PATH } from '../lib/portalAccess';
import { AuthUnavailablePanel } from './AuthUnavailablePanel';
import { ForbiddenPanel } from './ForbiddenPanel';

export interface AdminKeyGateProps {
  title: string;
  requiredPermission?: string;
  requiredPermissions?: string[];
  requireGlobal?: boolean;
  /** When true (IAM-only screens), legacy shared admin key is never accepted. */
  bearerOnly?: boolean;
  children: ReactNode;
}

export function AdminKeyGate({
  title,
  requiredPermission,
  requiredPermissions,
  requireGlobal = false,
  bearerOnly = false,
  children,
}: AdminKeyGateProps) {
  const {
    user,
    isLoading,
    authAvailable,
    isLegacyKeyActive,
    hasPermission,
    hasAnyAdminPermission,
    loggedOutExplicitly,
  } = useAuth();
  const location = useLocation();

  const permList = requiredPermissions ?? (requiredPermission ? [requiredPermission] : []);

  function checkUserAuthorized(): boolean {
    if (!user) return false;
    if (permList.length === 0) {
      return hasAnyAdminPermission;
    }
    return permList.some((code) => hasPermission(code, { requireGlobal }));
  }

  // Wait for auth availability check and silent session refresh on initial load
  if (authAvailable === null || isLoading) {
    return (
      <div className="admin-import admin-key-gate">
        <header className="admin-import__header">
          <h1>{title}</h1>
        </header>
        <p className="survey-state">Đang kiểm tra phiên đăng nhập...</p>
      </div>
    );
  }

  if (authAvailable === false) {
    return <AuthUnavailablePanel />;
  }

  // Legacy key already in sessionStorage (and allowed for this route) -> render immediately
  if (!bearerOnly && isLegacyKeyActive) {
    return <>{children}</>;
  }

  // Logged-in Bearer user: never redirect to login when lacking permission (no loop)
  if (user) {
    if (user.mfaEnrollmentRequired) {
      return <Navigate to={MFA_ENROLLMENT_PATH} replace />;
    }
    if (!checkUserAuthorized()) {
      return <ForbiddenPanel title={title} />;
    }
    return <>{children}</>;
  }

  // Unauthenticated (and no usable legacy key) -> redirect to staff portal login with ?next=
  const currentTarget = `${location.pathname}${location.search}`;
  return (
    <Navigate
      to={loggedOutExplicitly ? STAFF_LOGIN_PATH : `${STAFF_LOGIN_PATH}?next=${encodeURIComponent(currentTarget)}`}
      replace
    />
  );
}
