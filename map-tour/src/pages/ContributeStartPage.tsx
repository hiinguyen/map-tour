import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useVillage } from '../context/VillageContext';
import { getContributeGroup } from '../lib/contributeGroups';
import { setSessionContributionToken } from '../lib/contributionStorage';
import { createPublicContribution, SurveyApiError } from '../lib/surveyClient';
import { villageContributePath, villageContributeRecordPath } from '../routes';

export function ContributeStartPage() {
  const { villageSlug = '', formKey } = useParams<{ villageSlug: string; formKey: string }>();
  const navigate = useNavigate();
  const { village, isLoading: isVillageLoading } = useVillage();
  const group = getContributeGroup(formKey);

  const [title, setTitle] = useState('');
  const [contributorName, setContributorName] = useState('');
  const [contributorContact, setContributorContact] = useState('');
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState('');

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!group) {
    return (
      <div className="contrib-page">
        <div className="contrib-shell contrib-shell--narrow">
          <div className="contrib-sheet">
            <h1 className="contrib-sheet__title">Không tìm thấy chủ đề đóng góp</h1>
            <p className="contrib-sheet__lead">Chủ đề bạn chọn không tồn tại. Vui lòng chọn lại trong 5 nhóm tư liệu.</p>
            <Link className="contrib-btn contrib-btn--primary" to={villageContributePath(villageSlug)}>
              Quay về trang đóng góp
            </Link>
          </div>
        </div>
      </div>
    );
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!group || !village) return;

    const nextErrors: Record<string, string> = {};
    if (!title.trim()) {
      nextErrors.title = 'Vui lòng nhập tiêu đề ngắn gọn cho đối tượng bạn muốn ghi lại.';
    } else if (title.trim().length > 200) {
      nextErrors.title = 'Tiêu đề không được vượt quá 200 ký tự.';
    }

    if (!contributorName.trim()) {
      nextErrors.contributorName = 'Vui lòng nhập tên hiển thị của bạn.';
    } else if (contributorName.trim().length > 120) {
      nextErrors.contributorName = 'Tên hiển thị không được vượt quá 120 ký tự.';
    }

    if (contributorContact.trim().length > 200) {
      nextErrors.contributorContact = 'Thông tin liên hệ không được vượt quá 200 ký tự.';
    }

    if (!consent) {
      nextErrors.consent = 'Bạn cần đánh dấu đồng ý để Ban quản lý tiếp nhận và xem xét thông tin.';
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      setSubmitError(null);
      const firstKey = Object.keys(nextErrors)[0];
      const targetId =
        firstKey === 'title'
          ? 'contrib-start-title'
          : firstKey === 'contributorName'
            ? 'contrib-start-name'
            : firstKey === 'contributorContact'
              ? 'contrib-start-contact'
              : 'contrib-start-consent';
      document.getElementById(targetId)?.focus();
      return;
    }

    setFieldErrors({});
    setSubmitError(null);
    setIsSubmitting(true);

    try {
      const result = await createPublicContribution({
        formKey: group.key,
        villageId: village.id,
        title: title.trim(),
        contributorName: contributorName.trim(),
        contributorContact: contributorContact.trim() || undefined,
        consent: true,
        website,
      });

      setSessionContributionToken(result.record.id, result.token);
      navigate(villageContributeRecordPath(villageSlug, result.record.id), {
        replace: true,
        state: { token: result.token },
      });
    } catch (error) {
      if (error instanceof SurveyApiError) {
        if (error.errors && error.errors.length > 0) {
          const mapped: Record<string, string> = {};
          for (const err of error.errors) {
            if (!mapped[err.field]) mapped[err.field] = err.message;
          }
          setFieldErrors(mapped);
        }
        setSubmitError(error.message);
      } else {
        setSubmitError('Không tạo được hồ sơ lúc này. Vui lòng thử lại sau.');
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="contrib-page">
      <div className="contrib-shell contrib-shell--narrow">
        <div className="contrib-back-row">
          <Link className="contrib-back-link" to={villageContributePath(villageSlug)}>
            Chọn chủ đề khác
          </Link>
        </div>

        <section className="contrib-sheet" aria-labelledby="contrib-start-heading">
          <div className="contrib-sheet__group-head">
            <span className="motif-seal" aria-hidden="true">
              {group.seal}
            </span>
            <div>
              <p className="contrib-sheet__group-name">
                {group.name} · {group.effort}
              </p>
              <h1 id="contrib-start-heading" className="contrib-sheet__title">
                Về người gửi và hồ sơ mới
              </h1>
            </div>
          </div>

          <p className="contrib-sheet__lead">{group.description}</p>

          {submitError && (
            <div className="contrib-alert contrib-alert--error" role="alert">
              {submitError}
            </div>
          )}

          <form className="contrib-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
            <div className={`contrib-field${fieldErrors.title ? ' contrib-field--error' : ''}`}>
              <label htmlFor="contrib-start-title" className="contrib-field__label">
                Tiêu đề hồ sơ <span className="contrib-required">*</span>
              </label>
              <p className="contrib-field__help">Đặt một tên dễ nhận biết để Ban quản lý dễ nhận diện đối tượng.</p>
              <input
                id="contrib-start-title"
                type="text"
                className="contrib-input"
                maxLength={200}
                placeholder={group.titlePlaceholder}
                value={title}
                disabled={isSubmitting || isVillageLoading}
                aria-invalid={Boolean(fieldErrors.title)}
                aria-describedby={fieldErrors.title ? 'contrib-start-title-err' : undefined}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setFieldErrors((prev) => ({ ...prev, title: '' }));
                }}
              />
              {fieldErrors.title && (
                <p id="contrib-start-title-err" className="contrib-field__error" role="alert">
                  {fieldErrors.title}
                </p>
              )}
            </div>

            <div className={`contrib-field${fieldErrors.contributorName ? ' contrib-field--error' : ''}`}>
              <label htmlFor="contrib-start-name" className="contrib-field__label">
                Tên hiển thị của bạn <span className="contrib-required">*</span>
              </label>
              <p className="contrib-field__help">Không hiển thị công khai; dùng để ghi nhận người cung cấp tư liệu.</p>
              <input
                id="contrib-start-name"
                type="text"
                className="contrib-input"
                maxLength={120}
                placeholder="Ví dụ: Nguyễn Văn An"
                value={contributorName}
                disabled={isSubmitting || isVillageLoading}
                aria-invalid={Boolean(fieldErrors.contributorName)}
                aria-describedby={fieldErrors.contributorName ? 'contrib-start-name-err' : undefined}
                onChange={(e) => {
                  setContributorName(e.target.value);
                  setFieldErrors((prev) => ({ ...prev, contributorName: '' }));
                }}
              />
              {fieldErrors.contributorName && (
                <p id="contrib-start-name-err" className="contrib-field__error" role="alert">
                  {fieldErrors.contributorName}
                </p>
              )}
            </div>

            <div className={`contrib-field${fieldErrors.contributorContact ? ' contrib-field--error' : ''}`}>
              <label htmlFor="contrib-start-contact" className="contrib-field__label">
                Số điện thoại hoặc email (tuỳ chọn)
              </label>
              <p className="contrib-field__help">Không hiển thị công khai; dùng để liên hệ khi cần bổ sung.</p>
              <input
                id="contrib-start-contact"
                type="text"
                className="contrib-input"
                maxLength={200}
                placeholder="Ví dụ: 0912 345 678 hoặc ten@email.com"
                value={contributorContact}
                disabled={isSubmitting || isVillageLoading}
                aria-invalid={Boolean(fieldErrors.contributorContact)}
                aria-describedby={fieldErrors.contributorContact ? 'contrib-start-contact-err' : undefined}
                onChange={(e) => {
                  setContributorContact(e.target.value);
                  setFieldErrors((prev) => ({ ...prev, contributorContact: '' }));
                }}
              />
              {fieldErrors.contributorContact && (
                <p id="contrib-start-contact-err" className="contrib-field__error" role="alert">
                  {fieldErrors.contributorContact}
                </p>
              )}
            </div>

            {/* Honeypot trap field: visually hidden, excluded from tab order & assistive tech */}
            <div className="contrib-hp" aria-hidden="true">
              <label htmlFor="contrib-start-website">Website</label>
              <input
                id="contrib-start-website"
                name="website"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
            </div>

            <div className={`contrib-field${fieldErrors.consent ? ' contrib-field--error' : ''}`}>
              <label htmlFor="contrib-start-consent" className="contrib-consent-row">
                <input
                  id="contrib-start-consent"
                  type="checkbox"
                  checked={consent}
                  disabled={isSubmitting || isVillageLoading}
                  aria-invalid={Boolean(fieldErrors.consent)}
                  aria-describedby={fieldErrors.consent ? 'contrib-start-consent-err' : undefined}
                  onChange={(e) => {
                    setConsent(e.target.checked);
                    setFieldErrors((prev) => ({ ...prev, consent: '' }));
                  }}
                />
                <span>
                  Tôi đồng ý để Ban quản lý {village?.name ?? 'làng'} lưu giữ, xem xét và sử dụng thông tin tôi cung
                  cấp cho mục đích tư liệu di sản. Tôi hiểu thông tin liên hệ cá nhân sẽ không hiển thị công khai và hồ
                  sơ chỉ được xem xét nội bộ, không tự động công bố.
                </span>
              </label>
              {fieldErrors.consent && (
                <p id="contrib-start-consent-err" className="contrib-field__error" role="alert">
                  {fieldErrors.consent}
                </p>
              )}
            </div>

            <div className="contrib-sheet__actions">
              <button
                type="submit"
                className="contrib-btn contrib-btn--primary contrib-btn--lg"
                disabled={isSubmitting || isVillageLoading || !village}
              >
                {isSubmitting ? 'Đang khởi tạo hồ sơ...' : 'Bắt đầu điền thông tin'}
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
