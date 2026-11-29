import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AdminNav } from '../components/AdminNav';
import { DuplicateWarningsPanel } from '../components/resources/DuplicateWarningsPanel';
import { ResourceAdminGate } from '../components/resources/ResourceAdminGate';
import { GeoPointPicker } from '../components/survey/GeoPointPicker';
import { fetchSites, fetchVillages } from '../lib/api';
import {
  ALL_RESOURCE_GROUPS,
  createResource,
  findDuplicateResources,
  formatResourceErrorMessage,
  isUnauthorizedError,
  RESOURCE_GROUP_LABELS,
  type DuplicateWarningDto,
  type ResourceGroup,
} from '../lib/resourceApi';
import type { GeoPointValue } from '../lib/surveyTypes';
import type { Village } from '../types';

function isGeoPointValue(val: unknown): val is GeoPointValue {
  return (
    typeof val === 'object' &&
    val !== null &&
    !Array.isArray(val) &&
    typeof (val as GeoPointValue).lat === 'number' &&
    typeof (val as GeoPointValue).lng === 'number'
  );
}

export function AdminResourceCreatePage() {
  return (
    <ResourceAdminGate title="Thêm tài nguyên du lịch mới" requiredPermission="resource.C">
      {({ onUnauthorized }) => <AdminResourceCreateContent onUnauthorized={onUnauthorized} />}
    </ResourceAdminGate>
  );
}

function AdminResourceCreateContent({ onUnauthorized }: { onUnauthorized: () => void }) {
  const navigate = useNavigate();

  const [villages, setVillages] = useState<Village[]>([]);
  const [villageId, setVillageId] = useState('');
  const [resourceGroup, setResourceGroup] = useState<ResourceGroup>('kien_truc');
  const [name, setName] = useState('');
  const [shortDescription, setShortDescription] = useState('');
  const [description, setDescription] = useState('');
  const [addressText, setAddressText] = useState('');
  const [position, setPosition] = useState<GeoPointValue | undefined>(undefined);
  const [sourceName, setSourceName] = useState('');
  const [externalRef, setExternalRef] = useState('');
  const [sourceNote, setSourceNote] = useState('');

  const [defaultMapCenter, setDefaultMapCenter] = useState<GeoPointValue | undefined>(undefined);
  const [duplicateWarnings, setDuplicateWarnings] = useState<DuplicateWarningDto[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchVillages()
      .then((list) => {
        if (cancelled) return;
        setVillages(list);
        if (list.length > 0) {
          setVillageId((prev) => prev || list[0].id);
        }
      })
      .catch(() => {
        // Keep empty list; form validation guides user
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedVillage = useMemo(
    () => villages.find((v) => v.id === villageId) ?? null,
    [villages, villageId],
  );

  // Recenter map to selected village's first site
  useEffect(() => {
    if (!selectedVillage?.slug) return;
    let cancelled = false;
    fetchSites(selectedVillage.slug)
      .then((sites) => {
        if (cancelled || sites.length === 0) return;
        const [lat, lng] = sites[0].position;
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          setDefaultMapCenter({ lat, lng });
        }
      })
      .catch(() => {
        // Fallback center in GeoPointPicker
      });
    return () => {
      cancelled = true;
    };
  }, [selectedVillage?.slug]);

  // Live non-blocking duplicate check (debounced 350ms)
  useEffect(() => {
    const trimmedName = name.trim();
    const hasCoords = position !== undefined;
    if ((!trimmedName || !villageId) && !hasCoords) {
      setDuplicateWarnings([]);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void findDuplicateResources({
        name: trimmedName || undefined,
        village: villageId || undefined,
        lat: position?.lat ?? null,
        lng: position?.lng ?? null,
      })
        .then((warnings) => {
          if (!cancelled) {
            setDuplicateWarnings(warnings);
          }
        })
        .catch((error) => {
          if (!cancelled && isUnauthorizedError(error)) {
            onUnauthorized();
          }
        });
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [name, villageId, position?.lat, position?.lng, onUnauthorized]);

  const isOutsideRedRiverDelta =
    position !== undefined &&
    (position.lat < 19.8 || position.lat > 21.8 || position.lng < 105.0 || position.lng > 107.2);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setErrorMessage(null);

    if (!villageId) {
      setErrorMessage('Vui lòng chọn làng.');
      return;
    }
    if (!name.trim()) {
      setErrorMessage('Vui lòng nhập tên tài nguyên.');
      return;
    }

    setIsSubmitting(true);
    try {
      const created = await createResource({
        villageId,
        resourceGroup,
        name: name.trim(),
        shortDescription: shortDescription.trim() || null,
        description: description.trim() || null,
        addressText: addressText.trim() || null,
        positionLat: position?.lat ?? null,
        positionLng: position?.lng ?? null,
        sourceName: sourceName.trim() || null,
        externalRef: externalRef.trim() || null,
        sourceNote: sourceNote.trim() || null,
      });
      navigate(`/admin/resources/${created.id}`, {
        state: { toast: 'Đã tạo hồ sơ tài nguyên du lịch mới.' },
      });
    } catch (error) {
      if (isUnauthorizedError(error)) {
        onUnauthorized();
        return;
      }
      setErrorMessage(formatResourceErrorMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="admin-import survey-page res-page">
      <header className="admin-import__header">
        <div className="res-breadcrumb">
          <Link to="/admin/resources">Quản lý tài nguyên</Link>
          <span aria-hidden="true">/</span>
          <span>Thêm mới</span>
        </div>
        <h1>Thêm tài nguyên du lịch mới</h1>
        <p>
          Tạo mới một hồ sơ tài nguyên du lịch độc lập ở trạng thái Hồ sơ mới. Bạn có thể bổ sung danh mục, thông tin
          chuyên ngành và ảnh minh chứng ngay sau khi lưu.
        </p>
        <AdminNav current="/admin/resources" />
      </header>

      <form onSubmit={(e) => void handleSubmit(e)} className="res-detail-sections" noValidate>
        {errorMessage && (
          <div className="survey-banner survey-banner--error" role="alert">
            <span>{errorMessage}</span>
          </div>
        )}

        <DuplicateWarningsPanel
          warnings={duplicateWarnings}
          title="Cảnh báo trùng (vẫn cho phép tiếp tục nếu đây là tài nguyên khác)"
        />

        <section className="res-section">
          <div className="res-section__head">
            <h2 className="res-section__title">Thông tin chung</h2>
          </div>

          <div className="res-form-grid">
            <div className="res-field">
              <label className="res-field__label" htmlFor="create-village">
                Làng <span className="survey-field__required">*</span>
              </label>
              <select
                id="create-village"
                className="survey-select"
                value={villageId}
                disabled={isSubmitting}
                onChange={(e) => setVillageId(e.target.value)}
              >
                <option value="">— Chọn làng —</option>
                {villages.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="res-field">
              <label className="res-field__label" htmlFor="create-group">
                Nhóm tài nguyên <span className="survey-field__required">*</span>
              </label>
              <select
                id="create-group"
                className="survey-select"
                value={resourceGroup}
                disabled={isSubmitting}
                onChange={(e) => setResourceGroup(e.target.value as ResourceGroup)}
              >
                {ALL_RESOURCE_GROUPS.map((g) => (
                  <option key={g} value={g}>
                    {RESOURCE_GROUP_LABELS[g]}
                  </option>
                ))}
              </select>
            </div>

            <div className="res-field res-form-grid--full">
              <label className="res-field__label" htmlFor="create-name">
                Tên tài nguyên <span className="survey-field__required">*</span>
              </label>
              <input
                id="create-name"
                type="text"
                className="survey-input"
                maxLength={300}
                placeholder="Ví dụ: Đình làng Ước Lễ"
                value={name}
                disabled={isSubmitting}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="res-field res-form-grid--full">
              <label className="res-field__label" htmlFor="create-short-desc">
                Mô tả ngắn
              </label>
              <input
                id="create-short-desc"
                type="text"
                className="survey-input"
                maxLength={500}
                placeholder="Tóm tắt ngắn gọn đặc điểm nổi bật (tối đa 500 ký tự)"
                value={shortDescription}
                disabled={isSubmitting}
                onChange={(e) => setShortDescription(e.target.value)}
              />
            </div>

            <div className="res-field res-form-grid--full">
              <label className="res-field__label" htmlFor="create-desc">
                Mô tả chi tiết
              </label>
              <textarea
                id="create-desc"
                className="survey-textarea"
                rows={4}
                maxLength={20000}
                placeholder="Giới thiệu lịch sử, giá trị văn hoá hoặc đặc điểm nổi bật..."
                value={description}
                disabled={isSubmitting}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <div className="res-field res-form-grid--full">
              <label className="res-field__label" htmlFor="create-address">
                Địa chỉ
              </label>
              <input
                id="create-address"
                type="text"
                className="survey-input"
                maxLength={500}
                placeholder="Ví dụ: Thôn Ước Lễ, xã Dân Hoà, huyện Thanh Oai, Hà Nội"
                value={addressText}
                disabled={isSubmitting}
                onChange={(e) => setAddressText(e.target.value)}
              />
            </div>
          </div>
        </section>

        <section className="res-section">
          <div className="res-section__head">
            <h2 className="res-section__title">Vị trí trên bản đồ</h2>
          </div>

          {isOutsideRedRiverDelta && (
            <div className="res-dup-panel" role="status" style={{ marginBottom: '0.75rem' }}>
              Toạ độ đang chọn nằm ngoài khu vực Đồng bằng sông Hồng. Vui lòng kiểm tra lại nếu đây là tài nguyên thuộc
              khu vực nghiên cứu.
            </div>
          )}

          <GeoPointPicker
            id="create-resource-position"
            mode="single"
            value={position}
            defaultCenter={defaultMapCenter}
            disabled={isSubmitting}
            onChange={(nextVal) => setPosition(isGeoPointValue(nextVal) ? nextVal : undefined)}
          />
        </section>

        <section className="res-section">
          <div className="res-section__head">
            <h2 className="res-section__title">Nguồn dữ liệu (tuỳ chọn)</h2>
          </div>

          <div className="res-form-grid">
            <div className="res-field">
              <label className="res-field__label" htmlFor="create-source-name">
                Tên nguồn
              </label>
              <input
                id="create-source-name"
                type="text"
                className="survey-input"
                maxLength={200}
                placeholder="Ví dụ: Hồ sơ kiểm kê di tích địa phương"
                value={sourceName}
                disabled={isSubmitting}
                onChange={(e) => setSourceName(e.target.value)}
              />
            </div>

            <div className="res-field">
              <label className="res-field__label" htmlFor="create-external-ref">
                Mã tham chiếu ngoài
              </label>
              <input
                id="create-external-ref"
                type="text"
                className="survey-input"
                maxLength={200}
                placeholder="Ví dụ: SVH-2026-001"
                value={externalRef}
                disabled={isSubmitting}
                onChange={(e) => setExternalRef(e.target.value)}
              />
            </div>

            <div className="res-field res-form-grid--full">
              <label className="res-field__label" htmlFor="create-source-note">
                Ghi chú nguồn
              </label>
              <textarea
                id="create-source-note"
                className="survey-textarea"
                rows={2}
                maxLength={2000}
                placeholder="Ghi chú xuất xứ hoặc tài liệu đối chiếu..."
                value={sourceNote}
                disabled={isSubmitting}
                onChange={(e) => setSourceNote(e.target.value)}
              />
            </div>
          </div>

          <div className="res-section__actions">
            <button type="submit" className="admin-btn--primary" disabled={isSubmitting}>
              {isSubmitting ? 'Đang tạo hồ sơ...' : 'Tạo tài nguyên'}
            </button>
            <Link to="/admin/resources" className="res-secondary-link">
              Quay lại danh sách
            </Link>
          </div>
        </section>
      </form>
    </div>
  );
}
