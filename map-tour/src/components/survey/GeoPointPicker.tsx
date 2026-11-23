import { useEffect, useRef, useState } from 'react';
import { LngLatBounds, Map as MapLibreMap, Marker, NavigationControl, ScaleControl } from 'maplibre-gl';
import { createBasemapStyle } from '../../lib/map/basemap';
import type { GeoPointItemValue, GeoPointValue } from '../../lib/surveyTypes';

export interface GeoPointPickerProps {
  id: string;
  mode: 'single' | 'multi';
  value: unknown;
  defaultCenter?: GeoPointValue;
  maxItems?: number;
  disabled?: boolean;
  hasError?: boolean;
  describedBy?: string;
  onChange: (nextValue: unknown) => void;
}

const FALLBACK_CENTER: GeoPointValue = { lat: 21.0285, lng: 105.8542 };
const DEFAULT_MAX_POINTS = 50;
const LABEL_MAX_LENGTH = 200;

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function parseValidLat(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < -90 || parsed > 90) return null;
  return parsed;
}

function parseValidLng(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < -180 || parsed > 180) return null;
  return parsed;
}

function isGeoPoint(value: unknown): value is GeoPointValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.lat === 'number' &&
    Number.isFinite(rec.lat) &&
    typeof rec.lng === 'number' &&
    Number.isFinite(rec.lng)
  );
}

function normalizePoints(mode: 'single' | 'multi', value: unknown): GeoPointItemValue[] {
  if (mode === 'single') {
    return isGeoPoint(value) ? [{ lat: value.lat, lng: value.lng }] : [];
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter(isGeoPoint)
    .map((pt) => {
      const rec = pt as GeoPointItemValue;
      return typeof rec.label === 'string' && rec.label.length > 0
        ? { lat: rec.lat, lng: rec.lng, label: rec.label }
        : { lat: rec.lat, lng: rec.lng };
    });
}

function createPinElement(index: number | null): HTMLDivElement {
  const el = document.createElement('div');
  el.className = index !== null ? 'survey-geo-pin survey-geo-pin--numbered' : 'survey-geo-pin';
  if (index !== null) {
    el.textContent = String(index + 1);
  }
  return el;
}

export function GeoPointPicker({
  id,
  mode,
  value,
  defaultCenter,
  maxItems = DEFAULT_MAX_POINTS,
  disabled = false,
  hasError = false,
  describedBy,
  onChange,
}: GeoPointPickerProps) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef<Marker[]>([]);

  const points = normalizePoints(mode, value);
  const pointsRef = useRef<GeoPointItemValue[]>(points);
  pointsRef.current = points;

  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [mapWarning, setMapWarning] = useState<string | null>(null);
  const [geoStatus, setGeoStatus] = useState<string | null>(null);
  const [isLocating, setIsLocating] = useState(false);

  // Local text state for single-point manual lat/lng typing
  const [singleLatText, setSingleLatText] = useState<string>(() =>
    mode === 'single' && points[0] ? String(round6(points[0].lat)) : '',
  );
  const [singleLngText, setSingleLngText] = useState<string>(() =>
    mode === 'single' && points[0] ? String(round6(points[0].lng)) : '',
  );

  // Local text state for multi-point manual lat/lng typing
  const [multiTexts, setMultiTexts] = useState<Array<{ lat: string; lng: string }>>(() =>
    mode === 'multi'
      ? points.map((pt) => ({ lat: String(round6(pt.lat)), lng: String(round6(pt.lng)) }))
      : [],
  );
  const syncedMultiPointsRef = useRef<Array<{ lat: number; lng: number }>>(
    mode === 'multi' ? points.map((pt) => ({ lat: pt.lat, lng: pt.lng })) : [],
  );

  useEffect(() => {
    if (mode !== 'single') return;
    if (points[0]) {
      const nextLat = round6(points[0].lat);
      const nextLng = round6(points[0].lng);
      setSingleLatText((prev) =>
        prev.trim() !== '' && round6(Number(prev)) === nextLat ? prev : String(nextLat),
      );
      setSingleLngText((prev) =>
        prev.trim() !== '' && round6(Number(prev)) === nextLng ? prev : String(nextLng),
      );
    } else {
      setSingleLatText('');
      setSingleLngText('');
    }
  }, [mode, points[0]?.lat, points[0]?.lng]);

  // Initialize MapLibre map once
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;

    let map: MapLibreMap | null = null;
    setMapWarning(null);

    const initialPoints = pointsRef.current;
    const baseCenter = defaultCenter ?? FALLBACK_CENTER;
    const initialCenter: [number, number] =
      initialPoints.length > 0
        ? [initialPoints[0].lng, initialPoints[0].lat]
        : [baseCenter.lng, baseCenter.lat];
    const initialZoom = initialPoints.length > 0 ? 16 : defaultCenter ? 15 : 11;

    try {
      map = new MapLibreMap({
        container,
        style: createBasemapStyle(),
        center: initialCenter,
        zoom: initialZoom,
        attributionControl: { compact: true },
        zoomLevelsToOverscale: 6,
      });

      map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
      map.addControl(new ScaleControl({ unit: 'metric', maxWidth: 110 }), 'top-left');

      if (initialPoints.length >= 2) {
        const bounds = new LngLatBounds();
        for (const pt of initialPoints) {
          bounds.extend([pt.lng, pt.lat]);
        }
        map.fitBounds(bounds, { padding: 48, maxZoom: 17, duration: 0 });
      }

      map.on('error', () => {
        setMapWarning('Không tải được lớp bản đồ nền — bạn vẫn có thể bấm chọn hoặc nhập trực tiếp vĩ độ / kinh độ bên dưới.');
      });

      map.on('click', (event) => {
        if (disabledRef.current) return;
        const lat = round6(event.lngLat.lat);
        const lng = round6(event.lngLat.lng);
        setGeoStatus(null);

        if (mode === 'single') {
          onChangeRef.current({ lat, lng });
        } else {
          const current = pointsRef.current;
          if (current.length >= maxItems) {
            setGeoStatus(`Đã đạt giới hạn tối đa ${maxItems} điểm.`);
            return;
          }
          onChangeRef.current([...current, { lat, lng }]);
        }
      });

      mapRef.current = map;
    } catch {
      setMapWarning('Trình duyệt không khởi tạo được bản đồ — hãy nhập trực tiếp vĩ độ và kinh độ bên dưới.');
    }

    return () => {
      for (const marker of markersRef.current) {
        marker.remove();
      }
      markersRef.current = [];
      if (map) {
        map.remove();
      }
      mapRef.current = null;
    };
  }, [mode, maxItems]);

  // If village defaultCenter arrives asynchronously and no points exist yet, recenter without recreating map
  useEffect(() => {
    if (!defaultCenter || !mapRef.current || pointsRef.current.length > 0) return;
    mapRef.current.jumpTo({
      center: [defaultCenter.lng, defaultCenter.lat],
      zoom: 15,
    });
  }, [defaultCenter?.lat, defaultCenter?.lng]);

  // Sync markers whenever points or disabled changes
  const pointsSignature = points.map((p) => `${p.lat},${p.lng}`).join('|');

  useEffect(() => {
    if (mode !== 'multi') return;
    const currentPoints = pointsRef.current;
    const prevSynced = syncedMultiPointsRef.current;
    setMultiTexts((prev) =>
      currentPoints.map((pt, idx) => {
        const existing = prev[idx];
        const prevPt = prevSynced[idx];
        const nextLat = round6(pt.lat);
        const nextLng = round6(pt.lng);

        let latText: string;
        if (existing && prevPt && prevPt.lat === pt.lat) {
          latText = existing.lat;
        } else if (existing && existing.lat.trim() !== '' && round6(Number(existing.lat)) === nextLat) {
          latText = existing.lat;
        } else {
          latText = String(nextLat);
        }

        let lngText: string;
        if (existing && prevPt && prevPt.lng === pt.lng) {
          lngText = existing.lng;
        } else if (existing && existing.lng.trim() !== '' && round6(Number(existing.lng)) === nextLng) {
          lngText = existing.lng;
        } else {
          lngText = String(nextLng);
        }

        return { lat: latText, lng: lngText };
      }),
    );
    syncedMultiPointsRef.current = currentPoints.map((pt) => ({ lat: pt.lat, lng: pt.lng }));
  }, [mode, pointsSignature]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    for (const marker of markersRef.current) {
      marker.remove();
    }
    markersRef.current = [];

    const currentPoints = pointsRef.current;
    currentPoints.forEach((pt, idx) => {
      const marker = new Marker({
        element: createPinElement(mode === 'multi' ? idx : null),
        draggable: !disabled,
      })
        .setLngLat([pt.lng, pt.lat])
        .addTo(map);

      if (!disabled) {
        marker.on('dragend', () => {
          const pos = marker.getLngLat();
          const lat = round6(pos.lat);
          const lng = round6(pos.lng);
          if (mode === 'single') {
            onChangeRef.current({ lat, lng });
          } else {
            const next = pointsRef.current.map((item, i) => (i === idx ? { ...item, lat, lng } : item));
            onChangeRef.current(next);
          }
        });
      }

      markersRef.current.push(marker);
    });
  }, [pointsSignature, disabled, mode]);

  function handleUseCurrentLocation() {
    if (disabled) return;
    if (!navigator.geolocation) {
      setGeoStatus('Trình duyệt không hỗ trợ định vị GPS.');
      return;
    }
    if (mode === 'multi' && points.length >= maxItems) {
      setGeoStatus(`Đã đạt giới hạn tối đa ${maxItems} điểm.`);
      return;
    }
    setIsLocating(true);
    setGeoStatus(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setIsLocating(false);
        const lat = round6(pos.coords.latitude);
        const lng = round6(pos.coords.longitude);
        if (mode === 'single') {
          onChange({ lat, lng });
        } else {
          onChange([...points, { lat, lng }]);
        }
        mapRef.current?.flyTo({ center: [lng, lat], zoom: 16, duration: 400 });
      },
      (err) => {
        setIsLocating(false);
        if (err.code === err.PERMISSION_DENIED) {
          setGeoStatus('Trình duyệt từ chối quyền truy cập vị trí. Bạn có thể bấm trên bản đồ hoặc nhập tay toạ độ.');
        } else {
          setGeoStatus('Không xác định được vị trí hiện tại. Vui lòng thử lại hoặc nhập tay toạ độ.');
        }
      },
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  }

  function handleSingleManualChange(nextLatStr: string, nextLngStr: string) {
    setSingleLatText(nextLatStr);
    setSingleLngText(nextLngStr);
    if (nextLatStr.trim() === '' && nextLngStr.trim() === '') {
      onChange(undefined);
      return;
    }
    const lat = parseValidLat(nextLatStr);
    const lng = parseValidLng(nextLngStr);
    if (lat !== null && lng !== null) {
      const nextPt = { lat: round6(lat), lng: round6(lng) };
      onChange(nextPt);
      mapRef.current?.easeTo({ center: [nextPt.lng, nextPt.lat], duration: 250 });
    }
  }

  function handleAddManualPoint() {
    if (disabled || points.length >= maxItems) return;
    setGeoStatus(null);
    const center = mapRef.current?.getCenter();
    const seed = center
      ? { lat: round6(center.lat), lng: round6(center.lng) }
      : defaultCenter
        ? { lat: round6(defaultCenter.lat), lng: round6(defaultCenter.lng) }
        : FALLBACK_CENTER;
    onChange([...points, seed]);
  }

  function handleUpdateMultiPoint(index: number, patch: Partial<GeoPointItemValue>) {
    const next = points.map((item, idx) => {
      if (idx !== index) return item;
      const merged: GeoPointItemValue = { ...item, ...patch };
      if (!merged.label) {
        delete merged.label;
      }
      return merged;
    });
    onChange(next);
  }

  function handleMultiCoordChange(index: number, axis: 'lat' | 'lng', raw: string) {
    setMultiTexts((prev) =>
      points.map((pt, idx) => {
        const existing = prev[idx] ?? { lat: String(round6(pt.lat)), lng: String(round6(pt.lng)) };
        return idx === index ? { ...existing, [axis]: raw } : existing;
      }),
    );
    const parsed = axis === 'lat' ? parseValidLat(raw) : parseValidLng(raw);
    if (parsed !== null) {
      handleUpdateMultiPoint(index, axis === 'lat' ? { lat: round6(parsed) } : { lng: round6(parsed) });
    }
  }

  function handleRemoveMultiPoint(index: number) {
    setMultiTexts((prev) =>
      points
        .map((pt, idx) => prev[idx] ?? { lat: String(round6(pt.lat)), lng: String(round6(pt.lng)) })
        .filter((_, idx) => idx !== index),
    );
    syncedMultiPointsRef.current = syncedMultiPointsRef.current.filter((_, idx) => idx !== index);
    const next = points.filter((_, idx) => idx !== index);
    onChange(next.length > 0 ? next : undefined);
  }

  const singleHasAnyText = singleLatText.trim() !== '' || singleLngText.trim() !== '';
  const singleLatInvalid = singleHasAnyText && parseValidLat(singleLatText) === null;
  const singleLngInvalid = singleHasAnyText && parseValidLng(singleLngText) === null;

  return (
    <div className="survey-geo" aria-describedby={describedBy}>
      <div className="survey-geo__map-wrap">
        <div
          ref={mapContainerRef}
          className="survey-geo__map"
          aria-label={mode === 'single' ? 'Bản đồ chọn một vị trí' : 'Bản đồ chọn nhiều vị trí'}
        />
        {!disabled && (
          <p className="survey-geo__hint">
            {mode === 'single'
              ? 'Bấm lên bản đồ để đặt điểm, kéo ghim để điều chỉnh hoặc nhập tay toạ độ bên dưới.'
              : `Bấm lên bản đồ để thêm điểm (tối đa ${maxItems} điểm), kéo ghim để chỉnh vị trí hoặc nhập tay bên dưới.`}
          </p>
        )}
      </div>

      {mapWarning && (
        <p className="survey-geo__warning" role="status">
          {mapWarning}
        </p>
      )}

      <div className="survey-geo__toolbar">
        {!disabled && (
          <button type="button" onClick={handleUseCurrentLocation} disabled={isLocating}>
            {isLocating ? 'Đang lấy vị trí...' : 'Dùng vị trí hiện tại'}
          </button>
        )}
        {mode === 'single' && points.length > 0 && !disabled && (
          <button
            type="button"
            className="admin-btn--danger"
            onClick={() => {
              setSingleLatText('');
              setSingleLngText('');
              onChange(undefined);
            }}
          >
            Xoá vị trí
          </button>
        )}
        {mode === 'multi' && (
          <>
            {!disabled && (
              <button type="button" onClick={handleAddManualPoint} disabled={points.length >= maxItems}>
                + Thêm điểm thủ công
              </button>
            )}
            <span className="survey-geo__count">
              Đã chọn {points.length}/{maxItems} điểm
            </span>
          </>
        )}
      </div>

      {geoStatus && (
        <p className="survey-field__error" role="status">
          {geoStatus}
        </p>
      )}

      {mode === 'single' ? (
        <div className="survey-geo__coords-row">
          <div className="survey-geo__coord-input">
            <label htmlFor={id}>Vĩ độ</label>
            <input
              id={id}
              type="number"
              className="survey-input"
              step="0.000001"
              min={-90}
              max={90}
              placeholder="Ví dụ: 20.825909"
              value={singleLatText}
              disabled={disabled}
              aria-invalid={hasError || singleLatInvalid}
              aria-describedby={describedBy}
              onChange={(e) => handleSingleManualChange(e.target.value, singleLngText)}
            />
            {singleLatInvalid && (
              <span className="survey-field__error" role="alert">
                Nhập vĩ độ -90..90
              </span>
            )}
          </div>
          <div className="survey-geo__coord-input">
            <label htmlFor={`${id}-lng`}>Kinh độ</label>
            <input
              id={`${id}-lng`}
              type="number"
              className="survey-input"
              step="0.000001"
              min={-180}
              max={180}
              placeholder="Ví dụ: 105.810058"
              value={singleLngText}
              disabled={disabled}
              aria-invalid={hasError || singleLngInvalid}
              aria-describedby={describedBy}
              onChange={(e) => handleSingleManualChange(singleLatText, e.target.value)}
            />
            {singleLngInvalid && (
              <span className="survey-field__error" role="alert">
                Nhập kinh độ -180..180
              </span>
            )}
          </div>
        </div>
      ) : (
        <div id={id} tabIndex={-1} className="survey-geo__list">
          {points.length === 0 && (
            <p className="survey-field__muted">Chưa có điểm nào. Bấm trên bản đồ hoặc nhấn &ldquo;+ Thêm điểm thủ công&rdquo;.</p>
          )}
          {points.map((pt, idx) => {
            const rowText = multiTexts[idx] ?? {
              lat: String(round6(pt.lat)),
              lng: String(round6(pt.lng)),
            };
            const latInvalid = parseValidLat(rowText.lat) === null;
            const lngInvalid = parseValidLng(rowText.lng) === null;

            return (
              <div key={idx} className="survey-geo__point-row">
                <span className="survey-geo__point-index" aria-label={`Điểm số ${idx + 1}`}>
                  #{idx + 1}
                </span>
                <div className="survey-geo__coord-input">
                  <label htmlFor={`${id}-lat-${idx}`}>Vĩ độ</label>
                  <input
                    id={`${id}-lat-${idx}`}
                    type="number"
                    className="survey-input"
                    step="0.000001"
                    min={-90}
                    max={90}
                    value={rowText.lat}
                    disabled={disabled}
                    aria-invalid={latInvalid}
                    onChange={(e) => handleMultiCoordChange(idx, 'lat', e.target.value)}
                  />
                  {latInvalid && (
                    <span className="survey-field__error" role="alert">
                      Nhập vĩ độ -90..90
                    </span>
                  )}
                </div>
                <div className="survey-geo__coord-input">
                  <label htmlFor={`${id}-lng-${idx}`}>Kinh độ</label>
                  <input
                    id={`${id}-lng-${idx}`}
                    type="number"
                    className="survey-input"
                    step="0.000001"
                    min={-180}
                    max={180}
                    value={rowText.lng}
                    disabled={disabled}
                    aria-invalid={lngInvalid}
                    onChange={(e) => handleMultiCoordChange(idx, 'lng', e.target.value)}
                  />
                  {lngInvalid && (
                    <span className="survey-field__error" role="alert">
                      Nhập kinh độ -180..180
                    </span>
                  )}
                </div>
                <div className="survey-geo__label-input">
                  <label htmlFor={`${id}-label-${idx}`}>Nhãn điểm (tuỳ chọn)</label>
                  <input
                    id={`${id}-label-${idx}`}
                    type="text"
                    className="survey-input"
                    maxLength={LABEL_MAX_LENGTH}
                    placeholder="Ví dụ: Cây đa đầu làng"
                    value={pt.label ?? ''}
                    disabled={disabled}
                    onChange={(e) => handleUpdateMultiPoint(idx, { label: e.target.value })}
                  />
                </div>
                {!disabled && (
                  <button
                    type="button"
                    className="admin-btn--danger survey-geo__remove-btn"
                    onClick={() => handleRemoveMultiPoint(idx)}
                  >
                    Xoá
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
