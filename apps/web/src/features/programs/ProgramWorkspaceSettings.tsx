import { Box, Button, Dialog, Flex, Heading, Portal, Stack, Text } from "@chakra-ui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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
}: {
  program: Program;
  ownerId: string;
  canDelete: boolean;
}) => {
  const [open, setOpen] = useState(false),
    [confirmDelete, setConfirmDelete] = useState(false);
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
  const pending = edit.isPending || remove.isPending;
  const close = () => {
    if (!pending) {
      setOpen(false);
      setConfirmDelete(false);
      edit.reset();
      remove.reset();
    }
  };
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          setOpen(true);
          setConfirmDelete(false);
        }}
      >
        Program settings
      </Button>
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
                  {confirmDelete ? "Delete program?" : "Program settings"}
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
