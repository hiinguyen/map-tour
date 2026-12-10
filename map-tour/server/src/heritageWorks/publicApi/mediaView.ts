import fs from 'node:fs/promises';
import type { Pool, PoolClient } from 'pg';
import { isUuid } from '../../survey/surveyStorage.js';
import type {
  MediaAssetType,
  MediaAvailability,
  MediaDerivativeVariant,
  MediaRightsStatus,
} from '../db/types.js';
import { resolvePrivateMediaPath } from '../media/storage.js';
import type {
  SnapshotAssetSummary,
  SnapshotSectionNode,
  WorkSnapshotContent,
} from '../workflow/snapshot.js';

export interface PublicMediaView {
  id: string;
  code: string;
  type: MediaAssetType;
  title: string | null;
  altText: string | null;
  width: number | null;
  height: number | null;
  variants: {
    thumb: string;
    web: string;
    large: string;
  };
  creator?: string;
  rightsHolder?: string;
  license?: string;
}

export interface LiveAssetPublicState {
  id: string;
  assetCode: string;
  mediaType: MediaAssetType;
  title: string | null;
  altText: string | null;
  width: number | null;
  height: number | null;
  availability: MediaAvailability;
  rightsStatus: MediaRightsStatus;
  creator: string | null;
  rightsHolder: string | null;
  license: string | null;
}

export interface ResolvedPublicDerivative {
  absolutePath: string;
  mime: string;
  byteSize: number;
  sha256: string;
  assetVersion: number;
  variant: MediaDerivativeVariant;
}

const PUBLIC_VARIANTS: ReadonlySet<string> = new Set<MediaDerivativeVariant>([
  'thumb',
  'web',
  'large',
]);

export function isPublicDerivativeVariant(value: string): value is MediaDerivativeVariant {
  return PUBLIC_VARIANTS.has(value);
}

/**
 * Fetches live availability + rights_status (+ attribution metadata) for a batch of asset IDs.
 * Public exposure ALWAYS re-checks live `rights_status = 'granted'` AND `availability = 'available'`
 * so rights revocation takes effect immediately (04 §4, T08).
 */
export async function fetchLiveAssetStates(
  db: Pool | PoolClient,
  assetIds: readonly string[],
): Promise<Map<string, LiveAssetPublicState>> {
  const uniqueIds = [...new Set(assetIds.filter((id) => isUuid(id)))];
  if (uniqueIds.length === 0) {
    return new Map();
  }

  const res = await db.query<{
    id: string;
    asset_code: string;
    media_type: MediaAssetType;
    title: string | null;
    alt_text: string | null;
    width: number | null;
    height: number | null;
    availability: MediaAvailability;
    rights_status: MediaRightsStatus;
    creator: string | null;
    rights_holder: string | null;
    license: string | null;
  }>(
    `SELECT id, asset_code, media_type, title, alt_text, width, height,
            availability, rights_status, creator, rights_holder, license
       FROM media_assets
      WHERE id = ANY($1::uuid[])`,
    [uniqueIds],
  );

  const map = new Map<string, LiveAssetPublicState>();
  for (const row of res.rows) {
    map.set(row.id, {
      id: row.id,
      assetCode: row.asset_code,
      mediaType: row.media_type,
      title: row.title,
      altText: row.alt_text,
      width: row.width,
      height: row.height,
      availability: row.availability,
      rightsStatus: row.rights_status,
      creator: row.creator,
      rightsHolder: row.rights_holder,
      license: row.license,
    });
  }
  return map;
}

export function isAssetPubliclyEligible(live: LiveAssetPublicState | undefined): boolean {
  return live !== undefined && live.rightsStatus === 'granted' && live.availability === 'available';
}

export function buildPublicMediaView(
  snapshotAsset: SnapshotAssetSummary,
  live: LiveAssetPublicState | undefined,
): PublicMediaView | null {
  if (!isAssetPubliclyEligible(live)) {
    return null;
  }

  const creator = (live?.creator ?? snapshotAsset.creator)?.trim() || undefined;
  const rightsHolder = (live?.rightsHolder ?? snapshotAsset.rightsHolder)?.trim() || undefined;
  const license = (live?.license ?? snapshotAsset.license)?.trim() || undefined;

  return {
    id: snapshotAsset.id,
    code: snapshotAsset.assetCode,
    type: snapshotAsset.mediaType,
    title: snapshotAsset.title,
    altText: snapshotAsset.altText,
    width: snapshotAsset.width,
    height: snapshotAsset.height,
    variants: {
      thumb: `/api/v1/media/${snapshotAsset.id}/thumb`,
      web: `/api/v1/media/${snapshotAsset.id}/web`,
      large: `/api/v1/media/${snapshotAsset.id}/large`,
    },
    ...(creator ? { creator } : {}),
    ...(rightsHolder ? { rightsHolder } : {}),
    ...(license ? { license } : {}),
  };
}

export function buildPublicMediaViewFromLive(
  live: LiveAssetPublicState | undefined,
): PublicMediaView | null {
  if (!isAssetPubliclyEligible(live) || !live) {
    return null;
  }

  const creator = live.creator?.trim() || undefined;
  const rightsHolder = live.rightsHolder?.trim() || undefined;
  const license = live.license?.trim() || undefined;

  return {
    id: live.id,
    code: live.assetCode,
    type: live.mediaType,
    title: live.title,
    altText: live.altText,
    width: live.width,
    height: live.height,
    variants: {
      thumb: `/api/v1/media/${live.id}/thumb`,
      web: `/api/v1/media/${live.id}/web`,
      large: `/api/v1/media/${live.id}/large`,
    },
    ...(creator ? { creator } : {}),
    ...(rightsHolder ? { rightsHolder } : {}),
    ...(license ? { license } : {}),
  };
}

/**
 * Finds the recorded asset version for `assetId` inside a snapshot tree (if referenced in media links or narratives).
 * Returns `{ found: true, version: number | null }` when present; `version` is non-null when recorded in a media link.
 */
export function findAssetInSnapshot(
  snapshot: WorkSnapshotContent,
  assetId: string,
): { found: boolean; version: number | null } {
  let foundInNarrative = false;

  const walk = (nodes: readonly SnapshotSectionNode[]): number | null => {
    for (const node of nodes) {
      for (const link of node.media) {
        if (link.asset.id === assetId) {
          return link.asset.currentVersion;
        }
      }
      for (const nar of node.narratives) {
        if (nar.audioAssetId === assetId || nar.videoAssetId === assetId) {
          foundInNarrative = true;
        }
      }
      const nested = walk(node.children);
      if (nested !== null) {
        return nested;
      }
    }
    return null;
  };

  const linkVersion = walk(snapshot.sections);
  if (linkVersion !== null) {
    return { found: true, version: linkVersion };
  }
  if (foundInNarrative) {
    return { found: true, version: null };
  }
  return { found: false, version: null };
}

/**
 * Resolves a public media derivative (`thumb | web | large`) for `GET /api/v1/media/:assetId/:variant`.
 * Returns `null` (caller returns uniform 404) unless:
 * 1. `assetId` is a valid UUID and `variant` is one of `thumb | web | large` (NEVER master);
 * 2. The asset currently has `rights_status = 'granted'` AND `availability = 'available'`;
 * 3. The asset appears in at least one currently published revision snapshot;
 * 4. A derivative row exists for the asset version recorded in that published snapshot AND the file exists on disk.
 */
export async function resolvePublicMediaDerivative(
  db: Pool | PoolClient,
  params: {
    assetId: string;
    variant: string;
    uploadsDir: string;
  },
): Promise<ResolvedPublicDerivative | null> {
  if (!isUuid(params.assetId) || !isPublicDerivativeVariant(params.variant)) {
    return null;
  }

  // 1. Live rights & availability gate (revocation effective immediately)
  const liveRes = await db.query<{
    id: string;
    availability: MediaAvailability;
    rights_status: MediaRightsStatus;
    current_version: number;
  }>(
    `SELECT id, availability, rights_status, current_version
       FROM media_assets
      WHERE id = $1
      LIMIT 1`,
    [params.assetId],
  );
  if (liveRes.rowCount === 0) {
    return null;
  }
  const liveAsset = liveRes.rows[0];
  if (liveAsset.rights_status !== 'granted' || liveAsset.availability !== 'available') {
    return null;
  }

  // 2. Confirm presence in a currently published snapshot and extract the version recorded in that snapshot
  const pubRes = await db.query<{ content: WorkSnapshotContent | null }>(
    `SELECT r.content
       FROM heritage_works hw
       JOIN work_revisions r
         ON r.id = hw.published_revision_id
        AND r.state = 'published'
      WHERE r.content IS NOT NULL
        AND r.content::text LIKE $1
      ORDER BY r.published_at DESC NULLS LAST, r.id DESC`,
    [`%${params.assetId}%`],
  );

  let snapshotVersion: number | null = null;
  let referencedInPublishedSnapshot = false;
  for (const row of pubRes.rows) {
    if (!row.content) continue;
    const match = findAssetInSnapshot(row.content, params.assetId);
    if (match.found) {
      referencedInPublishedSnapshot = true;
      snapshotVersion = match.version ?? liveAsset.current_version;
      break;
    }
  }

  if (!referencedInPublishedSnapshot || !snapshotVersion || snapshotVersion < 1) {
    return null;
  }

  // 3. Look up derivative for the exact asset version recorded in the published snapshot
  const derivRes = await db.query<{
    storage_key: string;
    mime: string;
    byte_size: string;
    sha256: string;
  }>(
    `SELECT storage_key, mime, byte_size, sha256
       FROM media_derivatives
      WHERE asset_id = $1
        AND asset_version = $2
        AND variant = $3
      LIMIT 1`,
    [params.assetId, snapshotVersion, params.variant],
  );
  if (derivRes.rowCount === 0) {
    return null;
  }
  const deriv = derivRes.rows[0];

  // 4. Resolve and stat private derivative path safely
  let absolutePath: string;
  try {
    absolutePath = resolvePrivateMediaPath(params.uploadsDir, deriv.storage_key);
    const stat = await fs.stat(absolutePath);
    if (!stat.isFile()) {
      return null;
    }
  } catch {
    return null;
  }

  return {
    absolutePath,
    mime: deriv.mime,
    byteSize: Number(deriv.byte_size),
    sha256: deriv.sha256,
    assetVersion: snapshotVersion,
    variant: params.variant,
  };
}
