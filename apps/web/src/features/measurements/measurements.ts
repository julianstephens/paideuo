import { apiRequest } from "../../lib/api/request";

const base = "/api/paideuo/v1/performance-measurements";

// ── types ─────────────────────────────────────────────────────────────────────

export type FieldType = "number" | "duration" | "enum" | "text";
export type DefinitionCategory = "climbing" | "strength" | "conditioning" | "mobility" | "other";
export type DefinitionStatus = "draft" | "published" | "archived";
export type ComparisonDirection = "higher" | "lower" | "none";
export type DefinitionSource = "system" | "user";

export type FieldDefinition = {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  choices?: string[];
  help?: string;
};

export type ComparisonSpec = {
  metric: string;
  unit?: string;
  direction: ComparisonDirection;
};

export type PerformanceDefinition = {
  id: string;
  slug: string;
  version: number;
  name: string;
  description: string;
  instructions: string;
  category: DefinitionCategory;
  source: DefinitionSource;
  ownerId: string | null;
  status: DefinitionStatus;
  sortOrder: number | null;
  fields: FieldDefinition[];
  comparison: ComparisonSpec | null;
  created: string;
  updated: string;
};

export type PerformanceRecord = {
  id: string;
  ownerId: string;
  definitionId: string;
  definitionVersion: number;
  definitionSnapshot: PerformanceDefinition | null;
  recordedAt: string;
  localDate: string | null;
  notes: string | null;
  values: Record<string, unknown>;
  operationId: string | null;
  revision: number;
  created: string;
  updated: string;
};

export type DefinitionListResponse = {
  definitions: PerformanceDefinition[];
  schemaVersion: number;
};

export type RecordListResponse = {
  records: PerformanceRecord[];
  nextCursor: string | null;
  hasMore: boolean;
};

export type CreateDefinitionBody = {
  slug: string;
  name: string;
  description?: string;
  instructions?: string;
  category: DefinitionCategory;
  fields: FieldDefinition[];
  comparison?: ComparisonSpec | null;
  sortOrder?: number | null;
};

export type PatchDefinitionBody = {
  name?: string;
  description?: string;
  instructions?: string;
  category?: DefinitionCategory;
  fields?: FieldDefinition[];
  comparison?: ComparisonSpec | null;
  sortOrder?: number | null;
};

export type CreateRecordBody = {
  definitionId: string;
  recordedAt: string;
  localDate?: string | null;
  notes?: string | null;
  values: Record<string, unknown>;
  operationId?: string | null;
};

export type PatchRecordBody = {
  recordedAt?: string;
  localDate?: string | null;
  notes?: string | null;
  values?: Record<string, unknown>;
  expectedRevision?: number | null;
};

// ── query keys ────────────────────────────────────────────────────────────────

export const measurementKeys = {
  definitions: (ownerId: string) => ["perf-definitions", ownerId] as const,
  definition: (id: string) => ["perf-definition", id] as const,
  versions: (id: string) => ["perf-definition-versions", id] as const,
  records: (ownerId: string, definitionId?: string) =>
    ["perf-records", ownerId, definitionId] as const,
  latest: (definitionId: string) => ["perf-latest", definitionId] as const,
};

// ── API ───────────────────────────────────────────────────────────────────────

export const measurementsApi = {
  // Definitions
  listDefinitions: (includeArchived = false, signal?: AbortSignal) =>
    apiRequest<DefinitionListResponse>(
      `${base}/definitions${includeArchived ? "?includeArchived=true" : ""}`,
      "GET",
      undefined,
      signal,
    ),

  getDefinition: (id: string, signal?: AbortSignal) =>
    apiRequest<PerformanceDefinition>(
      `${base}/definitions/${encodeURIComponent(id)}`,
      "GET",
      undefined,
      signal,
    ),

  listVersions: (id: string, signal?: AbortSignal) =>
    apiRequest<{ versions: PerformanceDefinition[] }>(
      `${base}/definitions/${encodeURIComponent(id)}/versions`,
      "GET",
      undefined,
      signal,
    ),

  createDefinition: (body: CreateDefinitionBody) =>
    apiRequest<PerformanceDefinition>(`${base}/definitions`, "POST", body),

  patchDefinition: (id: string, body: PatchDefinitionBody) =>
    apiRequest<PerformanceDefinition>(
      `${base}/definitions/${encodeURIComponent(id)}`,
      "PATCH",
      body,
    ),

  publishDefinition: (id: string) =>
    apiRequest<PerformanceDefinition>(
      `${base}/definitions/${encodeURIComponent(id)}/publish`,
      "POST",
    ),

  archiveDefinition: (id: string) =>
    apiRequest<PerformanceDefinition>(
      `${base}/definitions/${encodeURIComponent(id)}/archive`,
      "POST",
    ),

  newVersionDefinition: (id: string, body?: PatchDefinitionBody) =>
    apiRequest<PerformanceDefinition>(
      `${base}/definitions/${encodeURIComponent(id)}/new-version`,
      "POST",
      body,
    ),

  cloneDefinition: (id: string, body?: { slug?: string } & PatchDefinitionBody) =>
    apiRequest<PerformanceDefinition>(
      `${base}/definitions/${encodeURIComponent(id)}/clone`,
      "POST",
      body,
    ),

  // Records
  listRecords: (
    params: {
      definitionId?: string;
      start?: string;
      end?: string;
      limit?: number;
      cursor?: string;
    },
    signal?: AbortSignal,
  ) => {
    const qs = new URLSearchParams();
    if (params.definitionId) qs.set("definitionId", params.definitionId);
    if (params.start) qs.set("start", params.start);
    if (params.end) qs.set("end", params.end);
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.cursor) qs.set("cursor", params.cursor);
    const q = qs.toString();
    return apiRequest<RecordListResponse>(
      `${base}/records${q ? "?" + q : ""}`,
      "GET",
      undefined,
      signal,
    );
  },

  getLatestRecord: (definitionId: string, signal?: AbortSignal) =>
    apiRequest<{ record: PerformanceRecord | null }>(
      `${base}/records/latest?definitionId=${encodeURIComponent(definitionId)}`,
      "GET",
      undefined,
      signal,
    ),

  createRecord: (body: CreateRecordBody) =>
    apiRequest<PerformanceRecord>(`${base}/records`, "POST", body),

  patchRecord: (id: string, body: PatchRecordBody) =>
    apiRequest<PerformanceRecord>(`${base}/records/${encodeURIComponent(id)}`, "PATCH", body),

  deleteRecord: (id: string) =>
    apiRequest<void>(`${base}/records/${encodeURIComponent(id)}`, "DELETE"),
};

// ── helpers ───────────────────────────────────────────────────────────────────

export const categoryLabels: Record<DefinitionCategory, string> = {
  climbing: "Climbing",
  strength: "Strength",
  conditioning: "Conditioning",
  mobility: "Mobility",
  other: "Other",
};

export const statusLabels: Record<DefinitionStatus, string> = {
  draft: "Draft",
  published: "Published",
  archived: "Archived",
};

export const statusColorPalette: Record<DefinitionStatus, string> = {
  draft: "gray",
  published: "teal",
  archived: "gray",
};

export const fieldTypeLabels: Record<FieldType, string> = {
  number: "Number",
  duration: "Duration (s)",
  enum: "Choice",
  text: "Text",
};

export const categoryOptions: DefinitionCategory[] = [
  "climbing",
  "strength",
  "conditioning",
  "mobility",
  "other",
];
