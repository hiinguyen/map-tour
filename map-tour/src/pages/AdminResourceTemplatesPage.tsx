import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AdminNav } from '../components/AdminNav';
import { ResourceAdminGate } from '../components/resources/ResourceAdminGate';
import { normalizeVietnamese } from '../components/survey/ResourceCategoryPickerDialog';
import {
  ALL_RESOURCE_GROUPS,
  RESOURCE_GROUP_LABELS,
  type ResourceGroup,
} from '../lib/resourceApi';
import {
  downloadCategoryTemplate,
  downloadGeneralTemplate,
  downloadGroupTemplate,
  downloadSampleTemplate,
  fetchTemplateCatalog,
  formatResourceDataErrorMessage,
  isUnauthorizedError,
  type TemplateCatalogDto,
} from '../lib/resourceDataApi';

const GROUP_TEMPLATE_DESCRIPTIONS: Readonly<Record<ResourceGroup, string>> = {
  kien_truc:
    'Bao gồm các cột chung và toàn bộ thuộc tính chuyên ngành kiến trúc di sản (kết cấu, mái, niên đại, hiện trạng).',
  my_thuat:
    'Bao gồm các cột chung và thuộc tính chuyên ngành mỹ thuật trang trí, điêu khắc, hiện vật cổ.',
  phi_vat_the:
    'Bao gồm các cột chung và thuộc tính chuyên ngành lễ hội, nghệ thuật trình diễn, phong tục, tri thức dân gian.',
  canh_quan:
    'Bao gồm các cột chung và thuộc tính tổ hợp cảnh quan làng cổ, không gian di tích và hạ tầng phụ trợ.',
  san_pham:
    'Bao gồm các cột chung và thuộc tính sản phẩm làng nghề truyền thống (nguyên liệu, quy trình, đặc điểm — không gồm doanh thu nội bộ).',
  tu_nhien:
    'Gồm các cột chung cho nhóm Tài nguyên tự nhiên (hiện chưa có khung thuộc tính chuyên ngành riêng).',
};

export function AdminResourceTemplatesPage() {
  return (
    <ResourceAdminGate title="Mẫu Excel nhập tài nguyên" requiredPermission="resource.V">
      {({ onUnauthorized }) => <AdminResourceTemplatesContent onUnauthorized={onUnauthorized} />}
    </ResourceAdminGate>
  );
}

function AdminResourceTemplatesContent({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [catalog, setCatalog] = useState<TemplateCatalogDto | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);

  const [categorySearch, setCategorySearch] = useState('');
  const [sampleRowsInput, setSampleRowsInput] = useState('5');
  const [sampleGroup, setSampleGroup] = useState<ResourceGroup | ''>('');

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setErrorMessage(null);
    fetchTemplateCatalog()
      .then((data) => {
        if (!cancelled) setCatalog(data);
      })
      .catch((error) => {
        if (cancelled) return;
        if (isUnauthorizedError(error)) {
          onUnauthorized();
          return;
        }
        setErrorMessage(formatResourceDataErrorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onUnauthorized]);

  const filteredCategories = useMemo(() => {
    if (!catalog) return [];
    const q = normalizeVietnamese(categorySearch);
    if (!q) return catalog.categories;
    return catalog.categories.filter((cat) => {
      const hay = normalizeVietnamese(
        `${cat.code} ${cat.name} ${cat.path.join(' ')} ${RESOURCE_GROUP_LABELS[cat.derivedGroup]}`,
      );
      return hay.includes(q);
    });
  }, [catalog, categorySearch]);

  async function runDownload(key: string, fn: () => Promise<{ filename: string }>) {
    if (downloadingKey) return;
    setDownloadingKey(key);
    setErrorMessage(null);
    setToast(null);
    try {
      const { filename } = await fn();
      setToast(`Đã tải xuống mẫu Excel: ${filename}`);
    } catch (error) {
      if (isUnauthorizedError(error)) {
        onUnauthorized();
        return;
      }
      setErrorMessage(formatResourceDataErrorMessage(error));
    } finally {
      setDownloadingKey(null);
    }
  }

  function handleDownloadSample() {
    const parsed = Number.parseInt(sampleRowsInput, 10);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
      setErrorMessage('Số dòng dữ liệu mẫu phải là số nguyên từ 1 đến 200.');
      return;
    }
    void runDownload('sample', () => downloadSampleTemplate(parsed, sampleGroup));
  }

  return (
    <div className="admin-import survey-page res-page">
      <header className="admin-import__header">
        <h1>Mẫu Excel nhập tài nguyên</h1>
        <p>
          Tải các mẫu bảng tính Excel chuẩn (5 trang tính, có danh sách chọn sẵn và không chứa macro) để chuẩn bị dữ
          liệu trước khi đưa vào mục{' '}
          <Link to="/admin/resource-import" className="admin-inline-link">
            Nhập tài nguyên
          </Link>
          .
        </p>
        <AdminNav current="/admin/resource-templates" />
      </header>

      <div className="res-detail-sections">
        {toast && (
          <div className="survey-banner survey-banner--success" role="status" data-testid="template-toast">
            <span>{toast}</span>
          </div>
        )}

        {errorMessage && (
          <div className="survey-banner survey-banner--error" role="alert" data-testid="template-error">
            <span>{errorMessage}</span>
          </div>
        )}

        {isLoading && <p>Đang tải danh sách mẫu Excel khả dụng...</p>}

        {catalog && (
          <>
            {/* 1. Mẫu chung */}
            <section className="res-section" data-testid="template-general-section">
              <div className="res-section__head">
                <h2 className="res-section__title">Mẫu chung (mọi nhóm tài nguyên)</h2>
                <span className="res-badge res-badge--code">{catalog.general.columnCount} cột</span>
              </div>
              <div className="res-template-hero">
                <div className="res-template-hero__body">
                  <p style={{ margin: '0 0 0.45rem' }}>
                    Phù hợp khi cần nhập đồng thời nhiều nhóm tài nguyên khác nhau trong cùng một tệp bảng tính.
                  </p>
                  <p className="res-field__hint">
                    Gồm 5 trang tính: Hướng dẫn, Dữ liệu tài nguyên (dòng 1 là khoá cột, dòng 2 là nhãn tiếng Việt, nhập
                    từ dòng 3), Danh mục tham chiếu, Mô tả trường và Thông tin mẫu.
                  </p>
                </div>
                <button
                  type="button"
                  className="admin-btn--primary"
                  disabled={downloadingKey !== null}
                  data-testid="download-general-template-btn"
                  onClick={() => void runDownload('general', downloadGeneralTemplate)}
                >
                  {downloadingKey === 'general' ? 'Đang tạo tệp...' : 'Tải mẫu Excel'}
                </button>
              </div>
            </section>

            {/* 2. 6 mẫu theo nhóm */}
            <section className="res-section" data-testid="template-groups-section">
              <div className="res-section__head">
                <h2 className="res-section__title">Mẫu theo 6 nhóm tài nguyên</h2>
              </div>
              <p className="res-field__hint" style={{ marginBottom: '0.85rem' }}>
                Mỗi mẫu điền sẵn nhóm tài nguyên và bổ sung đầy đủ các cột thuộc tính chuyên ngành tương ứng.
              </p>

              <div className="res-template-grid">
                {catalog.groups.map((grp) => (
                  <article
                    key={grp.group}
                    className="res-template-card"
                    data-template-group={grp.group}
                  >
                    <div className="res-template-card__head">
                      <h3 className="res-template-card__title">{RESOURCE_GROUP_LABELS[grp.group]}</h3>
                      <span className="res-badge res-badge--readonly">
                        {grp.columnCount} cột
                        {grp.attributeColumnCount > 0 ? ` (${grp.attributeColumnCount} chuyên ngành)` : ''}
                      </span>
                    </div>
                    <p className="res-template-card__desc">{GROUP_TEMPLATE_DESCRIPTIONS[grp.group]}</p>
                    <div className="res-template-card__actions">
                      <button
                        type="button"
                        className="admin-btn--primary"
                        disabled={downloadingKey !== null}
                        data-testid={`download-group-template-${grp.group}`}
                        onClick={() =>
                          void runDownload(`group:${grp.group}`, () => downloadGroupTemplate(grp.group))
                        }
                      >
                        {downloadingKey === `group:${grp.group}` ? 'Đang tạo tệp...' : 'Tải mẫu Excel'}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </section>

            {/* 3. Mẫu theo từng danh mục lá chọn được */}
            <section className="res-section" data-testid="template-categories-section">
              <div className="res-section__head">
                <h2 className="res-section__title">
                  Mẫu theo danh mục tài nguyên ({catalog.categories.length} mục lá đang hoạt động)
                </h2>
              </div>
              <p className="res-field__hint" style={{ marginBottom: '0.75rem' }}>
                Chỉ hỗ trợ tải mẫu cho các mục lá đang hoạt động (mục cha hoặc danh mục ngừng sử dụng không có mẫu
                riêng). Mẫu tự động cố định danh mục chính và nhóm tài nguyên tương ứng.
              </p>

              <div className="res-filters__search-row" style={{ marginBottom: '0.85rem' }}>
                <label htmlFor="template-cat-search" className="survey-sr-only">
                  Tìm danh mục lá theo mã hoặc tên (không cần dấu)
                </label>
                <input
                  id="template-cat-search"
                  type="search"
                  className="survey-input res-filters__search-input"
                  placeholder="Tìm danh mục lá (không cần dấu, ví dụ: ton giao, gom, cheo)..."
                  value={categorySearch}
                  onChange={(e) => setCategorySearch(e.target.value)}
                />
                {categorySearch && (
                  <button type="button" onClick={() => setCategorySearch('')}>
                    Xoá tìm
                  </button>
                )}
              </div>

              {filteredCategories.length === 0 ? (
                <p className="res-field__hint">Không tìm thấy danh mục lá nào khớp với từ khoá tìm kiếm.</p>
              ) : (
                <div className="res-cat-template-list" data-testid="template-category-list">
                  {filteredCategories.map((cat) => (
                    <div
                      key={cat.code}
                      className="res-cat-template-row"
                      data-template-category={cat.code}
                    >
                      <div className="res-cat-template-row__info">
                        <div className="res-cat-template-row__head">
                          <span className="res-badge res-badge--code">{cat.code}</span>
                          <strong>{cat.name}</strong>
                          <span className="res-badge res-badge--origin">
                            {RESOURCE_GROUP_LABELS[cat.derivedGroup]}
                          </span>
                          {cat.origin === 'admin' && (
                            <span className="res-badge res-badge--readonly">Quản trị thêm</span>
                          )}
                        </div>
                        <div className="res-cat-template-row__path">{cat.path.join(' › ')}</div>
                      </div>
                      <button
                        type="button"
                        disabled={downloadingKey !== null}
                        data-testid={`download-category-template-${cat.code}`}
                        onClick={() =>
                          void runDownload(`cat:${cat.code}`, () => downloadCategoryTemplate(cat.code))
                        }
                      >
                        {downloadingKey === `cat:${cat.code}` ? 'Đang tạo...' : 'Tải mẫu Excel'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 4. Mẫu dữ liệu giả lập để thử nhập */}
            <section className="res-section" data-testid="template-sample-section">
              <div className="res-section__head">
                <h2 className="res-section__title">Tải mẫu dữ liệu giả lập để thử nhập</h2>
              </div>
              <p className="res-field__hint" style={{ marginBottom: '0.85rem' }}>
                Sinh tự động từ 1 đến 200 dòng dữ liệu giả lập hợp lệ (dùng làng và danh mục thật trong hệ thống, tên có
                tiền tố &ldquo;[Mẫu]&rdquo;) để kiểm thử quy trình tải lên và kiểm tra nhập liệu.
              </p>

              <div className="res-sample-row">
                <div className="res-filter-field">
                  <label htmlFor="sample-rows-input">Số dòng dữ liệu (1–200)</label>
                  <input
                    id="sample-rows-input"
                    type="number"
                    min={1}
                    max={200}
                    className="survey-input"
                    value={sampleRowsInput}
                    onChange={(e) => setSampleRowsInput(e.target.value)}
                  />
                </div>
                <div className="res-filter-field">
                  <label htmlFor="sample-group-select">Nhóm tài nguyên (tuỳ chọn)</label>
                  <select
                    id="sample-group-select"
                    className="survey-select"
                    value={sampleGroup}
                    onChange={(e) => setSampleGroup(e.target.value as ResourceGroup | '')}
                  >
                    <option value="">Mẫu chung (nhiều nhóm)</option>
                    {ALL_RESOURCE_GROUPS.map((g) => (
                      <option key={g} value={g}>
                        {RESOURCE_GROUP_LABELS[g]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="res-sample-row__action">
                  <button
                    type="button"
                    className="admin-btn--primary"
                    disabled={downloadingKey !== null}
                    data-testid="download-sample-template-btn"
                    onClick={handleDownloadSample}
                  >
                    {downloadingKey === 'sample' ? 'Đang tạo tệp...' : 'Tải mẫu Excel'}
                  </button>
                </div>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
