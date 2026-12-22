import { Badge, Button, Dialog, Flex, Heading, Portal, Stack, Text } from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { ClientResponseError } from "pocketbase";
import { Notice, Panel } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { errorMessage, programKeys } from "./programs";
import { activationRequest, inspectActivationPreview } from "./v2ActivationModel";
import type { ActivationRequest } from "./v2ActivationModel";

export const V2Activation = ({
  programId,
  programName,
  ownerId,
  publishedCount,
}: {
  programId: string;
  programName: string;
  ownerId: string;
  publishedCount: number;
}) => {
  const queryClient = useQueryClient();
  const [reviewedBasis, setReviewedBasis] = useState<string | null>(null);
  const opened = reviewedBasis !== null;
  const close = () => setReviewedBasis(null);
  const request = useRef<ActivationRequest | undefined>(undefined);
  const path = `/api/paideuo/programs/${encodeURIComponent(programId)}/v2/runtime-activation`;
  const preview = useQuery({
    queryKey: [...programKeys.owner(ownerId), "v2-activation", programId],
    queryFn: async ({ signal }) =>
      inspectActivationPreview(
        await apiRequest<unknown>(`${path}/preview`, "GET", undefined, signal),
        programId,
      ),
    retry: false,
  });
  const refresh = () =>
    queryClient.invalidateQueries({
      predicate: ({ queryKey }) => queryKey.includes(ownerId),
    });
  const select = useMutation({
    mutationFn: async (input: ActivationRequest) => {
      const result = inspectActivationPreview(
        await apiRequest<unknown>(`${path}/confirm`, "POST", input),
        programId,
      );
      if (result.status !== "active" || result.basisHash !== input.expectedBasisHash)
        throw Error("Activation was not verified. Refresh readiness.");
      return result;
    },
    onSuccess: async () => {
      await refresh();
      close();
    },
    retry: false,
  });
  const data = preview.data;
  const ready = preview.isSuccess && data?.status === "ready" && data.runtimeCompatible;
  const countMatches = data?.publishedCount === publishedCount;
  const needsRefresh =
    select.error instanceof ClientResponseError &&
    select.error.status >= 400 &&
    select.error.status < 500;
  const canConfirm =
    ready &&
    countMatches &&
    !needsRefresh &&
    !preview.isFetching &&
    !select.isPending &&
    !select.isSuccess;

  const reviewed = canConfirm && data?.basisHash === reviewedBasis;

  return (
    <Panel gap="4" minW="0">
      <Flex justify="space-between" align="center" wrap="wrap" gap="2">
        <Heading as="h3" size="lg">
          Activate published program
        </Heading>
        <Badge
          colorPalette={
            data?.status === "active"
              ? "teal"
              : data?.status === "selected" || data?.status === "blocked"
                ? "orange"
                : "gray"
          }
        >
          {data?.status === "selected"
            ? "Selected · execution unavailable"
            : data?.status === "active"
              ? "Active"
              : "Published · inactive"}
        </Badge>
      </Flex>
      {preview.isPending && (
        <Notice role="status">Checking publication and runtime compatibility…</Notice>
      )}
      {preview.isError && (
        <Notice role="alert">
          {errorMessage(
            preview.error,
            "Activation readiness is unavailable. No activation can be confirmed.",
          )}
        </Notice>
      )}
      {preview.isSuccess && data && (
        <Stack gap="3">
          <Text fontWeight="medium">
            {data.publishedCount} sealed executions · Publication version 1
          </Text>
          <Text color="fg.muted" fontSize="sm">
            Activation selects this immutable publication for training. Existing execution
            identities and historical evidence are unchanged.
          </Text>
          {!countMatches && (
            <Notice role="alert">
              Publication details changed. Refresh readiness before confirming.
            </Notice>
          )}
          {data.status === "selected" ? (
            <Notice role="alert">
              This publication is selected, but ordinary runtime access is unavailable. Refresh
              readiness; do not select it again.
            </Notice>
          ) : data.status === "active" ? (
            <Notice role="status">Activation verified. Refreshing the training workspace.</Notice>
          ) : data.runtimeCompatible ? (
            <Notice>
              Compatible with the current runtime. Execution remains disabled until the server
              verifies selection.
            </Notice>
          ) : (
            <Notice role="alert">
              This sealed publication is not compatible with the current execution contract.
              Activation is blocked in this workspace.
            </Notice>
          )}
        </Stack>
      )}
      {select.isError && (
        <Notice role="alert">
          {errorMessage(
            select.error,
            "The activation outcome is unknown. Refresh readiness or retry the same request.",
          )}
        </Notice>
      )}
      {select.isSuccess && (
        <Notice role="status">
          Selection submitted. Waiting for verified runtime access; no workout may be started until
          it is available.
        </Notice>
      )}
      <Flex direction={{ base: "column", sm: "row" }} gap="3" align="stretch">
        <Button
          variant="outline"
          disabled={select.isPending || preview.isFetching}
          onClick={() => {
            select.reset();
            void refresh();
          }}
        >
          Refresh readiness
        </Button>
        <Button
          colorPalette="teal"
          disabled={!canConfirm}
          loading={select.isPending}
          onClick={() => {
            if (data && canConfirm) setReviewedBasis(data.basisHash);
          }}
        >
          {select.isError && !needsRefresh ? "Retry activation" : "Activate program"}
        </Button>
      </Flex>
      <Dialog.Root
        open={opened}
        onOpenChange={(e) => {
          if (!select.isPending && !e.open) close();
        }}
        closeOnEscape={!select.isPending}
        closeOnInteractOutside={false}
        size="md"
      >
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content>
              <Dialog.Header>
                <Dialog.Title>Activate program</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap="3">
                  <Text fontWeight="medium">{programName}</Text>
                  <Text>Make this published program available for training.</Text>
                  <Text fontWeight="medium">{publishedCount} scheduled executions</Text>
                  <Text color="fg.muted" fontSize="sm">
                    Publication and activation are separate. Existing training history and execution
                    identities remain unchanged.
                  </Text>
                  <Notice>
                    Activation does not reconcile offline workouts. Existing offline evidence is
                    preserved.
                  </Notice>
                  {!reviewed && !select.isPending && (
                    <Notice role="alert">
                      Review the latest activation readiness before confirming.
                    </Notice>
                  )}
                  {select.isError && (
                    <Notice role="alert">
                      {errorMessage(
                        select.error,
                        "Activation outcome unknown. Retry the same request or refresh readiness.",
                      )}
                    </Notice>
                  )}
                </Stack>
              </Dialog.Body>
              <Dialog.Footer>
                <Button variant="outline" disabled={select.isPending} onClick={close}>
                  Cancel
                </Button>
                <Button
                  colorPalette="teal"
                  disabled={!reviewed}
                  loading={select.isPending}
                  onClick={() => {
                    if (!data || !reviewed) return;
                    request.current = activationRequest(data, request.current, () =>
                      crypto.randomUUID(),
                    );
                    select.mutate(request.current);
                  }}
                >
                  {select.isError && !needsRefresh ? "Retry activation" : "Activate program"}
                </Button>
              </Dialog.Footer>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
    </Panel>
  );
};
