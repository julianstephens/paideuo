import { ComponentAdherence } from "../analysis/ComponentAdherence";
import {
  Badge,
  Box,
  Button,
  Dialog,
  Drawer,
  Flex,
  Grid,
  Heading,
  Portal,
  Stack,
  Text,
  Textarea,
} from "@chakra-ui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Notice, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { sessionCalendarUrl } from "../calendar/session-links";
import { workspacePath, type StructuralWorkspace } from "../programs/structuralWorkspaceModel";
import { colorForTrack, trackColorMap } from "../programs/phaseTrackColors";
import type { PublishedWorkout } from "../programs/v2PublishedPlanModel";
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
    <Stack gap="2" minW="0">
      {query.isPending ? (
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
const EvidenceDrawer = ({
  evidence,
  workouts,
  recovery,
  onClose,
}: {
  evidence: ReviewEvidence;
  workouts: PublishedWorkout[];
  recovery?: ReviewPreview["total"]["recovery"];
  onClose: () => void;
}) => {
  const [tab, setTab] = useState<"sessions" | "recovery">("sessions");
  return (
    <Drawer.Root open placement="end" size="lg" onOpenChange={(e) => !e.open && onClose()}>
      <Portal>
        <Drawer.Backdrop />
        <Drawer.Positioner>
          <Drawer.Content maxW="min(100vw, 40rem)">
            <Drawer.Header>
              <Flex justify="space-between" align="center" gap="2">
                <Drawer.Title>Execution evidence</Drawer.Title>
                <Button variant="ghost" size="sm" onClick={onClose}>
                  Close
                </Button>
              </Flex>
              <Text fontSize="sm" color="fg.muted">
                Publication v{evidence.publicationVersion} · as of {evidence.asOfLocalDate}
              </Text>
            </Drawer.Header>
            <Drawer.Body>
              <Stack gap="3">
                <Flex role="group" aria-label="Evidence views" gap="2" wrap="wrap">
                  <Button
                    size="sm"
                    variant={tab === "sessions" ? "subtle" : "outline"}
                    aria-pressed={tab === "sessions"}
                    onClick={() => setTab("sessions")}
                  >
                    {evidence.sessions.length} session records
                  </Button>
                  <Button
                    size="sm"
                    variant={tab === "recovery" ? "subtle" : "outline"}
                    aria-pressed={tab === "recovery"}
                    onClick={() => setTab("recovery")}
                  >
                    Recovery check-ins ({evidence.checkIns.length})
                  </Button>
                </Flex>
                {tab === "sessions" ? (
                  <Stack gap="1">
                    <Heading size="sm">Session records</Heading>
                    {!evidence.sessions.length && (
                      <Notice>No session records in this snapshot.</Notice>
                    )}
                    {evidence.sessions.map((s) => (
                      <Flex
                        key={s.id}
                        borderBottomWidth="1px"
                        py="2"
                        justify="space-between"
                        wrap="wrap"
                        gap="2"
                      >
                        <Text fontSize="sm">
                          {s.date} ·{" "}
                          <Link to={sessionCalendarUrl(s.date, s.id)}>
                            {workouts
                              .find(
                                (w) =>
                                  (w.executionId === s.id ||
                                    "v2-runtime:" + w.executionId === s.id) &&
                                  (typeof s.revision !== "number" || w.revision === s.revision),
                              )
                              ?.members.map((m) => m.title)
                              .join(" · ") || "Open session evidence"}
                          </Link>
                        </Text>
                        <Badge title={String(s.revision)}>
                          {human(s.status)} ·{" "}
                          {typeof s.revision === "number" ? "r" + s.revision : "Recorded revision"}
                        </Badge>
                      </Flex>
                    ))}
                    <Button
                      size="sm"
                      variant="outline"
                      alignSelf="start"
                      onClick={() => setTab("recovery")}
                    >
                      View recovery check-ins
                    </Button>
                  </Stack>
                ) : (
                  <Stack gap="2">
                    <Heading size="sm">Recovery</Heading>
                    <Text fontSize="sm" color="fg.muted">
                      Available observations only; missing values remain unknown.
                    </Text>
                    {recovery &&
                      Object.entries(recovery).map(([key, r]) => (
                        <Text key={key} fontSize="sm">
                          {human(key.replace(/([A-Z])/g, " $1"))}: {displayNumber(r.mean)} ·{" "}
                          {r.count} observations
                        </Text>
                      ))}
                    {!evidence.checkIns.length && (
                      <Notice>No recovery check-ins in this snapshot.</Notice>
                    )}
                    {evidence.checkIns.map((c) => (
                      <Flex
                        key={c.id}
                        align="center"
                        justify="space-between"
                        gap="2"
                        borderBottomWidth="1px"
                        py="2"
                      >
                        <Text fontSize="sm">{c.date}</Text>
                        <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere">
                          Record {c.id}
                        </Text>
                      </Flex>
                    ))}
                  </Stack>
                )}
              </Stack>
            </Drawer.Body>
            <Drawer.Footer borderTopWidth="1px" justifyContent="space-between">
              <Button asChild variant="outline" size="sm">
                <Link
                  to={
                    "/schedule?" +
                    new URLSearchParams({ view: "week", date: evidence.period.window.start })
                  }
                >
                  Open execution calendar
                </Link>
              </Button>
              <Button size="sm" onClick={onClose}>
                Done
              </Button>
            </Drawer.Footer>
          </Drawer.Content>
        </Drawer.Positioner>
      </Portal>
    </Drawer.Root>
  );
};
const ReflectionDialog = ({
  notes,
  readOnly,
  period,
  publication,
  onDone,
  onClose,
}: {
  notes: Notes;
  readOnly: boolean;
  period: string;
  publication: number;
  onDone: (notes: Notes) => void;
  onClose: () => void;
}) => {
  const [draft, setDraft] = useState(notes);
  return (
    <Dialog.Root open size="xl" scrollBehavior="inside" onOpenChange={(e) => !e.open && onClose()}>
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Stack gap="1">
                <Dialog.Title>Review notes</Dialog.Title>
                <Text fontSize="sm" color="fg.muted">
                  {period} · Publication v{publication}
                </Text>
              </Stack>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap="3">
                {Object.entries(labels).map(([key, label]) => (
                  <Stack key={key} gap="1">
                    <Text fontSize="sm" fontWeight="medium">
                      {label}
                    </Text>
                    {readOnly ? (
                      <Text whiteSpace="pre-wrap" fontSize="sm">
                        {draft[key as keyof Notes] || "No note"}
                      </Text>
                    ) : (
                      <Textarea
                        aria-label={label}
                        maxLength={10000}
                        rows={3}
                        value={draft[key as keyof Notes]}
                        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                      />
                    )}
                  </Stack>
                ))}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer borderTopWidth="1px">
              {!readOnly && (
                <Button variant="outline" onClick={onClose}>
                  Cancel
                </Button>
              )}
              <Button onClick={() => onDone(draft)}>Done</Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
};
const ReviewKPIs = ({ preview }: { preview: ReviewPreview }) => {
  const { compliance: c } = preview.total;
  return (
    <Grid
      templateColumns={{
        base: "minmax(0,1fr)",
        sm: "repeat(2,minmax(0,1fr))",
        lg: "repeat(4,minmax(0,1fr))",
      }}
      gap="2"
    >
      <Panel gap="1" p="3" borderRadius="md">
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
      <Panel gap="1" p="3" borderRadius="md">
        <Text fontSize="sm" color="fg.muted">
          Training time
        </Text>
        <Heading size="lg">{displayNumber(c.actualMinutes, " min")}</Heading>
        <Text fontSize="xs" color="fg.muted">
          Planned {displayNumber(c.plannedMinutes, " min")} · {c.measuredCompletions} measured
          completions
        </Text>
      </Panel>
      <Panel gap="1" p="3" borderRadius="md">
        <Text fontSize="sm" color="fg.muted">
          Protected rest
        </Text>
        <Heading size="xl">{preview.protectedRestDays ?? "—"}</Heading>
        <Text color="fg.muted" fontSize="xs">
          Protected days planned
        </Text>
      </Panel>
      <Panel gap="1" p="3" borderRadius="md">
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
const Summary = ({ preview, onEvidence }: { preview: ReviewPreview; onEvidence: () => void }) => {
  const max = Math.max(
    1,
    ...preview.trackEvidence.tracks.map((t) =>
      Math.max(t.contributions, t.contributionsInCompletedSessions),
    ),
  );
  const palette = trackColorMap(preview.trackEvidence.tracks.map((t) => t.name));
  return (
    <Panel gap="3" p="3" borderRadius="md">
      <Stack gap="1">
        <Heading size="md">Training by track</Heading>
        <Text fontSize="sm" color="fg.muted">
          Planned vs completed session contributions.
        </Text>
      </Stack>
      {!preview.trackEvidence.tracks.length && <Notice>No track evidence in this period.</Notice>}
      {preview.trackEvidence.tracks.map((t) => {
        const color = colorForTrack(palette, t.name);
        return (
          <Grid
            key={t.trackKey}
            templateColumns={{ base: "minmax(0,1fr)", sm: "minmax(6rem,1fr) minmax(0,3fr) auto" }}
            alignItems="center"
            gap="2"
          >
            <Text fontSize="sm" fontWeight="medium">
              {t.name}
            </Text>
            <Stack
              gap="1"
              aria-label={
                t.name +
                ": " +
                t.contributions +
                " planned, " +
                t.contributionsInCompletedSessions +
                " completed"
              }
            >
              <Box
                h="10px"
                bg="bg.muted"
                borderRadius="sm"
                w={String((t.contributions / max) * 100) + "%"}
              />
              <Box
                h="10px"
                bg={color.light}
                _dark={{ bg: color.darkAccent }}
                borderRadius="sm"
                w={String((t.contributionsInCompletedSessions / max) * 100) + "%"}
              />
            </Stack>
            <Text fontSize="xs" color="fg.muted" textAlign={{ base: "left", sm: "right" }}>
              {t.contributions} / {t.contributionsInCompletedSessions}
            </Text>
          </Grid>
        );
      })}
      <Text fontSize="xs" color="fg.muted">
        Planned / completed contributions · measured time is separate.
      </Text>
      <Box as="details">
        <Box as="summary" cursor="pointer" fontSize="sm">
          Timed component evidence
        </Box>
        <Stack gap="1" mt="2">
          {preview.trackEvidence.tracks.map((t) => (
            <Text key={t.trackKey} fontSize="xs">
              {t.name}:{" "}
              {displayNumber(
                t.timedActiveMs == null ? null : t.timedActiveMs / 60000,
                " min timed",
              )}{" "}
              · {t.recordedComponents} recorded components
            </Text>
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
        </Stack>
      </Box>
      <Button size="sm" variant="ghost" colorPalette="teal" alignSelf="start" onClick={onEvidence}>
        Review execution evidence
      </Button>
    </Panel>
  );
};
const ProgressionSummary = ({
  evaluations,
  onSuggest,
}: {
  evaluations: Evaluation[];
  onSuggest?: (e: Evaluation) => void;
}) => (
  <Stack gap="2">
    {!evaluations.length && (
      <Text fontSize="sm" color="fg.muted">
        No active progression rules for this period.
      </Text>
    )}
    {evaluations.map((e) => (
      <Box key={e.rule.key} bg="bg.subtle" borderWidth="1px" borderRadius="sm" p="2">
        <Flex gap="2" justify="space-between" align="start" wrap="wrap">
          <Text fontSize="sm" fontWeight="medium">
            {e.title}
          </Text>
          <Badge colorPalette={e.status === "eligible" ? "teal" : "gray"}>{human(e.status)}</Badge>
        </Flex>
        <Text fontSize="xs" color="fg.muted">
          {e.recommendation.description}
        </Text>
        <Box as="details" mt="1">
          <Box as="summary" cursor="pointer" fontSize="xs">
            Criterion and samples
          </Box>
          <EvaluationRows evaluations={[e]} />
        </Box>
        {e.status === "eligible" && onSuggest && (
          <Button size="xs" variant="ghost" onClick={() => onSuggest(e)}>
            Review suggestion
          </Button>
        )}
      </Box>
    ))}
  </Stack>
);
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
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const snapshot = historic ?? (!current || !valid ? review : undefined);
  const displayEvidence = snapshot?.payload.evidence ?? (valid ? p?.evidence : undefined);
  const savedNotes = review?.payload.notes ?? blankNotes;
  const notesDirty = (Object.keys(labels) as (keyof Notes)[]).some(
    (k) => notes[k] !== savedNotes[k],
  );
  const canSave = !!p && !!valid && current && !historic && !save.locked && !save.conflict;
  const canPropose = !historic && mayPropose && !notesDirty;
  const saveReview = () => {
    if (canSave && p)
      save.send({
        period: period.selector,
        expectedVersion: p.version,
        expectedEvidenceHash: p.evidenceHash,
        operationId: crypto.randomUUID(),
        notes,
      });
  };
  return (
    <Stack gap="2" minW="0">
      <Flex justify="space-between" gap="2" align="center" wrap="wrap">
        <Stack gap="1">
          <Flex gap="2" align="center" wrap="wrap">
            <Heading size="xl">{period.label} review</Heading>
            <Badge>
              {period.window.end < today
                ? "Past period"
                : period.window.start > today
                  ? "Future period"
                  : "In progress"}
            </Badge>
            {review && <Badge>Saved review v{(historic ?? review).version}</Badge>}
          </Flex>
          <Text fontSize="sm" color="fg.muted">
            {period.window.start} – {period.window.end} · Publication v
            {snapshot?.payload.evidence.publicationVersion ?? published.publicationVersion}
          </Text>
        </Stack>
        <Flex gap="2" wrap="wrap">
          <Button asChild size="sm" variant="outline">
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
          </Button>
          {current && !historic && (
            <Button
              variant="outline"
              size="sm"
              loading={preview.isPending}
              disabled={save.locked}
              onClick={() => {
                setHistory(undefined);
                save.reset();
                void refresh().then(() => preview.mutate());
              }}
            >
              {p ? "Refresh evidence" : "Preview review evidence"}
            </Button>
          )}
          {!historic && current && (!canPropose || notesDirty) && (
            <Button
              colorPalette="teal"
              size="sm"
              disabled={!canSave}
              loading={save.isPending}
              onClick={saveReview}
            >
              Save period review
            </Button>
          )}
          {canPropose && (
            <Button
              colorPalette="teal"
              size="sm"
              disabled={save.locked}
              onClick={() => setProposal("manual")}
            >
              Create revision
            </Button>
          )}
        </Flex>
      </Flex>
      <Flex gap="2" wrap="wrap" align="end">
        <Box flex="1 1 17rem" minW="0">
          <Select
            label="Review period"
            value={period.key}
            disabled={save.locked || notesDirty}
            onChange={select}
          >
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
        {chain && (
          <Box flex="1 1 15rem" minW="0">
            <Select
              label="Saved review history"
              value={history === undefined ? "" : String(history)}
              disabled={save.locked || notesDirty}
              onChange={(v) => setHistory(v ? Number(v) : undefined)}
            >
              <option value="">Current review workspace</option>
              {[...chain.versions].reverse().map((v) => (
                <option key={v.version} value={v.version}>
                  Review v{v.version} · publication v{v.payload.evidence.publicationVersion}
                </option>
              ))}
            </Select>
          </Box>
        )}
      </Flex>
      {preview.isError && (
        <Notice role="alert">
          {errorMessage(preview.error, "Unable to preview review evidence.")}
        </Notice>
      )}
      {p && !valid && current && !historic && (
        <Notice role="alert">Review basis has changed. Refresh evidence before saving.</Notice>
      )}
      {!current && (
        <Notice>
          This historical period is no longer part of the selected publication. Saved review
          evidence remains available.
        </Notice>
      )}
      {historic && <Notice>Historical snapshot — not today's plan or measurements.</Notice>}
      {snapshot && !historic && (
        <Notice>
          Saved snapshot. Preview current evidence to see present-day plan vs actual totals.
        </Notice>
      )}
      {!historic && valid && p && <ReviewKPIs preview={p} />}
      {!historic && valid && p && <ComponentAdherence evidence={p.total.componentAdherence} />}
      <Grid
        templateColumns={{ base: "minmax(0,1fr)", lg: "minmax(0,3fr) minmax(0,2fr)" }}
        alignItems="start"
        gap="2"
      >
        <Stack gap="2">
          {!historic && valid && p ? (
            <Summary preview={p} onEvidence={() => setEvidenceOpen(true)} />
          ) : displayEvidence ? (
            <Panel p="3" borderRadius="md" gap="2">
              <Heading size="md">
                {historic ? "Saved review v" + historic.version : "Last saved evidence"}
              </Heading>
              <Text fontSize="sm" color="fg.muted">
                Publication v{displayEvidence.publicationVersion} · as of{" "}
                {displayEvidence.asOfLocalDate}
              </Text>
              <Text>
                {displayEvidence.sessions.length} session records ·{" "}
                {displayEvidence.checkIns.length} recovery check-ins
              </Text>
              <Button
                size="sm"
                variant="outline"
                alignSelf="start"
                onClick={() => setEvidenceOpen(true)}
              >
                Review execution evidence
              </Button>
            </Panel>
          ) : (
            <Panel p="3" borderRadius="md">
              <Notice role={preview.isPending ? "status" : undefined}>
                {preview.isPending
                  ? "Loading review evidence…"
                  : "Preview this period to inspect plan vs actual, recovery findings, and progression criteria."}
              </Notice>
            </Panel>
          )}
        </Stack>
        <Panel gap="3" p="3" borderRadius="md">
          <Heading size="md">{canPropose ? "Review decisions" : "Progression & review"}</Heading>
          {displayEvidence && (
            <ProgressionSummary
              evaluations={displayEvidence.progression}
              onSuggest={
                canPropose &&
                review &&
                displayEvidence === (valid ? p?.evidence : review.payload.evidence)
                  ? setProposal
                  : undefined
              }
            />
          )}
          {current && !historic && !canPropose && (
            <Text fontSize="xs" color="fg.muted">
              Save current evidence before acting on eligible recommendations.
            </Text>
          )}
          <Box borderTopWidth="1px" pt="3">
            <Flex justify="space-between" align="start" gap="2" wrap="wrap">
              <Stack gap="1">
                <Heading size="sm">{snapshot ? "Saved reflection" : "Review notes"}</Heading>
                <Text fontSize="xs" color="fg.muted">
                  {snapshot
                    ? "Read-only saved notes"
                    : notesDirty
                      ? "Unsaved note edits"
                      : "4 reflection fields"}
                </Text>
              </Stack>
              <Button
                size="sm"
                variant="outline"
                disabled={save.locked}
                onClick={() => setNotesOpen(true)}
              >
                {historic || !current ? "Read all notes" : "Edit notes"}
              </Button>
            </Flex>
            <Text mt="2" fontSize="sm" whiteSpace="pre-wrap" color="fg.muted" lineClamp={3}>
              {(historic ? historic.payload.notes : notes).adjustments ||
                "No adjustments recorded."}
            </Text>
            {notesDirty && !historic && (
              <Button
                size="xs"
                variant="ghost"
                disabled={save.locked}
                onClick={() => setNotes(review?.payload.notes ?? blankNotes)}
              >
                Discard note edits
              </Button>
            )}
          </Box>
          <WriteStatus state={save} />
          {save.conflict && (
            <Notice role="alert">
              Refresh evidence before saving a new version. Your notes are retained.
            </Notice>
          )}
          {!historic && (
            <Box borderTopWidth="1px" pt="2">
              <Stack gap="2">
                <Heading size="sm">Decisions</Heading>
                {!decisions.length && (
                  <Text fontSize="sm" color="fg.muted">
                    No decisions recorded.
                  </Text>
                )}
                {decisions.map((d) => (
                  <Box key={d.key} borderWidth="1px" borderRadius="sm" p="2">
                    <Flex justify="space-between" gap="2" wrap="wrap">
                      <Text fontWeight="medium">{human(d.latest.payload.status)}</Text>
                      <Badge>v{d.latest.version}</Badge>
                    </Flex>
                    <Text fontSize="sm">{d.latest.payload.interpretation}</Text>
                    <Text fontSize="xs" color="fg.muted">
                      Review v{d.latest.payload.review.version} · publication v
                      {d.latest.payload.publicationVersion}
                    </Text>
                    <Button size="xs" variant="outline" onClick={() => setDecision(d.latest)}>
                      Inspect decision
                    </Button>
                  </Box>
                ))}
                {canPropose && (
                  <Button
                    variant="ghost"
                    size="sm"
                    colorPalette="teal"
                    alignSelf="start"
                    disabled={save.locked}
                    onClick={() => setProposal("manual")}
                  >
                    Create targeted revision
                  </Button>
                )}
                {current && !historic && canPropose && (
                  <Button
                    size="xs"
                    variant="outline"
                    alignSelf="start"
                    disabled={!canSave}
                    onClick={saveReview}
                  >
                    Save period review
                  </Button>
                )}
              </Stack>
            </Box>
          )}
        </Panel>
      </Grid>
      {evidenceOpen && displayEvidence && (
        <EvidenceDrawer
          evidence={displayEvidence}
          workouts={workouts}
          recovery={!snapshot && valid ? p?.total.recovery : undefined}
          onClose={() => setEvidenceOpen(false)}
        />
      )}
      {notesOpen && (
        <ReflectionDialog
          notes={historic?.payload.notes ?? notes}
          readOnly={!!historic || !current}
          period={period.label}
          publication={
            snapshot?.payload.evidence.publicationVersion ?? published.publicationVersion
          }
          onClose={() => setNotesOpen(false)}
          onDone={(draft) => {
            if (!historic && current) setNotes(draft);
            setNotesOpen(false);
          }}
        />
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
