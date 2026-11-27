import { useCallback, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { getAdminKey, setAdminKey } from '../../lib/adminApi';

export interface ResourceAdminGateProps {
  title: string;
  children: (props: { onUnauthorized: () => void }) => ReactNode;
}

/**
 * Admin key gate for Module 4.4 pages:
 * - Blocks access when no admin key is present in sessionStorage.
 * - When any API call returns 401 (`onUnauthorized`), clears the invalid key and
 *   returns immediately to the key gate with a clear Vietnamese error banner.
 */
export function ResourceAdminGate({ title, children }: ResourceAdminGateProps) {
  const [adminKeyInput, setAdminKeyInput] = useState(getAdminKey());
  const [hasAdminKey, setHasAdminKey] = useState(getAdminKey().length > 0);
  const [authError, setAuthError] = useState<string | null>(null);

  const handleUnauthorized = useCallback(() => {
    setAdminKey('');
    setAdminKeyInput('');
    setHasAdminKey(false);
    setAuthError('Khóa quản trị không đúng hoặc đã hết hiệu lực. Vui lòng nhập lại khóa hợp lệ.');
  }, []);

  function handleSaveKey(event: FormEvent) {
    event.preventDefault();
    const trimmed = adminKeyInput.trim();
    if (!trimmed) return;
    setAdminKey(trimmed);
    setAuthError(null);
    setHasAdminKey(true);
  }

  if (hasAdminKey) {
    return <>{children({ onUnauthorized: handleUnauthorized })}</>;
  }

  return (
    <div className="admin-import admin-key-gate">
      <header className="admin-import__header">
        <h1>{title}</h1>
      </header>
      {authError && (
        <div className="survey-banner survey-banner--error" role="alert">
          <span>{authError}</span>
        </div>
      )}
      <form className="admin-import__key-form" onSubmit={handleSaveKey}>
        <label htmlFor="admin-key">Khóa quản trị</label>
        <input
          id="admin-key"
          type="password"
          value={adminKeyInput}
          onChange={(event) => setAdminKeyInput(event.target.value)}
          placeholder="Nhập khóa quản trị để tiếp tục"
          autoFocus
        />
        <button type="submit" disabled={!adminKeyInput.trim()}>
          Tiếp tục
        </button>
      </form>
    </div>
  );
}
