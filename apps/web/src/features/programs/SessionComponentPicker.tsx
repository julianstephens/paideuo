import { Box, Button, Flex, Input, Stack, Text } from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { FormField, Notice } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { useSession } from "../auth/session";
import { exercisesApi, exercisesKey } from "../prescriptions/exercises";
import { routinesApi, routineKey } from "../prescriptions/routines";
import { routineContent } from "./sessionReuseModel";
import type { PhaseComponent } from "./PhasePatternEditor";
import type { SourceComponent } from "./structuralWorkspaceModel";

export const SessionComponentPicker = ({
  available,
  onAdd,
  selectedExercise,
  onSelectExercise,
  onCustom,
}: {
  available: number;
  onAdd: (components: SourceComponent[], edit: boolean) => void;
  selectedExercise?: SourceComponent;
  onSelectExercise: (c?: SourceComponent) => void;
  onCustom: (classification: NonNullable<SourceComponent["classification"]>) => void;
}) => {
  const session = useSession();
  const owner = session.status === "signed-in" ? session.ownerId : "";
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [routine, setRoutine] = useState("");
  const [rounds, setRounds] = useState("1");
  const exercises = useQuery({
    queryKey: exercisesKey(owner),
    queryFn: ({ signal }) => exercisesApi.list(signal),
    enabled: !!owner,
    retry: false,
  });
  const routines = useQuery({
    queryKey: routineKey(owner),
    queryFn: ({ signal }) => routinesApi.list(signal),
    enabled: !!owner,
    retry: false,
  });
  const preview = useQuery({
    queryKey: ["native-routine-preview", owner, routine],
    queryFn: ({ signal }) =>
      apiRequest<{ name: string; components: Omit<PhaseComponent, "key">[] }>(
        "/api/paideuo/routines/" + encodeURIComponent(routine) + "/native-components",
        "GET",
        undefined,
        signal,
      ),
    enabled: !!owner && !!routine,
    retry: false,
  });
  const matches = (name: string) => name.toLowerCase().includes(search.toLowerCase().trim());
  const count = (preview.data?.components.length ?? 0) * Number(rounds);
  return (
    <Stack gap="4">
      <FormField>
        Search library
        <Input
          aria-label="Search component library"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </FormField>
      <Flex wrap="wrap" gap="2">
        {["all", "routines", "exercises", "climbing"].map((v) => (
          <Button
            size="sm"
            key={v}
            variant={filter === v ? "solid" : "outline"}
            aria-pressed={filter === v}
            onClick={() => {
              setFilter(v);
              setRoutine("");
              onSelectExercise(undefined);
            }}
          >
            {v[0].toUpperCase() + v.slice(1)}
          </Button>
        ))}
      </Flex>
      {(filter === "all" || filter === "routines") && (
        <Stack gap="2">
          {routines.isPending && <Notice>Loading routines…</Notice>}
          {routines.isError && (
            <Notice role="alert">
              Routine library unavailable.{" "}
              <Button variant="ghost" onClick={() => void routines.refetch()}>
                Retry
              </Button>
            </Notice>
          )}
          {routines.data
            ?.filter((r) => matches(r.name))
            .map((r) => (
              <Box key={r.id} borderWidth="1px" p="3" borderRadius="md">
                <Flex align="center" justify="space-between" gap="2">
                  <Box>
                    <Text fontWeight="medium">{r.name}</Text>
                    <Text fontSize="xs" color="fg.muted">
                      Routine · {r.components.length} components
                    </Text>
                  </Box>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={"Select routine " + r.name}
                    onClick={() => {
                      setRoutine(r.id);
                      setRounds("1");
                      onSelectExercise(undefined);
                    }}
                  >
                    {routine === r.id ? "Selected" : "Select ›"}
                  </Button>
                </Flex>
                {routine === r.id && (
                  <Stack mt="3" gap="2">
                    {preview.isPending && <Text>Loading prescription…</Text>}
                    {preview.isError && (
                      <Notice role="alert">
                        Unable to load the native routine.{" "}
                        <Button onClick={() => void preview.refetch()} size="xs">
                          Retry
                        </Button>
                      </Notice>
                    )}
                    {preview.data && (
                      <>
                        {preview.data.components.map((c, i) => (
                          <Text key={i} fontSize="sm">
                            {c.title}
                          </Text>
                        ))}
                        <FormField>
                          Rounds
                          <Input
                            type="number"
                            min={1}
                            max={99}
                            value={rounds}
                            onChange={(e) => setRounds(e.target.value)}
                          />
                        </FormField>
                        <Text fontSize="xs" color="fg.muted">
                          {count} components · {available} available slots
                        </Text>
                        <Button
                          disabled={
                            !Number.isInteger(Number(rounds)) ||
                            Number(rounds) < 1 ||
                            Number(rounds) > 99 ||
                            !count ||
                            count > available ||
                            preview.isFetching
                          }
                          onClick={() =>
                            onAdd(
                              routineContent(
                                preview.data!.components,
                                preview.data!.name,
                                Number(rounds),
                                available,
                              ),
                              false,
                            )
                          }
                        >
                          Add routine
                        </Button>
                      </>
                    )}
                  </Stack>
                )}
              </Box>
            ))}
        </Stack>
      )}
      {(filter === "all" || filter === "exercises") && (
        <Stack gap="2">
          {exercises.isPending && <Notice>Loading exercises…</Notice>}
          {exercises.isError && (
            <Notice role="alert">
              Exercise library unavailable.{" "}
              <Button variant="ghost" onClick={() => void exercises.refetch()}>
                Retry
              </Button>
            </Notice>
          )}
          {exercises.data
            ?.filter((e) => matches(e.name))
            .map((e) => (
              <Flex
                key={e.id}
                align="center"
                justify="space-between"
                gap="2"
                borderWidth="1px"
                p="3"
                borderColor={selectedExercise?.exerciseId === e.id ? "focusRing" : "border"}
                bg="bg.subtle"
                borderRadius="md"
              >
                <Box>
                  <Text fontWeight="medium">{e.name}</Text>
                  <Text fontSize="xs" color="fg.muted">
                    Exercise · {e.isLoaded ? "Loaded" : "Unloaded"}
                  </Text>
                </Box>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={available < 1}
                  aria-label={"Select exercise " + e.name}
                  aria-pressed={selectedExercise?.exerciseId === e.id}
                  onClick={() => {
                    setRoutine("");
                    onSelectExercise({
                      key: "component-" + crypto.randomUUID(),
                      name: e.name,
                      instructions: e.instructions ?? "",
                      exerciseId: e.id,
                      durationMin: null,
                      durationMax: null,
                      classification: "strength",
                    });
                  }}
                >
                  {selectedExercise?.exerciseId === e.id ? "Selected" : "Select ›"}
                </Button>
              </Flex>
            ))}
        </Stack>
      )}
      <Box borderWidth="1px" p="3" borderRadius="md">
        <Text fontWeight="medium">Create custom component</Text>
        <Text fontSize="sm" color="fg.muted" mb="2">
          Choose the prescription type.
        </Text>
        <Flex gap="2" wrap="wrap">
          {(filter === "climbing"
            ? ["movement"]
            : ["movement", "strength", "aerobic", "mobility", "other"]
          ).map((v) => (
            <Button
              key={v}
              size="sm"
              variant="outline"
              disabled={available < 1}
              onClick={() => onCustom(v as NonNullable<SourceComponent["classification"]>)}
            >
              {v === "movement"
                ? "Climbing"
                : v === "other"
                  ? "Open-ended"
                  : v === "aerobic"
                    ? "Aerobic"
                    : v[0].toUpperCase() + v.slice(1)}
            </Button>
          ))}
        </Flex>
      </Box>
      <Notice>
        Routine components and exercise targets are copied into this prescription. Editing them does
        not alter the library definition.
      </Notice>
    </Stack>
  );
};
