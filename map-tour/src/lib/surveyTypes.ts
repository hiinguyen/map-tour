// Frontend TypeScript mirror of server survey FormDef and API DTOs (ARCHITECTURE §3, §5, CR-01).

export type FormKey = 'kien_truc' | 'my_thuat' | 'phi_vat_the' | 'canh_quan' | 'san_pham';

export type FieldType =
  | 'text'
  | 'textarea'
  | 'integer'
  | 'decimal'
  | 'year'
  | 'boolean'
  | 'single'
  | 'multi'
  | 'geo_point'
  | 'geo_points'
  | 'images'
  | 'documents';

export const MEDIA_FIELD_TYPES = ['images', 'documents'] as const;
export type MediaFieldType = (typeof MEDIA_FIELD_TYPES)[number];

export function isMediaFieldType(type: FieldType): type is MediaFieldType {
  return type === 'images' || type === 'documents';
}

export interface OptionDef {
  value: string;
  label: string;
  allowsDetail?: boolean;
  parent?: string;
  help?: string;
}

export interface VisibleWhen {
  field: string;
  equals?: string | boolean;
  anyOf?: string[];
}

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  help?: string;
  aspect?: string;
  options?: OptionDef[];
  optionsFrom?: string;
  unit?: string;
  min?: number;
  max?: number;
  maxLength?: number;
  maxWords?: number;
  maxItems?: number;
  restricted?: boolean;
  requiredOnSubmit?: boolean;
  requiredOnApprove?: boolean;
  visibleWhen?: VisibleWhen;
}

export interface SectionDef {
  key: string;
  title: string;
  fields: FieldDef[];
}

export interface FormDef {
  key: FormKey;
  code: '4.1.1' | '4.1.2' | '4.1.3' | '4.1.4' | '4.1.5';
  version: string;
  displayName: string;
  sections: SectionDef[];
}

export type FieldErrorCode =
  | 'unknown_field'
  | 'wrong_bucket'
  | 'invalid_type'
  | 'invalid_format'
  | 'invalid_option'
  | 'invalid_parent'
  | 'too_long'
  | 'too_many_words'
  | 'out_of_range'
  | 'too_many_items'
  | 'duplicate'
  | 'detail_not_allowed'
  | 'required'
  | 'required_on_approve'
  | 'max_depth_exceeded'
  | 'category_not_selectable';

export interface FieldError {
  field: string;
  code: FieldErrorCode;
  message: string;
}

export type SurveyStatus = 'draft' | 'submitted' | 'returned' | 'approved' | 'rejected';
export type SurveySource = 'admin' | 'public';

export type SurveyEventAction =
  | 'created'
  | 'saved'
  | 'submitted'
  | 'admin_edited'
  | 'returned'
  | 'approved'
  | 'rejected'
  | 'media_added'
  | 'media_removed'
  | 'categorized';

export type ResourceCategoryOrigin = 'standard' | 'admin';

export interface ResourceCategoryRef {
  code: string;
  name: string;
  path: string[];
}

export interface ResourceCategoryNode {
  code: string;
  parentCode: string | null;
  level: number;
  name: string;
  examples: string | null;
  sortOrder: number;
  isLeaf: boolean;
  isActive: boolean;
  isSelectable: boolean;
  selectable: boolean;
  origin: ResourceCategoryOrigin;
  usageCount: number;
  branchUsageCount: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
  path: string[];
}

export interface CreateResourceCategoryInput {
  code?: string;
  parentCode: string | null;
  name: string;
  examples?: string | null;
  sortOrder?: number;
  isActive?: boolean;
  isSelectable?: boolean;
  note?: string;
}

export interface UpdateResourceCategoryInput {
  revision: number;
  name?: string;
  examples?: string | null;
  sortOrder?: number;
  parentCode?: string | null;
  isSelectable?: boolean;
  note?: string;
}

export interface ResourceCategoryToggleResultDto {
  category: ResourceCategoryNode;
  affectedRecordCount: number;
  affectedBranchRecordCount: number;
  descendantCount: number;
}

export interface ResourceCategoryImpactDto {
  code: string;
  name: string;
  origin: ResourceCategoryOrigin;
  isActive: boolean;
  isLeaf: boolean;
  usageCount: number;
  branchUsageCount: number;
  descendantCount: number;
  currentParentCode: string | null;
  currentPath: string[];
  targetParentCode: string | null;
  targetPath: string[] | null;
  moveAllowed: boolean | null;
  moveBlockCode: string | null;
  moveBlockReason: string | null;
}

export type ResourceCategoryEventAction = 'created' | 'updated' | 'moved' | 'deactivated' | 'reactivated';

export interface ResourceCategoryEventDto {
  id: string;
  categoryCode: string;
  action: ResourceCategoryEventAction;
  actor: 'admin';
  actorLabel: string;
  requestId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  note: string | null;
  createdAt: string;
}

export interface SurveyCategories {
  primary: ResourceCategoryRef | null;
  secondary: ResourceCategoryRef[];
}

export interface ResourceCategoryCatalogueDto {
  categories: ResourceCategoryNode[];
  suggestions: Record<FormKey, string[]>;
}

export interface SetSurveyCategoriesInput {
  revision: number;
  primary: string | null;
  secondary: string[];
}

export interface SurveyEventDto {
  id: string;
  action: SurveyEventAction;
  actor: 'contributor' | 'admin';
  note: string | null;
  createdAt: string;
}

export interface SurveySubmittedSnapshotDto {
  title: string;
  answers: Record<string, unknown>;
  restrictedAnswers: Record<string, unknown>;
  createdAt: string;
}

export interface SurveySummaryDto {
  id: string;
  formKey: FormKey;
  formCode: FormDef['code'];
  title: string;
  villageId: string;
  villageName: string;
  source: SurveySource;
  status: SurveyStatus;
  contributorName: string | null;
  primaryCategory: ResourceCategoryRef | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
  reviewedAt: string | null;
}

export interface SurveyLinksDto {
  heritageBuildingId: string | null;
  siteId: string | null;
  intangibleHeritageItemId: string | null;
  craftProductId: string | null;
}

export interface SurveyMediaItemDto {
  id: string;
  field: string;
  kind: string;
  caption: string | null;
  url: string;
  createdAt: string;
}

export interface ContributionRecordDto {
  id: string;
  formKey: FormKey;
  formCode: FormDef['code'];
  formVersion: string;
  title: string;
  villageId: string;
  villageName: string;
  status: SurveyStatus;
  revision: number;
  contributorName: string | null;
  contributorContact: string | null;
  consentAt: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  answers: Record<string, unknown>;
  restrictedAnswers: Record<string, unknown>;
  media: SurveyMediaItemDto[];
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
}

export interface SurveyRecordDto extends ContributionRecordDto {
  source: SurveySource;
  returnAllowed: boolean;
  links: SurveyLinksDto;
  categories: SurveyCategories;
  suggestedCategoryCodes: string[];
  events: SurveyEventDto[];
  submittedSnapshot: SurveySubmittedSnapshotDto | null;
}

export interface CommonSurveyRecord extends ContributionRecordDto {
  links?: SurveyLinksDto;
}

export interface SurveyLinkOptionsDto {
  buildings: Array<{ id: string; name: string }>;
  sites: Array<{ id: string; name: string }>;
  intangibleItems: Array<{ id: string; name: string }>;
  craftProducts: Array<{ id: string; name: string }>;
}

export interface SingleAnswerValue {
  value: string;
  detail?: string;
}

export interface MultiAnswerValue {
  values: string[];
  detail?: string;
}

export interface GeoPointValue {
  lat: number;
  lng: number;
}

export interface GeoPointItemValue {
  lat: number;
  lng: number;
  label?: string;
}

export interface CreateContributionInput {
  formKey: FormKey;
  villageId: string;
  title: string;
  contributorName: string;
  contributorContact?: string;
  consent: boolean;
  website?: string;
}

export interface CreateContributionResult {
  record: ContributionRecordDto;
  token: string;
}

export interface SaveContributionInput {
  revision: number;
  title: string;
  answers: Record<string, unknown>;
  restrictedAnswers: Record<string, unknown>;
}

export interface SaveSurveyDraftInput {
  revision: number;
  title: string;
  villageId?: string;
  links?: SurveyLinksDto;
  answers: Record<string, unknown>;
  restrictedAnswers: Record<string, unknown>;
}

export interface UploadSurveyMediaResult {
  media: SurveyMediaItemDto;
  revision: number;
}

export interface DeleteSurveyMediaResult {
  ok: true;
  revision: number;
}
