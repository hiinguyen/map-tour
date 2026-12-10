import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  BlockEmptyState,
  BlockErrorState,
  BlockLoadingSkeleton,
  BlockRestrictedState,
  DrawingViewer,
  Hero,
  ImageViewer,
  MediaGallery,
  MetadataPanel,
  NarrativeBlock,
  QuickActions,
  RelatedWorks,
  SectionNavigator,
  WorkPanoramaSheet,
} from '../components/works';
import { useVillage } from '../context/VillageContext';
import {
  fetchPublicHeritageResource,
  fetchPublicWorkMap,
  fetchPublicWorkMedia,
  fetchPublicWorkSections,
  fetchVillagePublishedWorks,
  WorkApiError,
  type PublicGeoJsonFeature,
  type PublicHeritageResourceDetail,
  type PublicSectionNode,
  type PublicVillageWorkCard,
  type PublicWorkMediaItem,
} from '../lib/heritageWorksApi';
import { villageHeritagePath, villageHomePath } from '../routes';
import '../styles/work-profile.css';

const LazyWorkMap = lazy(() =>
  import('../components/works/WorkMap').then((m) => ({ default: m.WorkMap })),
);

function flattenSectionTree(nodes: PublicSectionNode[]): PublicSectionNode[] {
  const out: PublicSectionNode[] = [];
  const walk = (list: PublicSectionNode[]) => {
    for (const n of list) {
      out.push(n);
      if (n.children.length > 0) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

export function WorkProfilePage() {
  const { villageSlug = '', workId = '' } = useParams<{ villageSlug: string; workId: string }>();
  const { village } = useVillage();

  const [reloadNonce, setReloadNonce] = useState(0);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [pageError, setPageError] = useState<{ message: string; requestId: string | null } | null>(
    null,
  );

  const [resourceDetail, setResourceDetail] = useState<PublicHeritageResourceDetail | null>(null);
  const [workCard, setWorkCard] = useState<PublicVillageWorkCard | null>(null);
  const [villageWorks, setVillageWorks] = useState<PublicVillageWorkCard[]>([]);
  const [sections, setSections] = useState<PublicSectionNode[]>([]);
  const [mediaItems, setMediaItems] = useState<PublicWorkMediaItem[]>([]);
  const [mapFeatures, setMapFeatures] = useState<PublicGeoJsonFeature[]>([]);
  const [mediaError, setMediaError] = useState<{ message: string; requestId: string | null } | null>(
    null,
  );
  const [mapError, setMapError] = useState<{ message: string; requestId: string | null } | null>(
    null,
  );

  const [activeSectionId, setActiveSectionId] = useState<string | null>(null);
  const [imageViewerState, setImageViewerState] = useState<{
    items: PublicWorkMediaItem[];
    index: number;
    sectionTitle?: string;
    returnFocusEl: HTMLElement | null;
  } | null>(null);
  const [drawingViewerState, setDrawingViewerState] = useState<{
    item: PublicWorkMediaItem;
    sectionTitle?: string;
    returnFocusEl: HTMLElement | null;
  } | null>(null);
  const [panoramaSheetState, setPanoramaSheetState] = useState<{
    initialIndex: number;
    returnFocusEl: HTMLElement | null;
  } | null>(null);

  const mapBlockRef = useRef<HTMLElement>(null);
  const audioAnchorRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    async function loadWork() {
      setLoading(true);
      setNotFound(false);
      setPageError(null);
      setMediaError(null);
      setMapError(null);
      setResourceDetail(null);
      setWorkCard(null);
      setSections([]);
      setMediaItems([]);
      setMapFeatures([]);

      try {
        const [secRes, mediaRes, mapRes, listRes] = await Promise.allSettled([
          fetchPublicWorkSections(workId, controller.signal),
          fetchPublicWorkMedia(workId, { signal: controller.signal }),
          fetchPublicWorkMap(workId, controller.signal),
          villageSlug
            ? fetchVillagePublishedWorks(villageSlug, { limit: 100, signal: controller.signal })
            : Promise.resolve({ items: [], nextCursor: null }),
        ]);

        if (cancelled) return;

        // Core gate: sections endpoint determines whether this published work exists
        if (secRes.status === 'rejected') {
          const err = secRes.reason;
          if ((err as { name?: string })?.name === 'AbortError') return;
          if (err instanceof WorkApiError && err.status === 404) {
            setNotFound(true);
            setLoading(false);
            return;
          }
          setPageError({
            message:
              err instanceof WorkApiError ? err.message : 'Không tải được hồ sơ công trình.',
            requestId: err instanceof WorkApiError ? err.requestId : null,
          });
          setLoading(false);
          return;
        }

        const loadedSections = secRes.value.items;
        setSections(loadedSections);

        const navSections = loadedSections.filter((s) => s.type !== 'general_intro');
        const firstTab = navSections[0] ?? loadedSections[0] ?? null;
        setActiveSectionId(firstTab?.id ?? null);

        if (mediaRes.status === 'fulfilled') {
          setMediaItems(mediaRes.value.items);
        } else if ((mediaRes.reason as { name?: string })?.name !== 'AbortError') {
          const err = mediaRes.reason;
          setMediaError({
            message: err instanceof WorkApiError ? err.message : 'Không tải được album tư liệu.',
            requestId: err instanceof WorkApiError ? err.requestId : null,
          });
        }

        if (mapRes.status === 'fulfilled') {
          setMapFeatures(mapRes.value.features);
        } else if ((mapRes.reason as { name?: string })?.name !== 'AbortError') {
          const err = mapRes.reason;
          setMapError({
            message: err instanceof WorkApiError ? err.message : 'Không tải được dữ liệu bản đồ.',
            requestId: err instanceof WorkApiError ? err.requestId : null,
          });
        }

        if (listRes.status === 'fulfilled') {
          setVillageWorks(listRes.value.items);
          const matched = listRes.value.items.find((c) => c.workId === workId) ?? null;
          setWorkCard(matched);

          if (matched?.resourceId) {
            try {
              const detail = await fetchPublicHeritageResource(
                matched.resourceId,
                controller.signal,
              );
              if (!cancelled) {
                setResourceDetail(detail);
              }
            } catch {
              // Fall back gracefully to village card data if detail request transiently fails
            }
          }
        }

        setLoading(false);
      } catch (err) {
        if (cancelled || (err as { name?: string })?.name === 'AbortError') return;
        setPageError({
          message: err instanceof WorkApiError ? err.message : 'Không tải được hồ sơ công trình.',
          requestId: err instanceof WorkApiError ? err.requestId : null,
        });
        setLoading(false);
      }
    }

    void loadWork();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [villageSlug, workId, reloadNonce]);

  const flatSections = useMemo(() => flattenSectionTree(sections), [sections]);

  const introSection = useMemo(
    () => sections.find((s) => s.type === 'general_intro') ?? null,
    [sections],
  );

  const navSections = useMemo(() => {
    const nonIntro = sections.filter((s) => s.type !== 'general_intro');
    return nonIntro.length > 0 ? nonIntro : sections;
  }, [sections]);

  const detailSections = useMemo(
    () => flatSections.filter((s) => Boolean(s.partType) || s.type === 'detail'),
    [flatSections],
  );

  const mediaBySectionId = useMemo(() => {
    const map = new Map<string, PublicWorkMediaItem[]>();
    for (const item of mediaItems) {
      const arr = map.get(item.sectionId) ?? [];
      arr.push(item);
      map.set(item.sectionId, arr);
    }
    return map;
  }, [mediaItems]);

  const panoramaScenes = useMemo(
    () =>
      mediaItems.filter(
        (item) => item.role === 'panorama' || item.media.type === 'PANORAMA_360',
      ),
    [mediaItems],
  );

  const hasAudio = useMemo(
    () => flatSections.some((s) => Boolean(s.narrative?.audio || s.narrative?.video)),
    [flatSections],
  );

  const coverLink = useMemo(
    () => mediaItems.find((m) => m.role === 'cover') ?? null,
    [mediaItems],
  );

  const heroCover = workCard?.cover ?? coverLink?.media ?? null;
  const heroCoverCaption = coverLink?.caption ?? null;

  const introMedia = useMemo(() => {
    if (!introSection) return [];
    const ids = [introSection.id, ...flattenSectionTree(introSection.children).map((c) => c.id)];
    const out: PublicWorkMediaItem[] = [];
    for (const sid of ids) {
      const list = mediaBySectionId.get(sid);
      if (list) out.push(...list);
    }
    return out;
  }, [introSection, mediaBySectionId]);

  const workTitle =
    resourceDetail?.title ?? workCard?.title ?? introSection?.title ?? 'Hồ sơ công trình kiến trúc';
  const villageName = resourceDetail?.village.name ?? village?.name ?? villageSlug;
  const workType = workCard?.workType ?? 'kien_truc';
  const summary = resourceDetail?.summary ?? workCard?.shortDescription ?? null;

  const handleOpenImage = useCallback(
    (items: PublicWorkMediaItem[], index: number, triggerEl: HTMLElement | null) => {
      setImageViewerState({ items, index, returnFocusEl: triggerEl });
    },
    [],
  );

  const handleOpenDrawing = useCallback(
    (item: PublicWorkMediaItem, triggerEl: HTMLElement | null) => {
      setDrawingViewerState({ item, returnFocusEl: triggerEl });
    },
    [],
  );

  const handleOpenPanoramaFromGallery = useCallback(
    (item: PublicWorkMediaItem, triggerEl: HTMLElement | null) => {
      const idx = panoramaScenes.findIndex((s) => s.linkId === item.linkId);
      setPanoramaSheetState({
        initialIndex: Math.max(0, idx),
        returnFocusEl: triggerEl,
      });
    },
    [panoramaScenes],
  );

  const handleRetry = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  if (loading) {
    return (
      <article className="work-profile">
        <div className="work-profile__shell">
          <div className="work-section-block">
            <BlockLoadingSkeleton hero lines={4} />
          </div>
        </div>
      </article>
    );
  }

  if (notFound) {
    return (
      <article className="work-profile">
        <div className="work-profile__shell">
          <div className="work-not-found" data-testid="work-not-found">
            <h1>Không tìm thấy hồ sơ công trình</h1>
            <p>
              Hồ sơ công trình này chưa được công bố công khai hoặc đường dẫn không còn tồn tại.
            </p>
            <Link to={villageHeritagePath(villageSlug)} className="work-btn work-btn--primary">
              ← Về danh sách di sản của làng
            </Link>
          </div>
        </div>
      </article>
    );
  }

  if (pageError) {
    return (
      <article className="work-profile">
        <div className="work-profile__shell">
          <div className="work-section-block">
            <BlockErrorState
              message={pageError.message}
              requestId={pageError.requestId}
              onRetry={handleRetry}
            />
          </div>
        </div>
      </article>
    );
  }

  return (
    <article className="work-profile" data-testid="work-profile-page">
      <div className="work-profile__shell">
        <nav className="work-profile__breadcrumb" aria-label="Đường dẫn trang">
          <Link to={villageHomePath(villageSlug)}>{villageName}</Link>
          <span aria-hidden="true">/</span>
          <Link to={villageHeritagePath(villageSlug)}>Di sản</Link>
          <span aria-hidden="true">/</span>
          <span aria-current="page">{workTitle}</span>
        </nav>

        {/* Block 1: Hero */}
        <Hero
          title={workTitle}
          villageName={villageName}
          workType={workType}
          summary={summary}
          cover={heroCover}
          coverCaption={heroCoverCaption}
          revision={resourceDetail?.revision ?? null}
        />

        {/* Block 2: Quick Actions (rendered only when verified data exists — T18, T20) */}
        <QuickActions
          hasMap={mapFeatures.length > 0}
          hasPanorama={panoramaScenes.length > 0}
          hasAudio={hasAudio}
          onJumpToMap={() => mapBlockRef.current?.scrollIntoView({ behavior: 'smooth' })}
          onOpenPanorama={(triggerEl) =>
            setPanoramaSheetState({ initialIndex: 0, returnFocusEl: triggerEl })
          }
          onJumpToAudio={() => audioAnchorRef.current?.scrollIntoView({ behavior: 'smooth' })}
        />

        {/* Block 3: General Intro (section GT) */}
        {introSection && (
          <section
            ref={audioAnchorRef}
            className="work-section-block"
            aria-labelledby="work-intro-heading"
            data-testid="work-general-intro"
          >
            <h2 id="work-intro-heading" className="work-section-block__heading">
              {introSection.title || 'Giới thiệu chung'}
            </h2>
            {introSection.narrative?.text.trim() ? (
              <NarrativeBlock narrative={introSection.narrative} sectionTitle={introSection.title} />
            ) : (
              <BlockEmptyState message="Tư liệu cho hạng mục này đang được bổ sung." />
            )}
            {introMedia.length > 0 && (
              <div style={{ marginTop: '1.25rem' }}>
                <MediaGallery
                  items={introMedia}
                  sectionTitle={introSection.title}
                  onSelectImage={handleOpenImage}
                  onSelectDrawing={handleOpenDrawing}
                  onSelectPanorama={handleOpenPanoramaFromGallery}
                />
              </div>
            )}
          </section>
        )}

        {/* Block 4 & 5: Section Navigator + Per-section Media Gallery */}
        <section
          className="work-section-block"
          aria-labelledby="work-sections-heading"
          data-testid="work-sections-block"
        >
          <h2 id="work-sections-heading" className="work-section-block__heading">
            Hạng mục kiến trúc &amp; Album tư liệu
          </h2>
          {mediaError ? (
            <BlockErrorState
              message={mediaError.message}
              requestId={mediaError.requestId}
              onRetry={handleRetry}
            />
          ) : (
            <SectionNavigator
              sections={navSections}
              activeSectionId={activeSectionId}
              onSelectSection={setActiveSectionId}
              mediaBySectionId={mediaBySectionId}
              onSelectImage={handleOpenImage}
              onSelectDrawing={handleOpenDrawing}
              onSelectPanorama={handleOpenPanoramaFromGallery}
            />
          )}
          {!mediaError && mediaItems.length === 0 && (
            <div style={{ marginTop: '1rem' }}>
              <BlockRestrictedState message="Tư liệu hạn chế, không hiển thị công khai hoặc đang được bổ sung." />
            </div>
          )}
        </section>

        {/* Block 6: Architectural Details (subsections with partType / detail) */}
        {detailSections.length > 0 && (
          <section
            className="work-section-block"
            aria-labelledby="work-details-heading"
            data-testid="work-details-block"
          >
            <h2 id="work-details-heading" className="work-section-block__heading">
              Chi tiết kiến trúc
            </h2>
            <div className="work-details__list">
              {detailSections.map((detail) => {
                const detailMedia = mediaBySectionId.get(detail.id) ?? [];
                return (
                  <article key={detail.id} className="work-details__item">
                    <h3 className="work-section-block__subheading" style={{ marginBottom: 0 }}>
                      {detail.title}
                    </h3>
                    {detail.partType && (
                      <span className="work-details__part-tag">{detail.partType}</span>
                    )}
                    <NarrativeBlock narrative={detail.narrative} sectionTitle={detail.title} />
                    {detailMedia.length > 0 && (
                      <MediaGallery
                        items={detailMedia}
                        sectionTitle={detail.title}
                        onSelectImage={handleOpenImage}
                        onSelectDrawing={handleOpenDrawing}
                        onSelectPanorama={handleOpenPanoramaFromGallery}
                      />
                    )}
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {/* Block 7: Visit Info & Map (MapLibre only when verified geo features exist — T20) */}
        <section
          ref={mapBlockRef}
          className="work-section-block"
          aria-labelledby="work-visit-heading"
          data-testid="work-visit-block"
        >
          <h2 id="work-visit-heading" className="work-section-block__heading">
            Thông tin tham quan
          </h2>
          {mapError ? (
            <BlockErrorState
              message={mapError.message}
              requestId={mapError.requestId}
              onRetry={handleRetry}
            />
          ) : mapFeatures.length > 0 ? (
            <Suspense fallback={<BlockLoadingSkeleton lines={2} />}>
              <LazyWorkMap features={mapFeatures} workTitle={workTitle} />
            </Suspense>
          ) : (
            <BlockEmptyState message="Tọa độ định vị công trình đang được kiểm chứng bổ sung." />
          )}
          <div className="work-map__meta">
            <span>Thuộc không gian di sản {villageName}</span>
            <Link to={villageHomePath(villageSlug)} className="work-btn">
              Khám phá {villageName}
            </Link>
          </div>
        </section>

        {/* Block 8: SourceBadge / MetadataPanel */}
        <section className="work-section-block" aria-label="Nguồn tư liệu và bản quyền">
          <MetadataPanel
            sourceLabel={resourceDetail?.sourceLabel ?? 'Hồ sơ di sản đã kiểm duyệt'}
            provenanceSummary={resourceDetail?.provenanceSummary ?? []}
            facts={resourceDetail?.facts ?? []}
          />
        </section>

        {/* Block 9: Related Works in the same village */}
        <RelatedWorks
          villageSlug={villageSlug}
          currentWorkId={workId}
          works={villageWorks}
        />
      </div>

      {/* Fullscreen ImageViewer */}
      {imageViewerState && (
        <ImageViewer
          items={imageViewerState.items}
          initialIndex={imageViewerState.index}
          sectionTitle={imageViewerState.sectionTitle}
          returnFocusEl={imageViewerState.returnFocusEl}
          onClose={() => setImageViewerState(null)}
        />
      )}

      {/* Architectural DrawingViewer */}
      {drawingViewerState && (
        <DrawingViewer
          item={drawingViewerState.item}
          sectionTitle={drawingViewerState.sectionTitle}
          returnFocusEl={drawingViewerState.returnFocusEl}
          onClose={() => setDrawingViewerState(null)}
        />
      )}

      {/* Deferred 360° PanoramaSheet (only mounted after user click — T22) */}
      {panoramaSheetState && panoramaScenes.length > 0 && (
        <WorkPanoramaSheet
          scenes={panoramaScenes}
          initialSceneIndex={panoramaSheetState.initialIndex}
          workTitle={workTitle}
          returnFocusEl={panoramaSheetState.returnFocusEl}
          onClose={() => setPanoramaSheetState(null)}
        />
      )}
    </article>
  );
}
