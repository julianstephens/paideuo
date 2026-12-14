import { SamplingProtocolFields } from "./SamplingProtocolFields";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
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
import { Disclosure, FormField, Notice } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { useSession } from "../auth/session";
import { createRoutineKey, groupComponents, routineKey, routinesApi } from "./routines";
import { exercisesApi, exercisesKey } from "./exercises";
import {
  componentDraft,
  componentPayload,
  measurementLabels,
  segmentError,
  targetDefinitions,
  targetRangeError,
} from "./components";
import type { ComponentDraft, RequiredMeasurement } from "./components";

type Props = {
  components: ComponentDraft[];
  change: (components: ComponentDraft[]) => void;
  nextKey: () => number;
  disabled: boolean;
};

const moveEntry = <T,>(entries: T[], index: number, offset: -1 | 1) => {
  const updated = [...entries];
  [updated[index], updated[index + offset]] = [updated[index + offset], updated[index]];
  return updated;
};

export const PrescriptionComponents = ({ components, change, nextKey, disabled }: Props) => {
  const session = useSession();
  const queryClient = useQueryClient();
  const queryKey = routineKey(session.status === "signed-in" ? session.ownerId : "");
  const [selected, setSelected] = useState<number[]>([]);
  const [name, setName] = useState("");
  const [showLibrary, setShowLibrary] = useState(false);
  const routines = useQuery({
    queryKey,
    queryFn: ({ signal }) => routinesApi.list(signal),
    enabled: showLibrary && session.status === "signed-in",
    retry: false,
  });
  const create = useMutation({
    mutationKey: createRoutineKey,
    mutationFn: ({ entries, name }: { entries: ComponentDraft[]; name: string }) =>
      routinesApi.create(name, entries.map(componentPayload)),
    onSuccess: (routine, { entries }) => {
      const keys = new Set(entries.map(({ key }) => key));
      const placement = { id: crypto.randomUUID(), name: routine.name, round: 1 };
      change(
        components.map((entry) => (keys.has(entry.key) ? { ...entry, routine: placement } : entry)),
      );
      setSelected([]);
      setName("");
      void queryClient.invalidateQueries({ queryKey });
    },
  });
  const locked = disabled || create.isPending;
  const groups = groupComponents(components);
  const picked = components.filter(({ key, routine }) => !routine && selected.includes(key));
  const firstPicked = picked[0];
  const contiguous =
    firstPicked &&
    components
      .slice(components.indexOf(firstPicked), components.indexOf(firstPicked) + picked.length)
      .every(({ key }, index) => key === picked[index].key);
  const canCreate =
    !locked && contiguous && !!name.trim() && picked.every((entry) => entry.name.trim());
  const saveRoutine = () => {
    if (canCreate) create.mutate({ entries: picked, name });
  };
  const newComponent = (): ComponentDraft => ({
    key: nextKey(),
    snapshotKey: crypto.randomUUID(),
    name: "",
    instructions: "",
    targets: {},
  });
  const replaceGroup = (index: number, entries: ComponentDraft[]) =>
    change(groups.flatMap((group, i) => (i === index ? entries : group.entries)));

  return (
    <Stack gap="3">
      <Heading as="h3" size="sm">
        Components
      </Heading>
      <Stack as="ol" listStyleType="none" gap="3">
        {groups.map(({ routine, entries }, index) => {
          const [first] = entries;
          const rounds = routine
            ? Math.max(...entries.map((entry) => entry.routine?.round ?? 1))
            : 1;
          const firstRound = routine
            ? entries.filter((entry) => entry.routine?.round === routine.round)
            : entries;
          const updateRoutine = (base: ComponentDraft[], count: number) => {
            if (!routine) return;
            const positions = new Map(firstRound.map(({ key }, position) => [key, position]));
            replaceGroup(
              index,
              Array.from({ length: count }, (_, roundIndex) => {
                const round = roundIndex + 1;
                const previous = entries.filter((entry) => entry.routine?.round === round);
                return base.map((entry) => {
                  const position = positions.get(entry.key);
                  const prior = position === undefined ? undefined : previous[position];
                  return {
                    ...entry,
                    key: prior?.key ?? (round === 1 ? entry.key : nextKey()),
                    snapshotKey:
                      prior?.snapshotKey ?? (round === 1 ? entry.snapshotKey : crypto.randomUUID()),
                    routine: { ...routine, round },
                  };
                });
              }).flat(),
            );
          };

          return (
            <Stack
              as="li"
              key={routine?.id ?? first.key}
              onInvalidCapture={(event) => {
                const details = (event.target as HTMLElement).closest("details");
                if (details) details.open = true;
              }}
              bg="bg.inset"
              borderRadius="md"
              p="3"
              gap="3"
            >
              {routine ? (
                <>
                  <Disclosure
                    label={`${routine.name} · ${rounds} ${rounds === 1 ? "round" : "rounds"}`}
                  >
                    <Stack gap="3" pt="2">
                      {firstRound.map((component, componentIndex) => (
                        <Stack key={component.key} borderWidth="1px" borderRadius="md" p="2">
                          <ComponentFields
                            component={component}
                            disabled={locked}
                            change={(value) =>
                              updateRoutine(
                                firstRound.map((entry) =>
                                  entry.key === value.key ? value : entry,
                                ),
                                rounds,
                              )
                            }
                          />
                          <Flex gap="2" wrap="wrap">
                            <MoveButtons
                              index={componentIndex}
                              length={firstRound.length}
                              disabled={locked}
                              move={(offset) =>
                                updateRoutine(moveEntry(firstRound, componentIndex, offset), rounds)
                              }
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={locked || firstRound.length === 1}
                              onClick={() =>
                                updateRoutine(
                                  firstRound.filter(({ key }) => key !== component.key),
                                  rounds,
                                )
                              }
                            >
                              Remove from routine
                            </Button>
                          </Flex>
                        </Stack>
                      ))}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        alignSelf="start"
                        disabled={locked}
                        onClick={() => updateRoutine([...firstRound, newComponent()], rounds)}
                      >
                        Add component to routine
                      </Button>
                    </Stack>
                  </Disclosure>
                  <Flex gap="2" wrap="wrap">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={locked || rounds <= 1}
                      onClick={() => updateRoutine(firstRound, rounds - 1)}
                    >
                      Remove round
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={locked || rounds >= 99}
                      onClick={() => updateRoutine(firstRound, rounds + 1)}
                    >
                      Add round
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={locked}
                      onClick={() =>
                        replaceGroup(
                          index,
                          entries.map((entry) => ({ ...entry, routine: undefined })),
                        )
                      }
                    >
                      Ungroup routine
                    </Button>
                  </Flex>
                </>
              ) : (
                <Stack role="group" aria-label={`Component ${index + 1}`} gap="3">
                  <ComponentFields
                    component={first}
                    disabled={locked}
                    change={(value) => replaceGroup(index, [value])}
                  />
                  <label>
                    <input
                      type="checkbox"
                      checked={selected.includes(first.key)}
                      disabled={locked}
                      onChange={(event) =>
                        setSelected(
                          event.target.checked
                            ? [...selected, first.key]
                            : selected.filter((key) => key !== first.key),
                        )
                      }
                    />{" "}
                    Select for routine
                  </label>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    alignSelf="start"
                    disabled={locked}
                    onClick={() =>
                      replaceGroup(index, [
                        first,
                        { ...first, key: nextKey(), snapshotKey: crypto.randomUUID() },
                      ])
                    }
                  >
                    Duplicate component
                  </Button>
                </Stack>
              )}
              <Flex gap="2" wrap="wrap">
                <MoveButtons
                  index={index}
                  length={groups.length}
                  disabled={locked}
                  move={(offset) =>
                    change(moveEntry(groups, index, offset).flatMap((group) => group.entries))
                  }
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={locked}
                  onClick={() => replaceGroup(index, [])}
                >
                  {routine ? "Remove routine" : "Remove component"}
                </Button>
              </Flex>
            </Stack>
          );
        })}
      </Stack>
      {picked.length > 0 && (
        <Stack bg="bg.inset" borderRadius="md" p="3" gap="2">
          <FormField>
            Routine name
            <Input
              value={name}
              maxLength={200}
              disabled={locked}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                saveRoutine();
              }}
              onChange={(event) => {
                setName(event.target.value);
                create.reset();
              }}
            />
          </FormField>
          {!contiguous && <Text>Select adjacent components to create a routine.</Text>}
          {create.isError && (
            <Notice role="alert">
              {errorMessage(
                create.error,
                "Unable to save the routine. Check its components and try again.",
              )}
            </Notice>
          )}
          <Button
            type="button"
            size="sm"
            alignSelf="start"
            loading={create.isPending}
            disabled={!canCreate}
            onClick={saveRoutine}
          >
            Create routine and save to Library
          </Button>
        </Stack>
      )}
      <Flex gap="2" wrap="wrap">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={locked}
          onClick={() => change([...components, newComponent()])}
        >
          Add component
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={locked}
          aria-expanded={showLibrary}
          onClick={() => setShowLibrary((visible) => !visible)}
        >
          Add routine from Library
        </Button>
      </Flex>
      {showLibrary && (
        <>
          {routines.isPending && <Notice role="status">Loading routines…</Notice>}
          {routines.isError && (
            <Button
              type="button"
              size="sm"
              alignSelf="start"
              onClick={() => void routines.refetch()}
            >
              Retry loading routines
            </Button>
          )}
          {routines.data?.length === 0 && <Notice>No routines in the Library yet.</Notice>}
          {!!routines.data?.length && (
            <NativeSelect.Root disabled={locked} size="sm">
              <NativeSelect.Field
                aria-label="Choose a routine"
                value=""
                onChange={(event) => {
                  const routine = routines.data.find(({ id }) => id === event.target.value);
                  if (!routine) return;
                  const placement = { id: crypto.randomUUID(), name: routine.name, round: 1 };
                  change([
                    ...components,
                    ...routine.components.map((component) =>
                      componentDraft(nextKey(), {
                        ...component,
                        key: undefined,
                        routine: placement,
                      }),
                    ),
                  ]);
                  setShowLibrary(false);
                }}
              >
                <option value="">Choose a routine</option>
                {routines.data.map((routine) => (
                  <option key={routine.id} value={routine.id}>
                    {routine.name}
                  </option>
                ))}
              </NativeSelect.Field>
              <NativeSelect.Indicator />
            </NativeSelect.Root>
          )}
        </>
      )}
    </Stack>
  );
};

const MoveButtons = ({
  index,
  length,
  disabled,
  move,
}: {
  index: number;
  length: number;
  disabled: boolean;
  move: (offset: -1 | 1) => void;
}) => (
  <>
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={disabled || index === 0}
      onClick={() => move(-1)}
    >
      Move up
    </Button>
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={disabled || index === length - 1}
      onClick={() => move(1)}
    >
      Move down
    </Button>
  </>
);

const ComponentFields = ({
  component,
  change,
  disabled,
}: {
  component: ComponentDraft;
  change: (component: ComponentDraft) => void;
  disabled: boolean;
}) => {
  const instructionsId = useId();
  const targetErrorId = useId();
  const session = useSession();
  const exercises = useQuery({
    queryKey: exercisesKey(session.status === "signed-in" ? session.ownerId : ""),
    queryFn: ({ signal }) => exercisesApi.list(signal),
    enabled: session.status === "signed-in",
  });
  const available = targetDefinitions.filter(({ key }) => component.targets[key] === undefined);
  return (
    <>
      <FormField>
        Library exercise
        <NativeSelect.Root disabled={disabled || exercises.isPending}>
          <NativeSelect.Field
            value={component.exerciseId ?? ""}
            onChange={(event) => {
              const selected = exercises.data?.find(
                (exercise) => exercise.id === event.target.value,
              );
              change(
                selected
                  ? {
                      ...component,
                      exerciseId: selected.id,
                      name: selected.name,
                      instructions: selected.instructions,
                      classification:
                        component.classification ?? (selected.isLoaded ? "strength" : undefined),
                    }
                  : { ...component, exerciseId: null },
              );
            }}
          >
            <option value="">Unlinked component (legacy)</option>
            {exercises.data?.map((exercise) => (
              <option key={exercise.id} value={exercise.id}>
                {exercise.name}
                {exercise.isLoaded ? " · loaded" : ""}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
        {component.exerciseId && (
          <Text fontSize="sm" color="fg.muted">
            Linked exercise identity is retained even if this workout's display name changes.
          </Text>
        )}
      </FormField>
      <FormField>
        Component name
        <Input
          required
          maxLength={200}
          disabled={disabled}
          value={component.name}
          onChange={(event) => change({ ...component, name: event.target.value })}
        />
      </FormField>
      <FormField>
        Training classification
        <NativeSelect.Root disabled={disabled} size="sm">
          <NativeSelect.Field
            value={component.classification ?? ""}
            onChange={(event) =>
              change({
                ...component,
                ...(event.target.value !== "aerobic" ? { samplingProtocol: null } : {}),
                classification:
                  (event.target.value as ComponentDraft["classification"]) || undefined,
              })
            }
          >
            <option value="">Unclassified</option>
            <option value="aerobic">Aerobic</option>
            <option value="strength">Strength</option>
            <option value="movement">Movement</option>
            <option value="mobility">Mobility</option>
            <option value="other">Other</option>
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      </FormField>
      {component.classification === "aerobic" && (
        <SamplingProtocolFields
          authorRequirements
          value={component.samplingProtocol}
          change={(samplingProtocol) => change({ ...component, samplingProtocol })}
          disabled={disabled}
        />
      )}
      <label>
        <input
          type="checkbox"
          checked={component.optional === true}
          disabled={disabled}
          onChange={(event) => change({ ...component, optional: event.target.checked })}
        />{" "}
        Optional recovery extra
      </label>
      <Disclosure label="Required measurements">
        <Stack gap="2">
          <Text fontSize="sm" color="fg.muted">
            Select only outcomes that must be recorded. Missing selected values on completed
            required workouts appear in Planning overview. Training targets alone do not require
            logging.
          </Text>
          {(Object.entries(measurementLabels) as [RequiredMeasurement, string][])
            .filter(
              ([field]) =>
                component.requiredMeasurements?.includes(field) ||
                (field === "aerobicWatts"
                  ? component.samplingProtocol?.kind.startsWith("cycling_")
                  : field === "aerobicTalk"
                    ? !!component.samplingProtocol
                    : true),
            )
            .map(([field, label]) => (
              <label key={field}>
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={component.requiredMeasurements?.includes(field) ?? false}
                  onChange={(event) =>
                    change({
                      ...component,
                      requiredMeasurements: event.target.checked
                        ? [...(component.requiredMeasurements ?? []), field]
                        : (component.requiredMeasurements ?? []).filter((value) => value !== field),
                    })
                  }
                />{" "}
                {label}
              </label>
            ))}
        </Stack>
      </Disclosure>
      <Stack gap="1.5">
        <FormField htmlFor={instructionsId}>Component instructions</FormField>
        <Textarea
          id={instructionsId}
          maxLength={10000}
          disabled={disabled}
          value={component.instructions}
          onChange={(event) => change({ ...component, instructions: event.target.value })}
        />
      </Stack>
      {targetDefinitions.map(({ key, label, fields }) => {
        const values = component.targets[key];
        if (!values) return null;
        const error =
          key === "segments"
            ? segmentError(values[0])
            : key === "duration" || key === "intensity"
              ? targetRangeError(key, values)
              : "";
        const errorId = `${targetErrorId}-${key}`;
        return (
          <Stack key={key} borderWidth="1px" borderRadius="md" p="2" gap="2">
            {fields.map(({ label, required, ...props }, index) => (
              <FormField key={label}>
                {label}
                <Input
                  {...props}
                  ref={
                    key === "segments" || key === "duration" || key === "intensity"
                      ? (input) => input?.setCustomValidity(error)
                      : undefined
                  }
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? errorId : undefined}
                  disabled={disabled}
                  required={required ?? true}
                  value={values[index]}
                  onChange={(event) =>
                    change({
                      ...component,
                      targets: {
                        ...component.targets,
                        [key]: values.map((value, i) => (i === index ? event.target.value : value)),
                      },
                    })
                  }
                />
              </FormField>
            ))}
            {error && (
              <Text id={errorId} fontSize="sm" color="fg.error">
                {error}
              </Text>
            )}
            <Button
              size="xs"
              variant="ghost"
              alignSelf="start"
              disabled={disabled}
              onClick={() => {
                const next = { ...component.targets };
                delete next[key];
                change({ ...component, targets: next });
              }}
            >
              Remove {label} target
            </Button>
          </Stack>
        );
      })}
      {available.length > 0 && (
        <NativeSelect.Root disabled={disabled} size="sm">
          <NativeSelect.Field
            aria-label="Add target"
            value=""
            onChange={(event) => {
              const target = available.find(({ key }) => key === event.target.value);
              if (target)
                change({
                  ...component,
                  targets: { ...component.targets, [target.key]: target.fields.map(() => "") },
                });
            }}
          >
            <option value="">Add target</option>
            {available.map(({ key, label }) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      )}
    </>
  );
};
