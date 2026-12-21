import { Badge, Button, Flex, Heading, Stack, Text } from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { ClientResponseError } from "pocketbase";
import { Notice, Panel } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { errorMessage, programKeys } from "./programs";
import { activationRequest, inspectActivationPreview } from "./v2ActivationModel";
import type { ActivationRequest } from "./v2ActivationModel";

export const V2Activation = ({
  programId,
  ownerId,
  publishedCount,
}: {
  programId: string;
  ownerId: string;
  publishedCount: number;
}) => {
  const queryClient = useQueryClient();
  const request = useRef<ActivationRequest | undefined>(undefined);
  const path = `/api/paideuo/programs/${encodeURIComponent(programId)}/v2/activation`;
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
    mutationFn: (input: ActivationRequest) => apiRequest<unknown>(`${path}/confirm`, "POST", input),
    onSuccess: refresh,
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

  return (
    <Panel gap="4" minW="0">
      <Flex justify="space-between" align="center" wrap="wrap" gap="2">
        <Heading as="h3" size="lg">
          Activate published program
        </Heading>
        <Badge colorPalette={data?.status === "selected" ? "orange" : "gray"}>
          {data?.status === "selected"
            ? "Selected · execution unavailable"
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
            if (!data || !canConfirm) return;
            request.current = activationRequest(data, request.current, () => crypto.randomUUID());
            select.mutate(request.current);
          }}
        >
          {select.isError && !needsRefresh ? "Retry activation" : "Activate program"}
        </Button>
      </Flex>
    </Panel>
  );
};
