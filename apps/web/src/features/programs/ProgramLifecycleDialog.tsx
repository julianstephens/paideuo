import {
  Box,
  Button,
  Dialog,
  Grid,
  Heading,
  Input,
  Portal,
  Stack,
  Text,
  Textarea,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Notice } from "../../components/ui";
import { calendarKey } from "../calendar/scheduling";
import { metricsKey } from "../compliance/metrics";
import {
  errorMessage,
  programKeys,
  programsApi,
  type Program,
  type ProgramReuseInput,
  type ProgramReusePreview,
} from "./programs";

const ReuseForm = ({
  preview,
  pending,
  onSubmit,
}: {
  preview: ProgramReusePreview;
  pending: boolean;
  onSubmit: (input: ProgramReuseInput) => void;
}) => {
  const [name, setName] = useState(preview.name.slice(0, 93) + " · Copy");
  const [objective, setObjective] = useState(preview.objective);
  const [startLocalDate, setStart] = useState("");
  const [timezone, setTimezone] = useState(preview.timezone);
  const previous = useRef<ProgramReuseInput | null>(null);
  return (
    <form
      id="reuse-program-form"
      onSubmit={(event) => {
        event.preventDefault();
        const input = {
          name: name.trim(),
          objective,
          startLocalDate,
          timezone: timezone.trim(),
          expectedBasisHash: preview.basisHash,
        };
        if (
          !previous.current ||
          Object.entries(input).some(
            ([k, v]) => previous.current?.[k as keyof ProgramReuseInput] !== v,
          )
        )
          previous.current = { ...input, operationId: crypto.randomUUID() };
        onSubmit(previous.current);
      }}
    >
      <Stack gap="4">
        <Text color="fg.muted" fontSize="sm">
          {preview.name} ·{" "}
          {preview.publicationVersion ? "Published v" + preview.publicationVersion : "Draft"}
        </Text>
        <label>
          Program name
          <Input
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={pending}
          />
        </label>
        <Grid templateColumns={{ base: "1fr", sm: "1fr 1fr" }} gap="3">
          <label>
            Start date
            <Input
              required
              type="date"
              value={startLocalDate}
              onChange={(e) => setStart(e.target.value)}
              disabled={pending}
            />
          </label>
          <label>
            Timezone
            <Input
              required
              maxLength={100}
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              disabled={pending}
            />
          </label>
        </Grid>
        <label>
          Training objective
          <Textarea
            maxLength={10000}
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            disabled={pending}
          />
        </label>
        <Text color="fg.muted" fontSize="sm">
          Copies {preview.microcycles} microcycles, phases, tracks, rest days, relative placements
          and pinned prescriptions. Dated goals, publication, activation and workout history are not
          copied.
        </Text>
      </Stack>
    </form>
  );
};

export const ProgramLifecycleDialog = ({
  program,
  ownerId,
  mode,
  onClose,
}: {
  program: Program;
  ownerId: string;
  mode: "reuse" | "terminate";
  onClose: () => void;
}) => {
  const queryClient = useQueryClient(),
    navigate = useNavigate();
  const reuse = useQuery({
    queryKey: [...programKeys.owner(ownerId), "reuse-preview", program.id],
    queryFn: ({ signal }) => programsApi.reusePreview(program.id, signal),
    enabled: mode === "reuse",
    retry: false,
  });
  const termination = useQuery({
    queryKey: [...programKeys.owner(ownerId), "termination-preview", program.id],
    queryFn: ({ signal }) => programsApi.terminationPreview(program.id, signal),
    enabled: mode === "terminate",
    retry: false,
  });
  const copy = useMutation({
    mutationFn: (input: ProgramReuseInput) => programsApi.reuseNative(program.id, input),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: programKeys.owner(ownerId) });
      onClose();
      void navigate("/programs/" + encodeURIComponent(result.id));
    },
  });
  const previous = useRef<{ hash: string; operationId: string } | null>(null);
  const end = useMutation({
    mutationFn: () => {
      const preview = termination.data;
      if (!preview?.ready || preview.programId !== program.id)
        throw Error("Review the termination preview again.");
      if (previous.current?.hash !== preview.previewHash)
        previous.current = { hash: preview.previewHash, operationId: crypto.randomUUID() };
      return programsApi.terminateNative(
        program.id,
        preview.previewHash,
        previous.current.operationId,
      );
    },
    onSuccess: async () => {
      queryClient.setQueryData<Program>(programKeys.detail(ownerId, program.id), (old) =>
        old ? { ...old, status: "completed", endedEarly: true } : old,
      );
      onClose();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: programKeys.owner(ownerId) }),
        queryClient.invalidateQueries({ queryKey: calendarKey(ownerId) }),
        queryClient.invalidateQueries({ queryKey: metricsKey(ownerId) }),
      ]);
    },
  });
  const pending = copy.isPending || end.isPending;
  const query = mode === "reuse" ? reuse : termination;
  const mutation = mode === "reuse" ? copy : end;
  return (
    <Dialog.Root
      open
      onOpenChange={(event) => {
        if (!event.open && !pending) onClose();
      }}
      size="lg"
      scrollBehavior="inside"
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>
                {mode === "reuse" ? "Reuse program" : "End program early?"}
              </Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap="4">
                {query.isPending ? (
                  <Notice role="status">Verifying program…</Notice>
                ) : query.isError ? (
                  <Notice role="alert">
                    {errorMessage(query.error, "Unable to verify the program.")}
                  </Notice>
                ) : mode === "reuse" && reuse.data ? (
                  <ReuseForm
                    key={reuse.data.basisHash}
                    preview={reuse.data}
                    pending={pending}
                    onSubmit={copy.mutate}
                  />
                ) : termination.data ? (
                  <>
                    <Text fontWeight="semibold">{program.name}</Text>
                    <Text color="teal.fg">Active → Completed</Text>
                    <Grid
                      templateColumns={{ base: "1fr", sm: "repeat(3, minmax(0, 1fr))" }}
                      gap="2"
                    >
                      {(
                        [
                          ["Future sessions canceled", termination.data.canceledCount],
                          ["Assignments retained", termination.data.retainedCount],
                          ["Completed retained", termination.data.completedCount],
                        ] as const
                      ).map(([label, count]) => (
                        <Box key={label} bg="bg.subtle" p="3" borderRadius="md">
                          <Heading size="lg">{count}</Heading>
                          <Text fontSize="sm" color="fg.muted">
                            {label}
                          </Text>
                        </Box>
                      ))}
                    </Grid>
                    <Text color="fg.muted">
                      Only future uncompleted sessions will be withdrawn. Today’s sessions, past
                      assignments, recorded workouts and previous publications remain available.
                    </Text>
                    {!!termination.data.conflicts.length && (
                      <Notice role="alert">
                        {[...new Set(termination.data.conflicts.map((c) => c.message))].join(" ")}
                      </Notice>
                    )}
                  </>
                ) : null}
                {mutation.isError && (
                  <Notice role="alert">
                    {errorMessage(mutation.error, "The operation could not be confirmed.")}
                  </Notice>
                )}
                {(query.isError ||
                  mutation.isError ||
                  (mode === "terminate" && termination.data && !termination.data.ready)) && (
                  <Button
                    variant="outline"
                    size="sm"
                    alignSelf="start"
                    disabled={pending}
                    onClick={() => {
                      mutation.reset();
                      void query.refetch();
                    }}
                  >
                    Refresh preview
                  </Button>
                )}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <Button variant="outline" disabled={pending} onClick={onClose}>
                {mode === "reuse" ? "Cancel" : "Back"}
              </Button>
              {mode === "reuse" ? (
                <Button
                  colorPalette="teal"
                  type="submit"
                  form="reuse-program-form"
                  loading={pending}
                  disabled={query.isFetching || query.isError || !reuse.data}
                >
                  Create draft
                </Button>
              ) : (
                <Button
                  colorPalette="red"
                  loading={pending}
                  disabled={
                    query.isFetching || query.isError || !termination.data?.ready || pending
                  }
                  onClick={() => end.mutate()}
                >
                  End program early
                </Button>
              )}
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
};
