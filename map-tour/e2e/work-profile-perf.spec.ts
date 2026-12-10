import zlib from 'node:zlib';
import type { Browser } from '@playwright/test';
import { API_BASE, expect, test } from './fixtures';
import { getOrCreateWorkSeedActors, seedPublishedWorkViaRealApis } from './heritageWorksHelper';

const RUNS_PER_MODE = 5;
const FAST_4G_DOWN_BPS = (9 * 1_000_000) / 8; // 9 Mbps = 1,125,000 bytes/sec
const FAST_4G_UP_BPS = (1.5 * 1_000_000) / 8; // 1.5 Mbps = 187,500 bytes/sec
const FAST_4G_RTT_MS = 170;
const CPU_THROTTLE_RATE = 4;
const TARGET_EMULATED_LCP_MS = 2500;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Generates a realistic ~1600px synthetic RGB PNG (1600x1066) with deterministic
 * high-frequency architectural-style texture so sharp's WebP derivatives have realistic
 * photographic byte size (~60-150 KB) rather than compressing to a tiny blank solid color.
 */
function createTexturedSyntheticCoverPng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);

  for (let y = 0; y < height; y += 1) {
    const rowOff = y * stride;
    raw[rowOff] = 0;
    const gy = y >> 4;
    for (let x = 0; x < width; x += 1) {
      const gx = x >> 4;
      // Deterministic 16x16 textured mosaic + gradient so sharp's WebP derivatives have
      // realistic photographic payload sizes (~80-130 KiB at 1200-1600px) and fast PNG encode.
      const hash = ((gx * 73856093) ^ (gy * 19349663) ^ ((gx + gy) * 83492791)) >>> 0;
      const px = rowOff + 1 + x * 3;
      raw[px] = ((hash & 0xff) + (x & 31)) & 0xff;
      raw[px + 1] = (((hash >> 8) & 0xff) + (y & 31)) & 0xff;
      raw[px + 2] = (((hash >> 16) & 0xff) + ((x ^ y) & 31)) & 0xff;
    }
  }

  const compressed = zlib.deflateSync(raw, { level: 1 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

interface LcpMeasurement {
  lcpMs: number;
  elementTag: string;
  elementClass: string;
  url: string;
  heroNaturalWidth: number;
  heroCurrentSrc: string;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

async function measureSingleLcpRun(
  browser: Browser,
  targetUrl: string,
  throttled: boolean,
): Promise<LcpMeasurement> {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'vi-VN',
  });

  try {
    const page = await context.newPage();

    await page.addInitScript(() => {
      const entries: Array<{
        startTime: number;
        size: number;
        tag: string;
        cls: string;
        url: string;
      }> = [];
      (window as unknown as Record<string, unknown>).__wp346LcpEntries = entries;

      try {
        const obs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const lcp = entry as PerformanceEntry & {
              size?: number;
              element?: Element | null;
              url?: string;
            };
            entries.push({
              startTime: lcp.startTime,
              size: lcp.size ?? 0,
              tag: lcp.element?.tagName ?? '',
              cls: lcp.element?.className ? String(lcp.element.className) : '',
              url: lcp.url ?? '',
            });
          }
        });
        obs.observe({ type: 'largest-contentful-paint', buffered: true });
      } catch {
        // Ignore if unsupported
      }
    });

    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });

    if (throttled) {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_THROTTLE_RATE });
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: FAST_4G_RTT_MS,
        downloadThroughput: FAST_4G_DOWN_BPS,
        uploadThroughput: FAST_4G_UP_BPS,
        connectionType: 'cellular4g',
      });
    }

    await page.goto(targetUrl, { waitUntil: 'load', timeout: 30_000 });

    const heroImg = page.locator('[data-testid="work-hero"] img.work-hero__img');
    await expect(heroImg).toBeVisible({ timeout: 25_000 });
    await page.waitForFunction(
      () => {
        const img = document.querySelector<HTMLImageElement>(
          '[data-testid="work-hero"] img.work-hero__img',
        );
        return Boolean(img && img.complete && img.naturalWidth > 0);
      },
      undefined,
      { timeout: 25_000 },
    );

    // Wait 2 animation frames + short settle so Chromium dispatches the hero LCP entry
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 250)));
        }),
    );

    // Finalize LCP observer with a harmless keypress (avoids hit-test interception)
    await page.keyboard.press('Shift');
    await page.waitForTimeout(100);

    const measurement = await page.evaluate(() => {
      const entries =
        ((window as unknown as Record<string, unknown>).__wp346LcpEntries as Array<{
          startTime: number;
          size: number;
          tag: string;
          cls: string;
          url: string;
        }>) ?? [];
      const latest = entries[entries.length - 1];
      const img = document.querySelector<HTMLImageElement>(
        '[data-testid="work-hero"] img.work-hero__img',
      );
      return {
        lcpMs: latest ? latest.startTime : -1,
        elementTag: latest ? latest.tag : 'NONE',
        elementClass: latest ? latest.cls : '',
        url: latest ? latest.url : '',
        heroNaturalWidth: img ? img.naturalWidth : 0,
        heroCurrentSrc: img ? img.currentSrc : '',
      };
    });

    await cdp.detach().catch(() => undefined);
    return measurement;
  } finally {
    await context.close();
  }
}

test.describe('WP 3.4.6 — Production-build LCP measurement (AT-346-021 / T22 / MM-QUALITY-03)', () => {
  test.skip(
    process.env.WP346_PERF !== '1',
    'Skipped in default E2E suite; run with WP346_PERF=1 and playwright.perf.config.ts against production dist/',
  );

  test('measures mobile LCP (5 runs 4x CPU + Fast 4G emulation, 5 runs no-throttle) on production vite preview build', async ({
    browser,
    request,
    baseURL,
  }) => {
    test.setTimeout(180_000);

    // Seed published work and upgrade its cover asset to a realistic 1600x1066 synthetic PNG
    const work = await seedPublishedWorkViaRealApis(request, {
      villageSlug: 'cu-da',
      includePanorama: false,
      includeGeo: false,
    });
    const { ownerToken, reviewerToken } = await getOrCreateWorkSeedActors(request);
    const cover1600Png = createTexturedSyntheticCoverPng(1600, 1066);

    const uploadRes = await request.post(`${API_BASE}/v1/media-assets/${work.sharedAssetId}/versions`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
      multipart: {
        file: {
          name: 'cover-1600x1066.png',
          mimeType: 'image/png',
          buffer: cover1600Png,
        },
      },
    });
    expect(uploadRes.status()).toBe(201);

    // Publish rev 2 so the immutable published snapshot pins the 1600x1066 v2 cover (MM-WORKFLOW-04)
    const openRevRes = await request.post(`${API_BASE}/v1/works/${work.workId}/revisions`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(openRevRes.status()).toBe(201);
    const openRevBody = (await openRevRes.json()) as { revision: { id: string } };
    const rev2Id = openRevBody.revision.id;

    expect(
      (
        await request.post(`${API_BASE}/v1/revisions/${rev2Id}/submit`, {
          headers: { Authorization: `Bearer ${ownerToken}` },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await request.post(`${API_BASE}/v1/revisions/${rev2Id}/start-review`, {
          headers: { Authorization: `Bearer ${reviewerToken}` },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await request.post(`${API_BASE}/v1/revisions/${rev2Id}/approve`, {
          headers: { Authorization: `Bearer ${reviewerToken}` },
          data: { reason: 'Phê duyệt ảnh bìa 1600px cho đo LCP' },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await request.post(`${API_BASE}/v1/revisions/${rev2Id}/publish`, {
          headers: { Authorization: `Bearer ${ownerToken}` },
        })
      ).status(),
    ).toBe(200);

    // Verify derivatives were generated from the 1600px cover and served by the published revision
    const webDerivRes = await request.get(`${API_BASE}/v1/media/${work.sharedAssetId}/web`);
    const largeDerivRes = await request.get(`${API_BASE}/v1/media/${work.sharedAssetId}/large`);
    expect(webDerivRes.status()).toBe(200);
    expect(largeDerivRes.status()).toBe(200);
    const webBytes = (await webDerivRes.body()).byteLength;
    const largeBytes = (await largeDerivRes.body()).byteLength;
    expect(webBytes, 'Expected realistic >20 KiB web WebP derivative from 1600px cover').toBeGreaterThan(
      20_000,
    );

    const targetUrl = `${baseURL ?? 'http://127.0.0.1:4173'}/lang/${work.villageSlug}/cong-trinh/${work.workId}`;

    // 5 runs: EMULATED 4x CPU + Fast 4G (9 Mbps down, 1.5 Mbps up, 170 ms RTT)
    const emulatedRuns: LcpMeasurement[] = [];
    for (let i = 0; i < RUNS_PER_MODE; i += 1) {
      const m = await measureSingleLcpRun(browser, targetUrl, true);
      expect(m.heroNaturalWidth).toBeGreaterThan(0);
      expect(m.lcpMs).toBeGreaterThan(0);
      emulatedRuns.push(m);
    }

    // 5 runs: No-throttle baseline (cold cache)
    const baselineRuns: LcpMeasurement[] = [];
    for (let i = 0; i < RUNS_PER_MODE; i += 1) {
      const m = await measureSingleLcpRun(browser, targetUrl, false);
      expect(m.heroNaturalWidth).toBeGreaterThan(0);
      expect(m.lcpMs).toBeGreaterThan(0);
      baselineRuns.push(m);
    }

    const emulatedValues = emulatedRuns.map((r) => r.lcpMs);
    const baselineValues = baselineRuns.map((r) => r.lcpMs);
    const emulatedMedian = median(emulatedValues);
    const baselineMedian = median(baselineValues);

    console.log('');
    console.log('=== WP 3.4.6 Production-Build Mobile LCP Report (AT-346-021 / T22) ===');
    console.log(
      'NOTE: EMULATION ONLY (Playwright Chromium CDP 4x CPU + Fast 4G: 9 Mbps down, 1.5 Mbps up, 170 ms RTT) — NOT a real mobile device.',
    );
    console.log(`Target URL:       ${targetUrl}`);
    console.log(
      `Synthetic cover:  1600x1066 PNG (${(cover1600Png.byteLength / 1024).toFixed(1)} KiB master -> web WebP ${(webBytes / 1024).toFixed(1)} KiB, large WebP ${(largeBytes / 1024).toFixed(1)} KiB)`,
    );
    console.log(
      `Emulated 4x+4G:   runs=[${emulatedValues.map((v) => v.toFixed(1)).join(', ')}] ms | median=${emulatedMedian.toFixed(1)} ms | min=${Math.min(...emulatedValues).toFixed(1)} ms | max=${Math.max(...emulatedValues).toFixed(1)} ms`,
    );
    console.log(
      `  LCP elements:   ${emulatedRuns.map((r) => `${r.elementTag}.${r.elementClass || '-'}`).join(', ')}`,
    );
    console.log(
      `No-throttle:      runs=[${baselineValues.map((v) => v.toFixed(1)).join(', ')}] ms | median=${baselineMedian.toFixed(1)} ms | min=${Math.min(...baselineValues).toFixed(1)} ms | max=${Math.max(...baselineValues).toFixed(1)} ms`,
    );
    console.log(
      `MM-QUALITY-03:    emulated median ${emulatedMedian.toFixed(1)} ms vs target < ${TARGET_EMULATED_LCP_MS} ms => ${emulatedMedian < TARGET_EMULATED_LCP_MS ? 'PASS' : 'FAIL'}`,
    );

    expect(emulatedMedian).toBeLessThan(TARGET_EMULATED_LCP_MS);
  });
});
