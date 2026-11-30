import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import QRCode from 'qrcode';
import { useAuth } from '../context/AuthContext';
import {
  confirmMyTotp,
  disableMyMfa,
  getMyMfaStatus,
  regenerateMyRecoveryCodes,
  setupMyTotp,
  type MfaStatusDto,
} from '../lib/iamApi';
import { formatIamErrorMessage, formatVnDateTime } from '../lib/iamLabels';
import { STAFF_DASHBOARD_PATH } from '../lib/portalAccess';

export function MfaSecurityPanel() {
  const { user, isStaff, refreshUser } = useAuth();

  const [mfaStatus, setMfaStatus] = useState<MfaStatusDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Setup wizard (kept strictly in React component state, NEVER persisted to storage)
  const [setupPassword, setSetupPassword] = useState('');
  const [setupBusy, setSetupBusy] = useState(false);
  const [pendingSecret, setPendingSecret] = useState<string | null>(null);
  const [pendingQrDataUrl, setPendingQrDataUrl] = useState<string | null>(null);
  const [confirmCode, setConfirmCode] = useState('');
  const [confirmBusy, setConfirmBusy] = useState(false);

  // One-time recovery codes display (cleared permanently on confirmation)
  const [onceRecoveryCodes, setOnceRecoveryCodes] = useState<string[] | null>(null);
  const [copiedFeedback, setCopiedFeedback] = useState<string | null>(null);

  // Regenerate recovery codes form
  const [showRegenForm, setShowRegenForm] = useState(false);
  const [regenCode, setRegenCode] = useState('');
  const [regenBusy, setRegenBusy] = useState(false);

  // Disable MFA form (non-privileged users only)
  const [showDisableForm, setShowDisableForm] = useState(false);
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [disableBusy, setDisableBusy] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const status = await getMyMfaStatus();
      setMfaStatus(status);
    } catch (err) {
      setBanner({ kind: 'error', text: formatIamErrorMessage(err) });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setMfaStatus(null);
    setBanner(null);
    setPendingSecret(null);
    setPendingQrDataUrl(null);
    setOnceRecoveryCodes(null);
    setShowRegenForm(false);
    setShowDisableForm(false);
    if (user) {
      void loadStatus();
    }
  }, [user?.id, loadStatus]);

  async function handleStartSetup(event: FormEvent) {
    event.preventDefault();
    setBanner(null);
    setSetupBusy(true);
    try {
      const { otpauthUri, secretBase32 } = await setupMyTotp(setupPassword);
      // Render QR strictly locally in the browser using `qrcode` (never an external service)
      const dataUrl = await QRCode.toDataURL(otpauthUri, {
        width: 220,
        margin: 2,
        errorCorrectionLevel: 'M',
      });
      setSetupPassword('');
      setPendingSecret(secretBase32);
      setPendingQrDataUrl(dataUrl);
      setConfirmCode('');
    } catch (err) {
      setBanner({ kind: 'error', text: formatIamErrorMessage(err) });
    } finally {
      setSetupBusy(false);
    }
  }

  async function handleConfirmSetup(event: FormEvent) {
    event.preventDefault();
    setBanner(null);
    setConfirmBusy(true);
    try {
      const result = await confirmMyTotp(confirmCode.trim());
      // Immediately wipe secret & QR from memory
      setPendingSecret(null);
      setPendingQrDataUrl(null);
      setConfirmCode('');
      setOnceRecoveryCodes(result.recoveryCodes);
      setCopiedFeedback(null);
      await loadStatus();
    } catch (err) {
      setBanner({ kind: 'error', text: formatIamErrorMessage(err) });
    } finally {
      setConfirmBusy(false);
    }
  }

  async function handleCopyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedFeedback(label);
    } catch {
      setCopiedFeedback('Không thể sao chép tự động — vui lòng chọn và sao chép thủ công.');
    }
  }

  async function handleAcknowledgeRecoveryCodes() {
    setOnceRecoveryCodes(null);
    setCopiedFeedback(null);
    setBanner({ kind: 'success', text: 'Đã hoàn tất thiết lập xác thực hai lớp (MFA).' });
    await refreshUser();
    await loadStatus();
  }

  async function handleRegenerateCodes(event: FormEvent) {
    event.preventDefault();
    setBanner(null);
    setRegenBusy(true);
    try {
      const result = await regenerateMyRecoveryCodes(regenCode.trim());
      setRegenCode('');
      setShowRegenForm(false);
      setOnceRecoveryCodes(result.recoveryCodes);
      setCopiedFeedback(null);
      await loadStatus();
    } catch (err) {
      setBanner({ kind: 'error', text: formatIamErrorMessage(err) });
    } finally {
      setRegenBusy(false);
    }
  }

  async function handleDisableMfa(event: FormEvent) {
    event.preventDefault();
    setBanner(null);
    setDisableBusy(true);
    try {
      await disableMyMfa({
        currentPassword: disablePassword,
        code: disableCode.trim(),
      });
      setDisablePassword('');
      setDisableCode('');
      setShowDisableForm(false);
      setBanner({ kind: 'success', text: 'Đã tắt xác thực hai lớp cho tài khoản.' });
      await refreshUser();
      await loadStatus();
    } catch (err) {
      setBanner({ kind: 'error', text: formatIamErrorMessage(err) });
    } finally {
      setDisableBusy(false);
    }
  }

  if (!user) return null;

  const isPrivileged = Boolean(
    mfaStatus?.required || user.mfaEnrollmentRequired || user.adminProfiles.length > 0,
  );

  return (
    <section className="iam-card" aria-labelledby="tab-security-heading">
      <div className="iam-card__header">
        <h2 id="tab-security-heading" className="iam-card__title">
          Bảo mật &amp; Xác thực hai lớp (MFA)
        </h2>
        {mfaStatus && (
          <span
            className={`iam-badge ${mfaStatus.enabled ? 'iam-badge--active' : 'iam-badge--pending'}`}
            data-testid="mfa-status-badge"
          >
            {mfaStatus.enabled ? 'Đã bật' : 'Chưa bật'}
          </span>
        )}
      </div>

      {user.mfaEnrollmentRequired && !onceRecoveryCodes && (
        <div className="iam-banner iam-banner--warning" role="alert" data-testid="mfa-required-banner">
          <span>Tài khoản quản trị phải bật xác thực hai lớp trước khi sử dụng chức năng quản trị.</span>
        </div>
      )}

      {banner && (
        <div
          className={`iam-banner iam-banner--${banner.kind === 'success' ? 'success' : 'error'}`}
          role="alert"
        >
          <span>{banner.text}</span>
        </div>
      )}

      {loading ? (
        <p>Đang tải trạng thái bảo mật...</p>
      ) : onceRecoveryCodes ? (
        /* ONE-TIME RECOVERY CODES STEP */
        <div className="iam-mfa-recovery" data-testid="mfa-recovery-panel">
          <h3>Lưu bộ mã khôi phục của bạn</h3>
          <p className="iam-field__hint" style={{ marginBottom: '0.85rem' }}>
            Các mã dưới đây chỉ hiển thị <strong>một lần duy nhất</strong>. Hãy lưu ở nơi an toàn để đăng nhập nếu mất
            thiết bị xác thực. Mỗi mã chỉ dùng một lần.
          </p>

          <ol className="iam-recovery-grid" data-testid="mfa-recovery-codes">
            {onceRecoveryCodes.map((rc) => (
              <li key={rc} className="iam-recovery-code">
                <code>{rc}</code>
              </li>
            ))}
          </ol>

          {copiedFeedback && (
            <p className="iam-field__hint" role="status" style={{ marginBottom: '0.75rem' }}>
              {copiedFeedback}
            </p>
          )}

          <div className="iam-actions">
            <button
              type="button"
              className="iam-btn"
              onClick={() =>
                void handleCopyText(onceRecoveryCodes.join('\n'), 'Đã sao chép toàn bộ 10 mã khôi phục.')
              }
            >
              Sao chép mã khôi phục
            </button>
            <button
              type="button"
              className="iam-btn iam-btn--primary"
              onClick={() => void handleAcknowledgeRecoveryCodes()}
            >
              Tôi đã lưu mã khôi phục
            </button>
          </div>
        </div>
      ) : mfaStatus?.enabled ? (
        /* ACTIVE MFA MANAGEMENT */
        <div>
          <dl className="iam-kv-grid" style={{ marginBottom: '1rem' }}>
            <div>
              <dt>Trạng thái MFA (TOTP)</dt>
              <dd>
                <span className="iam-badge iam-badge--active">Đã bật</span>
              </dd>
            </div>
            <div>
              <dt>Kích hoạt lúc</dt>
              <dd>{formatVnDateTime(mfaStatus.activatedAt ?? mfaStatus.createdAt)}</dd>
            </div>
            <div>
              <dt>Mã khôi phục còn lại</dt>
              <dd data-testid="mfa-remaining-codes">{mfaStatus.remainingRecoveryCodes} mã</dd>
            </div>
          </dl>

          {isStaff && (
            <div className="iam-actions" style={{ marginBottom: '1rem' }}>
              <Link to={STAFF_DASHBOARD_PATH} className="iam-btn iam-btn--primary">
                Vào khu vực quản lý
              </Link>
            </div>
          )}

          <div className="iam-actions" style={{ marginBottom: '1rem' }}>
            <button
              type="button"
              className="iam-btn"
              onClick={() => {
                setShowRegenForm((prev) => !prev);
                setShowDisableForm(false);
                setBanner(null);
              }}
            >
              Tạo lại mã khôi phục
            </button>
            {!isPrivileged && (
              <button
                type="button"
                className="iam-btn iam-btn--danger"
                onClick={() => {
                  setShowDisableForm((prev) => !prev);
                  setShowRegenForm(false);
                  setBanner(null);
                }}
              >
                Tắt xác thực hai lớp
              </button>
            )}
          </div>

          {isPrivileged && (
            <p className="iam-field__hint">
              Tài khoản quản trị bắt buộc duy trì xác thực hai lớp và không thể tự tắt.
            </p>
          )}

          {showRegenForm && (
            <form
              className="iam-form iam-subpanel"
              onSubmit={(e) => void handleRegenerateCodes(e)}
              data-testid="mfa-regen-form"
            >
              <h3>Tạo lại 10 mã khôi phục mới</h3>
              <p className="iam-field__hint">
                Bộ mã khôi phục cũ sẽ bị vô hiệu hoá ngay sau khi tạo bộ mã mới.
              </p>
              <div className="iam-field">
                <label htmlFor="mfa-regen-code">Mã xác thực (6 số)</label>
                <input
                  id="mfa-regen-code"
                  type="text"
                  inputMode="numeric"
                  className="iam-input iam-input--code"
                  maxLength={6}
                  required
                  value={regenCode}
                  onChange={(e) => setRegenCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                />
              </div>
              <div className="iam-actions">
                <button
                  type="submit"
                  className="iam-btn iam-btn--primary iam-btn--sm"
                  disabled={regenBusy || regenCode.trim().length !== 6}
                >
                  {regenBusy ? 'Đang tạo...' : 'Xác nhận tạo lại mã'}
                </button>
                <button
                  type="button"
                  className="iam-btn iam-btn--sm"
                  onClick={() => {
                    setShowRegenForm(false);
                    setRegenCode('');
                  }}
                >
                  Huỷ
                </button>
              </div>
            </form>
          )}

          {showDisableForm && !isPrivileged && (
            <form
              className="iam-form iam-subpanel"
              onSubmit={(e) => void handleDisableMfa(e)}
              data-testid="mfa-disable-form"
            >
              <h3>Tắt xác thực hai lớp</h3>
              <div className="iam-form-grid">
                <div className="iam-field">
                  <label htmlFor="mfa-disable-password">Mật khẩu hiện tại</label>
                  <input
                    id="mfa-disable-password"
                    type="password"
                    autoComplete="current-password"
                    className="iam-input"
                    required
                    value={disablePassword}
                    onChange={(e) => setDisablePassword(e.target.value)}
                  />
                </div>
                <div className="iam-field">
                  <label htmlFor="mfa-disable-code">Mã xác thực (6 số)</label>
                  <input
                    id="mfa-disable-code"
                    type="text"
                    inputMode="numeric"
                    className="iam-input iam-input--code"
                    maxLength={6}
                    required
                    value={disableCode}
                    onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                  />
                </div>
              </div>
              <div className="iam-actions">
                <button
                  type="submit"
                  className="iam-btn iam-btn--danger iam-btn--sm"
                  disabled={disableBusy || !disablePassword || disableCode.trim().length !== 6}
                >
                  {disableBusy ? 'Đang xử lý...' : 'Xác nhận tắt MFA'}
                </button>
                <button
                  type="button"
                  className="iam-btn iam-btn--sm"
                  onClick={() => {
                    setShowDisableForm(false);
                    setDisablePassword('');
                    setDisableCode('');
                  }}
                >
                  Huỷ
                </button>
              </div>
            </form>
          )}
        </div>
      ) : pendingSecret && pendingQrDataUrl ? (
        /* STEP 2: QR CODE + MANUAL SECRET + CONFIRM CODE */
        <div className="iam-mfa-setup" data-testid="mfa-qr-step">
          <h3>Bước 2: Quét mã QR bằng ứng dụng xác thực</h3>
          <p className="iam-field__hint" style={{ marginBottom: '0.85rem' }}>
            Mở ứng dụng xác thực (Google Authenticator, Microsoft Authenticator…) để quét mã QR bên dưới, hoặc nhập thủ
            công khoá bí mật.
          </p>

          <div className="iam-mfa-qr-layout">
            <div className="iam-mfa-qr-box">
              <img
                src={pendingQrDataUrl}
                alt="Mã QR thiết lập xác thực hai lớp (TOTP)"
                width={220}
                height={220}
                data-testid="mfa-qr-image"
              />
            </div>
            <div className="iam-mfa-manual">
              <span className="iam-field__label">Khoá bí mật nhập thủ công</span>
              <code className="iam-mfa-secret" data-testid="mfa-secret-base32">
                {pendingSecret}
              </code>
              <div className="iam-actions" style={{ marginTop: '0.5rem' }}>
                <button
                  type="button"
                  className="iam-btn iam-btn--sm"
                  onClick={() => void handleCopyText(pendingSecret, 'Đã sao chép khoá bí mật.')}
                >
                  Sao chép khoá bí mật
                </button>
              </div>
              {copiedFeedback && (
                <p className="iam-field__hint" role="status" style={{ marginTop: '0.35rem' }}>
                  {copiedFeedback}
                </p>
              )}
            </div>
          </div>

          <form
            className="iam-form"
            style={{ marginTop: '1rem' }}
            onSubmit={(e) => void handleConfirmSetup(e)}
          >
            <div className="iam-field">
              <label htmlFor="mfa-confirm-code">Mã xác thực (6 số)</label>
              <input
                id="mfa-confirm-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                className="iam-input iam-input--code"
                maxLength={6}
                required
                value={confirmCode}
                onChange={(e) => setConfirmCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
              />
              <p className="iam-field__hint">
                Nhập mã 6 chữ số hiển thị trong ứng dụng xác thực để hoàn tất kích hoạt.
              </p>
            </div>
            <div className="iam-actions">
              <button
                type="submit"
                className="iam-btn iam-btn--primary"
                disabled={confirmBusy || confirmCode.trim().length !== 6}
              >
                {confirmBusy ? 'Đang kích hoạt...' : 'Xác nhận kích hoạt'}
              </button>
              <button
                type="button"
                className="iam-btn"
                disabled={confirmBusy}
                onClick={() => {
                  setPendingSecret(null);
                  setPendingQrDataUrl(null);
                  setConfirmCode('');
                  setCopiedFeedback(null);
                }}
              >
                Huỷ thiết lập
              </button>
            </div>
          </form>
        </div>
      ) : (
        /* STEP 1: RE-ENTER PASSWORD TO START TOTP ENROLMENT */
        <form
          className="iam-form"
          onSubmit={(e) => void handleStartSetup(e)}
          data-testid="mfa-setup-password-form"
        >
          <p className="iam-field__hint">
            Bảo vệ tài khoản bằng mã xác thực 6 số từ ứng dụng xác thực (Google Authenticator, Microsoft
            Authenticator…). Nhập lại mật khẩu hiện tại để bắt đầu thiết lập.
          </p>
          <div className="iam-field">
            <label htmlFor="mfa-setup-password">Mật khẩu hiện tại</label>
            <input
              id="mfa-setup-password"
              type="password"
              autoComplete="current-password"
              className="iam-input"
              required
              value={setupPassword}
              onChange={(e) => setSetupPassword(e.target.value)}
              placeholder="Nhập mật khẩu hiện tại"
            />
          </div>
          <div className="iam-actions">
            <button
              type="submit"
              className="iam-btn iam-btn--primary"
              disabled={setupBusy || !setupPassword}
            >
              {setupBusy ? 'Đang khởi tạo...' : 'Bắt đầu thiết lập MFA'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
