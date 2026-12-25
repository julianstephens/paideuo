import { Badge, Box, Button, Flex, Grid, Heading, Stack, Text } from "@chakra-ui/react";
import { useQueries } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useState, type ReactNode } from "react";
import { Link as RouterLink } from "react-router";
import { Disclosure, Notice, Panel } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { formatDate } from "../calendar/dates";
import { programKeys, type ProgramSummary } from "../programs/programs";
import {
  inspectStructuralWorkspace,
  type StructuralWorkspace,
} from "../programs/structuralWorkspaceModel";
import {
  yearKey,
  yearTimeline,
  type AnnualProgram,
  type AnnualV2Program,
  type Span,
} from "./annualPlan";
import { GoalAssessmentDialog } from "../reviews/GoalAssessmentDialog";
import { GoalEditor, SeasonEditor, human } from "./SeasonEditors";
import { useSeasonWorkspace } from "./seasonApi";
import { goalTargetText, resolveGoal, type Version } from "./seasonModel";

type ProgramRow = {
  id: string;
  name: string;
  start: string;
  end: string | null;
  status: string;
  objective?: string;
  cycles?: number;
};
type Selection = { type: "goal" | "entry" | "program"; key: string };
type TimelineRow = {
  key: string;
  title: string;
  status: string;
  span: Span;
  color: string;
  marker: boolean;
  selection: Selection;
};
const palette = {
  phase: "#274c64",
  competition: "#795323",
  camp: "#353d71",
  benchmark: "#795323",
  break: "#3b4149",
  intention: "#3e3670",
};
const dateText = (date: string) => formatDate(new Date(date), { dateStyle: "medium" });
const spanText = ({ start, end }: Span) =>
  start === end ? dateText(start) : dateText(start) + " – " + dateText(end);
export const SeasonTimeline = ({
  ownerId,
  year,
  quarter,
  month,
  programs,
  legacy,
  published,
  initialDate,
  goalRequested,
  onGoalClosed,
  programListReady,
  timelineControls,
}: {
  ownerId: string;
  year: number;
  quarter: number;
  month: number;
  programs: ProgramSummary[];
  legacy: AnnualProgram[];
  published: AnnualV2Program[];
  initialDate: string;
  goalRequested: boolean;
  onGoalClosed: () => void;
  programListReady: boolean;
  timelineControls: ReactNode;
}) => {
  const workspace = useSeasonWorkspace();
  const [assessment, setAssessment] = useState<Version<"trainingGoal">>();
  const [selection, setSelection] = useState<Selection>();
  const [editor, setEditor] = useState<
    | { type: "goal"; version?: Version<"trainingGoal"> }
    | { type: "entry"; version?: Version<"seasonPlanEntry"> }
  >();
  const [history, setHistory] = useState(false);
  const zoom = yearTimeline(year, quarter, month);
  const fullYear = yearTimeline(year);
  const drafts = programs.filter(
    (p) =>
      p.status === "draft" &&
      !p.scheduled &&
      !legacy.some((x) => x.id === p.id) &&
      !published.some((x) => x.id === p.id),
  );
  const draftQueries = useQueries({
    queries: drafts.map((p) => ({
      queryKey: [...programKeys.owner(ownerId), "annual-draft-structure", p.id],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        try {
          return inspectStructuralWorkspace(
            await apiRequest<StructuralWorkspace>(
              `/api/paideuo/programs/${encodeURIComponent(p.id)}/v2/structural-revision`,
              "GET",
              undefined,
              signal,
            ),
            p.id,
          );
        } catch (e) {
          // Unscheduled V1 drafts have no canonical structural anchor.
          if (e instanceof ClientResponseError && e.status === 404) return null;
          throw e;
        }
      },
      retry: false,
    })),
  });
  const real: ProgramRow[] = [
    ...published.map((p) => ({
      ...p,
      status:
        programs.find((x) => x.id === p.id)?.status === "draft"
          ? "Published"
          : human(programs.find((x) => x.id === p.id)?.status ?? "Published"),
      objective: programs.find((x) => x.id === p.id)?.objective,
      cycles: p.cycles.length,
    })),
    ...legacy
      .filter((p) => !published.some((x) => x.id === p.id))
      .map((p) => ({
        ...p,
        status: human(programs.find((x) => x.id === p.id)?.status ?? "Scheduled"),
        objective: programs.find((x) => x.id === p.id)?.objective,
      })),
    ...drafts.flatMap((p, i) => {
      const w = draftQueries[i].data;
      if (!w) return [];
      return [
        {
          id: p.id,
          name: p.name,
          start: w.anchor.startLocalDate,
          end: w.anchor.endLocalDate,
          status: w.publicationVersion ? "Published" : "Draft",
          objective: p.objective,
          cycles: w.model.instances.filter((i) =>
            w.model.cycles.some((c) => c.key === i.cycleKey && c.kind === "micro"),
          ).length,
        },
      ];
    }),
  ];
  const goals = workspace.data?.trainingGoal ?? [];
  const entries = workspace.data?.seasonPlanEntry ?? [];
  const eligibleGoals = goals
    .map((g) => g.latest)
    .filter(
      (g) =>
        (history || !["archived", "abandoned"].includes(g.payload.status)) &&
        (!g.payload.targetDate || g.payload.targetDate.startsWith(yearKey(year))),
    )
    .sort(
      (a, b) =>
        (a.payload.targetDate ?? "9999").localeCompare(b.payload.targetDate ?? "9999") ||
        a.payload.title.localeCompare(b.payload.title),
    );
  const eligibleEntries = entries
    .map((e) => e.latest)
    .filter(
      (e) =>
        (history || !["archived", "cancelled"].includes(e.payload.status)) &&
        fullYear.visible({ start: e.payload.startLocalDate, end: e.payload.endLocalDate }),
    )
    .sort((a, b) => a.payload.startLocalDate.localeCompare(b.payload.startLocalDate));
  const rows: TimelineRow[] = [
    ...eligibleGoals.flatMap((g) =>
      g.payload.targetDate
        ? [
            {
              key: "goal:" + g.key,
              title: g.payload.title,
              status: human(g.payload.status),
              span: { start: g.payload.targetDate, end: g.payload.targetDate },
              color: "#cda65b",
              marker: true,
              selection: { type: "goal" as const, key: g.key },
            },
          ]
        : [],
    ),
    ...real.map((p) => ({
      key: "program:" + p.id,
      title: p.name,
      status: p.status,
      span: { start: p.start, end: p.end ?? p.start },
      color:
        p.status === "Completed"
          ? "#344d3d"
          : p.status === "Archived"
            ? "#3b4149"
            : p.status === "Draft"
              ? "#20443e"
              : "#285b56",
      marker: p.end === null,
      selection: { type: "program" as const, key: p.id },
    })),
    ...eligibleEntries.map((e) => ({
      key: "entry:" + e.key,
      title: e.payload.title,
      status: e.payload.status === "tentative" ? "Idea" : human(e.payload.status),
      span: { start: e.payload.startLocalDate, end: e.payload.endLocalDate },
      color: palette[e.payload.kind],
      marker: e.payload.kind === "benchmark" && e.payload.startLocalDate === e.payload.endLocalDate,
      selection: { type: "entry" as const, key: e.key },
    })),
  ].filter((row) => zoom.visible(row.span));
  const selected =
    selection &&
    (selection.type === "goal"
      ? eligibleGoals.some((g) => g.key === selection.key)
      : selection.type === "entry"
        ? eligibleEntries.some((e) => e.key === selection.key)
        : rows.some(
            (r) => r.selection.key === selection.key && r.selection.type === selection.type,
          ))
      ? selection
      : undefined;
  const selectedProgram =
    real.find((p) => p.id === (selected?.type === "program" ? selected.key : undefined)) ??
    (!selected
      ? real.find((p) => zoom.visible({ start: p.start, end: p.end ?? p.start }))
      : undefined);
  const selectedEntry = eligibleEntries.find(
    (e) => selected?.type === "entry" && e.key === selected.key,
  );
  const selectedGoal = eligibleGoals.find(
    (g) => selected?.type === "goal" && g.key === selected.key,
  );
  const headings = month
    ? zoom.weeks.map((w) => ({
        span: w,
        label: String(Number(w.start.slice(-2))).padStart(2, "0"),
      }))
    : zoom.months.map((m) => ({ span: m, label: formatDate(m.date, { month: "short" }) }));
  const close = () => {
    setEditor(undefined);
    onGoalClosed();
  };
  const save = async () => {
    await workspace.refresh();
  };
  return (
    <Stack gap="3" minW="0">
      <Panel p="3" gap="2" as="section" aria-label="Season timeline">
        <Flex justify="space-between" align="center" wrap="wrap" gap="2">
          <Heading as="h2" size="md">
            Season timeline
          </Heading>
          <Flex gap="2" wrap="wrap">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setHistory((v) => !v)}
              aria-pressed={history}
            >
              {history ? "Hide inactive items" : "Show inactive items"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!workspace.isSuccess || workspace.isError}
              onClick={() => setEditor({ type: "entry" })}
            >
              + Add season entry
            </Button>
          </Flex>
        </Flex>
        {timelineControls}
        {workspace.isPending && (
          <Notice role="status">Loading season objectives and intentions…</Notice>
        )}
        {workspace.isError && (
          <Notice role="alert">
            Season objectives and intentions could not be loaded. Scheduled training is shown
            separately.{" "}
            <Button size="xs" onClick={() => void workspace.refetch()}>
              Retry
            </Button>
          </Notice>
        )}
        {draftQueries.some((q) => q.isPending) && (
          <Text fontSize="sm" color="fg.muted">
            Loading draft program dates…
          </Text>
        )}
        {draftQueries.some((q) => q.isError) && (
          <Notice role="alert">
            Some draft dates are unavailable.{" "}
            <Button
              size="xs"
              onClick={() => {
                draftQueries.filter((q) => q.isError).forEach((q) => void q.refetch());
              }}
            >
              Retry
            </Button>
          </Notice>
        )}
        <Box overflowX="auto" tabIndex={0} role="region" aria-label="Scrollable season timeline">
          <Stack minW={month ? "560px" : quarter ? "660px" : "950px"} gap="1">
            <Grid templateColumns="180px minmax(0,1fr)" gap="2" alignItems="center">
              <Box aria-hidden="true" />
              <Grid templateColumns={`repeat(${zoom.columns}, minmax(0,1fr))`} minW="0">
                {headings.map((h) => (
                  <Box
                    key={h.span.start}
                    gridColumn={zoom.place(h.span)}
                    borderInlineStartWidth="1px"
                    textAlign="center"
                  >
                    <Text fontSize="xs" color="fg.muted">
                      {h.label}
                    </Text>
                  </Box>
                ))}
              </Grid>
            </Grid>
            {rows.map((row) => (
              <Grid
                key={row.key}
                templateColumns="180px minmax(0,1fr)"
                alignItems="center"
                gap="2"
                borderTopWidth="1px"
                py="0.5"
              >
                <Button
                  variant="ghost"
                  h="auto"
                  minH="10"
                  px="1"
                  justifyContent="start"
                  textAlign="left"
                  whiteSpace="normal"
                  onClick={() => setSelection(row.selection)}
                  aria-pressed={
                    (selected?.key === row.selection.key &&
                      selected?.type === row.selection.type) ||
                    (!selected &&
                      row.selection.type === "program" &&
                      selectedProgram?.id === row.selection.key)
                  }
                >
                  <Stack gap="0" align="start" minW="0">
                    <Text fontSize="sm">{row.title}</Text>
                    <Text fontSize="xs" color="fg.muted">
                      {spanText(row.span)} · {row.status}
                    </Text>
                  </Stack>
                </Button>
                <Grid
                  templateColumns={`repeat(${zoom.columns},minmax(0,1fr))`}
                  minH="10"
                  alignItems="center"
                  position="relative"
                >
                  {headings.map((h) => (
                    <Box
                      key={h.span.start}
                      gridColumn={zoom.place(h.span)}
                      gridRow="1"
                      h="full"
                      borderInlineStartWidth="1px"
                      bg="bg.inset"
                      aria-hidden="true"
                    />
                  ))}
                  <Box
                    gridColumn={zoom.place(row.span)}
                    gridRow="1"
                    position="relative"
                    zIndex="1"
                    minW="0"
                  >
                    <Button
                      title={row.title + " · " + spanText(row.span) + " · " + row.status}
                      aria-label={row.title + " · " + spanText(row.span) + " · " + row.status}
                      onClick={() => setSelection(row.selection)}
                      bg={row.marker ? "transparent" : row.color}
                      color="white"
                      borderWidth={row.marker ? "0" : "1px"}
                      borderColor="whiteAlpha.300"
                      h="8"
                      w={row.marker ? "10" : "full"}
                      position={row.marker ? "absolute" : undefined}
                      left={row.marker ? "50%" : undefined}
                      top={row.marker ? "50%" : undefined}
                      transform={row.marker ? "translate(-50%, -50%)" : undefined}
                      minW={row.marker ? "10" : "0"}
                      px={row.marker ? "0" : "1"}
                      overflow="hidden"
                      fontSize="xs"
                      _hover={{ filter: "brightness(1.2)" }}
                      variant="plain"
                    >
                      {row.marker ? (
                        <Text color={row.color} fontSize="lg">
                          ◆
                        </Text>
                      ) : (
                        <Text truncate>{row.status.toUpperCase()}</Text>
                      )}
                    </Button>
                  </Box>
                </Grid>
              </Grid>
            ))}
            {!rows.length && (
              <Text color="fg.muted" fontSize="sm" py="4">
                No dated objectives, programs or season entries in this period.
              </Text>
            )}
          </Stack>
        </Box>
        <Disclosure label="Timeline legend">
          <Text fontSize="xs" color="fg.muted">
            ◆ Target / dated marker. Program bars reflect saved dates; ideas do not create workouts.
          </Text>
        </Disclosure>
      </Panel>
      <Grid
        templateColumns={{ base: "minmax(0,1fr)", lg: "minmax(0,3fr) minmax(0,2fr)" }}
        gap="3"
        alignItems="start"
      >
        <Panel p="3" gap="2" as="section" aria-label="Season objectives">
          <Heading size="md">Season objectives</Heading>
          {eligibleGoals.map((g) => (
            <Flex
              key={g.key}
              borderWidth="1px"
              borderRadius="md"
              p="2"
              bg={selectedGoal?.key === g.key ? "bg.emphasized" : "bg.inset"}
              align="center"
              justify="space-between"
              gap="2"
            >
              <Button
                variant="ghost"
                h="auto"
                p="0"
                minW="0"
                flex="1"
                justifyContent="start"
                whiteSpace="normal"
                textAlign="start"
                aria-pressed={selectedGoal?.key === g.key}
                onClick={() => setSelection({ type: "goal", key: g.key })}
              >
                <Stack gap="0.5" minW="0" align="start">
                  <Text fontWeight="medium">{g.payload.title}</Text>
                  <Text fontSize="xs" color="fg.muted">
                    {goalTargetText(g.payload)} ·{" "}
                    {g.payload.targetDate ? dateText(g.payload.targetDate) : "No target date"}
                  </Text>
                </Stack>
              </Button>
              <Flex gap="1" wrap="wrap" justify="end">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={workspace.isError}
                  onClick={() => setEditor({ type: "goal", version: g })}
                >
                  Edit ›
                </Button>
              </Flex>
            </Flex>
          ))}
          {workspace.isSuccess && !eligibleGoals.length && (
            <Text fontSize="sm" color="fg.muted">
              No objectives for {yearKey(year)}. Add a measurable goal or milestone.
            </Text>
          )}
        </Panel>
        <Panel as="section" p="3" gap="2" aria-label="Season selection">
          <Heading size="md">
            {selectedEntry
              ? selectedEntry.payload.title
              : selectedGoal
                ? selectedGoal.payload.title
                : (selectedProgram?.name ?? "Season selection")}
          </Heading>
          {selectedEntry ? (
            <>
              <Badge alignSelf="start">
                {human(selectedEntry.payload.kind)} · {human(selectedEntry.payload.status)}
              </Badge>
              <Text fontSize="sm">
                {spanText({
                  start: selectedEntry.payload.startLocalDate,
                  end: selectedEntry.payload.endLocalDate,
                })}
              </Text>
              {selectedEntry.payload.context && (
                <Text fontSize="sm" color="fg.muted">
                  {selectedEntry.payload.context}
                </Text>
              )}
              {selectedEntry.payload.goalReferences?.map((r) => (
                <Text key={r.key} fontSize="sm">
                  {resolveGoal(goals, r)?.payload.title ?? r.key} · v{r.version}
                </Text>
              ))}
              {selectedEntry.payload.programId && (
                <Button asChild size="sm" variant="outline">
                  <RouterLink to={`/programs/${selectedEntry.payload.programId}`}>
                    Open linked program
                  </RouterLink>
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={workspace.isError}
                onClick={() => setEditor({ type: "entry", version: selectedEntry })}
              >
                Edit entry
              </Button>
            </>
          ) : selectedGoal ? (
            <>
              <Text fontSize="xs" color="fg.muted">
                {human(selectedGoal.payload.status)} · {human(selectedGoal.payload.category)} · v
                {selectedGoal.version}
              </Text>
              <Text fontSize="sm">{goalTargetText(selectedGoal.payload)}</Text>
              {selectedGoal.payload.context && (
                <Text color="fg.muted" fontSize="sm">
                  {selectedGoal.payload.context}
                </Text>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() => setEditor({ type: "goal", version: selectedGoal })}
              >
                Edit goal
              </Button>
              <Button size="sm" colorPalette="teal" onClick={() => setAssessment(selectedGoal)}>
                Assess goal
              </Button>
            </>
          ) : selectedProgram ? (
            <>
              <Text color="fg.muted" fontSize="sm">
                {selectedProgram.end
                  ? spanText({ start: selectedProgram.start, end: selectedProgram.end })
                  : dateText(selectedProgram.start) + " · End date not set"}
                {" · "}
                {selectedProgram.status}
              </Text>
              {selectedProgram.cycles !== undefined && (
                <Text fontSize="sm">{selectedProgram.cycles} microcycles</Text>
              )}
              {selectedProgram.objective && <Text fontSize="sm">{selectedProgram.objective}</Text>}
              <Button asChild colorPalette="teal" size="sm" w="full">
                <RouterLink to={`/programs/${selectedProgram.id}`}>Open program ›</RouterLink>
              </Button>
            </>
          ) : (
            <Text color="fg.muted" fontSize="sm">
              Select a dated program, objective or season entry.
            </Text>
          )}
          {eligibleEntries.length > 0 && (
            <Disclosure label={"Season entries (" + eligibleEntries.length + ")"}>
              <Stack gap="2">
                {eligibleEntries.map((e) => (
                  <Flex key={e.key} align="center" justify="space-between" gap="2">
                    <Stack gap="0">
                      <Text fontSize="sm">{e.payload.title}</Text>
                      <Text fontSize="xs" color="fg.muted">
                        {spanText({ start: e.payload.startLocalDate, end: e.payload.endLocalDate })}
                      </Text>
                    </Stack>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={workspace.isError}
                      onClick={() => setEditor({ type: "entry", version: e })}
                    >
                      Edit ›
                    </Button>
                  </Flex>
                ))}
              </Stack>
            </Disclosure>
          )}
        </Panel>
      </Grid>
      {assessment && (
        <GoalAssessmentDialog
          goal={assessment}
          owner={ownerId}
          programs={programs}
          onClose={() => setAssessment(undefined)}
        />
      )}
      {(editor?.type === "goal" || (goalRequested && workspace.isSuccess)) && (
        <GoalEditor
          owner={ownerId}
          existing={editor?.type === "goal" ? editor.version : undefined}
          initialDate={initialDate}
          onClose={close}
          onSaved={save}
        />
      )}
      {editor?.type === "entry" && (
        <SeasonEditor
          existing={editor.version}
          initialDate={initialDate}
          goals={goals}
          programs={programs}
          onClose={close}
          onSaved={save}
        />
      )}
      {goalRequested && workspace.isError && (
        <Notice role="alert">
          Unable to open goal editor until the planning library is available.{" "}
          <Button size="xs" onClick={onGoalClosed}>
            Dismiss
          </Button>
        </Notice>
      )}
      {!programListReady && (
        <Text color="fg.muted" fontSize="xs">
          Some program names and draft dates may be unavailable until the program list loads.
        </Text>
      )}
    </Stack>
  );
};
