import {
  Badge,
  Box,
  Button,
  Dialog,
  Flex,
  Grid,
  Heading,
  Portal,
  Stack,
  Text,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { AppIcon } from "../../app/AppIcon";
import { Notice } from "../../components/ui";
import { calendarKey } from "../calendar/scheduling";
import { metricsKey } from "../compliance/metrics";
import { ProgramForm } from "./ProgramForm";
import {
  errorMessage,
  programKeys,
  programsApi,
  type Program,
  type ProgramFields,
  type ProgramSummary,
} from "./programs";

export const ProgramWorkspaceSettings = ({
  program,
  ownerId,
  canDelete,
  lifecycle,
  canCompleteNative,
  controlled,
}: {
  program: Program;
  ownerId: string;
  canDelete: boolean;
  lifecycle: string;
  canCompleteNative: boolean;
  controlled?: { open: boolean; setOpen: (open: boolean) => void };
}) => {
  const [localOpen, setLocalOpen] = useState(false),
    [confirmDelete, setConfirmDelete] = useState(false),
    [confirmComplete, setConfirmComplete] = useState(false);
  const open = controlled?.open ?? localOpen;
  const setOpen = controlled?.setOpen ?? setLocalOpen;
  const client = useQueryClient(),
    navigate = useNavigate();
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: programKeys.owner(ownerId) }),
      client.invalidateQueries({ queryKey: calendarKey(ownerId) }),
      client.invalidateQueries({ queryKey: metricsKey(ownerId) }),
    ]);
  const edit = useMutation({
    mutationFn: (fields: ProgramFields) => programsApi.update(program.id, fields),
    onSuccess: async () => {
      await refresh();
      setOpen(false);
    },
  });
  const remove = useMutation({
    mutationFn: () => programsApi.remove(program.id),
    onSuccess: async () => {
      client.setQueryData<ProgramSummary[]>(programKeys.list(ownerId), (old) =>
        old?.filter((p) => p.id !== program.id),
      );
      setOpen(false);
      void navigate("/programs", { replace: true });
      await refresh();
    },
  });
  const preview = useQuery({
    queryKey: [...programKeys.owner(ownerId), "completion-preview", program.id],
    queryFn: ({ signal }) => programsApi.completionPreview(program.id, signal),
    enabled: open && confirmComplete && canCompleteNative,
    retry: false,
  });
  const complete = useMutation({
    mutationFn: () => {
      if (!preview.data?.canComplete || preview.data.programId !== program.id)
        throw new Error("Review completion again.");
      return programsApi.completeNative(program.id, preview.data);
    },
    onSuccess: async () => {
      client.setQueryData<Program>(programKeys.detail(ownerId, program.id), (old) =>
        old ? { ...old, status: "completed" } : old,
      );
      client.setQueryData<ProgramSummary[]>(programKeys.list(ownerId), (old) =>
        old?.map((p) => (p.id === program.id ? { ...p, status: "completed" } : p)),
      );
      setConfirmComplete(false);
      setOpen(false);
      await refresh();
    },
  });
  const pending = edit.isPending || remove.isPending || complete.isPending;
  const close = () => {
    if (!pending) {
      setOpen(false);
      setConfirmDelete(false);
      setConfirmComplete(false);
      complete.reset();
      edit.reset();
      remove.reset();
    }
  };
  return (
    <>
      {!controlled && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setOpen(true);
            setConfirmDelete(false);
            setConfirmComplete(false);
            complete.reset();
          }}
        >
          Program settings
        </Button>
      )}
      <Dialog.Root
        open={open}
        onOpenChange={(event) => {
          if (!event.open) close();
        }}
        size="lg"
        scrollBehavior="inside"
      >
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content>
              <Dialog.Header alignItems="start" justifyContent="space-between">
                <Dialog.Title>
                  {confirmDelete
                    ? "Delete program?"
                    : confirmComplete
                      ? "Complete program?"
                      : "Program settings"}
                </Dialog.Title>
                <Dialog.CloseTrigger asChild position="static">
                  <Button
                    aria-label="Close program settings"
                    variant="ghost"
                    size="sm"
                    disabled={pending}
                  >
                    <Text as="span" aria-hidden="true" fontSize="2xl" lineHeight="none">
                      ×
                    </Text>
                  </Button>
                </Dialog.CloseTrigger>
              </Dialog.Header>
              <Dialog.Body>
                {confirmDelete ? (
                  <Stack gap="3">
                    <Text>
                      Permanently delete “{program.name}” and its unpublished training plan? This
                      cannot be undone.
                    </Text>
                    {remove.isError && (
                      <Notice role="alert">
                        {errorMessage(remove.error, "Unable to delete this program.")}
                      </Notice>
                    )}
                  </Stack>
                ) : confirmComplete ? (
                  <Stack gap="4">
                    <Text fontWeight="semibold">{program.name}</Text>
                    <Text color="teal.fg">Active → Completed</Text>
                    {preview.isPending ? (
                      <Notice role="status">Checking published sessions…</Notice>
                    ) : preview.isError ? (
                      <Notice role="alert">
                        {errorMessage(preview.error, "Unable to verify completion.")}{" "}
                        <Button size="xs" variant="outline" onClick={() => void preview.refetch()}>
                          Retry
                        </Button>
                      </Notice>
                    ) : (
                      <>
                        <Grid templateColumns="repeat(3, minmax(0, 1fr))" gap="2">
                          {(
                            [
                              ["Completed", preview.data.completed],
                              ["Skipped", preview.data.skipped],
                              ["Outstanding", preview.data.outstanding],
                            ] as const
                          ).map(([label, count]) => (
                            <Box key={label} bg="bg.subtle" borderRadius="md" p="3" minW="0">
                              <Heading size="lg">{count}</Heading>
                              <Text fontSize="sm" color="fg.muted" overflowWrap="anywhere">
                                {label}
                              </Text>
                            </Box>
                          ))}
                        </Grid>
                        {preview.data.future > 0 ? (
                          <Notice role="status">
                            {preview.data.future} future sessions remain. Complete the program when
                            no future sessions remain.
                          </Notice>
                        ) : !preview.data.canComplete ? (
                          <Notice role="status">
                            This program is no longer eligible for completion.
                          </Notice>
                        ) : (
                          <Text color="fg.muted">
                            Published assignments and recorded evidence will remain available.
                            Outstanding sessions retain their status and can still be recorded.
                          </Text>
                        )}
                      </>
                    )}
                    {complete.isError && (
                      <Notice role="alert">
                        {errorMessage(complete.error, "Unable to complete the program.")}{" "}
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => {
                            complete.reset();
                            void preview.refetch();
                          }}
                        >
                          Refresh preview
                        </Button>
                      </Notice>
                    )}
                  </Stack>
                ) : (
                  <Stack gap="4">
                    <Box border="1px solid grey" borderRadius="md" p="4">
                      <Heading size="md" mb="4">
                        Edit Program
                      </Heading>
                      <ProgramForm
                        initial={program}
                        buttonLabel="Save changes"
                        pending={pending}
                        onSave={edit.mutate}
                        error={
                          edit.isError
                            ? errorMessage(edit.error, "Unable to save program details.")
                            : undefined
                        }
                      />
                    </Box>
                    <Stack borderWidth="1px" borderRadius="md" p="4" gap="3">
                      <Flex justify="space-between" align="center" gap="2" wrap="wrap">
                        <Heading size="md">Program lifecycle</Heading>
                        <Badge colorPalette={lifecycle === "Completed" ? "green" : "gray"}>
                          {lifecycle}
                        </Badge>
                      </Flex>
                      {canCompleteNative ? (
                        <>
                          <Text fontSize="sm" color="fg.muted">
                            End the program without changing recorded or outstanding sessions.
                          </Text>
                          <Button
                            colorPalette="teal"
                            alignSelf="start"
                            disabled={pending}
                            onClick={() => {
                              complete.reset();
                              setConfirmComplete(true);
                            }}
                          >
                            Complete program
                          </Button>
                        </>
                      ) : lifecycle === "Completed" ? (
                        <Text fontSize="sm" color="fg.muted">
                          Published assignments and workout history are preserved. Schedule editing
                          is closed.
                        </Text>
                      ) : null}
                    </Stack>
                    <Flex
                      direction="column"
                      border="1px solid"
                      borderColor="red.400"
                      borderRadius="md"
                      p="4"
                    >
                      <Heading
                        size="md"
                        mb="4"
                        color="red.500"
                        gap="2"
                        display="flex"
                        flexDirection="row"
                        alignItems="center"
                        justifyContent="start"
                      >
                        <AppIcon name="warning" />
                        Danger Zone
                      </Heading>
                      {canDelete ? (
                        <Button
                          w="2/3"
                          mx="auto"
                          variant="outline"
                          colorPalette="red"
                          disabled={pending}
                          onClick={() => setConfirmDelete(true)}
                        >
                          Delete program
                        </Button>
                      ) : (
                        <Text fontSize="sm" color="fg.muted">
                          Published or staged execution history cannot be permanently deleted.
                          Editing program details does not change published workouts.
                        </Text>
                      )}
                    </Flex>
                  </Stack>
                )}
              </Dialog.Body>
              {confirmComplete && (
                <Dialog.Footer justifyContent="end" gap="2">
                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={() => {
                      setConfirmComplete(false);
                      complete.reset();
                    }}
                  >
                    Back
                  </Button>
                  <Button
                    colorPalette="teal"
                    loading={complete.isPending}
                    disabled={
                      preview.isFetching ||
                      preview.isError ||
                      !preview.data?.canComplete ||
                      complete.isError ||
                      pending
                    }
                    onClick={() => complete.mutate()}
                  >
                    Complete program
                  </Button>
                </Dialog.Footer>
              )}
              {confirmDelete && (
                <Dialog.Footer flexDirection="row" w="full" justifyContent="space-between">
                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={() => {
                      setConfirmDelete(false);
                      remove.reset();
                    }}
                  >
                    Back
                  </Button>
                  <Button
                    colorPalette="red"
                    loading={remove.isPending}
                    onClick={() => remove.mutate()}
                  >
                    Delete program
                  </Button>
                </Dialog.Footer>
              )}
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
    </>
  );
};
