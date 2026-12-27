import { lazyWorkspace } from "../../components/LazyWorkspace";
import { ProgramWorkspaceSettings } from "./ProgramWorkspaceSettings";
import { ProgramWorkspaceHeader } from "./ProgramWorkspaceChrome";
import {
  Badge,
  Box,
  Grid,
  Button,
  Flex,
  Heading,
  Input,
  Link,
  NativeSelect,
  Stack,
  Text,
  Textarea,
} from "@chakra-ui/react";
import { Disclosure, FormField, Notice, Panel } from "../../components/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ClientResponseError } from "pocketbase";
import { apiRequest } from "../../lib/api/request";
import { inspectAnchor } from "./nativeProgramModel";
import { Link as RouterLink, useNavigate, useParams } from "react-router";
import { CanonicalProgramWorkspace } from "./CanonicalProgramWorkspace";
import {
  inspectStructuralWorkspace,
  workspacePath,
  type StructuralWorkspace,
} from "./structuralWorkspaceModel";
import { calendarKey } from "../calendar/scheduling";
import { metricsKey } from "../compliance/metrics";
import { useSession } from "../auth/session";
import { ProgramScheduling } from "../calendar/ProgramScheduling";
import { ProgramCompliance } from "../compliance/ComplianceSummary";
import { ProgramTargets } from "../nutrition/ProgramTargets";
import { ProgramActions } from "./ProgramActions";
import { PhaseProgramWorkspace, inspectPhasePlan } from "./PhaseProgramWorkspace";
import type { PhasePlan } from "./PhaseProgramWorkspace";
import { V2ProgramPlan } from "./V2ProgramPlan";
import { V2PublishedPlan, useV2PublishedPlan, useV2RuntimeAccess } from "./V2PublishedPlan";
import { V2Activation } from "./V2Activation";
import { programEditorMode } from "./v2ActivationModel";
import { blockWeekSpans, programWorkspaceStatus } from "./workspace";
import { ProgramForm } from "./ProgramForm";
import {
  blockEditorPath,
  errorMessage,
  isProgramEditable,
  programKeys,
  programsApi,
} from "./programs";
import type { BlockFields, Program, ProgramFields } from "./programs";

const SavedReviews = lazyWorkspace<
  Parameters<typeof import("../reviews/SavedReviews").SavedReviews>[0]
>(
  () => import("../reviews/SavedReviews").then((m) => ({ default: m.SavedReviews })),
  "Loading reviews…",
);

export const ProgramPage = () => {
  const session = useSession();
  const { programId } = useParams();
  return session.status === "signed-in" && programId ? (
    <ProgramDetail
      key={`${session.ownerId}/${programId}`}
      id={programId}
      ownerId={session.ownerId}
    />
  ) : null;
};

export const ProgramDetail = ({
  id,
  ownerId,
  embedded = false,
}: {
  id: string;
  ownerId: string;
  embedded?: boolean;
}) => {
  const program = useQuery({
    queryKey: programKeys.detail(ownerId, id),
    queryFn: ({ signal }) => programsApi.get(id, signal),
    retry: false,
  });

  return (
    <Stack gap="5" align="stretch">
      {!embedded && (
        <Link asChild variant="underline" alignSelf="start">
          <RouterLink to="/programs">All programs</RouterLink>
        </Link>
      )}
      {program.isPending && <Notice role="status">Loading program…</Notice>}
      {program.isError && (
        <Stack align="start">
          <Notice role="alert">{errorMessage(program.error, "Unable to load the program.")}</Notice>
          <Button onClick={() => void program.refetch()}>Retry</Button>
        </Stack>
      )}
      {program.data && <ProgramEditor program={program.data} ownerId={ownerId} />}
    </Stack>
  );
};

const ProgramEditor = ({ program, ownerId }: { program: Program; ownerId: string }) => {
  const runtime = useV2RuntimeAccess(program.id, ownerId);
  const published = useV2PublishedPlan(program.id, ownerId);
  const mode = programEditorMode(
    { status: runtime.status, enabled: runtime.data?.enabled },
    { status: published.status, count: published.data?.length ?? 0 },
    program.status === "completed" && !!runtime.data?.authorityVersion && !!runtime.data.basisHash,
  );
  const anchor = useQuery({
    queryKey: [...programKeys.owner(ownerId), "v2-anchor", program.id],
    queryFn: async ({ signal }) => {
      try {
        return inspectAnchor(
          await apiRequest<unknown>(
            `/api/paideuo/programs/${encodeURIComponent(program.id)}/v2/anchor`,
            "GET",
            undefined,
            signal,
          ),
          program.id,
        );
      } catch (error) {
        if (error instanceof ClientResponseError && error.status === 404) return null;
        throw error;
      }
    },
    enabled: mode === "legacy" && !program.scheduled,
    retry: false,
  });
  const phasePlan = useQuery({
    queryKey: [...programKeys.owner(ownerId), "phase-plan", program.id],
    queryFn: async ({ signal }) => {
      try {
        return inspectPhasePlan(
          await apiRequest<PhasePlan>(
            `/api/paideuo/programs/${encodeURIComponent(program.id)}/v2/phase-plan`,
            "GET",
            undefined,
            signal,
          ),
          program.id,
        );
      } catch (e) {
        if (e instanceof ClientResponseError && e.status === 404) return null;
        throw e;
      }
    },
    enabled: mode === "legacy" && !program.scheduled && program.status === "draft",
    retry: false,
  });
  const structural = useQuery({
    queryKey: [...programKeys.owner(ownerId), "structural-workspace", program.id],
    queryFn: async ({ signal }) =>
      inspectStructuralWorkspace(
        await apiRequest<StructuralWorkspace>(
          `/api/paideuo/programs/${encodeURIComponent(program.id)}/v2/structural-revision`,
          "GET",
          undefined,
          signal,
        ),
        program.id,
      ),
    enabled:
      mode === "active" ||
      mode === "sealed" ||
      (mode === "legacy" && program.status === "draft" && !program.scheduled),
    retry: false,
  });
  const navigate = useNavigate();
  const editable = isProgramEditable(program.status);
  const [activationReview, setActivationReview] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [publishedView, setPublishedView] = useState<"Program" | "Calendar">("Program");
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [structureOpen, setStructureOpen] = useState(false);
  const [selectedBlockId, setSelectedBlockId] = useState<string>();
  const selectedBlock = program.blocks.find((b) => b.id === selectedBlockId) ?? program.blocks[0];
  const spans = blockWeekSpans(program.blocks);
  const queryClient = useQueryClient();
  const sync = () => queryClient.invalidateQueries({ queryKey: programKeys.owner(ownerId) });
  const update = useMutation({
    mutationFn: (fields: ProgramFields) => programsApi.update(program.id, fields),
    onSuccess: async () => {
      await sync();
      setEditing(false);
    },
  });
  const add = useMutation({
    mutationFn: (fields: AddBlockFields) => programsApi.addBlock(program.id, fields),
    onSuccess: async () => {
      await sync();
      setAdding(false);
    },
  });
  const reorder = useMutation({
    mutationFn: (ids: string[]) => programsApi.reorder(program.id, ids),
    onSuccess: sync,
    onError: sync,
  });

  const move = (index: number, offset: number) => {
    const ids = program.blocks.map((block) => block.id);
    const destination = index + offset;
    [ids[index], ids[destination]] = [ids[destination], ids[index]];
    reorder.mutate(ids);
  };

  if (mode === "loading" || mode === "unavailable")
    return (
      <Panel gap="3">
        <Heading as="h2" size="xl">
          {program.name}
        </Heading>
        <Notice role={mode === "loading" ? "status" : "alert"}>
          {mode === "loading"
            ? "Checking publication and runtime authority…"
            : "Program status cannot be verified. Editing and activation are disabled."}
        </Notice>
        {mode === "unavailable" && (
          <Button
            alignSelf="start"
            onClick={() => {
              void runtime.refetch();
              void published.refetch();
            }}
          >
            Retry authority check
          </Button>
        )}
      </Panel>
    );

  const lifecycle = programWorkspaceStatus(program.status, mode);
  const settingsProps = {
    program,
    ownerId,
    canDelete: mode === "legacy" && program.status === "draft" && !program.scheduled,
    lifecycle,
    canCompleteNative:
      mode === "active" &&
      !!runtime.data?.authorityVersion &&
      program.status !== "completed" &&
      program.status !== "archived",
  };
  const settings = <ProgramWorkspaceSettings {...settingsProps} />;
  const closed = program.status === "completed" || program.status === "archived";
  const canonical = structural.data;
  const canonicalMatching =
    canonical &&
    (mode === "legacy"
      ? canonical.publicationVersion === 0
      : (mode === "sealed" || mode === "active") &&
        canonical.publicationVersion > 0 &&
        (!runtime.data?.authorityVersion ||
          runtime.data.authorityVersion === canonical.publicationVersion));
  if (!activationReview && canonicalMatching) {
    // Compatibility authoring remains available only for a verified original
    // graph. Once a canonical edit commits, never reopen frozen source rows.
    const initial = canonical.publicationVersion === 0 && canonical.draftRevision === 0;
    const builder =
      initial && phasePlan.data ? (
        <PhaseProgramWorkspace
          plan={phasePlan.data}
          name={program.name}
          objective={program.objective}
          onConfirmed={sync}
          settings={settings}
        />
      ) : initial && anchor.data ? (
        <V2ProgramPlan
          programId={program.id}
          ownerId={ownerId}
          nativeDraft
          anchor={anchor.data}
          readOnly={!editable}
        />
      ) : undefined;
    return (
      <CanonicalProgramWorkspace
        program={program}
        ownerId={ownerId}
        workspace={canonical}
        status={lifecycle}
        settings={
          <ProgramWorkspaceSettings
            {...settingsProps}
            controlled={{ open: settingsOpen, setOpen: setSettingsOpen }}
          />
        }
        onSettings={() => setSettingsOpen(true)}
        canReviseSchedule={
          mode === "active" &&
          !closed &&
          !!runtime.data?.authorityVersion &&
          !!runtime.data.basisHash
        }
        canReadHistory={!!runtime.data?.authorityVersion && !!runtime.data.basisHash}
        supplementary={
          mode === "active" ? (
            <Stack gap="3">
              {program.scheduled && <ProgramCompliance ownerId={ownerId} programId={program.id} />}
              <ProgramTargets ownerId={ownerId} program={program} />
              <Disclosure label="Earlier weekly review history">
                <SavedReviews ownerId={ownerId} programId={program.id} />
              </Disclosure>
            </Stack>
          ) : undefined
        }
        compatibilityPlan={initial ? (phasePlan.data ?? undefined) : undefined}
        compatibilityBuilder={builder}
        workouts={published.data ?? []}
        completedIds={runtime.data?.completedExecutionIds ?? []}
        onRefresh={() =>
          Promise.all([
            sync(),
            queryClient.invalidateQueries({ queryKey: calendarKey(ownerId) }),
            queryClient.invalidateQueries({ queryKey: metricsKey(ownerId) }),
          ])
        }
        onActivate={mode === "sealed" && !closed ? () => setActivationReview(true) : undefined}
      />
    );
  }
  // The first authority check must settle before choosing a builder. Later
  // compatibility refetches (including an unsupported structural endpoint)
  // must not unmount the selected microcycle while a save is being confirmed.
  if (!activationReview && structural.fetchStatus === "fetching" && !structural.isFetched)
    return (
      <Panel>
        <Notice role="status">Checking current program structure…</Notice>
      </Panel>
    );
  if (!activationReview && canonical && !canonicalMatching)
    return (
      <Panel gap="3">
        <Notice role="alert">
          Program structure and publication authority disagree. Editing is disabled until both can
          be verified.
        </Notice>
        <Button
          onClick={() => {
            void structural.refetch();
            void runtime.refetch();
            void published.refetch();
          }}
        >
          Retry authority check
        </Button>
      </Panel>
    );

  if (mode === "sealed" || mode === "active") {
    const workouts = published.data ?? [];
    if (activationReview && !closed)
      return (
        <V2Activation
          key={program.id}
          programId={program.id}
          programName={program.name}
          ownerId={ownerId}
          workouts={workouts}
          completedIds={runtime.data?.completedExecutionIds ?? []}
          onBack={() => setActivationReview(false)}
          onCalendar={() => {
            setPublishedView("Calendar");
            setActivationReview(false);
            if (canonical) void navigate(workspacePath(program.id, { view: "calendar" }));
          }}
        />
      );
    const first = workouts[0],
      last = workouts.at(-1);
    const dates =
      first && last
        ? `${first.plannedLocalDate} – ${last.plannedLocalDate} · ${first.timezone === last.timezone && workouts.every((w) => w.timezone === first.timezone) ? first.timezone : "Multiple timezones"} · Published sessions`
        : undefined;
    return (
      <Stack gap={{ base: "3", md: "1.5" }} minW="0">
        <ProgramWorkspaceHeader
          name={program.name}
          status={lifecycle}
          objective={program.objective}
          dates={dates}
          settings={settings}
        />
        {mode === "sealed" && !closed && (
          <Button alignSelf="start" colorPalette="teal" onClick={() => setActivationReview(true)}>
            Activate program
          </Button>
        )}
        {mode === "active" && structural.isError && (
          <Flex
            role="alert"
            align="center"
            justify="space-between"
            wrap="wrap"
            gap="1"
            bg="red.subtle"
            color="red.fg"
            borderRadius="md"
            px="2"
            py="0.5"
          >
            <Text fontSize="sm">
              Structural workspace unavailable; showing the verified published schedule.
            </Text>
            <Button
              size="xs"
              minH={{ base: "11", md: "6" }}
              h={{ base: "11", md: "6" }}
              onClick={() => void structural.refetch()}
            >
              Retry structure
            </Button>
          </Flex>
        )}
        <V2PublishedPlan
          programId={program.id}
          ownerId={ownerId}
          initialView={publishedView}
          readOnly={closed}
        />
        {mode === "active" && (
          <Disclosure label="Program analysis and nutrition">
            {program.scheduled && <ProgramCompliance ownerId={ownerId} programId={program.id} />}
            <ProgramTargets ownerId={ownerId} program={program} />
            <SavedReviews ownerId={ownerId} programId={program.id} />
          </Disclosure>
        )}
      </Stack>
    );
  }

  if (
    !program.scheduled &&
    program.status === "draft" &&
    (phasePlan.isPending || phasePlan.isError)
  )
    return (
      <Panel gap="3">
        <Heading as="h2" size="xl">
          {program.name}
        </Heading>
        <Notice role={phasePlan.isError ? "alert" : "status"}>
          {phasePlan.isError
            ? "Draft phase plan is unavailable. Editing is disabled."
            : "Checking draft phases…"}
        </Notice>
        {phasePlan.isError && (
          <Button
            onClick={() => {
              void phasePlan.refetch();
              void structural.refetch();
            }}
          >
            Retry
          </Button>
        )}
      </Panel>
    );
  if (phasePlan.data)
    return (
      <PhaseProgramWorkspace
        plan={phasePlan.data}
        name={program.name}
        objective={program.objective}
        onConfirmed={sync}
        settings={settings}
      />
    );
  if (!program.scheduled && (anchor.isPending || anchor.isError))
    return (
      <Panel gap="3">
        <Heading as="h2" size="xl">
          {program.name}
        </Heading>
        <Notice role={anchor.isError ? "alert" : "status"}>
          {anchor.isError
            ? "Schedule anchor is unavailable. Editing is disabled until it can be verified."
            : "Checking program dates…"}
        </Notice>
        {anchor.isError && (
          <Button alignSelf="start" onClick={() => void anchor.refetch()}>
            Retry
          </Button>
        )}
      </Panel>
    );
  if (!program.scheduled && anchor.data)
    return (
      <Stack gap="4" minW="0">
        <ProgramWorkspaceHeader
          name={program.name}
          status={lifecycle}
          objective={program.objective}
          settings={settings}
          dates={`${anchor.data.startLocalDate} – ${anchor.data.endLocalDate} · ${anchor.data.timezone}`}
        />
        {program.status !== "draft" && <Notice>This training plan is read-only.</Notice>}
        <V2ProgramPlan
          programId={program.id}
          ownerId={ownerId}
          nativeDraft
          anchor={anchor.data}
          readOnly={program.status !== "draft"}
        />
      </Stack>
    );

  return (
    <>
      <V2ProgramPlan programId={program.id} ownerId={ownerId} readOnly={!editable} />
      <Panel gap="5" minW="0">
        <Stack gap="2" align="start">
          <Badge
            colorPalette={program.status === "active" ? "teal" : "gray"}
            textTransform="uppercase"
          >
            {program.status} program
          </Badge>
          <Heading as="h2" size="2xl">
            {program.name}
          </Heading>
          {program.objective && (
            <Text color="fg.muted" whiteSpace="pre-wrap">
              {program.objective}
            </Text>
          )}
          {program.description && (
            <Text color="fg.muted" whiteSpace="pre-wrap">
              {program.description}
            </Text>
          )}
        </Stack>
        <Flex justify="space-between" align="center" wrap="wrap" gap="3">
          <Heading as="h3" size="lg">
            Training blocks
          </Heading>
          {editable && (
            <Button
              size="sm"
              variant="subtle"
              aria-expanded={structureOpen}
              onClick={() => setStructureOpen((open) => !open)}
            >
              {structureOpen ? "Close structure editor" : "Edit structure"}
            </Button>
          )}
        </Flex>
        {program.blocks.length === 0 && (
          <Notice>No blocks yet. {editable ? "Edit structure to add a block." : ""}</Notice>
        )}
        <Stack gap="3">
          {spans.map(({ block, start, end }, index) => (
            <Box
              key={block.id}
              bg="bg.subtle"
              borderRadius="lg"
              p="4"
              borderWidth="1px"
              borderColor={selectedBlock?.id === block.id ? "teal.muted" : "transparent"}
            >
              <Grid
                templateColumns={{ base: "auto minmax(0, 1fr)", sm: "auto minmax(0, 1fr) auto" }}
                alignItems="start"
                gap="3"
              >
                <Badge colorPalette="teal" borderRadius="full" px="3" py="1">
                  {String(index + 1).padStart(2, "0")}
                </Badge>
                <Stack gap="1" minW="0">
                  <Button
                    variant="plain"
                    size="sm"
                    h="auto"
                    minH="0"
                    px="0"
                    justifyContent="start"
                    whiteSpace="normal"
                    textAlign="start"
                    aria-pressed={selectedBlock?.id === block.id}
                    onClick={() => setSelectedBlockId(block.id)}
                  >
                    {block.name}
                  </Button>
                  {block.objective && (
                    <Text fontSize="xs" color="fg.muted">
                      {block.objective}
                    </Text>
                  )}
                </Stack>
                <Link asChild color="teal.fg" fontSize="sm" gridColumn={{ base: "2", sm: "auto" }}>
                  <RouterLink to={blockEditorPath(program.id, block.id)}>
                    {start === end ? `Week ${start}` : `Weeks ${start}–${end}`}
                  </RouterLink>
                </Link>
              </Grid>
            </Box>
          ))}
        </Stack>
        <Flex gap="3" wrap="wrap" align="start">
          {selectedBlock && (
            <Button asChild colorPalette="teal">
              <RouterLink to={blockEditorPath(program.id, selectedBlock.id)}>
                Open week editor
              </RouterLink>
            </Button>
          )}
          <ProgramScheduling program={program} ownerId={ownerId} />
        </Flex>
        <ProgramActions program={program} ownerId={ownerId} onDetailPage />
      </Panel>
      {editable && (
        <Box hidden={!structureOpen}>
          <Panel gap="4">
            <Heading as="h3" size="md">
              Edit structure
            </Heading>
            <Button
              alignSelf="start"
              size="sm"
              variant="outline"
              aria-expanded={editing}
              disabled={update.isPending}
              onClick={() => {
                update.reset();
                setEditing((open) => !open);
              }}
            >
              {editing ? "Cancel edit" : "Edit program"}
            </Button>
            {editing && (
              <ProgramForm
                initial={program}
                buttonLabel="Save changes"
                pending={update.isPending}
                onSave={update.mutate}
                error={
                  update.isError
                    ? errorMessage(update.error, "Unable to save changes. Try again.")
                    : undefined
                }
              />
            )}
            <Flex justify="space-between" align="center" gap="3" wrap="wrap">
              <Heading as="h4" size="sm">
                Block order and layout
              </Heading>
              <Button
                size="sm"
                variant={adding ? "outline" : "solid"}
                aria-expanded={adding}
                disabled={add.isPending || reorder.isPending}
                onClick={() => {
                  add.reset();
                  setAdding((open) => !open);
                }}
              >
                {adding ? "Cancel block" : "Add block"}
              </Button>
            </Flex>
            {editable && adding && (
              <Panel maxW="xl">
                <BlockForm
                  ownerId={ownerId}
                  pending={add.isPending || reorder.isPending}
                  onSave={add.mutate}
                  error={
                    add.isError
                      ? errorMessage(add.error, "Unable to add the block. Try again.")
                      : undefined
                  }
                />
              </Panel>
            )}
            {reorder.isError && (
              <Notice role="alert">
                {errorMessage(reorder.error, "Unable to save block order. Try again.")}
              </Notice>
            )}
            {program.blocks.length === 0 && <Notice>No blocks yet.</Notice>}
            {program.blocks.length > 0 && (
              <Stack as="ol" gap="3" listStyleType="none">
                {program.blocks.map((block, index) => (
                  <Panel as="li" key={block.id}>
                    <Heading as="h3" size="sm">
                      <Link asChild variant="underline">
                        <RouterLink to={blockEditorPath(program.id, block.id)}>
                          {block.position}. {block.name}
                        </RouterLink>
                      </Link>
                    </Heading>
                    <Text fontSize="sm" color="fg.muted">
                      {block.durationWeeks} {block.durationWeeks === 1 ? "week" : "weeks"}
                    </Text>
                    {block.objective && <Text>{block.objective}</Text>}
                    {editable && (
                      <Disclosure label="Block order">
                        <Flex wrap="wrap" gap="2">
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label={`Move ${block.name} up`}
                            disabled={index === 0 || reorder.isPending || add.isPending}
                            onClick={() => move(index, -1)}
                          >
                            Move up
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label={`Move ${block.name} down`}
                            disabled={
                              index === program.blocks.length - 1 ||
                              reorder.isPending ||
                              add.isPending
                            }
                            onClick={() => move(index, 1)}
                          >
                            Move down
                          </Button>
                        </Flex>
                      </Disclosure>
                    )}
                  </Panel>
                ))}
              </Stack>
            )}
          </Panel>
        </Box>
      )}
      <Disclosure label="Program analysis and nutrition">
        {program.scheduled && <ProgramCompliance ownerId={ownerId} programId={program.id} />}
        <ProgramTargets ownerId={ownerId} program={program} />
        <SavedReviews ownerId={ownerId} programId={program.id} />
      </Disclosure>
    </>
  );
};

type AddBlockFields = BlockFields & { sourceBlockId?: string };
type BlockFormProps = {
  ownerId: string;
  pending: boolean;
  error?: string;
  onSave: (fields: AddBlockFields) => void;
};

const BlockForm = ({ ownerId, pending, error, onSave }: BlockFormProps) => {
  const [name, setName] = useState("");
  const [objective, setObjective] = useState("");
  const [duration, setDuration] = useState("1");
  const [source, setSource] = useState("");
  const sources = useQuery({
    queryKey: programKeys.blockSources(ownerId),
    queryFn: ({ signal }) => programsApi.blockSources(signal),
    retry: false,
  });

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSave({
          name,
          objective,
          durationWeeks: Number(duration),
          sourceBlockId: source || undefined,
        });
      }}
    >
      <Stack gap="3">
        <FormField>
          Block name
          <Input
            required
            maxLength={200}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </FormField>
        <FormField>
          Block objective
          <Textarea
            maxLength={10000}
            value={objective}
            onChange={(event) => setObjective(event.target.value)}
          />
        </FormField>
        <FormField>
          Duration in weeks
          <Input
            required
            type="number"
            min={1}
            max={520}
            step={1}
            value={duration}
            onChange={(event) => setDuration(event.target.value)}
          />
        </FormField>
        <FormField>
          Weekly schedule
          <NativeSelect.Root>
            <NativeSelect.Field value={source} onChange={(event) => setSource(event.target.value)}>
              <option value="">Empty weekly schedule</option>
              {sources.data?.map((block) => (
                <option key={block.id} value={block.id}>
                  {block.programName} / {block.name}
                </option>
              ))}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        </FormField>
        {sources.isPending && <Notice role="status">Loading block layouts…</Notice>}
        {sources.isError && (
          <Flex gap="2" align="center">
            <Notice role="alert">Unable to load block layouts.</Notice>
            <Button size="sm" onClick={() => void sources.refetch()}>
              Retry
            </Button>
          </Flex>
        )}
        {error && <Notice role="alert">{error}</Notice>}
        <Button type="submit" alignSelf="start" loading={pending}>
          Create block
        </Button>
      </Stack>
    </form>
  );
};
