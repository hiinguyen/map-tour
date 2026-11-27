import { foldVietnameseDiacritics } from '../lib/slugify.js';
import type { FieldType, FormKey } from '../survey/formTypes.js';
import type { ResourceCategoryRefDto } from '../survey/resourceCategories.js';

export type ResourceGroup = FormKey | 'tu_nhien';

export const ALL_RESOURCE_GROUPS: readonly ResourceGroup[] = [
  'kien_truc',
  'my_thuat',
  'phi_vat_the',
  'canh_quan',
  'san_pham',
  'tu_nhien',
] as const;

export const RESOURCE_GROUP_SET: ReadonlySet<ResourceGroup> = new Set(ALL_RESOURCE_GROUPS);

export type ResourceNature = 'culture' | 'nature';

export const RESOURCE_NATURE_SET: ReadonlySet<ResourceNature> = new Set(['culture', 'nature']);

export type ResourceStatus = 'draft' | 'pending_review' | 'verified' | 'archived';

export const ALL_RESOURCE_STATUSES: readonly ResourceStatus[] = [
  'draft',
  'pending_review',
  'verified',
  'archived',
] as const;

export const RESOURCE_STATUS_SET: ReadonlySet<ResourceStatus> = new Set(ALL_RESOURCE_STATUSES);

export type ResourceStatusAction = 'submit' | 'return' | 'verify' | 'archive' | 'restore';

export const RESOURCE_STATUS_ACTION_SET: ReadonlySet<ResourceStatusAction> = new Set([
  'submit',
  'return',
  'verify',
  'archive',
  'restore',
]);

export type ResourceSourceType = 'manual' | 'linked_entity' | 'import';

export type LinkedEntityType =
  | 'site'
  | 'heritage_building'
  | 'decorative_art'
  | 'intangible'
  | 'craft_product';

export const ALL_LINKED_ENTITY_TYPES: readonly LinkedEntityType[] = [
  'site',
  'heritage_building',
  'decorative_art',
  'intangible',
  'craft_product',
] as const;

export const LINKED_ENTITY_TYPE_SET: ReadonlySet<LinkedEntityType> = new Set(ALL_LINKED_ENTITY_TYPES);

export type ResourceEventAction =
  | 'created'
  | 'registered'
  | 'updated'
  | 'status_changed'
  | 'archived'
  | 'restored'
  | 'categorized'
  | 'survey_linked'
  | 'survey_unlinked'
  | 'media_added'
  | 'media_removed'
  | 'imported';

export type OverridableField =
  | 'name'
  | 'shortDescription'
  | 'description'
  | 'addressText'
  | 'position';

export const ALLOWED_ATTRIBUTE_FIELD_TYPES: ReadonlySet<FieldType> = new Set([
  'text',
  'textarea',
  'integer',
  'decimal',
  'year',
  'boolean',
  'single',
  'multi',
]);

// A-11: Red River Delta bounding box for coordinate warning (needs_review, non-blocking)
export const RED_RIVER_DELTA_BOUNDS = {
  minLat: 19.8,
  maxLat: 21.8,
  minLng: 105.0,
  maxLng: 107.2,
} as const;

export function isOutsideRedRiverDelta(lat: number | null, lng: number | null): boolean {
  if (lat === null || lng === null) return false;
  return (
    lat < RED_RIVER_DELTA_BOUNDS.minLat ||
    lat > RED_RIVER_DELTA_BOUNDS.maxLat ||
    lng < RED_RIVER_DELTA_BOUNDS.minLng ||
    lng > RED_RIVER_DELTA_BOUNDS.maxLng
  );
}

/**
 * Derives a default resource group from a `sites.category` free-text value when obvious.
 * Returns null when ambiguous (e.g. 'Giao thông', 'Tiện ích du lịch') so caller requires explicit resourceGroup.
 */
export function deriveResourceGroupFromSiteCategory(
  category: string | null | undefined,
  subCategory?: string | null,
): ResourceGroup | null {
  const combined = foldVietnameseDiacritics(`${category ?? ''} ${subCategory ?? ''}`)
    .replace(/\s+/g, ' ')
    .trim();
  if (!combined) return null;

  if (
    combined.includes('tu nhien') ||
    combined.includes('sinh thai') ||
    combined.includes('dia chat')
  ) {
    return 'tu_nhien';
  }
  if (
    combined.includes('kien truc') ||
    combined.includes('tin nguong') ||
    combined.includes('nha co') ||
    combined.includes('nha o') ||
    combined.includes('cong trinh') ||
    combined.includes('nha cong cong') ||
    combined.includes('di tich')
  ) {
    return 'kien_truc';
  }
  if (
    combined.includes('canh quan') ||
    combined.includes('quan the') ||
    combined.includes('mat nuoc') ||
    combined === 'cay' ||
    combined.includes('cay co thu')
  ) {
    return 'canh_quan';
  }
  if (
    combined.includes('my thuat') ||
    combined.includes('dieu khac') ||
    combined.includes('hien vat')
  ) {
    return 'my_thuat';
  }
  if (combined.includes('phi vat the') || combined.includes('le hoi')) {
    return 'phi_vat_the';
  }
  if (combined.includes('san pham') || combined.includes('lang nghe')) {
    return 'san_pham';
  }

  return null;
}

export interface LinkedEntitySummaryDto {
  type: LinkedEntityType;
  id: string;
  name: string;
}

export interface ResourceCategoriesDto {
  primary: ResourceCategoryRefDto | null;
  secondary: ResourceCategoryRefDto[];
}

export interface ResourceMediaDto {
  id: string;
  kind: string;
  url: string;
  caption: string | null;
  isCover: boolean;
  createdAt: string;
}

export interface EntityMediaDto {
  id: string;
  kind: string;
  url: string;
  caption: string | null;
  attribution: string | null;
  ownerEntityType: string;
  ownerEntityId: string;
  readOnly: true;
  createdAt: string;
}

export interface ResourceLinkedSurveyDto {
  id: string;
  formKey: FormKey;
  title: string;
  status: string;
  villageId: string;
  submittedAt: string | null;
  reviewedAt: string | null;
  linkedAt: string;
}

export interface DuplicateWarningDto {
  id: string;
  code: string;
  name: string;
  villageId: string;
  villageName: string;
  status: ResourceStatus;
  reasons: Array<'same_name' | 'nearby'>;
  distanceMeters: number | null;
}

export interface ResourceEventDto {
  id: string;
  resourceId: string;
  action: ResourceEventAction;
  actor: 'admin';
  actorLabel: string;
  requestId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  note: string | null;
  createdAt: string;
}

export interface ResourceSummaryDto {
  id: string;
  code: string;
  villageId: string;
  villageName: string;
  villageSlug: string | null;
  resourceGroup: ResourceGroup;
  nature: ResourceNature;
  name: string;
  shortDescription: string | null;
  addressText: string | null;
  positionLat: number | null;
  positionLng: number | null;
  coordinateWarning: boolean;
  overrides: OverridableField[];
  linkedEntity: LinkedEntitySummaryDto | null;
  status: ResourceStatus;
  archivedFromStatus: Exclude<ResourceStatus, 'archived'> | null;
  archiveReason: string | null;
  sourceType: ResourceSourceType;
  sourceName: string | null;
  externalRef: string | null;
  primaryCategory: ResourceCategoryRefDto | null;
  secondaryCategories: ResourceCategoryRefDto[];
  coverMediaId: string | null;
  coverUrl: string | null;
  surveyCount: number;
  mediaCount: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface ResourceDetailDto extends ResourceSummaryDto {
  description: string | null;
  sourceNote: string | null;
  importBatchId: string | null;
  attributes: Record<string, unknown>;
  attributesFormVersion: string | null;
  categories: ResourceCategoriesDto;
  linkedSurveys: ResourceLinkedSurveyDto[];
  media: ResourceMediaDto[];
  entityMedia: EntityMediaDto[];
  duplicateWarnings: DuplicateWarningDto[];
}

export interface ListResourcesResultDto {
  items: ResourceSummaryDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface UnregisteredEntityDto {
  entityType: LinkedEntityType;
  entityId: string;
  name: string;
  villageId: string;
  villageName: string;
  villageSlug: string | null;
  suggestedResourceGroup: ResourceGroup | null;
  detail: string | null;
}

export interface ListUnregisteredResultDto {
  items: UnregisteredEntityDto[];
  total: number;
  page: number;
  pageSize: number;
}
