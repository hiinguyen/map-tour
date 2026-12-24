import { useState } from 'react';
import type { FormEvent } from 'react';
import { useAuth } from '../context/AuthContext';
import type { AuthUser } from '../lib/auth';
import { formatIamErrorMessage } from '../lib/iamLabels';

export interface MfaVerifyStepProps {
  challengeToken: string;
  onSuccess: (user: AuthUser) => void;
  onCancel: () => void;
  idPrefix?: string;
}

export function MfaVerifyStep({
  challengeToken,
  onSuccess,
  onCancel,
  idPrefix = 'mfa',
}: MfaVerifyStepProps) {
  const { verifyMfa } = useAuth();
  const [mode, setMode] = useState<'totp' | 'recovery'>('totp');
  const [code, setCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      const user =
        mode === 'totp'
          ? await verifyMfa({ challengeToken, code: code.trim() })
          : await verifyMfa({ challengeToken, recoveryCode: recoveryCode.trim() });
      onSuccess(user);
    } catch (err) {
      setError(formatIamErrorMessage(err));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form className="iam-form" onSubmit={(e) => void handleSubmit(e)} data-testid="mfa-verify-form">
      {error && (
        <div className="iam-banner iam-banner--error" role="alert">
          <span>{error}</span>
        </div>
      )}

      {mode === 'totp' ? (
        <div className="iam-field">
          <label htmlFor={`${idPrefix}-totp-code`}>Mã xác thực (6 số)</label>
          <input
            id={`${idPrefix}-totp-code`}
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            className="iam-input iam-input--code"
            maxLength={6}
            required
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="000000"
          />
          <p className="iam-field__hint">
            Mở ứng dụng xác thực (Google Authenticator, Microsoft Authenticator…)
          </p>
        </div>
      ) : (
        <div className="iam-field">
          <label htmlFor={`${idPrefix}-recovery-code`}>Mã khôi phục</label>
          <input
            id={`${idPrefix}-recovery-code`}
            type="text"
            autoComplete="off"
            className="iam-input iam-input--code"
            required
            autoFocus
            value={recoveryCode}
            onChange={(e) => setRecoveryCode(e.target.value)}
            placeholder="XXXX-XXXX-XXXX"
          />
          <p className="iam-field__hint">
            Nhập một mã khôi phục đã lưu khi bật xác thực hai lớp. Mỗi mã chỉ sử dụng một lần.
          </p>
        </div>
      )}

      <div className="iam-actions">
        <button
          type="submit"
          className="iam-btn iam-btn--primary"
          disabled={isSubmitting || (mode === 'totp' ? code.trim().length !== 6 : !recoveryCode.trim())}
        >
          {isSubmitting ? 'Đang xác minh...' : 'Xác nhận'}
        </button>
        <button type="button" className="iam-btn" disabled={isSubmitting} onClick={onCancel}>
          Quay lại đăng nhập
        </button>
      </div>

      <div>
        {mode === 'totp' ? (
          <button
            type="button"
            className="iam-link-btn"
            onClick={() => {
              setMode('recovery');
              setError(null);
            }}
          >
            Dùng mã khôi phục
          </button>
        ) : (
          <button
            type="button"
            className="iam-link-btn"
            onClick={() => {
              setMode('totp');
              setError(null);
            }}
          >
            Dùng mã xác thực (6 số)
          </button>
        )}
      </div>
    </form>
  );
}
