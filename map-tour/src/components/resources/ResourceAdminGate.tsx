import { startTransition, useCallback } from 'react';
import type { ReactNode } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { MFA_ENROLLMENT_PATH, STAFF_LOGIN_PATH } from '../../lib/portalAccess';
import { AuthUnavailablePanel } from '../AuthUnavailablePanel';
import { ForbiddenPanel } from '../ForbiddenPanel';

export interface ResourceAdminGateProps {
  title: string;
  requiredPermission?: string;
  requiredPermissions?: string[];
  requireGlobal?: boolean;
  bearerOnly?: boolean;
  children: (props: { onUnauthorized: () => void }) => ReactNode;
}

/**
 * Admin gate for Module 4.2 / 4.4 / API Catalog pages:
 * - Unauthenticated (and no usable legacy key) -> redirects to `/admin/login?next=<current>`.
 * - `mfaEnrollmentRequired` -> redirects to `/tai-khoan/bao-mat`.
 * - Logged-in user lacking the page's required permission sees `ForbiddenPanel` in place
 *   with zero child data requests fired (never redirects to login).
 * - On 401 (`onUnauthorized`), clears invalid legacy key (if active) and redirects to
 *   `/admin/login?next=<current>` with a clear Vietnamese alert.
 */
export function ResourceAdminGate({
  title,
  requiredPermission,
  requiredPermissions,
  requireGlobal = false,
  bearerOnly = false,
  children,
}: ResourceAdminGateProps) {
  const {
    user,
    isLoading,
    authAvailable,
    isLegacyKeyActive,
    hasPermission,
    hasAnyAdminPermission,
    clearLegacyKey,
    loggedOutExplicitly,
  } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const permList = requiredPermissions ?? (requiredPermission ? [requiredPermission] : []);
  const currentTarget = `${location.pathname}${location.search}`;

  const handleUnauthorized = useCallback(() => {
    const loginUrl = `${STAFF_LOGIN_PATH}?next=${encodeURIComponent(currentTarget)}`;
    if (isLegacyKeyActive) {
      // React Router v7 applies navigate() in a transition. Clear the key in the same
      // transition so this gate never renders "no key + old location" and redirects to
      // the login page without the authError state.
      startTransition(() => {
        clearLegacyKey();
        navigate(loginUrl, {
          replace: true,
          state: {
            authError:
              'Khóa quản trị không đúng hoặc đã hết hiệu lực. Vui lòng nhập lại khóa hợp lệ.',
          },
        });
      });
      return;
    }
    navigate(loginUrl, {
      replace: true,
      state: {
        authError:
          'Phiên đăng nhập đã hết hiệu lực hoặc tài khoản đã bị khoá. Vui lòng đăng nhập lại.',
      },
    });
  }, [isLegacyKeyActive, clearLegacyKey, navigate, currentTarget]);

  function checkUserAuthorized(): boolean {
    if (!user) return false;
    if (permList.length === 0) {
      return hasAnyAdminPermission;
    }
    return permList.some((code) => hasPermission(code, { requireGlobal }));
  }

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

  if (!bearerOnly && isLegacyKeyActive) {
    return <>{children({ onUnauthorized: handleUnauthorized })}</>;
  }

  if (user) {
    if (user.mfaEnrollmentRequired) {
      return <Navigate to={MFA_ENROLLMENT_PATH} replace />;
    }
    if (!checkUserAuthorized()) {
      return <ForbiddenPanel title={title} />;
    }
    return <>{children({ onUnauthorized: handleUnauthorized })}</>;
  }

  return (
    <Navigate
      to={loggedOutExplicitly ? STAFF_LOGIN_PATH : `${STAFF_LOGIN_PATH}?next=${encodeURIComponent(currentTarget)}`}
      replace
    />
  );
}
