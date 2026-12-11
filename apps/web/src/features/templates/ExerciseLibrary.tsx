import {
  Button, Flex, Heading, Input, NativeSelect, SimpleGrid, Stack, Text, Textarea,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { FormField, Notice, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import {
  exercisesApi, exercisesKey,
} from "../prescriptions/exercises";
import type {
  Exercise, ExerciseFields, ExerciseConversion,
} from "../prescriptions/exercises";

const blank: ExerciseFields = {
  name: "", isLoaded: false, equipment: null, instructions: "",
};
const equipmentOptions = ["barbell", "dumbbell", "kettlebell", "exercise band"] as const;

export function ExerciseLibrary({ ownerId, search }: { ownerId: string; search: string }) {
  const client = useQueryClient();
  const key = exercisesKey(ownerId);
  const exercises = useQuery({ queryKey: key, queryFn: ({ signal }) => exercisesApi.list(signal) });
  const [editing, setEditing] = useState<Exercise | null>(null);
  const [fields, setFields] = useState<ExerciseFields | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [converting, setConverting] = useState(false);
  const save = useMutation({
    mutationFn: async (input: ExerciseFields) => editing
      ? exercisesApi.update(editing.id, input)
      : exercisesApi.create(input),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: key });
      setFields(null);
      setEditing(null);
    },
  });
  const matches = exercises.data?.filter((exercise) =>
    exercise.name.toLowerCase().includes(search.trim().toLowerCase()));
  const selected = matches?.find((exercise) => exercise.id === historyId) ?? matches?.[0];
  const open = (exercise: Exercise | null) => {
    setEditing(exercise);
    setFields(exercise
      ? { name: exercise.name, isLoaded: exercise.isLoaded,
          equipment: exercise.equipment, instructions: exercise.instructions }
      : { ...blank });
    save.reset();
  };
  return (
    <Stack gap="3">
      <Flex justify="space-between" align="center" wrap="wrap" gap="2">
        <Heading as="h2" size="md">Exercises</Heading>
        <Flex gap="2" wrap="wrap">
          <Button size="sm" variant="outline" onClick={() => setConverting((value) => !value)}>
            {converting ? "Hide conversion" : "Convert past components"}
          </Button>
          <Button size="sm" onClick={() => open(null)}>New exercise</Button>
        </Flex>
      </Flex>
      {exercises.isPending && <Notice role="status">Loading exercises…</Notice>}
      {exercises.isError && <Panel align="start"><Notice role="alert">{errorMessage(exercises.error, "Unable to load exercises.")}</Notice><Button variant="outline" onClick={() => void exercises.refetch()}>Retry</Button></Panel>}
      {fields && (
        <Panel>
          <Heading as="h3" size="sm">{editing ? "Edit exercise" : "New exercise"}</Heading>
          <Stack gap="3">
            <FormField>Name
              <Input maxLength={200} required value={fields.name}
                onChange={(event) => setFields({ ...fields, name: event.target.value })} />
            </FormField>
            <label>
              <input type="checkbox" checked={fields.isLoaded}
                onChange={(event) => setFields({ ...fields, isLoaded: event.target.checked })} />
              {" "}Exercise is loaded (weight can be logged)
            </label>
            <FormField>Equipment
              <NativeSelect.Root>
                <NativeSelect.Field value={fields.equipment ?? ""} onChange={(event) =>
                  setFields({
                    ...fields,
                    equipment: (event.target.value || null) as ExerciseFields["equipment"],
                  })}>
                  <option value="">None / unspecified</option>
                  {equipmentOptions.map((option) => <option key={option} value={option}>{option}</option>)}
                </NativeSelect.Field>
                <NativeSelect.Indicator />
              </NativeSelect.Root>
            </FormField>
            <FormField>Instructions
              <Textarea maxLength={10000} value={fields.instructions} onChange={(event) =>
                setFields({ ...fields, instructions: event.target.value })} />
            </FormField>
            {save.isError && <Notice role="alert">{errorMessage(save.error, "Unable to save exercise.")}</Notice>}
            <Flex gap="2">
              <Button loading={save.isPending} disabled={!fields.name.trim()} onClick={() => save.mutate(fields)}>
                Save exercise
              </Button>
              <Button variant="outline" onClick={() => { setEditing(null); setFields(null); }}>Cancel</Button>
            </Flex>
          </Stack>
        </Panel>
      )}
      {converting && <ExerciseConversionPanel ownerId={ownerId} exercises={exercises.data ?? []} />}
      {exercises.isSuccess && matches?.length === 0 && !fields && (
        <Panel align="center" textAlign="center" py="12" gap="3">
          <Heading size="md">{search.trim() ? "No matching exercises" : "Your exercise library is empty"}</Heading>
          <Text color="fg.muted" maxW="md">
            {search.trim() ? "Try a different search term." : "Create reusable exercises to assign to workout components and track performance over time."}
          </Text>
          {!search.trim() && <Button onClick={() => open(null)}>Create first exercise</Button>}
        </Panel>
      )}
      {exercises.isSuccess && !!matches?.length && <SimpleGrid columns={{ base: 1, lg: 2 }} gap="4" alignItems="start">
      <Stack gap="2">
      {matches?.map((exercise) => (
        <Panel key={exercise.id}>
          <Flex justify="space-between" align="start" wrap="wrap">
            <Stack gap="1">
              <Heading as="h3" size="sm">{exercise.name}</Heading>
              <Text color="fg.muted">
                {exercise.isLoaded ? "Loaded" : "Unloaded"}
                {exercise.equipment ? ` · ${exercise.equipment}` : ""}
              </Text>

            </Stack>
            <Flex gap="2">
              <Button size="sm" variant="outline" onClick={() =>
                setHistoryId(exercise.id)} aria-pressed={selected?.id === exercise.id}>
                {selected?.id === exercise.id ? "Selected" : "View exercise"}
              </Button>
              <Button size="sm" variant="outline" onClick={() => open(exercise)}>Edit</Button>
            </Flex>
          </Flex>

        </Panel>
      ))}
      </Stack>
      {selected ? <Panel>
        <Heading size="md">{selected.name}</Heading>
        <Text>{selected.isLoaded ? "Loaded" : "Unloaded"} · {selected.equipment ?? "No equipment specified"}</Text>
        <Text fontSize="xs" color="fg.muted">Exercise ID: {selected.id}</Text>
        <Text whiteSpace="pre-wrap">{selected.instructions || "No instructions."}</Text>
        <Button alignSelf="start" variant="outline" onClick={() => open(selected)}>Edit exercise</Button>
        <Text color="fg.muted">Assign this exercise using the Library exercise selector in a workout component editor.</Text>
        <ExerciseLoadHistory ownerId={ownerId} exerciseId={selected.id} />
      </Panel> : <Panel><Text>Select an exercise to inspect its details and performance history.</Text></Panel>}
      </SimpleGrid>}
    </Stack>
  );
}

export function ExerciseLoadHistory({ ownerId, exerciseId }: { ownerId: string; exerciseId: string }) {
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
      <Flex gap="2" wrap="wrap"><FormField>From<Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></FormField><FormField>Through<Input type="date" value={before} onChange={(e) => setBefore(e.target.value)} /></FormField></Flex>
      <Flex gap="2" wrap="wrap"><FormField>Program ID (optional)<Input value={program} onChange={(e) => setProgram(e.target.value)} /></FormField><FormField>Block ID (optional)<Input value={block} onChange={(e) => setBlock(e.target.value)} /></FormField></Flex>
      {query.isPending && <Notice>Loading exercise history…</Notice>}
      {query.isError && <Notice role="alert">{errorMessage(query.error, "Unable to read history.")}</Notice>}
      {query.data && <><Text>{query.data.statistics.occurrences} occurrences · {query.data.statistics.reps ?? "—"} recorded reps · Mean RPE {query.data.statistics.meanRpe?.toFixed(1) ?? "—"}</Text>
      {query.data.occurrences.map((entry) => <Text key={`${entry.sessionId}-${entry.componentKey}`}>{entry.date} · {entry.durationMin ?? "—"} min · RPE {entry.rpe ?? "—"}</Text>)}
      <Text>{query.data.sets.length} recorded sets</Text>
      <Stack as="ol" gap="1">
        {query.data.sets.map((entry, index) => (
          <Text as="li" key={`${entry.sessionId}-${entry.componentKey}-${entry.setNumber}-${index}`}>
            {entry.date} · Set {entry.setNumber}: {entry.load.value} {entry.load.unit}
            {entry.reps ? ` · ${entry.reps} reps` : ""}
          </Text>
        ))}
        {!query.data.sets.length && <Text>No linked completed sets yet.</Text>}
      </Stack></>}
    </Stack>
  );
}

function ExerciseConversionPanel({ ownerId, exercises }: {
  ownerId: string; exercises: Exercise[];
}) {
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
    selected.includes(`${entry.kind}/${entry.resourceId}/${entry.componentKey}`));
  return <Panel>
    <Stack gap="3">
      <Heading as="h3" size="sm">Link historical components to an exercise</Heading>
      <Text>Review each occurrence before linking. Completed workout results and recorded sets
        are preserved. No exercise names are matched automatically.</Text>
      <NativeSelect.Root>
        <NativeSelect.Field aria-label="Exercise to associate" value={exerciseId}
          onChange={(event) => { setExerciseId(event.target.value); setSelected([]); }}>
          <option value="">Choose destination exercise</option>
          {exercises.map((exercise) => <option key={exercise.id} value={exercise.id}>{exercise.name}</option>)}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
      {query.isPending && <Notice>Finding unlinked scheduled and past components…</Notice>}
      {query.isError && <Notice role="alert">{errorMessage(query.error, "Unable to inspect components.")}</Notice>}
      <Stack maxH="360px" overflowY="auto" gap="2">
        {candidates.map((entry) => {
          const id = `${entry.kind}/${entry.resourceId}/${entry.componentKey}`;
          return <label key={id}>
            <input type="checkbox" disabled={!exerciseId || apply.isPending}
              checked={selected.includes(id)} onChange={(event) =>
                setSelected(event.target.checked ? [...selected, id] : selected.filter((x) => x !== id))} />
            {" "}{entry.kind} · {entry.scheduledDate ?? entry.resourceId} · {entry.name} · {entry.status}
          </label>;
        })}
      </Stack>
      {!candidates.length && !query.isPending && <Text>All scheduled components are linked.</Text>}
      {apply.isError && <Notice role="alert">{errorMessage(apply.error, "Conversion failed. Refresh preview.")}</Notice>}
      {apply.isSuccess && <Notice role="status">Linked {apply.data.updated} components.</Notice>}
      <Button disabled={!exerciseId || !chosen.length} loading={apply.isPending}
        onClick={() => apply.mutate(chosen)}>
        Confirm and link {chosen.length} selected components
      </Button>
      <Text fontSize="sm" color="fg.muted">
        Conversions are limited to 100 selected occurrences per operation. Select only matching
        movements; similarly named exercises can still be distinct.
      </Text>
    </Stack>
  </Panel>;
}
