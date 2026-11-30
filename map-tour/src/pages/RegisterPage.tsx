import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AccountMenu } from '../components/AccountMenu';
import { AuthUnavailablePanel } from '../components/AuthUnavailablePanel';
import { useAuth } from '../context/AuthContext';
import { fetchVillages } from '../lib/api';
import { formatIamErrorMessage } from '../lib/iamLabels';
import type { Village } from '../types';

export function RegisterPage() {
  const { user, isLoading, authAvailable, authConfig, authConfigLoaded, register } = useAuth();
  const navigate = useNavigate();

  const [accountType, setAccountType] = useState<'tourist' | 'resident'>('tourist');
  const [villageSlug, setVillageSlug] = useState('');
  const [villages, setVillages] = useState<Village[]>([]);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [acceptedMessage, setAcceptedMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (authAvailable === true && !isLoading && user) {
      navigate('/tai-khoan', { replace: true });
    }
  }, [authAvailable, isLoading, user, navigate]);

  useEffect(() => {
    if (authAvailable !== true) return;
    let cancelled = false;
    void fetchVillages()
      .then((list) => {
        if (!cancelled) {
          setVillages(list);
          if (list.length > 0 && !villageSlug) {
            setVillageSlug(list[0].slug);
          }
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [authAvailable]);

  if (authAvailable === false) {
    return <AuthUnavailablePanel />;
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);

    if (password.length < 10) {
      setError('Mật khẩu phải dài tối thiểu 10 ký tự.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Mật khẩu xác nhận không khớp.');
      return;
    }
    if (accountType === 'resident' && !villageSlug) {
      setError('Vui lòng chọn làng nghề nơi bạn sinh sống.');
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await register({
        accountType,
        fullName: fullName.trim(),
        email: email.trim(),
        password,
        phone: phone.trim() || undefined,
        villageSlug: accountType === 'resident' ? villageSlug : undefined,
      });
      setPassword('');
      setConfirmPassword('');
      setAcceptedMessage(result.message);
    } catch (err) {
      setError(formatIamErrorMessage(err));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="iam-public-shell">
      <header className="iam-public-header">
        <div className="iam-public-header__inner">
          <Link to="/" className="portal__brand">
            <span className="motif-seal" aria-hidden="true">
              Ð
            </span>
            Làng nghề di sản Việt Nam
          </Link>
          <AccountMenu />
        </div>
      </header>

      <main className="iam-public-main">
        {authAvailable === null || isLoading ? (
          <p className="survey-state">Đang kiểm tra phiên đăng nhập...</p>
        ) : (
        <section className="iam-auth-card" aria-labelledby="register-heading">
          <h1 id="register-heading">Đăng ký tài khoản</h1>
          <p className="iam-auth-card__lead">
            Tạo tài khoản miễn phí cho du khách hoặc người dân làng nghề. Sau khi đăng ký, bạn có thể gửi hồ sơ đăng ký
            hộ kinh doanh hoặc đơn vị lữ hành trong mục Tài khoản.
          </p>

          {authConfigLoaded && !authConfig.registrationOpen ? (
            <div className="iam-banner iam-banner--warning" role="alert" data-testid="registration-closed-banner">
              <span>Đăng ký tài khoản đang tạm đóng.</span>
            </div>
          ) : acceptedMessage ? (
            <div data-testid="register-accepted-notice">
              <div className="iam-banner iam-banner--success" role="status">
                <span>{acceptedMessage}</span>
              </div>
              <div className="iam-actions" style={{ marginTop: '1rem' }}>
                <Link to="/dang-nhap" className="iam-btn iam-btn--primary">
                  Đăng nhập
                </Link>
                <Link to="/" className="iam-btn">
                  Về trang chủ
                </Link>
              </div>
            </div>
          ) : (
            <>
              {error && (
                <div className="iam-banner iam-banner--error" role="alert">
                  <span>{error}</span>
                </div>
              )}

              <form className="iam-form" onSubmit={(e) => void handleSubmit(e)}>
                <div className="iam-field">
                  <span className="iam-field__label">Loại tài khoản</span>
                  <div className="iam-radio-group" role="radiogroup" aria-label="Loại tài khoản">
                    <label
                      className={`iam-radio-card${accountType === 'tourist' ? ' iam-radio-card--active' : ''}`}
                    >
                      <input
                        type="radio"
                        name="accountType"
                        value="tourist"
                        checked={accountType === 'tourist'}
                        onChange={() => setAccountType('tourist')}
                      />
                      <div>
                        <strong>Du khách</strong>
                        <p className="iam-field__hint">Khám phá di sản và gửi thông tin đóng góp.</p>
                      </div>
                    </label>
                    <label
                      className={`iam-radio-card${accountType === 'resident' ? ' iam-radio-card--active' : ''}`}
                    >
                      <input
                        type="radio"
                        name="accountType"
                        value="resident"
                        checked={accountType === 'resident'}
                        onChange={() => setAccountType('resident')}
                      />
                      <div>
                        <strong>Người dân địa phương</strong>
                        <p className="iam-field__hint">Gắn với một làng nghề di sản cụ thể.</p>
                      </div>
                    </label>
                  </div>
                </div>

                {accountType === 'resident' && (
                  <div className="iam-field">
                    <label htmlFor="register-village">Làng nghề</label>
                    <select
                      id="register-village"
                      className="iam-select"
                      required
                      value={villageSlug}
                      onChange={(e) => setVillageSlug(e.target.value)}
                    >
                      <option value="">— Chọn làng nghề —</option>
                      {villages.map((v) => (
                        <option key={v.id} value={v.slug}>
                          {v.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="iam-field">
                  <label htmlFor="register-fullname">Họ và tên</label>
                  <input
                    id="register-fullname"
                    type="text"
                    className="iam-input"
                    required
                    maxLength={120}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Nguyễn Văn An"
                  />
                </div>

                <div className="iam-form-grid">
                  <div className="iam-field">
                    <label htmlFor="register-email">Email</label>
                    <input
                      id="register-email"
                      type="email"
                      className="iam-input"
                      autoComplete="username"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="ban@vidu.vn"
                    />
                  </div>
                  <div className="iam-field">
                    <label htmlFor="register-phone">Số điện thoại (tuỳ chọn)</label>
                    <input
                      id="register-phone"
                      type="tel"
                      className="iam-input"
                      maxLength={32}
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="0912345678"
                    />
                  </div>
                </div>

                <div className="iam-form-grid">
                  <div className="iam-field">
                    <label htmlFor="register-password">Mật khẩu</label>
                    <input
                      id="register-password"
                      type="password"
                      className="iam-input"
                      autoComplete="new-password"
                      required
                      minLength={10}
                      maxLength={128}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Tối thiểu 10 ký tự"
                    />
                  </div>
                  <div className="iam-field">
                    <label htmlFor="register-confirm-password">Xác nhận mật khẩu</label>
                    <input
                      id="register-confirm-password"
                      type="password"
                      className="iam-input"
                      autoComplete="new-password"
                      required
                      minLength={10}
                      maxLength={128}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Nhập lại mật khẩu"
                    />
                  </div>
                </div>
                <p className="iam-field__hint">
                  Mật khẩu cần dài từ 10 đến 128 ký tự, không trùng địa chỉ email và không sử dụng mật khẩu quá phổ biến.
                </p>

                <div className="iam-actions">
                  <button
                    type="submit"
                    className="iam-btn iam-btn--primary"
                    disabled={isSubmitting}
                  >
                    {isSubmitting ? 'Đang tạo tài khoản...' : 'Đăng ký tài khoản'}
                  </button>
                  <Link to="/" className="iam-btn">
                    Về trang chủ
                  </Link>
                </div>
              </form>
            </>
          )}

          <div className="iam-auth-card__footer">
            <span>
              Đã có tài khoản?{' '}
              <Link to="/dang-nhap" className="admin-inline-link">
                Đăng nhập
              </Link>
            </span>
          </div>
        </section>
        )}
      </main>
    </div>
  );
}
