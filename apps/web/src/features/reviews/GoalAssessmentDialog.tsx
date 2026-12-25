import { Badge, Button, Flex, Heading, Stack, Text, Textarea } from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Notice, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { goalTargetText, type Version } from "../annual-plan/seasonModel";
import type { ProgramSummary } from "../programs/programs";
import { assessmentKey, reviewApi, useReviews, useSealedWrite } from "./reviewApi";
import {
  displayNumber,
  exactRef,
  human,
  sameRef,
  type Assessment,
  type Attestation,
  type Ref,
} from "./reviewModel";
import { ReviewDialog, Select, WriteStatus } from "./ReviewUI";

const AssessmentEvidence = ({ assessment }: { assessment: Assessment }) => (
  <Panel gap="3">
    <Flex justify="space-between" gap="2" wrap="wrap">
      <Heading size="sm">Assessment evidence</Heading>
      <Badge colorPalette={assessment.status === "met" ? "teal" : "gray"}>
        {human(assessment.status)}
      </Badge>
    </Flex>
    <Text fontSize="sm">
      Goal v{assessment.evidence.goal.version} · Declared status:{" "}
      {human(assessment.evidence.declaredStatus)}
    </Text>
    {assessment.status !== "manual_assessment_required" && (
      <>
        <Text fontSize="sm">
          Latest observation:{" "}
          {assessment.latest
            ? displayNumber(assessment.latest.value, " " + assessment.latest.unit)
            : "No observation"}
        </Text>
        <Text fontSize="sm">
          First qualifying:{" "}
          {assessment.firstQualifying
            ? (assessment.firstQualifying.localDate ?? assessment.firstQualifying.recordedAt) +
              " · " +
              displayNumber(assessment.firstQualifying.value, " " + assessment.firstQualifying.unit)
            : "None"}
        </Text>
        <Text fontSize="sm">
          Deadline: {assessment.evidence.targetDate ?? "Not set"} ·{" "}
          {assessment.metByDeadline === true
            ? "Met by deadline"
            : assessment.metByDeadline === false
              ? "Met after deadline"
              : "Not established"}
        </Text>
        <Stack gap="1" maxH="250px" overflowY="auto">
          {assessment.evidence.observations.map((o) => (
            <Flex
              key={o.recordId}
              borderBottomWidth="1px"
              py="2"
              gap="2"
              justify="space-between"
              wrap="wrap"
            >
              <Text fontSize="sm">
                {o.localDate ?? o.recordedAt} · {displayNumber(o.value, " " + o.unit)} · r
                {o.revision}
              </Text>
              <Badge>{o.met === null ? "Missing value" : o.met ? "Qualifies" : "Not met"}</Badge>
            </Flex>
          ))}
        </Stack>
        {assessment.evidence.missingReferences.length > 0 && (
          <Notice>
            {assessment.evidence.missingReferences.length} referenced observations are no longer
            available.
          </Notice>
        )}
      </>
    )}
  </Panel>
);

export const GoalAssessmentDialog = ({
  goal,
  owner,
  programs,
  onClose,
}: {
  goal: Version<"trainingGoal">;
  owner: string;
  programs: ProgramSummary[];
  onClose: () => void;
}) => {
  const client = useQueryClient();
  const history = useQuery({
    queryKey: assessmentKey(owner),
    queryFn: ({ signal }) => reviewApi.assessments(signal),
    retry: false,
  });
  const chain = history.data?.assessments.find((c) => c.key === goal.key);
  const [version, setVersion] = useState("");
  const selected = chain?.versions.find((v) => String(v.version) === version);
  const [interpretation, setInterpretation] = useState("");
  const [attestation, setAttestation] = useState<Attestation | "">("");
  const [program, setProgram] = useState("");
  const [links, setLinks] = useState<Ref[]>([]);
  const [link, setLink] = useState("");
  const reviews = useReviews(owner, program, !!program);
  const reviewVersions = reviews.data?.reviews.flatMap((r) => r.versions) ?? [];
  const preview = useMutation({ mutationFn: () => reviewApi.assess(exactRef(goal)) });
  const p = preview.data;
  const manual = p?.status === "manual_assessment_required";
  const current = p && sameRef(p.evidence.goal, goal) && p.version === (chain?.latest.version ?? 0);
  const save = useSealedWrite(reviewApi.saveAssessment, async (receipt) => {
    await client.invalidateQueries({ queryKey: assessmentKey(owner) });
    setVersion(String(receipt.version));
    preview.reset();
  });
  const archived = goal.payload.status === "archived";
  return (
    <ReviewDialog title="Assess training goal" onClose={onClose} locked={save.locked}>
      <Panel gap="2">
        <Heading size="md">{goal.payload.title}</Heading>
        <Text>{goalTargetText(goal.payload)}</Text>
        <Text fontSize="sm" color="fg.muted">
          Goal v{goal.version} · {goal.payload.targetDate ?? "No target date"}
        </Text>
        <Notice>
          An assessment records evidence and your interpretation. It does not change the goal's
          declared lifecycle status.
        </Notice>
      </Panel>
      {history.isPending && <Text>Loading assessment history…</Text>}
      {history.isError && (
        <Notice role="alert">
          Unable to load assessment history.{" "}
          <Button size="xs" onClick={() => void history.refetch()}>
            Retry
          </Button>
        </Notice>
      )}
      {chain && (
        <Select
          label="Assessment history"
          value={version}
          disabled={save.locked}
          onChange={setVersion}
        >
          <option value="">New assessment</option>
          {[...chain.versions].reverse().map((v) => (
            <option key={v.version} value={v.version}>
              Assessment v{v.version} · goal v{v.payload.evidence.goal.version}
            </option>
          ))}
        </Select>
      )}
      {selected ? (
        <>
          <AssessmentEvidence assessment={selected.payload} />
          <Panel gap="2">
            <Heading size="sm">Saved interpretation</Heading>
            <Text whiteSpace="pre-wrap">{selected.payload.interpretation}</Text>
            {selected.payload.attestation && (
              <Text>Manual attestation: {human(selected.payload.attestation)}</Text>
            )}
            {selected.payload.reviewReferences.map((r) => (
              <Text key={r.key + r.version} fontSize="xs">
                Linked review {r.key} · v{r.version}
              </Text>
            ))}
          </Panel>
        </>
      ) : archived ? (
        <Notice>Archived goals are inspection only. Choose a saved assessment above.</Notice>
      ) : (
        <>
          <Button
            colorPalette="teal"
            alignSelf="start"
            size="sm"
            loading={preview.isPending}
            disabled={!history.isSuccess || save.locked}
            onClick={() => {
              save.reset();
              void history.refetch().then(() => preview.mutate());
            }}
          >
            {" "}
            {p ? "Refresh goal evidence" : "Preview goal evidence"}
          </Button>
          {preview.isError && (
            <Notice role="alert">
              {errorMessage(preview.error, "Unable to evaluate goal evidence.")}
            </Notice>
          )}
          {p && (
            <>
              <AssessmentEvidence assessment={p} />
              {!current && (
                <Notice role="alert">Assessment version changed; refresh evidence.</Notice>
              )}
              {manual && (
                <Select
                  label="Manual attestation"
                  value={attestation}
                  disabled={save.locked}
                  onChange={(v) => setAttestation(v as typeof attestation)}
                >
                  <option value="">Choose outcome</option>
                  {["achieved", "not_achieved", "uncertain"].map((s) => (
                    <option key={s} value={s}>
                      {human(s)}
                    </option>
                  ))}
                </Select>
              )}
              <Stack gap="1">
                <Text fontWeight="medium" fontSize="sm">
                  Interpretation
                </Text>
                <Textarea
                  aria-label="Assessment interpretation"
                  value={interpretation}
                  maxLength={10000}
                  disabled={save.locked}
                  onChange={(e) => setInterpretation(e.target.value)}
                />
              </Stack>
              <Panel gap="2">
                <Heading size="sm">Link saved period reviews (optional)</Heading>
                <Select
                  label="Review program"
                  value={program}
                  disabled={save.locked}
                  onChange={(v) => {
                    setProgram(v);
                    setLink("");
                  }}
                >
                  <option value="">Choose program</option>
                  {programs.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
                {reviews.isError && program && (
                  <Notice>Selected program reviews are unavailable.</Notice>
                )}
                {program && (
                  <Select
                    label="Saved review version"
                    value={link}
                    disabled={save.locked}
                    onChange={setLink}
                  >
                    <option value="">Choose review</option>
                    {reviewVersions.map((r) => (
                      <option key={r.key + ":" + r.version} value={r.key + ":" + r.version}>
                        {r.payload.period.label} · {r.payload.period.window.start} · v{r.version}
                      </option>
                    ))}
                  </Select>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  alignSelf="start"
                  disabled={!link || save.locked || links.length >= 100}
                  onClick={() => {
                    const found = reviewVersions.find((r) => r.key + ":" + r.version === link);
                    if (found && !links.some((r) => sameRef(r, found)))
                      setLinks([...links, exactRef(found)]);
                    setLink("");
                  }}
                >
                  Link review
                </Button>
                {links.map((r) => (
                  <Flex key={r.key + ":" + r.version} gap="2" align="center" wrap="wrap">
                    <Text fontSize="xs" overflowWrap="anywhere">
                      {r.key} · v{r.version}
                    </Text>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={save.locked}
                      onClick={() => setLinks(links.filter((x) => !sameRef(x, r)))}
                    >
                      Remove
                    </Button>
                  </Flex>
                ))}
              </Panel>
              <WriteStatus state={save} />
              {save.conflict && (
                <Notice role="alert">
                  The evidence changed. Refresh before saving; your interpretation is retained.
                </Notice>
              )}
              <Button
                colorPalette="teal"
                disabled={
                  !current ||
                  !interpretation.trim() ||
                  (manual && !attestation) ||
                  save.locked ||
                  save.conflict
                }
                loading={save.isPending}
                onClick={() => {
                  if (p && current)
                    save.send({
                      goal: exactRef(goal),
                      expectedVersion: p.version,
                      expectedEvidenceHash: p.evidenceHash,
                      operationId: crypto.randomUUID(),
                      interpretation: interpretation.trim(),
                      ...(manual && attestation ? { attestation } : {}),
                      reviewReferences: links,
                    });
                }}
              >
                Save assessment
              </Button>
            </>
          )}
        </>
      )}
    </ReviewDialog>
  );
};
