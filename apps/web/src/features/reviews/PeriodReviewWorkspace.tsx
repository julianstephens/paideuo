import { Badge, Box, Button, Flex, Grid, Heading, Stack, Text, Textarea } from "@chakra-ui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Notice, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { sessionCalendarUrl } from "../calendar/session-links";
import { workspacePath, type StructuralWorkspace } from "../programs/structuralWorkspaceModel";
import type { PublishedWorkout } from "../programs/v2PublishedPlanModel";
import { ProgressionRules } from "./ProgressionRules";
import { NewDecision, ResolveDecision } from "./ReviewDecisionDialog";
import { reviewApi, reviewKey, useReviews, useSealedWrite } from "./reviewApi";
import {
  blankNotes,
  displayNumber,
  human,
  nextPeriodKey,
  sameRef,
  type Decision,
  type Evaluation,
  type Notes,
  type Period,
  type Receipt,
  type Review,
  type ReviewEvidence,
  type ReviewPreview,
  type ReviewWorkspace,
} from "./reviewModel";
import { EvaluationRows, Select, WriteStatus } from "./ReviewUI";

const labels: Record<keyof Notes, string> = {
  worked: "What worked",
  didNotWork: "What did not work",
  recoveryObservations: "Recovery observations",
  adjustments: "Adjustments for the next period",
};
export const PeriodReviewWorkspace = ({
  owner,
  programId,
  workspace,
  workouts,
  completed,
  closed,
  cycle,
  phase,
  today,
  onRefresh,
}: {
  owner: string;
  programId: string;
  workspace: StructuralWorkspace;
  workouts: PublishedWorkout[];
  completed: string[];
  closed: boolean;
  cycle: string | null;
  phase: string | null;
  today: string;
  onRefresh: () => Promise<unknown>;
}) => {
  const query = useReviews(owner, programId);
  const [selected, setSelected] = useState("");
  const [tab, setTab] = useState<"review" | "rules">("review");
  const w = query.data;
  const periods = w
    ? [
        ...w.periods,
        ...w.reviews
          .filter((r) => !w.periods.some((p) => p.key === r.key))
          .map((r) => r.latest.payload.period),
      ]
    : [];
  const period =
    periods.find(
      (p) => p.key === (selected || (w ? nextPeriodKey(periods, cycle, phase, today) : "")),
    ) ?? periods[0];
  return (
    <Stack gap="4">
      <Flex gap="2" wrap="wrap">
        <Button
          size="sm"
          variant={tab === "review" ? "solid" : "outline"}
          colorPalette={tab === "review" ? "teal" : "gray"}
          onClick={() => setTab("review")}
        >
          Period reviews
        </Button>
        <Button
          size="sm"
          variant={tab === "rules" ? "solid" : "outline"}
          colorPalette={tab === "rules" ? "teal" : "gray"}
          onClick={() => setTab("rules")}
        >
          Progression criteria
        </Button>
      </Flex>
      {tab === "rules" ? (
        <ProgressionRules owner={owner} programId={programId} closed={closed} />
      ) : query.isPending ? (
        <Panel>
          <Text>Loading review periods…</Text>
        </Panel>
      ) : query.isError || !w || w.programId !== programId ? (
        <Panel>
          <Notice role="alert">
            {errorMessage(query.error, "Unable to load selected publication reviews.")}
          </Notice>
          <Button alignSelf="start" size="sm" onClick={() => void query.refetch()}>
            Retry
          </Button>
        </Panel>
      ) : !period ? (
        <Panel>No review periods are available.</Panel>
      ) : (
        <PeriodEditor
          key={period.key}
          period={period}
          periods={periods}
          select={setSelected}
          published={w}
          current={w.periods.some((p) => p.key === period.key)}
          owner={owner}
          workspace={workspace}
          workouts={workouts}
          completed={completed}
          closed={closed}
          today={today}
          onRefresh={onRefresh}
        />
      )}
    </Stack>
  );
};
const EvidenceDetails = ({
  evidence,
  workouts,
}: {
  evidence: ReviewEvidence;
  workouts: PublishedWorkout[];
}) => (
  <Stack gap="2">
    <Heading size="sm">Execution evidence</Heading>
    <Text fontSize="sm" color="fg.muted">
      Publication v{evidence.publicationVersion} · as of {evidence.asOfLocalDate} ·{" "}
      {evidence.sessions.length} session records · {evidence.checkIns.length} recovery check-ins
    </Text>
    <Box maxH="280px" overflowY="auto">
      {evidence.sessions.map((s) => (
        <Flex key={s.id} borderBottomWidth="1px" py="2" justify="space-between" wrap="wrap" gap="2">
          <Text fontSize="sm">
            {s.date} ·{" "}
            <Link to={sessionCalendarUrl(s.date, s.id)}>
              {workouts
                .find((w) => w.executionId === s.id)
                ?.members.map((m) => m.title)
                .join(" · ") || "Open session evidence"}
            </Link>
          </Text>
          <Badge>
            {human(s.status)} · r{s.revision}
          </Badge>
        </Flex>
      ))}
    </Box>
    <Link to="/schedule">Open execution calendar</Link>
  </Stack>
);
const ReviewKPIs = ({ preview }: { preview: ReviewPreview }) => {
  const { compliance: c } = preview.total;
  return (
    <Grid templateColumns={{ base: "1fr 1fr", lg: "repeat(4,minmax(0,1fr))" }} gap="3">
      <Panel gap="1">
        <Text fontSize="sm" color="fg.muted">
          Completed
        </Text>
        <Heading size="xl">
          {c.required.completed}/{c.required.scheduled}
        </Heading>
        <Text fontSize="xs" color="fg.muted">
          Required sessions
        </Text>
      </Panel>
      <Panel gap="1">
        <Text fontSize="sm" color="fg.muted">
          Training time
        </Text>
        <Heading size="lg">{displayNumber(c.actualMinutes, " min")}</Heading>
        <Text fontSize="xs" color="fg.muted">
          Planned {displayNumber(c.plannedMinutes, " min")} · {c.measuredCompletions} measured
          completions
        </Text>
      </Panel>
      <Panel gap="1">
        <Text fontSize="sm" color="fg.muted">
          Protected rest
        </Text>
        <Heading size="xl">{preview.protectedRestDays ?? "—"}</Heading>
        <Text color="fg.muted" fontSize="xs">
          Protected days planned
        </Text>
      </Panel>
      <Panel gap="1">
        <Text fontSize="sm" color="fg.muted">
          Progression
        </Text>
        <Heading size="xl">
          {preview.evidence.progression.filter((e) => e.status === "eligible").length}/
          {preview.evidence.progression.length}
        </Heading>
        <Text fontSize="xs" color="fg.muted">
          Criteria eligible · <Link to="/annual-plan">Goal assessments</Link>
        </Text>
      </Panel>
    </Grid>
  );
};
const Summary = ({ preview }: { preview: ReviewPreview }) => {
  const max = Math.max(
    1,
    ...preview.trackEvidence.tracks.map((t) =>
      Math.max(t.contributions, t.contributionsInCompletedSessions),
    ),
  );
  return (
    <Stack gap="4">
      <Panel gap="3">
        <Heading size="md">Training by track</Heading>
        <Text fontSize="sm" color="fg.muted">
          Planned contributions vs contributions in completed sessions. Timed component evidence is
          shown separately.
        </Text>
        {!preview.trackEvidence.tracks.length && <Notice>No track evidence in this period.</Notice>}
        {preview.trackEvidence.tracks.map((t) => (
          <Stack key={t.trackKey} gap="1">
            <Flex justify="space-between" gap="2">
              <Text fontSize="sm" fontWeight="medium">
                {t.name}
              </Text>
              <Text fontSize="xs" color="fg.muted">
                {displayNumber(
                  t.timedActiveMs == null ? null : t.timedActiveMs / 60000,
                  " min timed",
                )}
              </Text>
            </Flex>
            {[
              { label: "Planned", value: t.contributions, color: "blue.muted" },
              {
                label: "Completed",
                value: t.contributionsInCompletedSessions,
                color: "teal.solid",
              },
            ].map((b) => (
              <Flex key={b.label} gap="2" align="center">
                <Text fontSize="xs" w="76px" flexShrink="0">
                  {b.label}
                </Text>
                <Box flex="1" bg="bg.muted" h="11px" borderRadius="sm" overflow="hidden">
                  <Box bg={b.color} h="full" w={String((b.value / max) * 100) + "%"} />
                </Box>
                <Text fontSize="xs" w="32px" textAlign="right">
                  {b.value}
                </Text>
              </Flex>
            ))}
            <Text fontSize="xs" color="fg.muted">
              {t.recordedComponents} recorded components
            </Text>
          </Stack>
        ))}
        <Text fontSize="xs" color="fg.muted">
          {preview.trackEvidence.measuredSessions} sessions with timed evidence ·{" "}
          {preview.trackEvidence.unknownSessions} unknown ·{" "}
          {displayNumber(
            preview.trackEvidence.unattributedActiveMs == null
              ? null
              : preview.trackEvidence.unattributedActiveMs / 60000,
            " min",
          )}{" "}
          unattributed
        </Text>
      </Panel>
      <Panel gap="2">
        <Heading size="sm">Recovery</Heading>
        {Object.entries(preview.total.recovery).map(([key, r]) => (
          <Text key={key} fontSize="sm">
            {human(key.replace(/([A-Z])/g, " $1"))}: {displayNumber(r.mean)} · {r.count}{" "}
            observations
          </Text>
        ))}
      </Panel>
    </Stack>
  );
};
const PeriodEditor = ({
  period,
  periods,
  select,
  published,
  current,
  owner,
  workspace,
  workouts,
  completed,
  closed,
  today,
  onRefresh,
}: {
  period: Period;
  periods: Period[];
  select: (key: string) => void;
  published: ReviewWorkspace;
  current: boolean;
  owner: string;
  workspace: StructuralWorkspace;
  workouts: PublishedWorkout[];
  completed: string[];
  closed: boolean;
  today: string;
  onRefresh: () => Promise<unknown>;
}) => {
  const client = useQueryClient();
  const chain = published.reviews.find((r) => r.key === period.key);
  const [notes, setNotes] = useState<Notes>(chain?.latest.payload.notes ?? blankNotes);
  const [history, setHistory] = useState<number>();
  const [proposal, setProposal] = useState<Evaluation | "manual">();
  const [decision, setDecision] = useState<Receipt<Decision>>();
  const [saved, setSaved] = useState<Receipt<Review>>();
  const review = saved && (!chain || saved.version >= chain.latest.version) ? saved : chain?.latest;
  const historic = chain?.versions.find((v) => v.version === history);
  const preview = useMutation({
    mutationFn: () => reviewApi.preview(published.programId, period.selector),
  });
  const capture = preview.mutate;
  useEffect(() => {
    if (current) capture();
  }, [current, capture]);
  const p = preview.data;
  const valid =
    p &&
    p.period.key === period.key &&
    p.evidence.programId === published.programId &&
    p.evidence.publicationVersion === published.publicationVersion &&
    p.evidence.authorityBasis === published.authorityBasis &&
    p.version === (review?.version ?? 0);
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: reviewKey(owner, published.programId) });
  };
  const save = useSealedWrite(
    (input: Parameters<typeof reviewApi.save>[2]) =>
      reviewApi.save(published.programId, period.key, input),
    async (receipt) => {
      setSaved(receipt);
      await refresh();
      preview.mutate();
    },
  );
  const decisions = published.decisions.filter((d) => d.latest.payload.review.key === period.key);
  const mayPropose =
    current &&
    !closed &&
    review &&
    review.payload.evidence.publicationVersion === published.publicationVersion &&
    review.payload.evidence.authorityBasis === published.authorityBasis &&
    (!chain || sameRef(chain.latest, review)) &&
    (!p || p.evidenceHash === review.payload.evidenceHash);
  return (
    <Stack gap="4">
      <Flex justify="space-between" gap="3" align="end" wrap="wrap">
        <Box minW="240px" flex="1">
          <Select label="Review period" value={period.key} disabled={save.locked} onChange={select}>
            {["microcycle", "mesocycle", "calendarWeek", "program"].map((kind) => (
              <optgroup key={kind} label={human(kind === "calendarWeek" ? "Calendar week" : kind)}>
                {periods
                  .filter((p) => p.selector.kind === kind)
                  .map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label} · {p.window.start} – {p.window.end}
                    </option>
                  ))}
              </optgroup>
            ))}
          </Select>
        </Box>
        <Link
          to={workspacePath(
            published.programId,
            period.selector.kind === "microcycle"
              ? { cycle: period.selector.cycleInstanceKey }
              : period.selector.kind === "mesocycle"
                ? { phase: period.selector.cycleInstanceKey }
                : {},
          )}
        >
          Open {period.selector.kind === "microcycle" ? "cycle" : "program"} plan
        </Link>
      </Flex>
      <Flex align="start" justify="space-between" gap="3" wrap="wrap">
        <Stack gap="1">
          <Heading size="xl">{period.label} review</Heading>
          <Text fontSize="sm" color="fg.muted">
            {period.window.start} – {period.window.end} · Publication v
            {published.publicationVersion}
          </Text>
          <Flex gap="2">
            <Badge>
              {period.window.end < today
                ? "Past period"
                : period.window.start > today
                  ? "Future period"
                  : "In progress"}
            </Badge>
            {review && <Badge>Saved review v{review.version}</Badge>}
          </Flex>
        </Stack>
        <Flex gap="2" wrap="wrap">
          {current && (
            <Button
              colorPalette="teal"
              size="sm"
              loading={preview.isPending}
              disabled={save.locked}
              onClick={() => {
                setHistory(undefined);
                save.reset();
                void refresh().then(() => preview.mutate());
              }}
            >
              {" "}
              {p ? "Refresh evidence" : "Preview review evidence"}
            </Button>
          )}
          {mayPropose && (
            <Button
              size="sm"
              variant="outline"
              disabled={save.locked}
              onClick={() => setProposal("manual")}
            >
              Create revision
            </Button>
          )}
        </Flex>
      </Flex>
      {preview.isError && (
        <Notice role="alert">
          {errorMessage(preview.error, "Unable to preview review evidence.")}
        </Notice>
      )}
      {p && !valid && (
        <Notice role="alert">Review basis has changed. Refresh evidence before saving.</Notice>
      )}
      {!current && (
        <Notice>
          This historical period is no longer part of the selected publication. Saved review
          evidence remains available.
        </Notice>
      )}
      {chain && (
        <Select
          label="Saved review history"
          value={history === undefined ? "" : String(history)}
          disabled={save.locked}
          onChange={(v) => setHistory(v ? Number(v) : undefined)}
        >
          <option value="">Current review workspace</option>
          {[...chain.versions].reverse().map((v) => (
            <option key={v.version} value={v.version}>
              Review v{v.version} · publication v{v.payload.evidence.publicationVersion}
            </option>
          ))}
        </Select>
      )}
      {!historic && valid && p && <ReviewKPIs preview={p} />}
      {historic ? (
        <Panel gap="3">
          <Heading size="md">Saved review v{historic.version}</Heading>
          <Text fontSize="sm">Historical snapshot — not today's plan or measurements.</Text>
          {Object.entries(historic.payload.notes).map(([k, v]) => (
            <Stack key={k} gap="1">
              <Text fontSize="sm" fontWeight="medium">
                {labels[k as keyof Notes]}
              </Text>
              <Text whiteSpace="pre-wrap">{v || "No note"}</Text>
            </Stack>
          ))}
          <EvidenceDetails evidence={historic.payload.evidence} workouts={workouts} />
          <EvaluationRows evaluations={historic.payload.evidence.progression} />
        </Panel>
      ) : (
        <Grid
          templateColumns={{ base: "minmax(0,1fr)", xl: "minmax(0,3fr) minmax(0,2fr)" }}
          alignItems="start"
          gap="4"
        >
          <Stack gap="4">
            {valid && p ? (
              <>
                <Summary preview={p} />
                <Panel>
                  <EvidenceDetails evidence={p.evidence} workouts={workouts} />
                </Panel>
                <Panel gap="2">
                  <Heading size="md">Progression evaluation</Heading>
                  <EvaluationRows
                    evaluations={p.evidence.progression}
                    onSuggest={
                      mayPropose && review.payload.evidenceHash === p.evidenceHash
                        ? setProposal
                        : undefined
                    }
                  />
                  <Text fontSize="sm" color="fg.muted">
                    {mayPropose && review.payload.evidenceHash === p.evidenceHash
                      ? "Recommendations use this saved review."
                      : "Save this review to act on eligible recommendations."}
                  </Text>
                </Panel>
              </>
            ) : review ? (
              <Panel gap="3">
                <Heading size="md">Last saved evidence</Heading>
                <Notice>
                  Saved snapshot. Preview current evidence to see present-day plan vs actual totals.
                </Notice>
                <EvidenceDetails evidence={review.payload.evidence} workouts={workouts} />
                <EvaluationRows
                  evaluations={review.payload.evidence.progression}
                  onSuggest={mayPropose ? setProposal : undefined}
                />
              </Panel>
            ) : (
              <Panel>
                <Notice>
                  Preview this period to inspect plan vs actual, recovery findings, and progression
                  criteria.
                </Notice>
              </Panel>
            )}
          </Stack>
          <Stack gap="4">
            <Panel gap="3">
              <Heading size="md">Review decisions</Heading>
              {!decisions.length && (
                <Text fontSize="sm" color="fg.muted">
                  No decisions recorded.
                </Text>
              )}
              {decisions.map((d) => (
                <Panel key={d.key} gap="2">
                  <Flex justify="space-between" gap="2" wrap="wrap">
                    <Text fontWeight="medium">{human(d.latest.payload.status)}</Text>
                    <Badge>v{d.latest.version}</Badge>
                  </Flex>
                  <Text fontSize="sm">{d.latest.payload.interpretation}</Text>
                  <Text fontSize="xs" color="fg.muted">
                    Review v{d.latest.payload.review.version} · publication v
                    {d.latest.payload.publicationVersion}
                  </Text>
                  <Button size="sm" variant="outline" onClick={() => setDecision(d.latest)}>
                    Inspect decision
                  </Button>
                </Panel>
              ))}
              {mayPropose && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setProposal("manual")}
                  disabled={save.locked}
                >
                  Create targeted revision
                </Button>
              )}
            </Panel>
            <Panel gap="3">
              <Heading size="md">Review note</Heading>
              {Object.entries(labels).map(([k, label]) => (
                <Stack key={k} gap="1">
                  <Text fontSize="sm" fontWeight="medium">
                    {label}
                  </Text>
                  <Textarea
                    aria-label={label}
                    maxLength={10000}
                    disabled={save.locked || !current}
                    value={notes[k as keyof Notes]}
                    onChange={(e) => setNotes({ ...notes, [k]: e.target.value })}
                  />
                </Stack>
              ))}
              <WriteStatus state={save} />
              {save.conflict && (
                <Notice role="alert">
                  Refresh evidence before saving a new version. Your notes are retained.
                </Notice>
              )}
              <Button
                colorPalette="teal"
                disabled={!valid || !current || save.locked || save.conflict}
                loading={save.isPending}
                onClick={() => {
                  if (p && valid)
                    save.send({
                      period: period.selector,
                      expectedVersion: p.version,
                      expectedEvidenceHash: p.evidenceHash,
                      operationId: crypto.randomUUID(),
                      notes,
                    });
                }}
              >
                Save period review
              </Button>
              {review && (
                <Text fontSize="xs" color="fg.muted">
                  Saved notes and evidence remain versioned; a new save does not rewrite the
                  previous review.
                </Text>
              )}
            </Panel>
          </Stack>
        </Grid>
      )}
      {proposal && review && (
        <NewDecision
          review={review}
          evaluation={proposal === "manual" ? undefined : proposal}
          owner={owner}
          workspace={workspace}
          published={published}
          workouts={workouts}
          completed={completed}
          today={today}
          onClose={() => setProposal(undefined)}
          onSaved={refresh}
        />
      )}
      {decision && (
        <ResolveDecision
          decision={decision}
          published={published}
          closed={closed}
          onClose={() => setDecision(undefined)}
          onSaved={async () => {
            await refresh();
            await onRefresh();
            await Promise.all([
              client.invalidateQueries({ queryKey: ["calendar", owner] }),
              client.invalidateQueries({ queryKey: ["metrics", owner] }),
              client.invalidateQueries({ queryKey: ["programs", owner] }),
            ]);
            preview.reset();
          }}
        />
      )}
    </Stack>
  );
};
