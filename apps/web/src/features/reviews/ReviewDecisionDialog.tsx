import {
  Badge,
  Button,
  Checkbox,
  Flex,
  Grid,
  Heading,
  Stack,
  Text,
  Textarea,
} from "@chakra-ui/react";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { Notice, Panel } from "../../components/ui";
import { apiRequest, errorMessage } from "../../lib/api/request";
import {
  civilOffset,
  draftIsCurrent,
  inspectStructuralPreview,
  workspacePath,
  type StructuralPreview,
  type StructuralWorkspace,
} from "../programs/structuralWorkspaceModel";
import { V2RevisionEditor } from "../programs/V2RevisionEditor";
import type { PublishedWorkout } from "../programs/v2PublishedPlanModel";
import { reviewApi, useSealedWrite } from "./reviewApi";
import {
  exactRef,
  human,
  scopeFits,
  decisionIsCurrent,
  type Decision,
  type Evaluation,
  type Proposal,
  type Receipt,
  type Review,
  type ReviewWorkspace,
} from "./reviewModel";
import { ChangeList, EvaluationRows, ReviewDialog, Select, WriteStatus } from "./ReviewUI";

export const NewDecision = ({
  review,
  evaluation,
  owner,
  workspace,
  published,
  workouts,
  completed,
  today,
  onClose,
  onSaved,
}: {
  review: Receipt<Review>;
  evaluation?: Evaluation;
  owner: string;
  workspace: StructuralWorkspace;
  published: ReviewWorkspace;
  workouts: PublishedWorkout[];
  completed: string[];
  today: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) => {
  const programId = review.payload.programId;
  const scope = evaluation?.recommendation.scope;
  const futureFrom = [
    today,
    civilOffset(
      [review.payload.period.window.end, review.payload.evidence.asOfLocalDate].sort()[0],
      1,
    ),
  ]
    .sort()
    .at(-1)!;
  const [kind, setKind] = useState<Proposal["kind"]>(
    scope === "cycle" || scope === "program" ? "structural" : "occurrence",
  );
  const [reason, setReason] = useState(evaluation?.recommendation.description ?? "");
  const [draftId, setDraftId] = useState("");
  const [step, setStep] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const drafts = workspace.drafts.filter(
    (d) => draftIsCurrent(workspace, d) && d.effectiveLocalDate >= futureFrom,
  );
  const selected = drafts.find((d) => d.draftId === draftId);
  const preview = useMutation({
    mutationFn: async () => {
      if (!selected) throw Error("Select a current draft.");
      return inspectStructuralPreview(
        await apiRequest<StructuralPreview>(
          "/api/paideuo/programs/" +
            encodeURIComponent(programId) +
            "/v2/structural-revision/preview",
          "POST",
          { draftId: selected.draftId },
        ),
        workspace,
        selected,
      );
    },
  });
  const request = (proposal: Proposal, operationId: string) => {
    if (!scopeFits(scope, proposal)) throw Error("Proposal must match the rule scope.");
    return {
      key,
      expectedVersion: 0,
      operationId,
      review: exactRef(review),
      interpretation: reason.trim(),
      ...(evaluation ? { progressionRule: evaluation.rule } : {}),
      proposal,
    };
  };
  const save = useSealedWrite(
    (input: ReturnType<typeof request>) => reviewApi.propose(programId, input),
    async () => {
      await onSaved();
      onClose();
    },
  );
  if (step && kind === "occurrence")
    return (
      <V2RevisionEditor
        programId={programId}
        ownerId={owner}
        publicationVersion={published.publicationVersion}
        authorityBasis={published.authorityBasis}
        workouts={workouts}
        cycles={[]}
        completed={new Set(completed)}
        proposalMode={{
          scope: scope === "occurrence" || scope === "source-prescription" ? scope : undefined,
          futureFrom,
          onPropose: async (commands, operationId) => {
            await reviewApi.propose(
              programId,
              request({ kind: "occurrence", commands }, operationId),
            );
            await onSaved();
          },
        }}
        onClose={onClose}
      />
    );
  return (
    <ReviewDialog
      title="Create a targeted revision"
      onClose={onClose}
      locked={save.locked || preview.isPending}
    >
      <Panel gap="2">
        <Heading size="sm">Observed evidence</Heading>
        <Text>
          {review.payload.period.label} · {review.payload.period.window.start} –{" "}
          {review.payload.period.window.end}
        </Text>
        <Text fontSize="sm" color="fg.muted">
          Saved review v{review.version} · publication v{review.payload.evidence.publicationVersion}{" "}
          · {review.payload.evidence.sessions.length} session records ·{" "}
          {review.payload.evidence.checkIns.length} check-ins
        </Text>
        {evaluation && <EvaluationRows evaluations={[evaluation]} />}
      </Panel>
      <Stack gap="2">
        <Text fontWeight="medium" fontSize="sm">
          Reason for change
        </Text>
        <Textarea
          aria-label="Reason for change"
          value={reason}
          maxLength={10000}
          disabled={save.locked || step}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Interpret the evidence and explain the adjustment"
        />
      </Stack>
      <Select
        label="Revision type"
        value={kind}
        disabled={save.locked || step || !!scope}
        onChange={(v) => {
          setKind(v as Proposal["kind"]);
          preview.reset();
        }}
      >
        <option value="occurrence">Future occurrence / source prescription</option>
        <option value="structural">Saved structural draft</option>
      </Select>
      <Text color="fg.muted" fontSize="sm">
        Apply from {futureFrom} or later. Completed history and the current publication remain
        unchanged until you separately confirm a saved decision.
      </Text>
      {kind === "structural" && (
        <Panel gap="3">
          <Select
            label="Working draft"
            value={draftId}
            disabled={save.locked || preview.isPending || step}
            onChange={(v) => {
              setDraftId(v);
              preview.reset();
            }}
          >
            <option value="">Select a saved draft</option>
            {drafts.map((d) => (
              <option key={d.draftId} value={d.draftId}>
                Effective {d.effectiveLocalDate} · {d.draftId}
              </option>
            ))}
          </Select>
          {!drafts.length && (
            <Notice>
              No current drafts starting after the reviewed period.{" "}
              <Link to={workspacePath(programId, { view: "copy" })}>
                Create a structural working copy
              </Link>
              , save it without publishing, then return to this review.
            </Notice>
          )}
          {preview.isError && (
            <Notice role="alert">
              {errorMessage(preview.error, "Unable to verify draft preview.")}
            </Notice>
          )}
          {preview.data && (
            <>
              <Badge colorPalette={preview.data.commitEnabled ? "teal" : "red"}>
                {preview.data.commitEnabled ? "Ready for proposal" : "Blocked"}
              </Badge>
              {preview.data.conflicts.map((c, i) => (
                <Notice key={i} role="alert">
                  {c.message}
                </Notice>
              ))}
              <ChangeList changes={preview.data.changes} />
            </>
          )}
        </Panel>
      )}
      <WriteStatus state={save} />
      {save.conflict && (
        <Notice role="alert">
          Refresh the review and save current evidence before making another proposal.
        </Notice>
      )}
      <Flex justify="end" gap="2" wrap="wrap">
        <Button variant="outline" disabled={save.locked || preview.isPending} onClick={onClose}>
          Cancel
        </Button>
        {kind === "structural" && step && (
          <Button
            variant="outline"
            disabled={save.locked || preview.isPending}
            onClick={() => {
              setStep(false);
              preview.reset();
            }}
          >
            Edit selection
          </Button>
        )}
        {kind === "occurrence" ? (
          <Button colorPalette="teal" disabled={!reason.trim()} onClick={() => setStep(true)}>
            Continue to revision preview
          </Button>
        ) : preview.data?.commitEnabled && step ? (
          <Button
            colorPalette="teal"
            disabled={!reason.trim() || save.locked || save.conflict}
            loading={save.isPending}
            onClick={() => save.send(request({ kind: "structural", draftId }, crypto.randomUUID()))}
          >
            Save proposed decision
          </Button>
        ) : (
          <Button
            colorPalette="teal"
            disabled={!selected || !reason.trim() || preview.isPending || save.locked}
            loading={preview.isPending}
            onClick={() => {
              setStep(true);
              preview.mutate();
            }}
          >
            Preview draft changes
          </Button>
        )}
      </Flex>
    </ReviewDialog>
  );
};

export const ResolveDecision = ({
  decision,
  published,
  closed,
  onClose,
  onSaved,
}: {
  decision: Receipt<Decision>;
  published: ReviewWorkspace;
  closed: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) => {
  const p = decision.payload;
  const [confirm, setConfirm] = useState(false);
  const [reason, setReason] = useState("");
  const [mode, setMode] = useState<"apply" | "dismiss">("apply");
  const current = decisionIsCurrent(p, published) && !closed;
  const save = useSealedWrite(
    (input: { action: "apply" | "dismiss"; operationId: string; reason?: string }) =>
      reviewApi.resolve(p.programId, input.action, {
        key: decision.key,
        decision: exactRef(decision),
        expectedVersion: decision.version,
        operationId: input.operationId,
        ...(input.action === "apply" ? { confirm: true as const } : { reason: input.reason }),
      }),
    async () => {
      await onSaved();
      onClose();
    },
  );
  return (
    <ReviewDialog title="Revision review" onClose={onClose} locked={save.locked} wide>
      <Grid
        gap="2"
        templateColumns={{ base: "repeat(2,minmax(0,1fr))", md: "repeat(4,minmax(0,1fr))" }}
      >
        {[
          ["History", "Protected"],
          ["Proposed changes", String(p.changes.length)],
          ["Basis", "Publication v" + p.publicationVersion],
          ["Decision", human(p.status)],
        ].map(([label, value]) => (
          <Panel key={label} p="3" gap="1" borderRadius="md">
            <Text fontSize="xs" color="fg.muted">
              {label}
            </Text>
            <Heading size="md">{value}</Heading>
          </Panel>
        ))}
      </Grid>
      <Panel gap="2" p="3" borderRadius="md">
        <Flex justify="space-between" wrap="wrap" gap="2">
          <Heading size="md">{human(p.status)} decision</Heading>
          <Badge>v{decision.version}</Badge>
        </Flex>
        <Text>{p.interpretation}</Text>
        <Text fontSize="sm" color="fg.muted">
          Review v{p.review.version} · publication v{p.publicationVersion} ·{" "}
          {p.scope.map(human).join(", ")}
        </Text>
        {p.progressionRule && (
          <Text fontSize="sm">Progression rule v{p.progressionRule.version}</Text>
        )}
        {p.resultingRevision && (
          <Text>
            Published v{p.resultingRevision.publicationVersion} · receipt{" "}
            {p.resultingRevision.revisionReceiptId}
          </Text>
        )}
        {p.resolution && <Text>Dismissed: {p.resolution}</Text>}
      </Panel>
      <Grid
        gap="2"
        alignItems="start"
        templateColumns={{
          base: "minmax(0,1fr)",
          md: p.status === "proposed" ? "minmax(0,3fr) minmax(0,2fr)" : "minmax(0,1fr)",
        }}
      >
        <Panel gap="2" p="3" borderRadius="md">
          <ChangeList changes={p.changes} />
        </Panel>
        {p.status === "proposed" && (
          <Panel gap="3" p="3" borderRadius="md">
            <Heading size="sm">Publication checks</Heading>
            <Text fontSize="sm">
              Saved preview {p.previewId}. The server rechecks the reviewed evidence, publication
              authority and exact preview before committing. Completed or offline execution
              constraints cannot be bypassed.
            </Text>
            {!current && (
              <Notice role="alert">
                This proposal is no longer based on the latest review and publication, or the
                program is closed. It cannot be applied.
              </Notice>
            )}
            <Select
              label="Decision"
              value={mode}
              disabled={save.locked}
              onChange={(v) => {
                setMode(v as typeof mode);
                setConfirm(false);
              }}
            >
              <option value="apply">Apply revision</option>
              <option value="dismiss">Dismiss suggestion</option>
            </Select>
            {mode === "apply" ? (
              <Checkbox.Root
                checked={confirm}
                disabled={!current || save.locked}
                onCheckedChange={(e) => setConfirm(e.checked === true)}
              >
                <Checkbox.HiddenInput />
                <Checkbox.Control />
                <Checkbox.Label>Confirm publication of these exact changes</Checkbox.Label>
              </Checkbox.Root>
            ) : (
              <Textarea
                aria-label="Dismissal reason"
                placeholder="Why are you dismissing this proposal?"
                maxLength={2000}
                disabled={save.locked}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            )}
            <WriteStatus state={save} />
            {save.conflict && (
              <Notice role="alert">
                This exact decision could not be resolved. Close and refresh to review the current
                state.
              </Notice>
            )}
            <Flex justify="end" gap="2">
              <Button variant="outline" disabled={save.locked} onClick={onClose}>
                Cancel
              </Button>
              <Button
                colorPalette={mode === "apply" ? "teal" : "gray"}
                disabled={
                  save.locked ||
                  save.conflict ||
                  (mode === "apply" ? !current || !confirm : !reason.trim())
                }
                loading={save.isPending}
                onClick={() =>
                  save.send({
                    action: mode,
                    operationId: crypto.randomUUID(),
                    ...(mode === "dismiss" ? { reason: reason.trim() } : {}),
                  })
                }
              >
                {mode === "apply" ? "Confirm and publish revision" : "Dismiss decision"}
              </Button>
            </Flex>
          </Panel>
        )}
      </Grid>
    </ReviewDialog>
  );
};
