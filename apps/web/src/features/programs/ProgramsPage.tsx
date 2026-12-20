import { Badge, Box, Button, Flex, Grid, Heading, Link, Stack, Text } from "@chakra-ui/react";
import { Notice, PageHeader, Panel, ProgramStatusBadge } from "../../components/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router";
import { getAnnualPlan } from "../annual-plan/annualPlan";
import { dateKey, localToday } from "../calendar/dates";
import { useSession } from "../auth/session";
import { displayProgramStatus, selectedProgramId } from "./workspace";
import { ProgramForm } from "./ProgramForm";
import { NativeProgramForm } from "./NativeProgramForm";
import { ProgramDetail } from "./ProgramPage";
import { errorMessage, programKeys, programsApi, statuses } from "./programs";
import type { ProgramStatus } from "./programs";

export const ProgramsPage = () => {
  const session = useSession();
  return session.status === "signed-in" ? (
    <ProgramList key={session.ownerId} ownerId={session.ownerId} />
  ) : null;
};

const ProgramList = ({ ownerId }: { ownerId: string }) => {
  const { programId } = useParams();
  const [filter, setFilter] = useState<ProgramStatus | "all">("all");
  const [creating, setCreating] = useState<"native" | "legacy" | null>(null);
  const [nativeLocked, setNativeLocked] = useState(false);
  const [visited, setVisited] = useState<string[]>([]);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const programs = useQuery({
    queryKey: programKeys.list(ownerId),
    queryFn: ({ signal }) => programsApi.list(signal),
    retry: false,
  });
  const today = localToday();
  const todayKey = dateKey(today);
  const year = today.getUTCFullYear();
  const plan = useQuery({
    queryKey: [...programKeys.owner(ownerId), "annual-plan", year],
    queryFn: ({ signal }) => getAnnualPlan(year, false, signal),
    enabled: !!programs.data?.some((p) => p.status === "active" && p.scheduled),
    retry: false,
  });
  const create = useMutation({
    mutationFn: programsApi.create,
    onSuccess: async ({ id }) => {
      await queryClient.invalidateQueries({ queryKey: programKeys.list(ownerId) });
      setCreating(null);
      setFilter("all");
      void navigate(`/programs/${encodeURIComponent(id)}`);
    },
  });
  const visible = programs.data?.filter((p) => filter === "all" || displayProgramStatus(p) === filter) ?? [];
  const selectedId = selectedProgramId(visible, programId);
  // Keep visited editor panes mounted across selection and filter changes. Local
  // unsaved forms belong to their program, never to the newly selected record.
  if (selectedId && !visited.includes(selectedId))
    setVisited((previous) => [...previous, selectedId]);
  const mounted = visited.filter(
    (id) => !programs.isSuccess || programs.data?.some((p) => p.id === id) || id === selectedId,
  );
  const labels = {
    all: "All programs",
    active: "Active",
    draft: "Drafts",
    completed: "Completed",
    archived: "Archived",
  };

  return (
    <Stack gap="5" minW="0">
      <PageHeader title="Programs" />
      <Text color="fg.muted" mt="-3">
        Build native training cycles or manage legacy weekly programs.
      </Text>
      <Flex gap="2" wrap="wrap" align="center" role="group" aria-label="Filter programs">
        {(["all", ...statuses] as const).map((status) => (
          <Button
            key={status}
            size="sm"
            borderRadius="full"
            aria-pressed={filter === status}
            colorPalette={filter === status ? "teal" : "gray"}
            variant="subtle"
            onClick={() => setFilter(status)}
          >
            {labels[status]}
          </Button>
        ))}
        <Button
          size="sm"
          colorPalette="teal"
          aria-expanded={!!creating}
          disabled={create.isPending || nativeLocked}
          onClick={() => {
            create.reset();
            setCreating((open) => open ? null : "native");
          }}
        >
          {creating ? "Cancel" : "+ New program"}
        </Button>
        {!creating && (
          <Button size="sm" variant="outline" onClick={() => { create.reset(); setCreating("legacy"); }}>
            New legacy weekly program
          </Button>
        )}
      </Flex>
      {creating === "native" && (
        <Panel gap="4" minW="0">
          <Heading as="h2" size="lg">Create a training program</Heading>
          <NativeProgramForm onLockChange={setNativeLocked} onCreated={async (id) => {
            await queryClient.invalidateQueries({ queryKey: programKeys.owner(ownerId) });
            setNativeLocked(false);
            setCreating(null);
            setFilter("all");
            void navigate(`/programs/${encodeURIComponent(id)}`);
          }} />
        </Panel>
      )}
      {creating === "legacy" && (
        <Panel maxW="xl">
          <Heading as="h2" size="md">
            New legacy weekly program
          </Heading>
          <ProgramForm
            buttonLabel="Create draft"
            pending={create.isPending}
            onSave={create.mutate}
            error={
              create.isError
                ? errorMessage(create.error, "Unable to create the program. Try again.")
                : undefined
            }
          />
        </Panel>
      )}
      {programs.isPending && <Notice role="status">Loading programs…</Notice>}
      {programs.isError && (
        <Stack align="start">
          <Notice role="alert">{errorMessage(programs.error, "Unable to load programs.")}</Notice>
          <Button onClick={() => void programs.refetch()}>Retry</Button>
        </Stack>
      )}
      <Grid
        templateColumns={{ base: "minmax(0, 1fr)", lg: "minmax(14rem, 20rem) minmax(0, 1fr)" }}
        gap="4"
        alignItems="start"
      >
        <Stack gap="3" as="nav" aria-label="Programs">
          {programs.isSuccess && visible.length === 0 && <Notice>No programs in this view.</Notice>}
          {visible.map((program) => {
            const currentWeek = plan.data?.programs
              .find((p) => p.id === program.id)
              ?.blocks.flatMap((block) => block.weeks)
              .find((week) => week.start <= todayKey && week.end >= todayKey);
            return (
              <Box
                key={program.id}
                borderWidth="1px"
                borderRadius="lg"
                p="3"
                bg={program.id === selectedId ? "teal.subtle" : "bg.panel"}
                borderColor={program.id === selectedId ? "teal.muted" : "border"}
              >
                <Stack gap="1">
                  <Flex align="center" gap="2" wrap="wrap">
                    <Heading as="h2" size="md">
                      <Link
                        asChild
                        variant="plain"
                        aria-current={program.id === selectedId ? "page" : undefined}
                      >
                        <RouterLink to={`/programs/${encodeURIComponent(program.id)}`}>
                          {program.name}
                        </RouterLink>
                      </Link>
                    </Heading>
                    {program.nativeRuntime && displayProgramStatus(program) === "active" ?
                      <Badge colorPalette="teal">V2 runtime enabled</Badge> :
                      <ProgramStatusBadge status={displayProgramStatus(program)} />}
                  </Flex>
                  {!program.nativeRuntime && (program.blockCount > 0 || program.scheduled) && (
                    <Text fontSize="sm" color="fg.muted">
                      {program.weekCount} {program.weekCount === 1 ? "week" : "weeks"} ·{" "}
                      {program.blockCount} {program.blockCount === 1 ? "block" : "blocks"}
                    </Text>
                  )}
                  {program.nativeRuntime ? (
                    <Text fontSize="xs" color="fg.muted">Published V2 sessions</Text>
                  ) : program.scheduled ? (
                    <Text fontSize="xs" color="fg.muted">
                      {currentWeek && program.status === "active"
                        ? `Currently scheduled · Week ${currentWeek.position} of block`
                        : "Scheduled"}
                    </Text>
                  ) : program.blockCount > 0 ? (
                    <Text fontSize="xs" color="fg.muted">Unscheduled weekly program</Text>
                  ) : null}
                </Stack>
              </Box>
            );
          })}
        </Stack>
        <Stack minW="0" gap="4">
          {programId &&
            programs.isSuccess &&
            !visible.some((p) => p.id === programId) &&
            programs.data?.some((p) => p.id === programId) && (
              <Flex align="center" gap="2" wrap="wrap">
                <Badge>Selection outside filter</Badge>
                <Button size="xs" variant="ghost" onClick={() => setFilter("all")}>
                  Show all programs
                </Button>
              </Flex>
            )}
          {!selectedId && programs.isSuccess && (
            <Panel>
              <Heading as="h2" size="md">
                Select a program
              </Heading>
              <Text color="fg.muted">Choose a training program or create a new draft.</Text>
            </Panel>
          )}
          {mounted.map((id) => (
            <Box key={id} hidden={id !== selectedId} minW="0">
              <ProgramDetail id={id} ownerId={ownerId} embedded />
            </Box>
          ))}
        </Stack>
      </Grid>
    </Stack>
  );
};
