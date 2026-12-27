import { lazyWorkspace } from "../../components/LazyWorkspace";
import { routeRead } from "../../lib/api/routeRead";
import { Badge, Box, Button, Flex, Grid, Heading, Link, Stack, Text } from "@chakra-ui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router";
import { Notice, PageHeader, ProgramStatusBadge } from "../../components/ui";
import { getAnnualPlan } from "../annual-plan/annualPlan";
import { useSession } from "../auth/session";
import { dateKey, localToday } from "../calendar/dates";
import type { ProgramStatus } from "./programs";
import { errorMessage, programKeys, programsApi, statuses } from "./programs";
import { displayProgramStatus, showProgramBrowser } from "./workspace";

const NativeProgramForm = lazyWorkspace<
  Parameters<typeof import("./NativeProgramForm").NativeProgramForm>[0]
>(
  () => import("./NativeProgramForm").then((m) => ({ default: m.NativeProgramForm })),
  "Loading program creator…",
);
const ProgramDetail = lazyWorkspace<Parameters<typeof import("./ProgramPage").ProgramDetail>[0]>(
  () => import("./ProgramPage").then((m) => ({ default: m.ProgramDetail })),
  "Loading program…",
);

export const ProgramsPage = () => {
  const session = useSession();
  return session.status === "signed-in" ? (
    <ProgramList key={session.ownerId} ownerId={session.ownerId} />
  ) : null;
};

const ProgramList = ({ ownerId }: { ownerId: string }) => {
  const { programId } = useParams();
  const [filter, setFilter] = useState<ProgramStatus | "all">("all");
  const [creating, setCreating] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [nativeLocked, setNativeLocked] = useState(false);
  const [visited, setVisited] = useState<string[]>([]);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const programs = useQuery({
    queryKey: programKeys.list(ownerId),
    ...routeRead(() => programsApi.list()),
  });
  const browserVisible = showProgramBrowser(programId, browseOpen, creating);
  const today = localToday();
  const todayKey = dateKey(today);
  const year = today.getUTCFullYear();
  const plan = useQuery({
    queryKey: [...programKeys.owner(ownerId), "annual-plan", year],
    ...routeRead(() => getAnnualPlan(year, false)),
    enabled:
      browserVisible &&
      !!programs.data?.some((p) => p.status === "active" && p.scheduled && !p.nativeRuntime),
  });
  const visible =
    programs.data?.filter((p) => filter === "all" || displayProgramStatus(p) === filter) ?? [];
  const selectedId = programId;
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
    <Stack gap={browserVisible || creating ? "5" : "1"} minW="0">
      {!creating && (
        <Flex
          align="center"
          justify={browserVisible ? "space-between" : "start"}
          gap="2"
          wrap="wrap"
        >
          {browserVisible && <PageHeader title="Programs" />}
          {programId && (
            <Button
              variant={browserVisible ? "outline" : "ghost"}
              size={browserVisible ? "sm" : "xs"}
              minH={browserVisible ? undefined : { base: "11", md: "6" }}
              h={browserVisible ? undefined : { base: "11", md: "6" }}
              px={browserVisible ? undefined : "1"}
              aria-label={browserVisible ? "Focus on program" : "Browse programs"}
              aria-expanded={browserVisible}
              aria-controls="program-browser"
              onClick={() => setBrowseOpen((open) => !open)}
            >
              {browserVisible ? "Focus on program" : "‹ Programs"}
            </Button>
          )}
        </Flex>
      )}
      {!creating && browserVisible && (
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
            aria-expanded={creating}
            onClick={() => setCreating(true)}
          >
            + New program
          </Button>
        </Flex>
      )}
      {creating && (
        <NativeProgramForm
          onLockChange={setNativeLocked}
          onCancel={() => {
            if (!nativeLocked) setCreating(false);
          }}
          onCreated={async (id) => {
            await queryClient.invalidateQueries({ queryKey: programKeys.owner(ownerId) });
            setNativeLocked(false);
            setCreating(false);
            setBrowseOpen(false);
            setFilter("all");
            void navigate(`/programs/${encodeURIComponent(id)}`);
          }}
        />
      )}
      {!creating && programs.isPending && <Notice role="status">Loading programs…</Notice>}
      {!creating && programs.isError && (
        <Stack align="start">
          <Notice role="alert">{errorMessage(programs.error, "Unable to load programs.")}</Notice>
          <Button onClick={() => void programs.refetch()}>Retry</Button>
        </Stack>
      )}
      <Grid
        hidden={creating}
        display={creating ? "none" : undefined}
        templateColumns="minmax(0, 1fr)"
        gap="4"
        alignItems="start"
      >
        <Grid
          as="nav"
          aria-label="Programs"
          id="program-browser"
          gap="3"
          templateColumns={{
            base: "minmax(0, 1fr)",
            md: "repeat(2, minmax(0, 1fr))",
            xl: "repeat(3, minmax(0, 1fr))",
          }}
          hidden={!browserVisible || creating}
          display={!browserVisible || creating ? "none" : "grid"}
        >
          {programs.isSuccess && visible.length === 0 && <Notice>No programs in this view.</Notice>}
          {visible.map((program) => {
            const currentWeek = plan.data?.programs
              .find((p) => p.id === program.id)
              ?.blocks.flatMap((block) => block.weeks)
              .find((week) => week.start <= todayKey && week.end >= todayKey);
            return (
              <Link
                asChild
                key={program.id}
                variant="plain"
                display="flex"
                alignItems="stretch"
                minW="0"
                borderWidth="1px"
                borderRadius="lg"
                p="4"
                bg={program.id === selectedId ? "teal.subtle" : "bg.panel"}
                borderColor={program.id === selectedId ? "teal.muted" : "border"}
                _hover={{ bg: "bg.muted", borderColor: "teal.muted", textDecoration: "none" }}
                _focusVisible={{
                  outline: "2px solid",
                  outlineColor: "teal.solid",
                  outlineOffset: "2px",
                }}
                aria-label={program.name}
                aria-current={program.id === selectedId ? "page" : undefined}
              >
                <RouterLink
                  to={`/programs/${encodeURIComponent(program.id)}`}
                  onClick={() => setBrowseOpen(false)}
                >
                  <Stack gap="2" w="full" minW="0" align="start">
                    <Heading as="h2" size="md" color="fg" overflowWrap="anywhere">
                      {program.name}
                    </Heading>
                    <Flex align="center" gap="2" wrap="wrap">
                      {program.nativeRuntime && displayProgramStatus(program) === "active" ? (
                        <Badge colorPalette="teal">Active</Badge>
                      ) : (
                        <ProgramStatusBadge status={displayProgramStatus(program)} />
                      )}
                    </Flex>
                    {!program.nativeRuntime && (program.blockCount > 0 || program.scheduled) && (
                      <Text fontSize="sm" color="fg.muted">
                        {program.weekCount} {program.weekCount === 1 ? "week" : "weeks"} ·{" "}
                        {program.blockCount} {program.blockCount === 1 ? "block" : "blocks"}
                      </Text>
                    )}
                    {program.nativeRuntime ? (
                      <Text fontSize="xs" color="fg.muted">
                        Published sessions
                      </Text>
                    ) : program.scheduled ? (
                      <Text fontSize="xs" color="fg.muted">
                        {currentWeek && program.status === "active"
                          ? `Currently scheduled · Week ${currentWeek.position} of block`
                          : "Scheduled"}
                      </Text>
                    ) : program.blockCount > 0 ? (
                      <Text fontSize="xs" color="fg.muted">
                        Unscheduled program
                      </Text>
                    ) : null}
                  </Stack>
                </RouterLink>
              </Link>
            );
          })}
        </Grid>
        <Stack
          minW="0"
          gap="4"
          hidden={creating || browserVisible}
          display={creating || browserVisible ? "none" : undefined}
        >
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
