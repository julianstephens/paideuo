type Preview = {
  programId: string;
  publicationReceiptId: string;
  publicationFingerprint: string;
  publishedCount: number;
  basisHash: string;
  runtimeCompatible: boolean;
  blocker: "routine_targets" | "execution_contract" | null;
} & (
  | { status: "ready" | "blocked"; authorityVersion: 0; runtimeCompatible: boolean }
  | { status: "selected" | "active"; authorityVersion: 1 }
);

export type ActivationRequest = {
  operationId: string;
  expectedBasisHash: string;
  expectedAuthorityVersion: 0;
};

const fail = (): never => {
  throw Error("Invalid activation preview.");
};
const key = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0 ? value : fail();
const hash = (value: unknown) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : fail();

export const inspectActivationPreview = (value: unknown, programId: string): Preview => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail();
  const p = value as Record<string, unknown>;
  if (
    p.programId !== programId ||
    p.executionEnabled !== (p.status === "active") ||
    p.completionEnabled !== (p.status === "active") ||
    p.offlineSyncAuthority !== "unverified" ||
    typeof p.publishedCount !== "number" ||
    !Number.isSafeInteger(p.publishedCount) ||
    p.publishedCount < 1
  )
    return fail();
  const common = {
    programId,
    publicationReceiptId: key(p.publicationReceiptId),
    publicationFingerprint: hash(p.publicationFingerprint),
    publishedCount: p.publishedCount,
    basisHash: hash(p.basisHash),
    blocker:
      p.blocker === "routine_targets"
        ? ("routine_targets" as const)
        : p.blocker === "execution_contract"
          ? ("execution_contract" as const)
          : null,
  };
  if (
    (p.status === "ready" || p.status === "blocked") &&
    p.kind === "v2_native_activation_preview" &&
    p.authorityVersion === 0 &&
    p.runtimeCompatible === (p.status === "ready")
  )
    return {
      ...common,
      status: p.status,
      authorityVersion: 0,
      runtimeCompatible: p.status === "ready",
    };
  if (
    (p.status === "selected" || p.status === "active") &&
    p.kind === "v2_native_authority" &&
    p.authorityVersion === 1 &&
    p.runtimeCompatible === (p.status === "active")
  )
    return {
      ...common,
      status: p.status,
      authorityVersion: 1,
      runtimeCompatible: p.status === "active",
    };
  return fail();
};

// Reuse the same operation on an ambiguous transport failure; a changed basis
// always requires a fresh, explicit confirmation.
export const activationRequest = (
  preview: Preview,
  previous: ActivationRequest | undefined,
  newOperationId: () => string,
): ActivationRequest => {
  if (preview.status !== "ready" || !preview.runtimeCompatible) return fail();
  return previous?.expectedBasisHash === preview.basisHash
    ? previous
    : {
        operationId: newOperationId(),
        expectedBasisHash: preview.basisHash,
        expectedAuthorityVersion: 0,
      };
};

// An uncertain publication or runtime read must not reveal legacy write controls.
export const programEditorMode = (
  runtime: { status: "pending" | "error" | "success"; enabled?: boolean },
  publication: { status: "pending" | "error" | "success"; count: number },
  terminalNative = false,
) => {
  if (runtime.status === "error" || publication.status === "error") return "unavailable";
  if (runtime.status !== "success" || publication.status !== "success") return "loading";
  if (runtime.enabled === true)
    return publication.count > 0 || terminalNative ? "active" : "unavailable";
  if (publication.count > 0) return "sealed";
  return runtime.enabled === false ? "legacy" : "unavailable";
};
