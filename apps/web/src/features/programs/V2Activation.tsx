import { Button, Grid, Heading, Stack, Text } from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { ClientResponseError } from "pocketbase";
import { Notice, Panel } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { errorMessage, programKeys } from "./programs";
import { activationRequest, inspectActivationPreview } from "./v2ActivationModel";
import type { ActivationRequest } from "./v2ActivationModel";
import { inspectPublishedWorkspace, type PublishedWorkspace } from "./PublishedProgramMatrix";
import type { PublishedWorkout } from "./v2PublishedPlanModel";

const Field = ({ label, value }: { label: string; value: string }) => (
  <Stack gap="1">
    <Text fontSize="sm" color="fg.muted">
      {label}
    </Text>
    <Text overflowWrap="anywhere">{value}</Text>
  </Stack>
);

export const V2Activation = ({
  programId,
  programName,
  ownerId,
  workouts,
  completedIds,
  onBack,
  onCalendar,
}: {
  programId: string;
  programName: string;
  ownerId: string;
  workouts: PublishedWorkout[];
  completedIds: string[];
  onBack: () => void;
  onCalendar: () => void;
}) => {
  const queryClient = useQueryClient();
  const request = useRef<ActivationRequest | undefined>(undefined);
  const path = `/api/paideuo/programs/${encodeURIComponent(programId)}/v2`;
  const preview = useQuery({
    queryKey: [...programKeys.owner(ownerId), "runtime-activation", programId],
    queryFn: async ({ signal }) =>
      inspectActivationPreview(
        await apiRequest<unknown>(`${path}/runtime-activation/preview`, "GET", undefined, signal),
        programId,
      ),
    retry: false,
  });
  const matrix = useQuery({
    queryKey: [
      ...programKeys.owner(ownerId),
      "activation-workspace",
      programId,
      workouts.map((w) => w.executionId),
    ],
    queryFn: async ({ signal }) =>
      inspectPublishedWorkspace(
        await apiRequest<PublishedWorkspace>(
          `${path}/published-workspace`,
          "GET",
          undefined,
          signal,
        ),
        programId,
        workouts,
      ),
    retry: false,
  });
  const refresh = () =>
    queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey.includes(ownerId) });
  const select = useMutation({
    mutationFn: async (input: ActivationRequest) => {
      const result = inspectActivationPreview(
        await apiRequest<unknown>(`${path}/runtime-activation/confirm`, "POST", input),
        programId,
      );
      if (result.status !== "active" || result.basisHash !== input.expectedBasisHash)
        throw Error("Activation was not verified. Refresh readiness.");
      return result;
    },
    onSuccess: refresh,
    retry: false,
  });

  const data = preview.data;
  const matches = data?.publishedCount === workouts.length;
  const active = preview.isSuccess && matches && data?.status === "active";
  const blocked =
    preview.isError ||
    (preview.isSuccess && (!matches || data?.status === "blocked" || data?.status === "selected"));
  const needsRefresh =
    select.error instanceof ClientResponseError &&
    select.error.status >= 400 &&
    select.error.status < 500;
  const ready = preview.isSuccess && data?.status === "ready" && data.runtimeCompatible && matches;
  const canConfirm =
    ready && !preview.isFetching && !select.isPending && !select.isSuccess && !needsRefresh;
  const structure = matrix.data
    ? [...new Set(matrix.data.cycles.map((c) => c.days.length))].join("/") +
      "-day microcycles · " +
      new Set(matrix.data.cycles.flatMap((c) => c.assignments.map((a) => a.trackKey))).size +
      " training tracks"
    : "Cycle boundaries unavailable";
  const start = matrix.data?.anchor.startLocalDate;
  const next = workouts.find((w) => {
    if (completedIds.includes(w.executionId)) return false;
    try {
      const today = new Intl.DateTimeFormat("en-CA", {
        timeZone: w.timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());
      return w.plannedLocalDate >= today;
    } catch {
      return false;
    }
  });
  const title = active
    ? "Program is ready for training"
    : blocked
      ? "Activation needs attention"
      : "Activate published program";
  const description = active
    ? "Publication selected and the verified native runtime is available."
    : blocked
      ? "Selection is not execution permission if the publication cannot be safely projected."
      : "Publishing a program does not make it active. Select the reviewed publication as training authority.";

  return (
    <Stack gap="5" minW="0">
      <Stack gap="2">
        <Heading as="h2" size="2xl">
          {title}
        </Heading>
        <Text color="fg.muted">{description}</Text>
      </Stack>
      {preview.isPending && (
        <Notice role="status">Checking publication and runtime compatibility…</Notice>
      )}
      {blocked && (
        <Notice role="alert">
          <Stack gap="1">
            <Text fontWeight="semibold">Runtime readiness unavailable</Text>
            <Text fontSize="sm">
              {preview.isError
                ? errorMessage(preview.error, "Activation readiness could not be verified.")
                : !matches
                  ? "Publication details changed. Refresh readiness."
                  : data?.blocker === "routine_targets"
                    ? "Routine timer configuration is unsupported. No Android workout should be started."
                    : "The publication cannot be safely used by the current execution contract. No Android workout should be started."}
            </Text>
          </Stack>
        </Notice>
      )}
      {active && (
        <Notice role="status">
          <Stack gap="1">
            <Text fontWeight="semibold">Ready for training</Text>
            <Text fontSize="sm">Execution identities are retained across sync.</Text>
          </Stack>
        </Notice>
      )}
      <Grid
        templateColumns={{ base: "minmax(0, 1fr)", lg: "minmax(0, 2.2fr) minmax(0, 1fr)" }}
        gap="4"
        alignItems="start"
      >
        <Panel gap="4" minW="0">
          <Heading as="h3" size="md">
            {active
              ? programName + " · Active"
              : blocked
                ? "Publication" +
                  (data
                    ? " v" + (data.authorityVersion === 1 ? "1 · Selected" : "1 · Not selected")
                    : "")
                : "Selected publication"}
          </Heading>
          {active ? (
            <>
              <Text color="fg.muted" fontSize="sm">
                Publication version 1
              </Text>
              <Field
                label="Next workout"
                value={
                  next
                    ? next.plannedLocalDate + " · " + next.members.map((m) => m.title).join(" · ")
                    : "No upcoming incomplete workouts"
                }
              />
              <Field
                label={start ? "Start" : "First scheduled execution"}
                value={
                  (start ?? workouts[0]?.plannedLocalDate ?? "Unavailable") +
                  " · " +
                  (matrix.data?.anchor.timezone ?? workouts[0]?.timezone ?? "Timezone unavailable")
                }
              />
              <Text color="fg.muted" fontSize="sm">
                {structure}
              </Text>
            </>
          ) : (
            <>
              <Field label="Program" value={programName} />
              {!blocked && <Field label="Structure" value={structure} />}
              {data && <Field label="Publication version" value="1" />}
              <Field
                label={blocked ? "Authority" : "Program status"}
                value={
                  data?.status === "selected"
                    ? "Selected; immutable receipt recorded"
                    : "Published · inactive"
                }
              />
              <Notice>
                <Stack gap="1">
                  <Text fontWeight="semibold">Historical executions remain unchanged</Text>
                  <Text fontSize="sm">
                    {blocked
                      ? "Published seals remain immutable."
                      : "Activation selects this publication as the active program."}
                  </Text>
                </Stack>
              </Notice>
              {blocked && (
                <Button variant="outline" disabled>
                  Activate
                </Button>
              )}
            </>
          )}
        </Panel>
        <Panel gap="4" minW="0">
          <Heading as="h3" size="md">
            {active ? "Next steps" : blocked ? "Resolution" : "Readiness"}
          </Heading>
          {active ? (
            <>
              <Text color="fg.muted" fontSize="sm">
                Open the calendar to inspect scheduled dates.
              </Text>
              <Text color="fg.muted" fontSize="sm">
                Open Android Today for native execution.
              </Text>
              <Text color="fg.muted" fontSize="sm">
                Completed evidence is attached to the original seal.
              </Text>
              <Button colorPalette="teal" onClick={onCalendar}>
                Open calendar →
              </Button>
              <Button variant="outline" onClick={onBack}>
                Back to program
              </Button>
            </>
          ) : blocked ? (
            <>
              <Text color="fg.muted" fontSize="sm">
                Inspect unsupported prescriptions.
              </Text>
              <Text color="fg.muted" fontSize="sm">
                Edit an unpublished draft. Do not retry activation to bypass the restriction.
              </Text>
              <Button colorPalette="teal" onClick={onBack}>
                Review publication
              </Button>
              <Button
                variant="outline"
                disabled={preview.isFetching}
                onClick={() => {
                  select.reset();
                  void refresh();
                }}
              >
                Refresh readiness
              </Button>
            </>
          ) : (
            <>
              <Field label="Execution compatibility" value={ready ? "Ready" : "Checking…"} />
              <Field
                label="Composed timers"
                value={ready ? "Compatible for this publication" : "Checking…"}
              />
              <Field label="Offline completion contract" value="Not independently verified" />
              <Field
                label={start ? "Effective start" : "First scheduled execution"}
                value={start ?? workouts[0]?.plannedLocalDate ?? "Unavailable"}
              />
              {select.isError && (
                <Notice role="alert">
                  {errorMessage(
                    select.error,
                    "Activation outcome unknown. Retry the same request or refresh readiness.",
                  )}
                </Notice>
              )}
              {select.isSuccess && <Notice role="status">Verifying runtime access…</Notice>}
              <Button variant="outline" disabled={select.isPending} onClick={onBack}>
                Back to publication
              </Button>
              {needsRefresh && (
                <Button
                  variant="outline"
                  onClick={() => {
                    select.reset();
                    void refresh();
                  }}
                >
                  Refresh readiness
                </Button>
              )}
              <Button
                colorPalette="teal"
                disabled={!canConfirm}
                loading={select.isPending}
                onClick={() => {
                  if (!data || !canConfirm) return;
                  request.current = activationRequest(data, request.current, () =>
                    crypto.randomUUID(),
                  );
                  select.mutate(request.current);
                }}
              >
                {select.isError && !needsRefresh ? "Retry activation" : "Activate →"}
              </Button>
            </>
          )}
        </Panel>
      </Grid>
    </Stack>
  );
};
