import { Badge, Button, Flex, Grid, Heading, Input, Stack, Text, Textarea } from "@chakra-ui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Notice, Panel } from "../../components/ui";
import { numericFields, fieldUnit } from "../annual-plan/seasonModel";
import { measurementsApi } from "../measurements/measurements";
import { exercisesApi, exercisesKey } from "../prescriptions/exercises";
import { reviewApi, ruleKey, useRules, useSealedWrite } from "./reviewApi";
import { human, type Receipt, type Rule, type Metric } from "./reviewModel";
import { ReviewDialog, Select, WriteStatus } from "./ReviewUI";

const fields = {
  rpe: ["RPE"],
  durationMin: ["min"],
  sets: ["sets"],
  load: ["kg", "lb"],
  maxSetLoad: ["kg", "lb"],
};
const options = (values: string[]) =>
  values.map((v) => (
    <option key={v} value={v}>
      {human(v)}
    </option>
  ));
export const ProgressionRules = ({
  owner,
  programId,
  closed,
}: {
  owner: string;
  programId: string;
  closed: boolean;
}) => {
  const rules = useRules(owner);
  const [editing, setEditing] = useState<Receipt<Rule> | "new">();
  const [history, setHistory] = useState(false);
  const list = (rules.data?.progressionRule ?? []).filter(
    (r) => r.latest.payload.programId === programId,
  );
  return (
    <Panel gap="3">
      <Flex align="center" justify="space-between" gap="2" wrap="wrap">
        <Stack gap="1">
          <Heading size="md">Progression criteria</Heading>
          <Text fontSize="sm" color="fg.muted">
            Evaluate evidence over a selected review period. Rules recommend changes; they never
            publish them.
          </Text>
        </Stack>
        {!closed && (
          <Button
            colorPalette="teal"
            size="sm"
            disabled={!rules.isSuccess}
            onClick={() => setEditing("new")}
          >
            Add progression rule
          </Button>
        )}
      </Flex>
      {rules.isPending && <Text>Loading rules…</Text>}
      {rules.isError && (
        <Notice role="alert">
          Unable to load progression rules.{" "}
          <Button size="xs" onClick={() => void rules.refetch()}>
            Retry
          </Button>
        </Notice>
      )}
      {rules.isSuccess && !list.length && <Notice>No progression criteria defined.</Notice>}
      <Button size="xs" variant="ghost" alignSelf="start" onClick={() => setHistory(!history)}>
        {history ? "Hide archived rules and versions" : "Show archived rules and versions"}
      </Button>
      {list
        .filter((r) => history || r.latest.payload.status === "active")
        .map((r) => (
          <Panel key={r.key} gap="2">
            <Flex align="start" justify="space-between" gap="2">
              <Stack gap="1">
                <Text fontWeight="medium">{r.latest.payload.title}</Text>
                <Text fontSize="sm">
                  {human(r.latest.payload.criterion.comparison)}{" "}
                  {r.latest.payload.criterion.threshold} {r.latest.payload.metric.unit} ·{" "}
                  {human(r.latest.payload.criterion.aggregation)} · minimum{" "}
                  {r.latest.payload.criterion.minimumSamples} samples
                </Text>
                <Text fontSize="sm" color="fg.muted">
                  {human(r.latest.payload.recommendation.scope)} —{" "}
                  {r.latest.payload.recommendation.description}
                </Text>
              </Stack>
              <Badge>
                {human(r.latest.payload.status)} · v{r.latest.version}
              </Badge>
            </Flex>
            {!closed && (
              <Button
                size="sm"
                variant="outline"
                alignSelf="start"
                onClick={() => setEditing(r.latest)}
              >
                Edit rule
              </Button>
            )}
            {history &&
              r.versions.map((v) => (
                <Text key={v.version} fontSize="xs" color="fg.muted">
                  v{v.version} · {v.payload.title} · {human(v.payload.status)} ·{" "}
                  {human(v.payload.criterion.comparison)} {v.payload.criterion.threshold}{" "}
                  {v.payload.metric.unit} · {v.payload.recommendation.description}
                </Text>
              ))}
          </Panel>
        ))}
      {editing && (
        <RuleEditor
          owner={owner}
          programId={programId}
          existing={editing === "new" ? undefined : editing}
          onClose={() => setEditing(undefined)}
        />
      )}
    </Panel>
  );
};
const RuleEditor = ({
  owner,
  programId,
  existing,
  onClose,
}: {
  owner: string;
  programId: string;
  existing?: Receipt<Rule>;
  onClose: () => void;
}) => {
  const old = existing?.payload;
  const [title, setTitle] = useState(old?.title ?? "");
  const [status, setStatus] = useState<Rule["status"]>(old?.status ?? "active");
  const [kind, setKind] = useState<Metric["kind"]>(old?.metric.kind ?? "component");
  const [exercise, setExercise] = useState(
    old?.metric.kind === "component" ? old.metric.exerciseId : "",
  );
  const [field, setField] = useState(old?.metric.kind === "component" ? old.metric.field : "rpe");
  const [unit, setUnit] = useState(old?.metric.kind === "component" ? old.metric.unit : "RPE");
  const [definition, setDefinition] = useState(
    old?.metric.kind === "performance" ? old.metric.metricDefinitionId : "",
  );
  const [fieldKey, setFieldKey] = useState(
    old?.metric.kind === "performance" ? old.metric.fieldKey : "",
  );
  const [comparison, setComparison] = useState<Rule["criterion"]["comparison"]>(
    old?.criterion.comparison ?? "at_least",
  );
  const [threshold, setThreshold] = useState(old ? String(old.criterion.threshold) : "");
  const [aggregation, setAggregation] = useState<Rule["criterion"]["aggregation"]>(
    old?.criterion.aggregation ?? "latest",
  );
  const [minimum, setMinimum] = useState(String(old?.criterion.minimumSamples ?? 1));
  const [scope, setScope] = useState<Rule["recommendation"]["scope"]>(
    old?.recommendation.scope ?? "occurrence",
  );
  const [action, setAction] = useState<Rule["recommendation"]["action"]>(
    old?.recommendation.action ?? "increase",
  );
  const [description, setDescription] = useState(old?.recommendation.description ?? "");
  const client = useQueryClient();
  const [key] = useState(existing?.key ?? crypto.randomUUID());
  const exercises = useQuery({
    queryKey: exercisesKey(owner),
    queryFn: ({ signal }) => exercisesApi.list(signal),
    enabled: kind === "component",
  });
  const definitions = useQuery({
    queryKey: ["season-metrics", owner],
    queryFn: ({ signal }) => measurementsApi.listDefinitions(true, signal),
    enabled: kind === "performance",
  });
  const defs =
    definitions.data?.definitions.filter(
      (d) => (d.status === "published" || d.id === definition) && numericFields(d.fields).length,
    ) ?? [];
  const metricFields = numericFields(defs.find((d) => d.id === definition)?.fields ?? []);
  const selectedField = metricFields.find((f) => f.key === fieldKey);
  const save = useSealedWrite(reviewApi.saveRule, async () => {
    await client.invalidateQueries({ queryKey: ruleKey(owner) });
    onClose();
  });
  const metric: Metric | undefined =
    kind === "component"
      ? exercises.data?.some((e) => e.id === exercise)
        ? { kind, exerciseId: exercise, field, unit }
        : undefined
      : selectedField
        ? { kind, metricDefinitionId: definition, fieldKey, unit: fieldUnit(selectedField) }
        : undefined;
  const ready =
    title.trim() &&
    metric &&
    threshold.trim() &&
    Number.isFinite(Number(threshold)) &&
    Number.isInteger(Number(minimum)) &&
    Number(minimum) >= 1 &&
    Number(minimum) <= 1000 &&
    description.trim() &&
    !save.conflict;
  return (
    <ReviewDialog
      title={existing ? "Edit progression criterion" : "New progression criterion"}
      onClose={onClose}
      locked={save.locked}
    >
      <fieldset disabled={save.locked}>
        <Stack gap="4">
          <Panel gap="3">
            <Heading size="sm">Target metric</Heading>
            <Input
              aria-label="Rule name"
              placeholder="Rule name"
              value={title}
              maxLength={200}
              onChange={(e) => setTitle(e.target.value)}
            />
            <Select
              label="Evidence source"
              value={kind}
              onChange={(v) => setKind(v as Metric["kind"])}
            >
              {options(["component", "performance"])}
            </Select>
            {kind === "component" ? (
              <>
                <Select label="Exercise" value={exercise} onChange={setExercise}>
                  <option value="">Choose exercise</option>
                  {exercises.data?.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </Select>
                <Select
                  label="Component metric"
                  value={field}
                  onChange={(v) => {
                    setField(v);
                    setUnit(fields[v as keyof typeof fields][0]);
                  }}
                >
                  {options(Object.keys(fields))}
                </Select>
                <Select label="Unit" value={unit} onChange={setUnit}>
                  {options(fields[field as keyof typeof fields] ?? [])}
                </Select>
                {exercises.isError && <Notice role="alert">Exercises unavailable.</Notice>}
              </>
            ) : (
              <>
                <Select
                  label="Performance metric"
                  value={definition}
                  onChange={(v) => {
                    setDefinition(v);
                    setFieldKey("");
                  }}
                >
                  <option value="">Choose metric</option>
                  {defs.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </Select>
                <Select label="Metric field" value={fieldKey} onChange={setFieldKey}>
                  <option value="">Choose field</option>
                  {metricFields.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label} ({fieldUnit(f)})
                    </option>
                  ))}
                </Select>
                {definitions.isError && (
                  <Notice role="alert">Metric definitions unavailable.</Notice>
                )}
              </>
            )}
          </Panel>
          <Panel gap="3">
            <Heading size="sm">Assessment window and criterion</Heading>
            <Text fontSize="sm" color="fg.muted">
              Measurements are drawn from the selected calendar week, cycle, phase, or program.
            </Text>
            <Grid templateColumns={{ base: "1fr", md: "1fr 1fr" }} gap="3">
              <Select
                label="Comparison"
                value={comparison}
                onChange={(v) => setComparison(v as typeof comparison)}
              >
                {options(["at_least", "at_most", "equal"])}
              </Select>
              <Stack gap="1">
                <Text fontSize="sm">Threshold {metric ? "(" + metric.unit + ")" : ""}</Text>
                <Input
                  aria-label="Threshold"
                  type="number"
                  step="any"
                  value={threshold}
                  onChange={(e) => setThreshold(e.target.value)}
                />
              </Stack>
              <Select
                label="Aggregation"
                value={aggregation}
                onChange={(v) => setAggregation(v as typeof aggregation)}
              >
                {options(["all", "mean", "latest"])}
              </Select>
              <Stack gap="1">
                <Text fontSize="sm">Minimum samples</Text>
                <Input
                  aria-label="Minimum samples"
                  type="number"
                  min={1}
                  max={1000}
                  value={minimum}
                  onChange={(e) => setMinimum(e.target.value)}
                />
              </Stack>
            </Grid>
          </Panel>
          <Panel gap="3">
            <Heading size="sm">Recommendation when satisfied</Heading>
            <Select
              label="Change scope"
              value={scope}
              onChange={(v) => setScope(v as typeof scope)}
            >
              {options(["occurrence", "source-prescription", "cycle", "program"])}
            </Select>
            <Select
              label="Recommendation"
              value={action}
              onChange={(v) => setAction(v as typeof action)}
            >
              {options(["increase", "decrease", "maintain", "substitute", "recover"])}
            </Select>
            <Textarea
              aria-label="Recommendation description"
              value={description}
              maxLength={2000}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe the proposed change"
            />
            <Select
              label="Rule status"
              value={status}
              onChange={(v) => setStatus(v as typeof status)}
            >
              {options(["active", "archived"])}
            </Select>
          </Panel>
        </Stack>
      </fieldset>
      <WriteStatus state={save} />
      {save.conflict && (
        <Notice role="alert">Close and reopen the rule to edit the latest version.</Notice>
      )}
      <Flex justify="end" gap="2">
        <Button variant="outline" disabled={save.locked} onClick={onClose}>
          Cancel
        </Button>
        <Button
          colorPalette="teal"
          disabled={!ready || save.locked}
          loading={save.isPending}
          onClick={() => {
            if (metric)
              save.send({
                kind: "progressionRule",
                key,
                expectedVersion: existing?.version ?? 0,
                operationId: crypto.randomUUID(),
                payload: {
                  title: title.trim(),
                  programId,
                  status,
                  metric,
                  criterion: {
                    comparison,
                    threshold: Number(threshold),
                    aggregation,
                    minimumSamples: Number(minimum),
                  },
                  recommendation: { scope, action, description: description.trim() },
                },
              });
          }}
        >
          Save rule
        </Button>
      </Flex>
    </ReviewDialog>
  );
};
