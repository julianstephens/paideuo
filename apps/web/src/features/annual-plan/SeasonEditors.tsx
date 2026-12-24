import {
  Button,
  Dialog,
  Flex,
  Grid,
  Input,
  NativeSelect,
  Portal,
  Stack,
  Text,
  Textarea,
} from "@chakra-ui/react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useRef, useState, type ReactNode } from "react";
import { FormField, Notice } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { measurementsApi } from "../measurements/measurements";
import type { ProgramSummary } from "../programs/programs";
import { sameRef } from "../programs/sessionReuseModel";
import type { PlanningVersionRef } from "../programs/structuralWorkspaceModel";
import { savePlanning } from "./seasonApi";
import {
  fieldUnit,
  goalAvailable,
  goalCategories,
  goalStatuses,
  numericFields,
  ref,
  resolveGoal,
  seasonKinds,
  seasonStatuses,
  validateGoal,
  validateSeason,
  type Chain,
  type Goal,
  type Kind,
  type Payloads,
  type SaveRequest,
  type SeasonEntry,
  type Version,
} from "./seasonModel";

export const human = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replaceAll("_", " ");
const Select = ({
  label,
  value,
  onChange,
  children,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (s: string) => void;
  children: ReactNode;
  disabled?: boolean;
}) => (
  <FormField>
    {label}
    <NativeSelect.Root disabled={disabled}>
      <NativeSelect.Field value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </NativeSelect.Field>
      <NativeSelect.Indicator />
    </NativeSelect.Root>
  </FormField>
);
const options = (values: readonly string[]) =>
  values.map((s) => (
    <option key={s} value={s}>
      {human(s)}
    </option>
  ));
const useSave = <K extends Kind>(
  kind: K,
  existing: Version<K> | undefined,
  onSaved: () => Promise<unknown>,
  onClose: () => void,
) => {
  const entity = useRef(existing?.key ?? crypto.randomUUID());
  const request = useRef<SaveRequest<K> | undefined>(undefined);
  const [uncertain, setUncertain] = useState(false);
  const [conflict, setConflict] = useState(false);
  const mutation = useMutation({
    mutationFn: savePlanning<K>,
    retry: false,
    onSuccess: async () => {
      await onSaved();
      onClose();
    },
    onError: (e) => {
      const rejected =
        e instanceof ClientResponseError &&
        e.status >= 400 &&
        e.status < 500 &&
        e.status !== 408 &&
        e.status !== 429;
      setConflict(rejected && e.status === 409);
      setUncertain(!rejected);
    },
  });
  return {
    locked: mutation.isPending || uncertain || conflict,
    dismissible: !mutation.isPending && !uncertain,
    pending: mutation.isPending,
    uncertain,
    conflict,
    error: mutation.isError
      ? conflict
        ? "This item changed elsewhere. Close, refresh, and reopen the latest version."
        : uncertain
          ? "Save outcome is unknown. Retry the unchanged request to avoid a duplicate version."
          : errorMessage(mutation.error, "Unable to save.")
      : undefined,
    submit: (payload: Payloads[K]) => {
      if (mutation.isPending || conflict) return;
      if (!uncertain)
        request.current = {
          kind,
          key: entity.current,
          expectedVersion: existing?.version ?? 0,
          operationId: crypto.randomUUID(),
          payload,
        };
      if (request.current) mutation.mutate(request.current);
    },
  };
};
const Editor = ({
  title,
  description,
  children,
  onClose,
  save,
  issue,
  label,
  onSubmit,
}: {
  title: string;
  description: string;
  children: ReactNode;
  onClose: () => void;
  save: Omit<ReturnType<typeof useSave>, "submit">;
  issue?: string;
  label: string;
  onSubmit: () => void;
}) => (
  <Dialog.Root
    open
    size="lg"
    scrollBehavior="inside"
    placement="center"
    closeOnEscape={save.dismissible}
    closeOnInteractOutside={false}
    onOpenChange={(e) => {
      if (!e.open && save.dismissible) onClose();
    }}
  >
    <Portal>
      <Dialog.Backdrop />
      <Dialog.Positioner>
        <Dialog.Content maxW="650px">
          <Dialog.Header>
            <Stack gap="1">
              <Dialog.Title>{title}</Dialog.Title>
              <Text fontSize="sm" color="fg.muted">
                {description}
              </Text>
            </Stack>
          </Dialog.Header>
          <Dialog.Body>
            <Stack gap="4">
              <fieldset disabled={save.locked}>
                <Stack gap="4">{children}</Stack>
              </fieldset>
              {issue && (
                <Text color="fg.muted" fontSize="sm">
                  {issue}
                </Text>
              )}
              {save.error && <Notice role="alert">{save.error}</Notice>}
            </Stack>
          </Dialog.Body>
          <Dialog.Footer>
            <Button variant="outline" disabled={!save.dismissible} onClick={onClose}>
              Cancel
            </Button>
            <Button
              colorPalette="teal"
              loading={save.pending}
              disabled={save.pending || save.conflict || (!save.uncertain && !!issue)}
              onClick={onSubmit}
            >
              {save.uncertain ? "Retry save" : label}
            </Button>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Positioner>
    </Portal>
  </Dialog.Root>
);
export const GoalEditor = ({
  owner,
  existing,
  initialDate,
  onClose,
  onSaved,
}: {
  owner: string;
  existing?: Version<"trainingGoal">;
  initialDate: string;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) => {
  const old = existing?.payload;
  const [title, setTitle] = useState(old?.title ?? "");
  const [category, setCategory] = useState<Goal["category"]>(old?.category ?? "climbing");
  const [status, setStatus] = useState<Goal["status"]>(old?.status ?? "planned");
  const [date, setDate] = useState(old ? (old.targetDate ?? "") : initialDate);
  const [mode, setMode] = useState(
    old?.target.kind === "numeric" ? (old.metricDefinitionId ? "metric" : "numeric") : "milestone",
  );
  const [description, setDescription] = useState(
    old?.target.kind === "milestone" ? old.target.description : "",
  );
  const [value, setValue] = useState(
    old?.target.kind === "numeric" ? String(old.target.value) : "",
  );
  const [comparison, setComparison] = useState<"at_least" | "at_most" | "equal">(
    old?.target.kind === "numeric" ? old.target.comparison : "at_least",
  );
  const [unit, setUnit] = useState(old?.target.kind === "numeric" ? old.target.unit : "");
  const [definitionId, setDefinitionId] = useState(old?.metricDefinitionId ?? "");
  const [fieldKey, setFieldKey] = useState(
    old?.target.kind === "numeric" ? (old.target.fieldKey ?? "") : "",
  );
  const [evidence, setEvidence] = useState(old?.evidenceReferences ?? []);
  const [context, setContext] = useState(old?.context ?? "");
  const save = useSave("trainingGoal", existing, onSaved, onClose);
  const definitions = useQuery({
    queryKey: ["season-metrics", owner],
    queryFn: ({ signal }) => measurementsApi.listDefinitions(true, signal),
    enabled: mode === "metric",
  });
  const list =
    definitions.data?.definitions.filter(
      (d) =>
        (d.status === "published" || d.id === old?.metricDefinitionId) &&
        numericFields(d.fields).length,
    ) ?? [];
  const field = numericFields(list.find((d) => d.id === definitionId)?.fields ?? []).find(
    (f) => f.key === fieldKey,
  );
  const records = useInfiniteQuery({
    queryKey: ["season-metric-records", owner, definitionId],
    enabled: mode === "metric" && !!definitionId,
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) =>
      measurementsApi.listRecords(
        { definitionId, limit: 30, cursor: pageParam || undefined },
        signal,
      ),
    getNextPageParam: (last) => (last.hasMore ? (last.nextCursor ?? undefined) : undefined),
  });
  const availableRecords = records.data?.pages.flatMap((p) => p.records) ?? [];
  const target: Goal["target"] =
    mode === "milestone"
      ? { kind: "milestone", description: description.trim() }
      : {
          kind: "numeric",
          comparison,
          value: value.trim() ? Number(value) : NaN,
          unit: mode === "metric" ? (field ? fieldUnit(field) : "") : unit.trim(),
          ...(mode === "metric" && fieldKey
            ? { fieldKey }
            : mode === "numeric" &&
                old?.target.kind === "numeric" &&
                !old.metricDefinitionId &&
                old.target.fieldKey
              ? { fieldKey: old.target.fieldKey }
              : {}),
        };
  const payload: Goal = {
    title: title.trim(),
    category,
    status,
    targetDate: date || null,
    target,
    evidenceReferences: mode === "metric" ? evidence : [],
    ...(mode === "metric" ? { metricDefinitionId: definitionId } : {}),
    ...(context.trim() ? { context: context.trim() } : {}),
  };
  const issue =
    mode === "metric" && !field
      ? "Choose an available numeric or duration field."
      : validateGoal(payload);
  return (
    <Editor
      title={existing ? "Edit season objective" : "Add season objective"}
      description="Define a target and how you will know it has been met."
      onClose={onClose}
      save={save}
      issue={issue}
      label="Save goal"
      onSubmit={() => save.submit(payload)}
    >
      <FormField>
        Goal name
        <Input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} required />
      </FormField>
      <Select
        label="Measure / benchmark"
        value={mode}
        onChange={(v) => {
          setMode(v);
          setEvidence([]);
        }}
      >
        <option value="milestone">Milestone / qualitative benchmark</option>
        <option value="metric">Performance measurement</option>
        <option value="numeric">Manual numeric target</option>
      </Select>
      {mode === "metric" && (
        <>
          {definitions.isError && (
            <Notice role="alert">
              Unable to load measurements.{" "}
              <Button size="xs" onClick={() => void definitions.refetch()}>
                Retry
              </Button>
            </Notice>
          )}
          <Select
            label="Measurement definition"
            value={definitionId}
            onChange={(v) => {
              setDefinitionId(v);
              setFieldKey("");
              setEvidence([]);
            }}
          >
            <option value="">Choose measurement</option>
            {list.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} · v{d.version}
              </option>
            ))}
          </Select>
          <Select label="Metric field" value={fieldKey} onChange={setFieldKey}>
            <option value="">Choose field</option>
            {numericFields(list.find((d) => d.id === definitionId)?.fields ?? []).map((f) => (
              <option key={f.key} value={f.key}>
                {f.label} ({fieldUnit(f)})
              </option>
            ))}
          </Select>
        </>
      )}
      <Grid templateColumns={{ base: "1fr", sm: "1fr 1fr" }} gap="3">
        {mode === "milestone" ? (
          <FormField>
            Target
            <Textarea
              rows={2}
              value={description}
              maxLength={2000}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Send three V7 benchmarks"
            />
          </FormField>
        ) : (
          <Stack gap="2">
            <Select
              label="Comparison"
              value={comparison}
              onChange={(v) => setComparison(v as typeof comparison)}
            >
              {options(["at_least", "at_most", "equal"])}
            </Select>
            <FormField>
              Target {field ? "(" + fieldUnit(field) + ")" : ""}
              <Input
                type="number"
                step="any"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </FormField>
            {mode === "numeric" && (
              <FormField>
                Unit
                <Input
                  maxLength={64}
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                  placeholder="kg, seconds, unitless"
                />
              </FormField>
            )}
          </Stack>
        )}
        <FormField>
          Target date
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          <Text fontSize="xs" color="fg.muted">
            Optional
          </Text>
        </FormField>
      </Grid>
      <FormField>
        Evidence / success criteria
        <Textarea
          rows={3}
          value={context}
          maxLength={2000}
          onChange={(e) => setContext(e.target.value)}
        />
      </FormField>
      <Grid templateColumns={{ base: "1fr", sm: "1fr 1fr" }} gap="3">
        <Select
          label="Category"
          value={category}
          onChange={(v) => setCategory(v as Goal["category"])}
        >
          {options(goalCategories)}
        </Select>
        <Select label="Status" value={status} onChange={(v) => setStatus(v as Goal["status"])}>
          {options(goalStatuses)}
        </Select>
      </Grid>
      {mode === "metric" && definitionId && (
        <Stack gap="2">
          <Text fontWeight="medium" fontSize="sm">
            Linked measurement evidence ({evidence.length})
          </Text>
          {evidence.map((id) => (
            <Flex key={id} align="center" justify="space-between" gap="2">
              <Text fontSize="sm">
                {availableRecords.find((r) => r.id === id)?.localDate ?? id}
              </Text>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setEvidence((a) => a.filter((x) => x !== id))}
              >
                Remove
              </Button>
            </Flex>
          ))}
          <Select
            label="Attach recorded measurement"
            value=""
            onChange={(v) => {
              if (v && evidence.length < 100) setEvidence((a) => [...new Set([...a, v])]);
            }}
          >
            <option value="">Choose existing record</option>
            {availableRecords
              .filter((r) => !evidence.includes(r.id))
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {r.localDate ?? r.recordedAt} ·{" "}
                  {fieldKey ? String(r.values[fieldKey] ?? "No value") : r.id}
                </option>
              ))}
          </Select>
          {records.isError && (
            <Notice role="alert">
              Unable to load records.{" "}
              <Button size="xs" onClick={() => void records.refetch()}>
                Retry
              </Button>
            </Notice>
          )}
          {records.hasNextPage && (
            <Button
              size="xs"
              variant="outline"
              loading={records.isFetchingNextPage}
              onClick={() => void records.fetchNextPage()}
            >
              Load more records
            </Button>
          )}
        </Stack>
      )}
      {existing && (
        <Text color="fg.muted" fontSize="xs">
          Saving creates a new version. Existing program and season links stay pinned to their
          original version.
        </Text>
      )}
    </Editor>
  );
};
export const SeasonEditor = ({
  existing,
  initialDate,
  goals,
  programs,
  onClose,
  onSaved,
}: {
  existing?: Version<"seasonPlanEntry">;
  initialDate: string;
  goals: Chain<"trainingGoal">[];
  programs: ProgramSummary[];
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) => {
  const old = existing?.payload;
  const [title, setTitle] = useState(old?.title ?? "");
  const [kind, setKind] = useState<SeasonEntry["kind"]>(old?.kind ?? "intention");
  const [status, setStatus] = useState<SeasonEntry["status"]>(old?.status ?? "tentative");
  const [start, setStart] = useState(old?.startLocalDate ?? initialDate);
  const [end, setEnd] = useState(old?.endLocalDate ?? initialDate);
  const [context, setContext] = useState(old?.context ?? "");
  const [programId, setProgramId] = useState(old?.programId ?? "");
  const [refs, setRefs] = useState<PlanningVersionRef[]>(old?.goalReferences ?? []);
  const save = useSave("seasonPlanEntry", existing, onSaved, onClose);
  const payload: SeasonEntry = {
    title: title.trim(),
    kind,
    status,
    startLocalDate: start,
    endLocalDate: end,
    ...(context.trim() ? { context: context.trim() } : {}),
    ...(programId ? { programId } : {}),
    ...(refs.length || old?.goalReferences ? { goalReferences: refs } : {}),
  };
  return (
    <Editor
      title={existing ? "Edit season entry" : "Add season entry"}
      description="Plan an intention, event, benchmark or break without scheduling workouts."
      onClose={onClose}
      save={save}
      issue={validateSeason(payload)}
      label="Save entry"
      onSubmit={() => save.submit(payload)}
    >
      <FormField>
        Name
        <Input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      </FormField>
      <Grid templateColumns={{ base: "1fr", sm: "1fr 1fr" }} gap="3">
        <Select label="Type" value={kind} onChange={(v) => setKind(v as SeasonEntry["kind"])}>
          {options(seasonKinds)}
        </Select>
        <Select
          label="Status"
          value={status}
          onChange={(v) => setStatus(v as SeasonEntry["status"])}
        >
          {options(seasonStatuses)}
        </Select>
        <FormField>
          Start date
          <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        </FormField>
        <FormField>
          End date
          <Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
        </FormField>
      </Grid>
      <FormField>
        Intent / notes
        <Textarea
          value={context}
          rows={3}
          maxLength={2000}
          onChange={(e) => setContext(e.target.value)}
        />
      </FormField>
      <Select label="Linked program (optional)" value={programId} onChange={setProgramId}>
        <option value="">None</option>
        {programId && !programs.some((p) => p.id === programId) && (
          <option value={programId}>Existing program ({programId})</option>
        )}
        {programs.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name} · {human(p.status)}
          </option>
        ))}
      </Select>
      <Stack gap="2">
        <Text fontWeight="medium" fontSize="sm">
          Linked objectives
        </Text>
        {refs.map((r) => {
          const v = resolveGoal(goals, r);
          const latest = goals.find((g) => g.key === r.key)?.latest;
          return (
            <Flex key={r.key} align="center" justify="space-between" gap="2" wrap="wrap">
              <Text fontSize="sm">
                {v?.payload.title ?? r.key} · v{r.version}
              </Text>
              {latest && goalAvailable(latest) && !sameRef(latest, r) && (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => setRefs((a) => a.map((x) => (x.key === r.key ? ref(latest) : x)))}
                >
                  Use v{latest.version}
                </Button>
              )}
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setRefs((a) => a.filter((x) => x.key !== r.key))}
              >
                Remove
              </Button>
            </Flex>
          );
        })}
        <Select
          label="Attach objective"
          value=""
          onChange={(v) => {
            const goal = goals.find((g) => g.key === v)?.latest;
            if (goal && goalAvailable(goal)) setRefs((a) => [...a, ref(goal)]);
          }}
        >
          <option value="">Choose objective</option>
          {goals
            .filter((g) => goalAvailable(g.latest) && !refs.some((r) => r.key === g.key))
            .map((g) => (
              <option key={g.key} value={g.key}>
                {g.latest.payload.title} · v{g.latest.version}
              </option>
            ))}
        </Select>
      </Stack>
      {programId && (
        <Text fontSize="xs" color="fg.muted">
          Linking a program does not publish it, activate it or change its dates.
        </Text>
      )}
    </Editor>
  );
};
