import { useEffect, useRef, useState } from 'react';
import { LngLatBounds, Map as MapLibreMap, Marker, NavigationControl, ScaleControl } from 'maplibre-gl';
import type { PublicGeoJsonFeature } from '../../lib/heritageWorksApi';
import { createBasemapStyle } from '../../lib/map/basemap';
import { BlockErrorState } from './StateBlocks';

export interface WorkMapProps {
  features: PublicGeoJsonFeature[];
  workTitle: string;
}

function collectBounds(features: PublicGeoJsonFeature[]): LngLatBounds {
  const bounds = new LngLatBounds();
  for (const feat of features) {
    if (feat.geometry.type === 'Point') {
      bounds.extend(feat.geometry.coordinates);
    } else if (feat.geometry.type === 'Polygon') {
      for (const ring of feat.geometry.coordinates) {
        for (const coord of ring) {
          bounds.extend(coord);
        }
      }
    }
  }
  return bounds;
}

/**
 * Block 7: MapLibre map rendered strictly from verified + public GeoJSON features.
 * Never rendered when `features.length === 0` (T20 — never invents coordinates).
 */
export function WorkMap({ features, workTitle }: WorkMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [mapError, setMapError] = useState(false);

  const featureKey = features.map((f) => f.id).join(',');

  useEffect(() => {
    if (!containerRef.current || features.length === 0) return;
    let disposed = false;
    setMapError(false);

    const bounds = collectBounds(features);
    let map: MapLibreMap;
    try {
      map = new MapLibreMap({
        container: containerRef.current,
        style: createBasemapStyle(),
        attributionControl: { compact: true },
        bounds,
        fitBoundsOptions: { padding: 48, maxZoom: 17, duration: 0 },
      });

      map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
      map.addControl(new ScaleControl({ unit: 'metric', maxWidth: 120 }), 'bottom-left');

      map.on('load', () => {
        if (disposed) return;

        const polygonFeatures = features.filter((f) => f.geometry.type === 'Polygon');
        if (polygonFeatures.length > 0) {
          map.addSource('work-geo-polygons', {
            type: 'geojson',
            data: {
              type: 'FeatureCollection',
              features: polygonFeatures,
            },
          });
          map.addLayer({
            id: 'work-geo-polygons-fill',
            type: 'fill',
            source: 'work-geo-polygons',
            paint: {
              'fill-color': '#610000',
              'fill-opacity': 0.18,
            },
          });
          map.addLayer({
            id: 'work-geo-polygons-line',
            type: 'line',
            source: 'work-geo-polygons',
            paint: {
              'line-color': '#610000',
              'line-width': 2,
            },
          });
        }

        for (const feat of features) {
          if (feat.geometry.type === 'Point') {
            new Marker({ color: '#610000' }).setLngLat(feat.geometry.coordinates).addTo(map);
          }
        }
      });

      map.on('error', () => {
        if (!disposed) {
          setMapError(true);
        }
      });
    } catch {
      setMapError(true);
      return;
    }

    return () => {
      disposed = true;
      map?.remove();
    };
  }, [featureKey, features]);

  if (features.length === 0) {
    return null;
  }

  const sources = [...new Set(features.map((f) => f.properties.source).filter(Boolean))];

  return (
    <div data-testid="work-map">
      {mapError ? (
        <BlockErrorState message="Không thể hiển thị bản đồ nền lúc này." />
      ) : (
        <div
          ref={containerRef}
          className="work-map__canvas"
          role="region"
          aria-label={`Bản đồ vị trí xác minh của ${workTitle}`}
        />
      )}
      <div className="work-map__meta">
        <span>
          Tọa độ đã xác minh ({features.length} điểm/vùng)
          {sources.length > 0 ? ` · Nguồn: ${sources.join('; ')}` : ''}
        </span>
      </div>
    </div>
  );
}
