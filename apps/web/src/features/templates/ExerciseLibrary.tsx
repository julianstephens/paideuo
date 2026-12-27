import { routeRead } from "../../lib/api/routeRead";
import {
  Button,
  Flex,
  Heading,
  Input,
  NativeSelect,
  Stack,
  Text,
  Textarea,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { Disclosure, FormField, Notice, Panel } from "../../components/ui";
import { LibraryEditorDialog, LibraryWorkspace } from "./LibraryWorkspace";
import { errorMessage } from "../../lib/api/request";
import { exercisesApi, exercisesKey } from "../prescriptions/exercises";
import type { Exercise, ExerciseFields, ExerciseConversion } from "../prescriptions/exercises";

const blank: ExerciseFields = {
  name: "",
  isLoaded: false,
  equipment: null,
  instructions: "",
};
const equipmentOptions = ["barbell", "dumbbell", "kettlebell", "exercise band"] as const;

export const ExerciseLibrary = ({
  ownerId,
  search,
  onSearch,
  resourceFilters,
}: {
  ownerId: string;
  search: string;
  onSearch: (value: string) => void;
  resourceFilters: ReactNode;
}) => {
  const client = useQueryClient();
  const key = exercisesKey(ownerId);
  const exercises = useQuery({ queryKey: key, ...routeRead(() => exercisesApi.list()) });
  const [editing, setEditing] = useState<Exercise | null>(null);
  const [fields, setFields] = useState<ExerciseFields | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [converting, setConverting] = useState(false);
  const save = useMutation({
    mutationFn: async (input: ExerciseFields) =>
      editing ? exercisesApi.update(editing.id, input) : exercisesApi.create(input),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: key });
      setFields(null);
      setEditing(null);
    },
  });
  const [equipment, setEquipment] = useState("all");
  const [fullHistory, setFullHistory] = useState(false);
  const matches = exercises.data?.filter(
    (exercise) =>
      exercise.name.toLowerCase().includes(search.trim().toLowerCase()) &&
      (equipment === "all" || (exercise.equipment ?? "") === equipment),
  );
  const selected = matches?.find((exercise) => exercise.id === historyId) ?? matches?.[0];
  const open = (exercise: Exercise | null) => {
    setEditing(exercise);
    setFields(
      exercise
        ? {
            name: exercise.name,
            isLoaded: exercise.isLoaded,
            equipment: exercise.equipment,
            instructions: exercise.instructions,
          }
        : { ...blank },
    );
    save.reset();
  };
  return (
    <Stack gap="3">
      <Flex align="center" wrap="wrap" gap="2">
        {resourceFilters}
        <NativeSelect.Root size="sm" width="180px">
          <NativeSelect.Field
            aria-label="Filter exercises by equipment"
            value={equipment}
            onChange={(event) => setEquipment(event.target.value)}
          >
            <option value="all">All equipment</option>
            <option value="">No equipment</option>
            {equipmentOptions.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
        <Flex gap="2" wrap="wrap">
          <Button size="sm" onClick={() => open(null)}>
            + New exercise
          </Button>
        </Flex>
      </Flex>
      {exercises.isPending && <Notice role="status">Loading exercises…</Notice>}
      {exercises.isError && (
        <Panel align="start">
          <Notice role="alert">{errorMessage(exercises.error, "Unable to load exercises.")}</Notice>
          <Button variant="outline" onClick={() => void exercises.refetch()}>
            Retry
          </Button>
        </Panel>
      )}
      {fields && (
        <LibraryEditorDialog title={editing ? "Edit exercise" : "New exercise"}>
          <Stack gap="3">
            <FormField>
              Name
              <Input
                maxLength={200}
                required
                value={fields.name}
                onChange={(event) => setFields({ ...fields, name: event.target.value })}
              />
            </FormField>
            <label>
              <input
                type="checkbox"
                checked={fields.isLoaded}
                onChange={(event) => setFields({ ...fields, isLoaded: event.target.checked })}
              />{" "}
              Exercise is loaded (weight can be logged)
            </label>
            <Text fontSize="sm" color="fg.muted">
              Create separate exercise definitions for loaded and unloaded variations of a movement.
            </Text>
            <FormField>
              Equipment
              <NativeSelect.Root>
                <NativeSelect.Field
                  value={fields.equipment ?? ""}
                  onChange={(event) =>
                    setFields({
                      ...fields,
                      equipment: (event.target.value || null) as ExerciseFields["equipment"],
                    })
                  }
                >
                  <option value="">None / unspecified</option>
                  {equipmentOptions.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </NativeSelect.Field>
                <NativeSelect.Indicator />
              </NativeSelect.Root>
            </FormField>
            <FormField>
              Instructions
              <Textarea
                maxLength={10000}
                value={fields.instructions}
                onChange={(event) => setFields({ ...fields, instructions: event.target.value })}
              />
            </FormField>
            {save.isError && (
              <Notice role="alert">{errorMessage(save.error, "Unable to save exercise.")}</Notice>
            )}
            <Flex gap="2">
              <Button
                loading={save.isPending}
                disabled={!fields.name.trim()}
                onClick={() => save.mutate(fields)}
              >
                Save exercise
              </Button>
              <Button
                variant="outline"
                disabled={save.isPending}
                onClick={() => {
                  setEditing(null);
                  setFields(null);
                }}
              >
                Cancel
              </Button>
            </Flex>
          </Stack>
        </LibraryEditorDialog>
      )}
      {exercises.isSuccess && (
        <LibraryWorkspace
          items={matches ?? []}
          selected={selected}
          onSelect={(id) => {
            setHistoryId(id);
            setFullHistory(false);
          }}
          search={search}
          onSearch={onSearch}
          resource="exercises"
          onCreate={() => open(null)}
          empty={
            equipment !== "all"
              ? "No exercises match this equipment filter. Choose All equipment to see the complete library."
              : "Create reusable exercises to assign to workout components and track performance over time."
          }
          metadata={(exercise) =>
            `${exercise.isLoaded ? "Loaded" : "Unloaded"} · ${exercise.equipment ?? "No equipment"}`
          }
          detail={(cover) =>
            selected && (
              <>
                <Heading as="h2" size="md">
                  {selected.name}
                </Heading>
                {cover}
                <Text color="fg.muted">
                  {selected.isLoaded ? "Loaded" : "Unloaded"} ·{" "}
                  {selected.equipment ?? "No equipment specified"}
                </Text>
                <Text fontSize="xs" fontWeight="semibold" color="fg.muted">
                  INSTRUCTIONS
                </Text>
                <Text whiteSpace="pre-wrap">{selected.instructions || "No instructions."}</Text>
                {selected.isLoaded && (
                  <ExerciseHistoryPreview
                    key={selected.id}
                    ownerId={ownerId}
                    exerciseId={selected.id}
                  />
                )}
                <Flex gap="2" wrap="wrap">
                  <Button size="sm" onClick={() => open(selected)}>
                    Edit definition
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setFullHistory((value) => !value)}
                  >
                    {fullHistory ? "Hide full history" : "View full history"}
                  </Button>
                </Flex>
                <Disclosure label="Exercise identity">
                  <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere">
                    Stable exercise ID: {selected.id}
                  </Text>
                </Disclosure>
                {fullHistory && (
                  <ExerciseLoadHistory
                    key={selected.id}
                    ownerId={ownerId}
                    exerciseId={selected.id}
                  />
                )}
              </>
            )
          }
        />
      )}
      {exercises.isSuccess && (
        <Disclosure label="Convert past components" onToggle={setConverting}>
          {converting && (
            <ExerciseConversionPanel ownerId={ownerId} exercises={exercises.data ?? []} />
          )}
        </Disclosure>
      )}
    </Stack>
  );
};

const ExerciseHistoryPreview = ({
  ownerId,
  exerciseId,
}: {
  ownerId: string;
  exerciseId: string;
}) => {
  const query = useQuery({
    queryKey: ["exercise-load-history", ownerId, exerciseId, "", "", "", ""],
    queryFn: () => exercisesApi.history(exerciseId),
  });
  return (
    <Stack gap="2">
      <Text fontSize="xs" fontWeight="semibold" color="fg.muted">
        RECENT LOADED SETS
      </Text>
      {query.isPending && <Notice role="status">Loading history…</Notice>}
      {query.isError && (
        <Notice role="alert">{errorMessage(query.error, "Unable to read history.")}</Notice>
      )}
      {query.data && (
        <>
          {query.data.sets.slice(0, 3).map((entry, index) => (
            <Flex
              key={`${entry.sessionId}-${entry.componentKey}-${entry.setNumber}-${index}`}
              justify="space-between"
              gap="2"
              borderBottomWidth="1px"
              py="2"
            >
              <Text fontSize="sm">
                {entry.date}
                {entry.reps ? ` · ${entry.reps} reps` : ""}
              </Text>
              <Text fontSize="sm" color="teal.fg">
                {entry.load.value} {entry.load.unit}
              </Text>
            </Flex>
          ))}
          {!query.data.sets.length && (
            <Text color="fg.muted" fontSize="sm">
              No linked loaded sets yet.
            </Text>
          )}
        </>
      )}
    </Stack>
  );
};

export const ExerciseLoadHistory = ({
  ownerId,
  exerciseId,
}: {
  ownerId: string;
  exerciseId: string;
}) => {
  const [start, setStart] = useState("");
  const [before, setBefore] = useState("");
  const [program, setProgram] = useState("");
  const [block, setBlock] = useState("");
  const query = useQuery({
    queryKey: ["exercise-load-history", ownerId, exerciseId, start, before, program, block],
    queryFn: () => exercisesApi.history(exerciseId, { start, before, program, block }),
  });

  return (
    <Stack gap="2">
      <Heading size="sm">Performance history</Heading>
      <Flex gap="2" wrap="wrap">
        <FormField>
          From
          <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        </FormField>
        <FormField>
          Through
          <Input type="date" value={before} onChange={(e) => setBefore(e.target.value)} />
        </FormField>
      </Flex>
      <Flex gap="2" wrap="wrap">
        <FormField>
          Program ID (optional)
          <Input value={program} onChange={(e) => setProgram(e.target.value)} />
        </FormField>
        <FormField>
          Block ID (optional)
          <Input value={block} onChange={(e) => setBlock(e.target.value)} />
        </FormField>
      </Flex>
      {query.isPending && <Notice>Loading exercise history…</Notice>}
      {query.isError && (
        <Notice role="alert">{errorMessage(query.error, "Unable to read history.")}</Notice>
      )}
      {query.data && (
        <>
          <Text>
            {query.data.statistics.occurrences} occurrences · {query.data.statistics.reps ?? "—"}{" "}
            recorded reps · Mean RPE {query.data.statistics.meanRpe?.toFixed(1) ?? "—"}
          </Text>
          {query.data.occurrences.map((entry) => (
            <Text key={`${entry.sessionId}-${entry.componentKey}`}>
              {entry.date} · {entry.durationMin ?? "—"} min · RPE {entry.rpe ?? "—"}
            </Text>
          ))}
          <Text>{query.data.sets.length} recorded sets</Text>
          <Stack as="ol" gap="1">
            {query.data.sets.map((entry, index) => (
              <Text
                as="li"
                key={`${entry.sessionId}-${entry.componentKey}-${entry.setNumber}-${index}`}
              >
                {entry.date} · Set {entry.setNumber}: {entry.load.value} {entry.load.unit}
                {entry.reps ? ` · ${entry.reps} reps` : ""}
              </Text>
            ))}
            {!query.data.sets.length && <Text>No linked completed sets yet.</Text>}
          </Stack>
        </>
      )}
    </Stack>
  );
};

const ExerciseConversionPanel = ({
  ownerId,
  exercises,
}: {
  ownerId: string;
  exercises: Exercise[];
}) => {
  const client = useQueryClient();
  const [exerciseId, setExerciseId] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const query = useQuery({
    queryKey: ["exercise-conversion-preview", ownerId],
    queryFn: exercisesApi.conversionPreview,
  });
  const apply = useMutation({
    mutationFn: (targets: ExerciseConversion[]) => exercisesApi.convert(exerciseId, targets),
    onSuccess: async () => {
      setSelected([]);
      await Promise.all([
        client.invalidateQueries({ queryKey: ["exercise-conversion-preview", ownerId] }),
        client.invalidateQueries({ queryKey: ["exercise-load-history"] }),
      ]);
    },
  });
  const candidates = query.data ?? [];
  const chosen = candidates.filter((entry) =>
    selected.includes(`${entry.kind}/${entry.resourceId}/${entry.componentKey}`),
  );
  return (
    <Panel>
      <Stack gap="3">
        <Heading as="h3" size="sm">
          Link historical components to an exercise
        </Heading>
        <Text>
          Review each occurrence before linking. Completed workout results and recorded sets are
          preserved. No exercise names are matched automatically.
        </Text>
        <NativeSelect.Root>
          <NativeSelect.Field
            aria-label="Exercise to associate"
            value={exerciseId}
            onChange={(event) => {
              setExerciseId(event.target.value);
              setSelected([]);
            }}
          >
            <option value="">Choose destination exercise</option>
            {exercises.map((exercise) => (
              <option key={exercise.id} value={exercise.id}>
                {exercise.name}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
        {query.isPending && <Notice>Finding unlinked scheduled and past components…</Notice>}
        {query.isError && (
          <Notice role="alert">{errorMessage(query.error, "Unable to inspect components.")}</Notice>
        )}
        <Stack maxH="360px" overflowY="auto" gap="2">
          {candidates.map((entry) => {
            const id = `${entry.kind}/${entry.resourceId}/${entry.componentKey}`;
            return (
              <label key={id}>
                <input
                  type="checkbox"
                  disabled={!exerciseId || apply.isPending}
                  checked={selected.includes(id)}
                  onChange={(event) =>
                    setSelected(
                      event.target.checked ? [...selected, id] : selected.filter((x) => x !== id),
                    )
                  }
                />{" "}
                {entry.kind} · {entry.scheduledDate ?? entry.resourceId} · {entry.name} ·{" "}
                {entry.status}
              </label>
            );
          })}
        </Stack>
        {!candidates.length && !query.isPending && (
          <Text>All scheduled components are linked.</Text>
        )}
        {apply.isError && (
          <Notice role="alert">
            {errorMessage(apply.error, "Conversion failed. Refresh preview.")}
          </Notice>
        )}
        {apply.isSuccess && <Notice role="status">Linked {apply.data.updated} components.</Notice>}
        <Button
          disabled={!exerciseId || !chosen.length}
          loading={apply.isPending}
          onClick={() => apply.mutate(chosen)}
        >
          Confirm and link {chosen.length} selected components
        </Button>
        <Text fontSize="sm" color="fg.muted">
          Conversions are limited to 100 selected occurrences per operation. Select only matching
          movements; similarly named exercises can still be distinct.
        </Text>
      </Stack>
    </Panel>
  );
};
