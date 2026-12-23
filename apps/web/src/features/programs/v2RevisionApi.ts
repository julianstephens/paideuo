import type { components } from "../../../../../packages/contracts/generated/api";
import { apiRequest } from "../../lib/api/request";

export type V2RevisionCommand = components["schemas"]["V2RevisionCommand"];
export type V2RevisionPreviewRequest = components["schemas"]["V2SuccessorRevisionPreviewRequest"];
export type V2RevisionPreview = components["schemas"]["V2SuccessorRevisionPreview"];
export type V2RevisionCommitRequest = components["schemas"]["V2SuccessorRevisionCommitRequest"];
export type V2RevisionReceipt = components["schemas"]["V2SuccessorRevisionReceipt"];
export type V2RevisionHistoryItem = components["schemas"]["V2RevisionHistoryItem"];

const base = (programId: string) =>
    `/api/paideuo/programs/${encodeURIComponent(programId)}/v2/revisions`;

export const v2RevisionApi = {
    list: (programId: string, signal?: AbortSignal) =>
        apiRequest<V2RevisionHistoryItem[]>(base(programId), "GET", undefined, signal),
    preview: (programId: string, input: V2RevisionPreviewRequest, signal?: AbortSignal) =>
        apiRequest<V2RevisionPreview>(base(programId) + "/preview-successor", "POST", input, signal),
    commit: (programId: string, input: V2RevisionCommitRequest, signal?: AbortSignal) =>
        apiRequest<V2RevisionReceipt>(base(programId) + "/commit-successor", "POST", input, signal),
};
