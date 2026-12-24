import { useState } from "react";
import { ClientResponseError } from "pocketbase";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, errorMessage } from "../../lib/api/request";
import {
  type Assessment,
  type Attestation,
  type Chain,
  type Decision,
  type Notes,
  type Proposal,
  type Receipt,
  type Ref,
  type Review,
  type ReviewPreview,
  type ReviewWorkspace,
  type Rule,
  type SavedAssessment,
  type Selector,
  validReceipt,
  sameRef,
} from "./reviewModel";
const base = (id: string) => "/api/paideuo/programs/" + encodeURIComponent(id) + "/v2";
const goalBase = "/api/paideuo/v2/goal-assessments";
const planning = "/api/paideuo/v2/planning-workspace";
type Write = { operationId: string; expectedVersion: number };
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, canonical(v)]),
  );
};
const same = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const write = async <T>(path: string, request: Write, key: string, verify: (p: T) => boolean) => {
  const receipt = validReceipt(await apiRequest<Receipt<T>>(path, "POST", request), request, key);
  if (!receipt.payload || !verify(receipt.payload))
    throw Error("Saved receipt does not match the exact request.");
  return receipt;
};
export const reviewKey = (owner: string, programId: string) =>
  ["programs", owner, "period-reviews", programId] as const;
export const ruleKey = (owner: string) => ["progression-rules", owner] as const;
export const assessmentKey = (owner: string) => ["goal-assessments", owner] as const;
export const useReviews = (owner: string, programId: string, enabled = true) =>
  useQuery({
    queryKey: reviewKey(owner, programId),
    enabled: !!owner && !!programId && enabled,
    retry: false,
    queryFn: ({ signal }) =>
      apiRequest<ReviewWorkspace>(base(programId) + "/period-reviews", "GET", undefined, signal),
  });
export const useRules = (owner: string) =>
  useQuery({
    queryKey: ruleKey(owner),
    enabled: !!owner,
    retry: false,
    queryFn: ({ signal }) =>
      apiRequest<{ progressionRule: Chain<Rule>[] }>(planning, "GET", undefined, signal),
  });
export const reviewApi = {
  preview: (id: string, period: Selector) =>
    apiRequest<ReviewPreview>(base(id) + "/period-reviews/preview", "POST", { period }),
  save: (
    id: string,
    key: string,
    input: Write & { period: Selector; expectedEvidenceHash: string; notes: Notes },
  ) =>
    write<Review>(
      base(id) + "/period-reviews/save",
      input,
      key,
      (p) =>
        p.programId === id &&
        p.period.key === key &&
        p.evidenceHash === input.expectedEvidenceHash &&
        same(p.period.selector, input.period) &&
        same(p.notes, input.notes),
    ),
  propose: (
    id: string,
    input: Write & {
      key: string;
      review: Ref;
      interpretation: string;
      progressionRule?: Ref;
      proposal: Proposal;
    },
  ) =>
    write<Decision>(
      base(id) + "/review-decisions/propose",
      input,
      input.key,
      (p) =>
        p.programId === id &&
        p.status === "proposed" &&
        sameRef(p.review, input.review) &&
        p.interpretation === input.interpretation &&
        same(p.proposal, input.proposal) &&
        same(p.progressionRule, input.progressionRule ?? null) &&
        !!p.previewId &&
        /^[a-f0-9]{64}$/.test(p.previewHash) &&
        p.resultingRevision === null,
    ),
  resolve: (
    id: string,
    action: "apply" | "dismiss",
    input: Write & { key: string; decision: Ref; confirm?: true; reason?: string },
  ) =>
    write<Decision>(
      base(id) + "/review-decisions/" + action,
      input,
      input.key,
      (p) =>
        p.programId === id &&
        (action === "apply"
          ? p.status === "applied" &&
            p.resultingRevision?.status === "committed" &&
            !!p.resultingRevision.revisionReceiptId
          : p.status === "dismissed" && p.resolution === input.reason),
    ),
  saveRule: (input: Write & { key: string; kind: "progressionRule"; payload: Rule }) =>
    write<Rule>(planning + "/save", input, input.key, (p) => same(p, input.payload)),
  assessments: (signal?: AbortSignal) =>
    apiRequest<{ assessments: Chain<SavedAssessment>[] }>(goalBase, "GET", undefined, signal),
  assess: (goal: Ref) =>
    apiRequest<Assessment & { version: number }>(goalBase + "/preview", "POST", { goal }),
  saveAssessment: (
    input: Write & {
      goal: Ref;
      expectedEvidenceHash: string;
      interpretation: string;
      attestation?: Attestation;
      reviewReferences?: Ref[];
    },
  ) =>
    write<SavedAssessment>(
      goalBase + "/save",
      input,
      input.goal.key,
      (p) =>
        sameRef(p.evidence.goal, input.goal) &&
        p.evidenceHash === input.expectedEvidenceHash &&
        p.interpretation === input.interpretation &&
        p.attestation === (input.attestation ?? null) &&
        same(p.reviewReferences, input.reviewReferences ?? []),
    ),
};
// Preserve the exact operation id and request when transport/receipt readback is uncertain.
// Definitive request conflicts must be refreshed rather than retried with stale inputs.
export const useSealedWrite = <T, R>(
  send: (request: T) => Promise<R>,
  onSaved: (receipt: R) => void | Promise<void>,
) => {
  const [pending, setPending] = useState<T>();
  const mutation = useMutation({
    mutationFn: send,
    retry: false,
    onSuccess: async (receipt) => {
      setPending(undefined);
      await onSaved(receipt);
    },
    onError: (e) => {
      if (e instanceof ClientResponseError && e.status >= 400 && e.status < 500)
        setPending(undefined);
    },
  });
  return {
    ...mutation,
    locked: pending !== undefined,
    conflict: mutation.error instanceof ClientResponseError && mutation.error.status === 409,
    send: (request: T) => {
      if (pending || mutation.isPending) return;
      setPending(request);
      mutation.mutate(request);
    },
    retrySame: () => {
      if (pending && !mutation.isPending) mutation.mutate(pending);
    },
    message: mutation.isError
      ? errorMessage(
          mutation.error,
          pending
            ? "Save outcome is uncertain. Retry the same request before editing."
            : "Unable to save.",
        )
      : undefined,
  };
};
