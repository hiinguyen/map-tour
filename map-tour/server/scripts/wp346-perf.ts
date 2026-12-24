import crypto from 'node:crypto';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import sharp from 'sharp';
import { applyPgTestEnv, startPgHarness } from '../src/test/pgHarness.js';

const WORKS_COUNT = 20;
const TOTAL_REQUESTS = 2000;
const CONCURRENCY = 8;
const WARMUP_REQUESTS = 60;
const TARGET_P95_MS = 500;
const TARGET_ERROR_RATE_PCT = 1.0;

type EndpointKey = 'list' | 'detail' | 'sections' | 'media' | 'search' | 'media_derivative';

interface SeededWork {
  workId: string;
  resourceId: string;
  workCode: string;
  assetIds: string[];
}

interface RequestPlanItem {
  endpoint: EndpointKey;
  path: string;
}

interface SampleResult {
  endpoint: EndpointKey;
  latencyMs: number;
  status: number;
  ok: boolean;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function fmtMs(value: number): string {
  return value.toFixed(2);
}

async function createSyntheticJpeg(seed: number): Promise<Buffer> {
  const width = 640;
  const height = 480;
  const r = 90 + ((seed * 37) % 120);
  const g = 75 + ((seed * 53) % 110);
  const b = 60 + ((seed * 71) % 100);
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r, g, b },
    },
  })
    .jpeg({ quality: 82 })
    .toBuffer();
}

async function main(): Promise<void> {
  const harness = await startPgHarness();
  applyPgTestEnv(harness.env);

  let server: http.Server | null = null;
  let poolRef: { end: () => Promise<void> } | null = null;

  try {
    const [
      { pool },
      { createApp },
      {
        createHeritageWork,
        createWorkSection,
        insertMediaAsset,
        insertWorkGeoFeature,
        insertWorkMediaLink,
        upsertWorkNarrative,
      },
      { updateMediaMetadata, uploadMediaVersion },
      {
        approveRevision,
        ensureInitialDraftRevision,
        publishRevision,
        startReviewRevision,
        submitRevision,
      },
    ] = await Promise.all([
      import('../src/db.js'),
      import('../src/app.js'),
      import('../src/heritageWorks/db/index.js'),
      import('../src/heritageWorks/media/service.js'),
      import('../src/heritageWorks/workflow/service.js'),
    ]);
    poolRef = pool;

    const pgVerRes = await pool.query<{ version: string }>('SELECT version()');
    const pgVersion = pgVerRes.rows[0]?.version ?? 'unknown';

    const cpus = os.cpus();
    console.log('=== WP 3.4.6 API Performance Benchmark (AT-346-021) ===');
    console.log(`Date (UTC):  ${new Date().toISOString()}`);
    console.log(`OS / Arch:   ${os.platform()} ${os.release()} (${os.arch()})`);
    console.log(`CPU:         ${cpus[0]?.model ?? 'unknown'} (${cpus.length} cores)`);
    console.log(`Memory:      ${(os.totalmem() / (1024 ** 3)).toFixed(2)} GiB`);
    console.log(`Node.js:     ${process.version}`);
    console.log(`PostgreSQL:  ${pgVersion}`);

    // Pick village cu-da and create editor + reviewer actors
    const villageRes = await pool.query<{ id: string; slug: string; name: string }>(
      `SELECT id, slug, name FROM villages WHERE slug = 'cu-da'`,
    );
    if (villageRes.rowCount !== 1) {
      throw new Error('Expected seeded village "cu-da"');
    }
    const village = villageRes.rows[0];

    const createActorUser = async (prefix: string) => {
      const email = `${prefix}.${crypto.randomBytes(4).toString('hex')}@perf.local`;
      const res = await pool.query<{ id: string }>(
        `INSERT INTO users (email, email_normalized, full_name, password_hash, status)
         VALUES ($1, $2, $3, '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', 'active')
         RETURNING id`,
        [email, email.toLowerCase(), `Perf ${prefix}`],
      );
      return { userId: res.rows[0].id, actorLabel: email };
    };

    const editorActor = await createActorUser('perf.editor');
    const reviewerActor = await createActorUser('perf.reviewer');

    // Seed 20 published works (~12 sections, 25 links each, 3 real media assets with derivatives each)
    const seedStart = performance.now();
    const seededWorks: SeededWork[] = [];
    let totalSections = 0;
    let totalLinks = 0;
    let totalAssets = 0;

    // Pre-generate 5 distinct synthetic JPEGs to avoid wasting time re-creating buffers
    const sampleJpegs = await Promise.all([1, 2, 3, 4, 5].map((i) => createSyntheticJpeg(i)));

    for (let wIdx = 1; wIdx <= WORKS_COUNT; wIdx += 1) {
      const numStr = String(wIdx).padStart(3, '0');
      const workCode = `CD-KT-${numStr}`;
      const workTitle = `Đình cổ mẫu Cự Đà số ${wIdx} — Kiến trúc truyền thống`;

      const resRow = await pool.query<{ id: string }>(
        `INSERT INTO tourism_resources (
           village_id, resource_group, name, status, source_type, source_name
         )
         VALUES ($1, 'kien_truc', $2, 'draft', 'import', 'wp346-perf-seed')
         RETURNING id`,
        [village.id, workTitle],
      );
      const resourceId = resRow.rows[0].id;

      const work = await createHeritageWork(pool, {
        resourceId,
        workCode,
        createdBy: editorActor.userId,
      });
      const rev = await ensureInitialDraftRevision(pool, work.id, editorActor.userId);

      // Build 12 hierarchical sections (5 top-level + 7 children)
      const introSec = await createWorkSection(pool, {
        workId: work.id,
        sectionCode: 'GT',
        sectionType: 'general_intro',
        title: 'Giới thiệu chung',
        sortOrder: 1,
      });
      const courtyardSec = await createWorkSection(pool, {
        workId: work.id,
        sectionCode: 'KV',
        sectionType: 'courtyard',
        title: 'Khuôn viên',
        sortOrder: 2,
      });
      const buildingSec = await createWorkSection(pool, {
        workId: work.id,
        sectionCode: 'CT',
        sectionType: 'building',
        title: 'Công trình chính',
        sortOrder: 3,
      });
      const roofSec = await createWorkSection(pool, {
        workId: work.id,
        parentId: buildingSec.id,
        sectionCode: 'CT_MAI',
        sectionType: 'roof',
        title: 'Mái ngói cổ truyền',
        sortOrder: 1,
      });
      const frameSec = await createWorkSection(pool, {
        workId: work.id,
        parentId: buildingSec.id,
        sectionCode: 'CT_KHUNG',
        sectionType: 'frame',
        title: 'Hệ khung gỗ lim',
        sortOrder: 2,
      });
      const porchSec = await createWorkSection(pool, {
        workId: work.id,
        parentId: buildingSec.id,
        sectionCode: 'CT_HIEN',
        sectionType: 'porch',
        title: 'Hiên trước',
        sortOrder: 3,
      });
      const interiorSec = await createWorkSection(pool, {
        workId: work.id,
        sectionCode: 'KG',
        sectionType: 'interior',
        title: 'Không gian bên trong',
        sortOrder: 4,
      });
      const detailRoot = await createWorkSection(pool, {
        workId: work.id,
        sectionCode: 'CTI',
        sectionType: 'detail',
        title: 'Chi tiết kiến trúc',
        sortOrder: 5,
      });
      const detailSpecs: Array<[string, string, string]> = [
        ['CTI_VINACH', 'Vì nách chạm rồng', 'vi_nach'],
        ['CTI_DAUDU', 'Đầu dư gỗ mít', 'dau_du'],
        ['CTI_KEHIEN', 'Kẻ hiên uốn lượn', 'ke_hien'],
        ['CTI_CUABUC', 'Cửa bức bàn bốn cánh', 'cua_buc_ban'],
      ];
      const detailChildren = [];
      for (let dIdx = 0; dIdx < detailSpecs.length; dIdx += 1) {
        const [code, title, partType] = detailSpecs[dIdx];
        const child = await createWorkSection(pool, {
          workId: work.id,
          parentId: detailRoot.id,
          sectionCode: code,
          sectionType: 'detail',
          title,
          partType,
          sortOrder: dIdx + 1,
        });
        detailChildren.push(child);
      }

      const allSections = [
        introSec,
        courtyardSec,
        buildingSec,
        roofSec,
        frameSec,
        porchSec,
        interiorSec,
        detailRoot,
        ...detailChildren,
      ];
      totalSections += allSections.length;

      // Add verified narratives + citations for all 12 sections
      for (const sec of allSections) {
        const text = `Tư liệu mô tả hạng mục "${sec.title}" thuộc ${workTitle}, kết cấu gỗ lim truyền thống vùng đồng bằng Bắc Bộ.`;
        await upsertWorkNarrative(pool, {
          sectionId: sec.id,
          language: 'vi',
          originalText: text,
          verifiedText: text,
          citation: `Hồ sơ kiểm kê kiến trúc Cự Đà ${workCode}, 2026`,
        });
      }

      // Add verified public geo feature
      await insertWorkGeoFeature(pool, {
        workId: work.id,
        sectionId: introSec.id,
        geometry: {
          type: 'Point',
          coordinates: [105.781 + wIdx * 0.0002, 20.927 + wIdx * 0.0002],
        },
        source: 'Khảo sát thực địa Cự Đà',
        precisionM: 5,
        verification: 'verified',
        displayPermission: 'public',
      });

      // Create 3 real media assets per work, upload synthetic JPEG -> generates thumb/web/large derivatives, grant rights
      const assetIds: string[] = [];
      for (let aIdx = 1; aIdx <= 3; aIdx += 1) {
        const assetCode = `CD-KT-${numStr}-CTI-IMG-${String(aIdx).padStart(4, '0')}`;
        const asset = await insertMediaAsset(pool, {
          assetCode,
          villageId: village.id,
          mediaType: 'IMAGE',
          availability: 'missing',
          rightsStatus: 'pending',
          createdBy: editorActor.userId,
        });
        const jpgBuf = sampleJpegs[(wIdx + aIdx) % sampleJpegs.length];
        await uploadMediaVersion(pool, {
          assetId: asset.id,
          file: {
            kind: 'buffer',
            buffer: jpgBuf,
            originalName: `${assetCode}.jpg`,
            declaredMime: 'image/jpeg',
            byteSize: jpgBuf.byteLength,
          },
          reason: 'WP 3.4.6 perf seed',
          actor: editorActor,
        });
        await updateMediaMetadata(pool, {
          assetId: asset.id,
          patch: {
            title: `Ảnh tư liệu ${workCode} #${aIdx}`,
            alt_text: `Ảnh kiến trúc ${workTitle} góc chụp ${aIdx}`,
            creator: 'Nhóm khảo sát Kiến trúc Hà Nội',
            rights_holder: 'Sở Văn hóa Hà Nội',
            license: 'CC-BY-4.0',
            rights_status: 'granted',
          },
          canUpdateMetadata: true,
          canApproveRights: true,
          actor: editorActor,
        });
        assetIds.push(asset.id);
        totalAssets += 1;
      }

      // Create 25 media links per work (1 cover on introSec + 2 gallery/detail links across all 12 sections)
      await insertWorkMediaLink(pool, {
        workId: work.id,
        sectionId: introSec.id,
        assetId: assetIds[0],
        role: 'cover',
        caption: `Ảnh bìa toàn cảnh ${workTitle}`,
        sortOrder: 0,
      });
      totalLinks += 1;

      for (let sIdx = 0; sIdx < allSections.length; sIdx += 1) {
        const sec = allSections[sIdx];
        const role = sec.section_type === 'detail' ? 'detail' : 'gallery';
        await insertWorkMediaLink(pool, {
          workId: work.id,
          sectionId: sec.id,
          assetId: assetIds[sIdx % 3],
          role,
          caption: `Góc nhìn chính ${sec.title} (${workCode})`,
          sortOrder: 1,
        });
        await insertWorkMediaLink(pool, {
          workId: work.id,
          sectionId: sec.id,
          assetId: assetIds[(sIdx + 1) % 3],
          role,
          caption: `Chi tiết phụ ${sec.title} (${workCode})`,
          sortOrder: 2,
        });
        totalLinks += 2;
      }

      // Publish via real workflow services
      await submitRevision(pool, rev.id, editorActor);
      await startReviewRevision(pool, rev.id, reviewerActor);
      await approveRevision(pool, rev.id, 'Đạt tiêu chuẩn hiệu năng', reviewerActor);
      await publishRevision(pool, rev.id, reviewerActor);

      seededWorks.push({ workId: work.id, resourceId, workCode, assetIds });
    }

    const seedMs = performance.now() - seedStart;
    console.log(
      `Seeded:      1 village (${village.slug}), ${seededWorks.length} published works, ${totalSections} sections, ${totalLinks} links, ${totalAssets} assets (${totalAssets * 3} derivatives) in ${(seedMs / 1000).toFixed(2)}s`,
    );

    // Start Express app in-process with high v1 rate limit so 2,000 localhost requests measure true API perf
    const app = createApp({
      apiV1RateLimitMax: 100_000,
      apiV1RateLimitWindowMs: 60_000,
    });
    server = await new Promise<http.Server>((resolve, reject) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
      srv.on('error', reject);
    });
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Build deterministic spread of requests across all 6 public endpoints (including media derivatives)
    const searchQueries = [
      'vi nach',
      'dinh co',
      'mai ngoi',
      'khung go lim',
      'cua buc ban',
      'dau du',
    ];
    const variants = ['thumb', 'web', 'large'] as const;

    const makeRequestItem = (idx: number): RequestPlanItem => {
      const work = seededWorks[idx % seededWorks.length];
      switch (idx % 6) {
        case 0:
          return {
            endpoint: 'list',
            path: `/api/v1/villages/${village.slug}/heritage-works?limit=20`,
          };
        case 1:
          return {
            endpoint: 'detail',
            path: `/api/v1/heritage-resources/${work.resourceId}`,
          };
        case 2:
          return {
            endpoint: 'sections',
            path: `/api/v1/works/${work.workId}/sections`,
          };
        case 3:
          return {
            endpoint: 'media',
            path: `/api/v1/works/${work.workId}/media`,
          };
        case 4: {
          const q = encodeURIComponent(searchQueries[idx % searchQueries.length]);
          return {
            endpoint: 'search',
            path: `/api/v1/heritage-search?q=${q}&village=${village.slug}&limit=20`,
          };
        }
        default: {
          const assetId = work.assetIds[idx % work.assetIds.length];
          const variant = variants[idx % variants.length];
          return {
            endpoint: 'media_derivative',
            path: `/api/v1/media/${assetId}/${variant}`,
          };
        }
      }
    };

    async function executeOne(item: RequestPlanItem): Promise<SampleResult> {
      const t0 = performance.now();
      try {
        const res = await fetch(`${baseUrl}${item.path}`);
        await res.arrayBuffer();
        const latencyMs = performance.now() - t0;
        const ok = res.status >= 200 && res.status < 300;
        return { endpoint: item.endpoint, latencyMs, status: res.status, ok };
      } catch {
        const latencyMs = performance.now() - t0;
        return { endpoint: item.endpoint, latencyMs, status: 0, ok: false };
      }
    }

    // Warmup
    for (let i = 0; i < WARMUP_REQUESTS; i += 1) {
      const warmRes = await executeOne(makeRequestItem(i));
      if (!warmRes.ok) {
        throw new Error(`Warmup request failed (${warmRes.status}) on ${makeRequestItem(i).path}`);
      }
    }

    // Run 2,000 requests with concurrency 8
    const plan: RequestPlanItem[] = Array.from({ length: TOTAL_REQUESTS }, (_, i) => makeRequestItem(i));
    const results: SampleResult[] = new Array(TOTAL_REQUESTS);
    let nextIdx = 0;

    const benchStart = performance.now();
    const workers = Array.from({ length: CONCURRENCY }, async () => {
      while (true) {
        const i = nextIdx;
        nextIdx += 1;
        if (i >= plan.length) break;
        results[i] = await executeOne(plan[i]);
      }
    });
    await Promise.all(workers);
    const benchDurationMs = performance.now() - benchStart;

    const endpoints: EndpointKey[] = ['list', 'detail', 'sections', 'media', 'search', 'media_derivative'];
    console.log('');
    console.log(
      `Load:        ${TOTAL_REQUESTS} requests, concurrency ${CONCURRENCY}, elapsed ${(benchDurationMs / 1000).toFixed(2)}s (${((TOTAL_REQUESTS * 1000) / benchDurationMs).toFixed(1)} req/s)`,
    );
    console.log('');
    console.log(
      'Endpoint          | Count | Errors | Err %  |  p50 ms |  p95 ms |  p99 ms |  max ms',
    );
    console.log(
      '------------------+-------+--------+--------+---------+---------+---------+--------',
    );

    let failedTarget = false;
    for (const ep of endpoints) {
      const epResults = results.filter((r) => r.endpoint === ep);
      const latencies = epResults.map((r) => r.latencyMs).sort((a, b) => a - b);
      const errors = epResults.filter((r) => !r.ok).length;
      const errPct = epResults.length > 0 ? (errors / epResults.length) * 100 : 0;
      const p50 = percentile(latencies, 50);
      const p95 = percentile(latencies, 95);
      const p99 = percentile(latencies, 99);
      const max = latencies[latencies.length - 1] ?? 0;
      if (p95 >= TARGET_P95_MS || errPct >= TARGET_ERROR_RATE_PCT) {
        failedTarget = true;
      }
      console.log(
        `${ep.padEnd(17)} | ${String(epResults.length).padStart(5)} | ${String(errors).padStart(6)} | ${errPct.toFixed(2).padStart(5)}% | ${fmtMs(p50).padStart(7)} | ${fmtMs(p95).padStart(7)} | ${fmtMs(p99).padStart(7)} | ${fmtMs(max).padStart(7)}`,
      );
    }

    const allLatencies = results.map((r) => r.latencyMs).sort((a, b) => a - b);
    const totalErrors = results.filter((r) => !r.ok).length;
    const totalErrPct = (totalErrors / results.length) * 100;
    const overallP50 = percentile(allLatencies, 50);
    const overallP95 = percentile(allLatencies, 95);
    const overallP99 = percentile(allLatencies, 99);
    const overallMax = allLatencies[allLatencies.length - 1] ?? 0;
    if (overallP95 >= TARGET_P95_MS || totalErrPct >= TARGET_ERROR_RATE_PCT) {
      failedTarget = true;
    }

    console.log(
      '------------------+-------+--------+--------+---------+---------+---------+--------',
    );
    console.log(
      `${'OVERALL'.padEnd(17)} | ${String(results.length).padStart(5)} | ${String(totalErrors).padStart(6)} | ${totalErrPct.toFixed(2).padStart(5)}% | ${fmtMs(overallP50).padStart(7)} | ${fmtMs(overallP95).padStart(7)} | ${fmtMs(overallP99).padStart(7)} | ${fmtMs(overallMax).padStart(7)}`,
    );
    console.log('');
    console.log(
      `Targets: p95 < ${TARGET_P95_MS} ms, error rate < ${TARGET_ERROR_RATE_PCT}% => ${failedTarget ? 'FAIL' : 'PASS'}`,
    );

    if (failedTarget) {
      process.exitCode = 1;
    }
  } finally {
    if (server) {
      await new Promise<void>((resolve) => {
        server!.close(() => resolve());
        server!.closeAllConnections?.();
      });
    }
    if (poolRef) {
      await poolRef.end().catch(() => undefined);
    }
    await harness.stop();
  }
}

main().catch((err) => {
  console.error('wp346-perf failed:', err);
  process.exit(1);
});
