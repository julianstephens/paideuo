import { routeRead } from "../../lib/api/routeRead";
import {
  Badge,
  Box,
  Button,
  Flex,
  Grid,
  Heading,
  Link,
  NativeSelect,
  Stack,
  Text,
} from "@chakra-ui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { Link as RouterLink, useNavigate, useSearchParams } from "react-router";
import { Notice, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { useSession } from "../auth/session";
import { addDays, dateKey, formatDate, localToday, monday } from "../calendar/dates";
import { calendarKey } from "../calendar/scheduling";
import { blockEditorPath, programKeys, programsApi } from "../programs/programs";
import {
  calendarWeekPath,
  getAnnualPlan,
  plannedStructure,
  yearKey,
  yearTimeline,
} from "./annualPlan";
import type { Span } from "./annualPlan";
import { displayProgramStatus } from "../programs/workspace";
import { NativeProgramForm } from "../programs/NativeProgramForm";
import { SeasonTimeline } from "./SeasonTimeline";
import "./annual-plan.scss";

const palettes = ["blue", "teal", "orange", "purple"];
const quarterLabels = ["Jan–Mar", "Apr–Jun", "Jul–Sep", "Oct–Dec"];
const hoursFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const dateRange = ({ start, end }: Span) =>
  [start, end].map((date) => formatDate(new Date(date), { dateStyle: "medium" })).join(" – ");
const weekTitle = (week: { position: number; label: string; recovery: boolean }) =>
  `Week ${week.position}${week.label ? " · " + week.label : ""}${week.recovery ? " · Recovery" : ""}`;

export const AnnualPlanPage = () => {
  const session = useSession();
  return session.status === "signed-in" ? (
    <AnnualPlan key={session.ownerId} ownerId={session.ownerId} />
  ) : null;
};

const AnnualPlan = ({ ownerId }: { ownerId: string }) => {
  const [params, setParams] = useSearchParams();
  const [selectedId, select] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [listView, setListView] = useState(false);
  const [trainingDetail, setTrainingDetail] = useState(params.get("hours") === "true");
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [createLocked, setCreateLocked] = useState(false);
  const [goalRequested, setGoalRequested] = useState(false);
  const [hoverWeek, setHoverWeek] = useState<{ start: string; scope: string }>();
  const today = localToday();
  const currentMonday = monday(today);
  const currentStart = dateKey(currentMonday);
  const currentEnd = dateKey(addDays(currentMonday, 6));
  const requestedYear = params.get("year") ?? "";
  const year =
    /^\d{4}$/.test(requestedYear) && Number(requestedYear)
      ? Number(requestedYear)
      : today.getUTCFullYear();
  const requestedQuarter = params.get("quarter") ?? "";
  const quarter = /^[1-4]$/.test(requestedQuarter) ? Number(requestedQuarter) : 0;
  const requestedMonth = params.get("month") ?? "";
  const month = /^(?:[1-9]|1[0-2])$/.test(requestedMonth) ? Number(requestedMonth) : 0;
  const scope = `${year}/${quarter}/${month}`;
  if (hoverWeek && hoverWeek.scope !== scope) setHoverWeek(undefined);
  const showHours = params.get("hours") === "true";
  const timeline = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (timeline.current) timeline.current.scrollLeft = 0;
  }, [year, quarter, month]);

  const setView = (nextYear: number, hours: boolean, nextQuarter = quarter, nextMonth = month) =>
    setParams({
      year: yearKey(nextYear),
      ...(hours ? { hours: "true" } : {}),
      ...(nextMonth
        ? { month: String(nextMonth) }
        : nextQuarter
          ? { quarter: String(nextQuarter) }
          : {}),
    });

  const plan = useQuery({
    queryKey: [...programKeys.owner(ownerId), "annual-plan", year],
    ...routeRead(() => getAnnualPlan(year, false)),
  });
  // The current block is anchored to today, not the timeline's browsing period.
  const currentYear = today.getUTCFullYear();
  const currentPlan = useQuery({
    queryKey: [...programKeys.owner(ownerId), "annual-plan", currentYear],
    ...routeRead(() => getAnnualPlan(currentYear, false)),
  });
  const hours = useQuery({
    queryKey: [...calendarKey(ownerId), "annual-plan-hours", year],
    ...routeRead(() => getAnnualPlan(year, true)),
    enabled: showHours,
  });

  const { columns, place, visible, months, weeks } = yearTimeline(year, quarter, month);
  const yearMonths = yearTimeline(year).months;
  const allPrograms = plan.data?.programs ?? [];
  const programs = allPrograms.filter(visible);
  const allV2Programs = plan.data?.v2Programs ?? [];
  const v2Programs = allV2Programs.filter(visible);
  const zoom = month ? `month-${month}` : quarter ? `quarter-${quarter}` : "year";
  const zoomed = month > 0 || quarter > 0;
  const programList = useQuery({
    queryKey: programKeys.list(ownerId),
    ...routeRead(() => programsApi.list()),
  });
  const activeIds = new Set(
    programList.data?.filter((p) => displayProgramStatus(p) === "active").map((p) => p.id),
  );
  const currentCycles = (currentPlan.data?.v2Programs ?? [])
    .filter((p) => activeIds.has(p.id))
    .flatMap((program) =>
      program.cycles
        .filter((cycle) => cycle.start <= dateKey(today) && cycle.end >= dateKey(today))
        .map((cycle) => ({ program, cycle })),
    );
  const currentBlock = (currentPlan.data?.programs ?? [])
    .flatMap((program) => program.blocks.map((block) => ({ program, block })))
    .find(
      ({ program, block }) =>
        activeIds.has(program.id) && block.start <= dateKey(today) && block.end >= dateKey(today),
    );
  const selected = allPrograms
    .flatMap((program) => program.blocks.map((block) => ({ program, block })))
    .find(({ block }) => block.id === selectedId);
  const detail = selected ?? currentBlock;
  const selectedProgram = detail?.program;
  const selectedBlock = detail?.block;
  const structure = plannedStructure(allPrograms, year);
  const activeCount = programList.isSuccess
    ? new Set([
        ...allPrograms.filter((p) => activeIds.has(p.id)).map((p) => p.id),
        ...allV2Programs.filter((p) => activeIds.has(p.id)).map((p) => p.id),
      ]).size
    : null;
  const workload = new Map(hours.data?.workload.map((total) => [total.start, total]));
  const maxMinutes = Math.max(1, ...Array.from(workload.values(), ({ minutes }) => minutes));
  const current = (week: Span) => week.start <= currentEnd && week.end >= currentStart;
  const inspectedWeek = weeks.find(({ start }) => start === hoverWeek?.start);
  const workloadLabel = (week: Span) => {
    const total = workload.get(week.start);
    if (!total) return "No scheduled prescriptions";
    const missing = total.missing ? ` · ${total.missing} missing duration` : "";
    return `${hoursFormat.format(total.minutes / 60)} h with known duration${missing}`;
  };

  return (
    <Stack gap="3" minW="0">
      <Stack gap="1">
        <Heading as="h1" size="2xl">
          {yearKey(year)} Annual plan
        </Heading>
        <Text color="fg.muted" fontSize="sm">
          Plan your season around performance objectives, then open a program to prescribe its
          training.
        </Text>
      </Stack>
      <Flex align="center" justify="space-between" gap="2" wrap="wrap">
        <Flex gap="2" align="center" role="group" aria-label="Year navigation">
          <Button
            size="sm"
            variant="outline"
            aria-label="Previous year"
            disabled={year === 1}
            onClick={() => setView(year - 1, showHours)}
          >
            ‹
          </Button>
          <Heading as="h2" size="md" aria-live="polite">
            {yearKey(year)}
          </Heading>
          <Button
            size="sm"
            variant="outline"
            aria-label="Next year"
            disabled={year === 9999}
            onClick={() => setView(year + 1, showHours)}
          >
            ›
          </Button>
          {year !== today.getUTCFullYear() && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setView(today.getUTCFullYear(), showHours)}
            >
              This year
            </Button>
          )}
        </Flex>
        <Flex gap="2" wrap="wrap">
          <Button size="sm" variant="outline" onClick={() => setGoalRequested(true)}>
            + Add goal
          </Button>
          <Button
            size="sm"
            colorPalette="teal"
            disabled={createLocked}
            onClick={() => setCreating((v) => !v)}
          >
            {creating ? "Cancel" : "+ New program"}
          </Button>
        </Flex>
      </Flex>
      {creating && (
        <NativeProgramForm
          initialStartLocalDate={
            year === today.getUTCFullYear() && !zoomed ? dateKey(today) : months[0].start
          }
          onLockChange={setCreateLocked}
          onCancel={() => setCreating(false)}
          onCreated={async (id) => {
            await queryClient.invalidateQueries({ queryKey: programKeys.owner(ownerId) });
            void navigate(`/programs/${id}`);
          }}
        />
      )}
      {plan.isError && (
        <Notice role="alert">
          Scheduled program dates could not be loaded.{" "}
          <Button size="xs" onClick={() => void plan.refetch()}>
            Retry
          </Button>
        </Notice>
      )}
      {plan.isPending && <Notice role="status">Loading scheduled program dates…</Notice>}
      <SeasonTimeline
        ownerId={ownerId}
        year={year}
        quarter={quarter}
        month={month}
        programs={programList.data ?? []}
        legacy={allPrograms}
        published={allV2Programs}
        initialDate={year === today.getUTCFullYear() && !zoomed ? dateKey(today) : months[0].start}
        goalRequested={goalRequested}
        onGoalClosed={() => setGoalRequested(false)}
        programListReady={programList.isSuccess}
        timelineControls={
          <Flex gap="2" align="center" wrap="wrap">
            <Flex role="group" aria-label="Timeline scale" gap="2" wrap="wrap">
              {(["Year", "Quarter", "Month"] as const).map((scale) => (
                <Button
                  key={scale}
                  size="sm"
                  aria-pressed={scale === (month ? "Month" : quarter ? "Quarter" : "Year")}
                  variant={
                    scale === (month ? "Month" : quarter ? "Quarter" : "Year") ? "solid" : "outline"
                  }
                  onClick={() =>
                    setView(
                      year,
                      showHours,
                      scale === "Quarter"
                        ? quarter ||
                            (month ? Math.ceil(month / 3) : Math.floor(today.getUTCMonth() / 3) + 1)
                        : 0,
                      scale === "Month"
                        ? month || (quarter ? (quarter - 1) * 3 + 1 : today.getUTCMonth() + 1)
                        : 0,
                    )
                  }
                >
                  {scale}
                </Button>
              ))}
            </Flex>
            <Box w={{ base: "full", sm: "10rem" }}>
              <NativeSelect.Root size="sm">
                <NativeSelect.Field
                  id="annual-timeline-zoom"
                  aria-label="Timeline zoom"
                  value={zoom}
                  onChange={({ target }) => {
                    const [scale, index] = target.value.split("-");
                    setView(
                      year,
                      showHours,
                      scale === "quarter" ? Number(index) : 0,
                      scale === "month" ? Number(index) : 0,
                    );
                  }}
                >
                  <option value="year">Full year</option>
                  <optgroup label="Quarters">
                    {quarterLabels.map((label, index) => (
                      <option key={label} value={`quarter-${index + 1}`}>
                        {label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Months">
                    {yearMonths.map(({ date }, index) => (
                      <option key={index} value={`month-${index + 1}`}>
                        {formatDate(date, { month: "long" })}
                      </option>
                    ))}
                  </optgroup>
                </NativeSelect.Field>
                <NativeSelect.Indicator />
              </NativeSelect.Root>
            </Box>
            {zoomed && (
              <Button size="sm" variant="ghost" onClick={() => setView(year, showHours, 0, 0)}>
                Back to full year
              </Button>
            )}
          </Flex>
        }
      />
      <Panel p="3" gap="2">
        <Flex align="center" justify="space-between" gap="2" wrap="wrap">
          <Heading size="sm">Training detail</Heading>
          <Button
            size="sm"
            variant="outline"
            aria-expanded={trainingDetail || showHours}
            aria-controls="annual-training-detail"
            onClick={() => {
              setTrainingDetail(!(trainingDetail || showHours));
              if (showHours) setView(year, false);
            }}
          >
            {trainingDetail || showHours ? "Hide training detail" : "Show training detail"}
          </Button>
        </Flex>
      </Panel>
      <Stack
        id="annual-training-detail"
        display={trainingDetail || showHours ? "flex" : "none"}
        gap="3"
      >
        <Panel p="3" gap="3">
          <Flex gap="2" wrap="wrap">
            <Button
              size="xs"
              variant="outline"
              aria-pressed={listView}
              onClick={() => setListView(!listView)}
            >
              {listView ? "Timeline view" : "List view"}
            </Button>
            <Button
              size="xs"
              variant={showHours ? "solid" : "outline"}
              aria-expanded={showHours}
              aria-controls="annual-hours-overlay"
              onClick={() => {
                setTrainingDetail(true);
                setView(year, !showHours);
              }}
            >
              {showHours ? "Hide weekly planned hours" : "Show weekly planned hours"}
            </Button>
            <Badge colorPalette="teal">Current week</Badge>
            <Badge className="annual-recovery" variant="outline">
              Recovery week
            </Badge>
          </Flex>
          {plan.isPending && <Notice role="status">Loading scheduled programs…</Notice>}
          {plan.isError && (
            <Notice role="alert">
              {errorMessage(plan.error, "Unable to load scheduled programs.")}{" "}
              <Button size="xs" onClick={() => void plan.refetch()}>
                Retry
              </Button>
            </Notice>
          )}
          {plan.isSuccess && !programs.length && !v2Programs.length && (
            <Notice>No programs scheduled in this period.</Notice>
          )}
          {showHours && hours.isPending && <Notice role="status">Loading planned hours…</Notice>}
          {showHours && hours.isError && (
            <Notice role="alert">
              {errorMessage(hours.error, "Unable to load planned hours.")}{" "}
              <Button size="xs" onClick={() => void hours.refetch()}>
                Retry
              </Button>
            </Notice>
          )}
          {showHours && hours.isSuccess && (
            <Text fontSize="sm" color="fg.muted">
              {inspectedWeek
                ? `${dateRange(inspectedWeek)} · ${workloadLabel(inspectedWeek)}`
                : "Bars show known hours in each visible week. An amber mark indicates missing durations."}
            </Text>
          )}
          <Box
            ref={timeline}
            hidden={listView}
            className="annual-scroll"
            tabIndex={0}
            role="region"
            aria-label="Scrollable annual timeline"
          >
            {!zoomed && (
              <Box className="annual-macrocycle">
                <Box className="annual-macrocycle-row annual-macrocycle-header">
                  <Text fontSize="xs" color="fg.muted">
                    PROGRAM
                  </Text>
                  {months.map(({ date, start }) => (
                    <Button
                      key={start}
                      size="xs"
                      variant="ghost"
                      minW="0"
                      px="0"
                      color="fg.muted"
                      onClick={() => setView(year, showHours, 0, date.getUTCMonth() + 1)}
                      aria-label={`Zoom to ${formatDate(date, { month: "long" })}`}
                    >
                      {formatDate(date, { month: "short" }).toUpperCase()}
                    </Button>
                  ))}
                </Box>
                {programs.map((program) => {
                  const palette = palettes[allPrograms.indexOf(program) % palettes.length];
                  return (
                    <Box key={program.id} className="annual-macrocycle-row">
                      <Stack gap="1" minW="0">
                        <Link asChild fontWeight="semibold" fontSize="sm">
                          <RouterLink to={`/programs/${program.id}`}>{program.name}</RouterLink>
                        </Link>
                        <Text fontSize="xs" color="fg.muted">
                          {dateRange(program)}
                        </Text>
                      </Stack>
                      {months.map(({ date, start, end }) => {
                        const covered = program.start <= end && program.end >= start;
                        const blocks = program.blocks.filter(
                          (block) => block.start <= end && block.end >= start,
                        );
                        const recovery = blocks.some((block) =>
                          block.weeks.some(
                            (week) => week.recovery && week.start <= end && week.end >= start,
                          ),
                        );
                        const label = `${program.name} · ${formatDate(date, { month: "long" })}${blocks.length ? " · " + blocks.map((block) => block.name).join(", ") : ""}${recovery ? " · Includes recovery" : ""}`;
                        return covered ? (
                          <Button
                            key={start}
                            className="annual-macrocycle-cell"
                            data-recovery={recovery || undefined}
                            bg={`${palette}.muted`}
                            color={`${palette}.fg`}
                            title={label}
                            aria-label={`${label}. Open month timeline`}
                            onClick={() => {
                              setView(year, showHours, 0, date.getUTCMonth() + 1);
                            }}
                          />
                        ) : (
                          <Box
                            key={start}
                            className="annual-macrocycle-cell"
                            bg="bg.subtle"
                            aria-hidden="true"
                          />
                        );
                      })}
                    </Box>
                  );
                })}
              </Box>
            )}
            {(zoomed || showHours) && (
              <Box
                className={`annual-timeline${month ? " annual-month" : quarter ? " annual-quarter" : ""}`}
                style={{ "--annual-days": columns } as CSSProperties}
              >
                {zoomed && (
                  <Box className="annual-row annual-gridlines" aria-hidden="true">
                    {(zoomed ? weeks : months).map((span) => (
                      <Box key={span.start} gridColumn={place(span)} className="annual-divider" />
                    ))}
                  </Box>
                )}
                {zoomed && (
                  <Box className="annual-row annual-gridlines" aria-hidden="true">
                    {weeks.filter(current).map((week) => (
                      <Box key={week.start} gridColumn={place(week)} className="annual-current" />
                    ))}
                  </Box>
                )}
                <Box className="annual-row annual-months">
                  {months.map(({ date, ...span }) => {
                    const label = formatDate(date, { month: month ? "long" : "short" });
                    return month ? (
                      <Text key={span.start} gridColumn={place(span)} py="2">
                        {label}
                      </Text>
                    ) : (
                      <Button
                        key={span.start}
                        gridColumn={place(span)}
                        size="xs"
                        variant="ghost"
                        px="0"
                        minW="0"
                        aria-label={`Zoom to ${formatDate(date, { month: "long" })}`}
                        onClick={() => {
                          setView(year, showHours, 0, date.getUTCMonth() + 1);
                          document.getElementById("annual-timeline-zoom")?.focus();
                        }}
                      >
                        {label}
                      </Button>
                    );
                  })}
                </Box>
                <Box className="annual-row annual-weeks">
                  {weeks.map((week) => (
                    <Link
                      key={week.start}
                      asChild
                      gridColumn={place(week)}
                      aria-current={current(week) ? "date" : undefined}
                      aria-label={`${dateRange(week)}${showHours && hours.isSuccess ? " · " + workloadLabel(week) : ""}`}
                      title={dateRange(week)}
                      onFocus={() => setHoverWeek({ start: week.start, scope })}
                      onMouseEnter={() => setHoverWeek({ start: week.start, scope })}
                    >
                      <RouterLink to={calendarWeekPath(week.start)}>
                        {zoomed || current(week) ? new Date(week.start).getUTCDate() : "·"}
                      </RouterLink>
                    </Link>
                  ))}
                </Box>
                <Box id="annual-hours-overlay" hidden={!showHours || !hours.isSuccess}>
                  <Box className="annual-row annual-hours" aria-hidden="true">
                    {weeks.map((week) => {
                      const total = workload.get(week.start);
                      return (
                        <Box
                          key={week.start}
                          gridColumn={place(week)}
                          className="annual-hours-cell"
                          onMouseEnter={() => setHoverWeek({ start: week.start, scope })}
                        >
                          {!!total?.missing && <span className="annual-missing" />}
                          {!!total?.minutes && (
                            <span
                              className="annual-hours-bar"
                              style={{ height: `${(100 * total.minutes) / maxMinutes}%` }}
                            />
                          )}
                        </Box>
                      );
                    })}
                  </Box>
                </Box>
                {zoomed &&
                  programs.map((program) => {
                    const lane = [program];
                    return (
                      <Box key={program.id} className="annual-programs">
                        <Flex
                          justify="space-between"
                          align="center"
                          gap="2"
                          wrap="wrap"
                          className="annual-program-heading"
                        >
                          <Stack gap="0">
                            <Text fontWeight="semibold">{program.name}</Text>
                            <Text fontSize="xs" color="fg.muted">
                              {dateRange(program)}
                            </Text>
                          </Stack>
                          <Button asChild size="xs" variant="ghost">
                            <RouterLink to={`/programs/${program.id}`}>Manage program</RouterLink>
                          </Button>
                        </Flex>
                        <Box className="annual-row">
                          {lane.map((program) => {
                            const palette =
                              palettes[allPrograms.indexOf(program) % palettes.length];
                            return (
                              <Link
                                key={program.id}
                                asChild
                                gridColumn={place(program)}
                                className="annual-program-bar"
                                bg={`${palette}.solid`}
                                color={`${palette}.contrast`}
                                title={`${program.name} · ${dateRange(program)}`}
                              >
                                <RouterLink to={`/programs/${program.id}`}>
                                  <span>{program.name}</span>
                                </RouterLink>
                              </Link>
                            );
                          })}
                        </Box>
                        <Box className="annual-row">
                          {lane.flatMap((program) =>
                            program.blocks.filter(visible).map((block) => (
                              <Button
                                key={block.id}
                                size="xs"
                                colorPalette={
                                  palettes[allPrograms.indexOf(program) % palettes.length]
                                }
                                variant="subtle"
                                color="fg.onTrack"
                                className="annual-block"
                                gridColumn={place(block)}
                                title={`${block.name} · ${dateRange(block)}`}
                                aria-pressed={selectedBlock?.id === block.id}
                                onClick={() => select(block.id)}
                              >
                                <span>{block.name}</span>
                              </Button>
                            )),
                          )}
                        </Box>
                        <Box className="annual-row">
                          {lane.flatMap((program) =>
                            program.blocks.filter(visible).flatMap((block) =>
                              block.weeks.filter(visible).map((week) => (
                                <Link
                                  key={week.id}
                                  asChild
                                  gridColumn={place(week)}
                                  className={
                                    week.recovery
                                      ? "annual-training-week annual-recovery"
                                      : "annual-training-week"
                                  }
                                  aria-label={`${block.name} · ${weekTitle(week)} · ${dateRange(week)}`}
                                  title={`${weekTitle(week)} · ${dateRange(week)}`}
                                >
                                  <RouterLink
                                    to={`${blockEditorPath(program.id, block.id)}?week=${week.id}`}
                                  >
                                    {week.recovery ? "R" : week.position}
                                  </RouterLink>
                                </Link>
                              )),
                            ),
                          )}
                        </Box>
                      </Box>
                    );
                  })}
              </Box>
            )}
          </Box>
          {!!v2Programs.length && (
            <Stack gap="3" aria-label="Published V2 programs">
              {v2Programs.map((program) => (
                <Stack key={program.id} gap="2" borderTopWidth="1px" pt="3">
                  <Flex align="center" justify="space-between" gap="2" wrap="wrap">
                    <Stack gap="0">
                      <Link asChild fontWeight="semibold">
                        <RouterLink to={`/programs/${program.id}`}>{program.name}</RouterLink>
                      </Link>
                      <Text fontSize="xs" color="fg.muted">
                        {dateRange(program)} · Published microcycles
                      </Text>
                    </Stack>
                    <Button asChild size="xs" variant="outline">
                      <RouterLink to={`/programs/${program.id}`}>Manage program</RouterLink>
                    </Button>
                  </Flex>
                  {listView ? (
                    <Stack gap="1">
                      {program.cycles.filter(visible).map((cycle) => (
                        <Flex
                          key={cycle.id}
                          gap="2"
                          wrap="wrap"
                          align="center"
                          justify="space-between"
                          borderBottomWidth="1px"
                          py="2"
                        >
                          <Stack gap="0">
                            <Text fontWeight="medium">
                              {cycle.phaseName} · Cycle {cycle.ordinal}
                            </Text>
                            <Text fontSize="sm" color="fg.muted">
                              {dateRange(cycle)} · {cycle.dayCount} days · {cycle.executionCount}{" "}
                              sessions
                            </Text>
                            <Text fontSize="xs" color="fg.muted">
                              {cycle.protectedRestDays} protected rest days
                              {cycle.trackNames.length ? " · " + cycle.trackNames.join(", ") : ""}
                            </Text>
                          </Stack>
                          <Button asChild size="xs" variant="outline">
                            <RouterLink
                              to={
                                `/programs/${program.id}?` +
                                new URLSearchParams({ cycle: cycle.id })
                              }
                            >
                              Open cycle
                            </RouterLink>
                          </Button>
                        </Flex>
                      ))}
                    </Stack>
                  ) : (
                    <Box
                      className="annual-scroll"
                      tabIndex={0}
                      role="region"
                      aria-label={`${program.name} microcycle timeline`}
                    >
                      <Box
                        className={`annual-timeline${month ? " annual-month" : quarter ? " annual-quarter" : ""}`}
                        style={{ "--annual-days": columns, minHeight: "auto" } as CSSProperties}
                      >
                        <Box className="annual-row annual-months">
                          {months.map(({ date, ...span }) => (
                            <Text key={span.start} gridColumn={place(span)} fontSize="xs">
                              {formatDate(date, { month: month ? "long" : "short" })}
                            </Text>
                          ))}
                        </Box>
                        <Box className="annual-row">
                          {program.cycles.filter(visible).map((cycle) => (
                            <Link
                              key={cycle.id}
                              asChild
                              gridColumn={place(cycle)}
                              className="annual-block"
                              bg="teal.muted"
                              color="fg.onTrack"
                              fontSize="xs"
                              aria-current={
                                cycle.start <= dateKey(today) && cycle.end >= dateKey(today)
                                  ? "date"
                                  : undefined
                              }
                              title={`${cycle.phaseName} · Cycle ${cycle.ordinal} · ${cycle.dayCount} days · ${dateRange(cycle)} · ${cycle.executionCount} sessions · ${cycle.protectedRestDays} protected rest days${cycle.trackNames.length ? " · " + cycle.trackNames.join(", ") : ""}`}
                              aria-label={`${cycle.phaseName} · Cycle ${cycle.ordinal}, ${cycle.dayCount} days, ${dateRange(cycle)}`}
                            >
                              <RouterLink
                                to={
                                  `/programs/${program.id}?` +
                                  new URLSearchParams({ cycle: cycle.id })
                                }
                              >
                                <span>
                                  {zoomed ? `${cycle.phaseName} · ${cycle.ordinal}` : cycle.ordinal}
                                </span>
                              </RouterLink>
                            </Link>
                          ))}
                        </Box>
                      </Box>
                    </Box>
                  )}
                </Stack>
              ))}
            </Stack>
          )}
          {listView && (
            <Stack gap="6">
              {programs.map((program) => (
                <Box key={program.id} className="annual-list-program">
                  <Stack gap="1" pb="4">
                    <Heading as="h3" size="md">
                      <Link asChild>
                        <RouterLink to={`/programs/${program.id}`}>{program.name}</RouterLink>
                      </Link>
                    </Heading>
                    <Text color="fg.muted" fontSize="sm">
                      {dateRange(program)}
                    </Text>
                  </Stack>
                  <Box className="annual-list-row annual-list-header" aria-hidden="true">
                    <Text>Training block</Text>
                    <Text>Dates</Text>
                    <Text>Recovery</Text>
                    <Text textAlign="end">Action</Text>
                  </Box>
                  {program.blocks.filter(visible).map((block) => {
                    const recoveryWeeks = block.weeks.filter(
                      (w) => w.recovery && visible(w),
                    ).length;
                    return (
                      <Box key={block.id} className="annual-list-row">
                        <Button
                          variant="ghost"
                          justifyContent="start"
                          textAlign="start"
                          whiteSpace="normal"
                          h="auto"
                          minH="10"
                          px="0"
                          aria-pressed={selectedBlock?.id === block.id}
                          onClick={() => select(block.id)}
                        >
                          {block.name}
                        </Button>
                        <Text fontSize="sm" color="fg.muted">
                          {dateRange(block)}
                        </Text>
                        <Text fontSize="sm" color="fg.muted">
                          {recoveryWeeks} {recoveryWeeks === 1 ? "week" : "weeks"}
                        </Text>
                        <Button asChild size="sm" variant="outline" justifySelf="end">
                          <RouterLink to={blockEditorPath(program.id, block.id)}>
                            Edit block
                          </RouterLink>
                        </Button>
                      </Box>
                    );
                  })}
                </Box>
              ))}
            </Stack>
          )}
        </Panel>
        <Grid templateColumns={{ base: "1fr", lg: "minmax(0, 1.5fr) minmax(0, 1fr)" }} gap="4">
          {selectedProgram && selectedBlock ? (
            <Panel as="section" aria-label="Selected block" aria-live="polite" gap="3">
              <Flex align="center" gap="2" wrap="wrap">
                <Badge colorPalette="teal">{selected ? "Selected block" : "Current block"}</Badge>
                {selected && (
                  <Button size="xs" variant="ghost" onClick={() => select(undefined)}>
                    Show current block
                  </Button>
                )}
              </Flex>
              <Flex justify="space-between" wrap="wrap" align="center" gap="2">
                <Heading as="h3" size="md">
                  {selectedBlock.name}
                </Heading>
                <Badge>
                  {selectedBlock.durationWeeks}{" "}
                  {selectedBlock.durationWeeks === 1 ? "week" : "weeks"}
                </Badge>
              </Flex>
              <Text fontSize="sm" color="fg.muted">
                {selectedProgram.name} · {dateRange(selectedBlock)}
              </Text>
              <Text>{selectedBlock.objective || "No objective set."}</Text>
              <Flex gap="2" wrap="wrap">
                <Button asChild size="sm" variant="outline">
                  <RouterLink to={blockEditorPath(selectedProgram.id, selectedBlock.id)}>
                    Edit block
                  </RouterLink>
                </Button>
                <Button asChild size="sm" variant="outline">
                  <RouterLink to={`/programs/${selectedProgram.id}`}>Manage blocks</RouterLink>
                </Button>
                <Button asChild size="sm" variant="ghost">
                  <RouterLink to={calendarWeekPath(selectedBlock.start)}>
                    Open first calendar week
                  </RouterLink>
                </Button>
              </Flex>
            </Panel>
          ) : currentCycles.length ? (
            <Panel gap="3" as="section" aria-label="Current microcycles">
              <Heading as="h2" size="md">
                Current microcycle{currentCycles.length === 1 ? "" : "s"}
              </Heading>
              {currentCycles.map(({ program, cycle }) => (
                <Stack key={program.id + ":" + cycle.id} gap="1">
                  <Text fontWeight="medium">
                    {program.name} · {cycle.phaseName} · Cycle {cycle.ordinal}
                  </Text>
                  <Text fontSize="sm" color="fg.muted">
                    {dateRange(cycle)} · {cycle.dayCount} days
                  </Text>
                  <Button asChild size="sm" variant="outline" alignSelf="start">
                    <RouterLink
                      to={`/programs/${program.id}?` + new URLSearchParams({ cycle: cycle.id })}
                    >
                      Open microcycle
                    </RouterLink>
                  </Button>
                </Stack>
              ))}
            </Panel>
          ) : (
            <Panel gap="3">
              <Heading as="h2" size="md">
                Current block
              </Heading>
              <Text color="fg.muted">
                {currentPlan.isPending || programList.isPending
                  ? "Loading current block…"
                  : currentPlan.isError || programList.isError
                    ? "Unable to load the current block."
                    : "No active training block today. Select a block to inspect its details."}
              </Text>
              {selectedId && (
                <Button size="sm" onClick={() => select(undefined)}>
                  Clear selection
                </Button>
              )}
              <Button asChild size="sm" variant="outline">
                <RouterLink to="/programs">Manage programs</RouterLink>
              </Button>
            </Panel>
          )}
          <Panel gap="3" as="section">
            <Heading as="h2" size="sm">
              Planned structure
            </Heading>
            {(
              [
                ["Active programs", activeCount],
                ["Training blocks", plan.isSuccess ? structure.blocks : null],
                ["Recovery weeks", plan.isSuccess ? structure.recoveryWeeks : null],
                ["Scheduled weeks", plan.isSuccess ? structure.weeks : null],
                [
                  "Published microcycles",
                  plan.isSuccess
                    ? allV2Programs.reduce((n, program) => n + program.cycles.length, 0)
                    : null,
                ],
              ] as const
            ).map(([label, value]) => (
              <Flex key={label} justify="space-between" py="2" borderBottomWidth="1px">
                <Text>{label}</Text>
                <Text color="fg.muted">{value ?? "—"}</Text>
              </Flex>
            ))}
            <Text fontSize="xs" color="fg.muted">
              Full-year totals; calendar weeks and published microcycles are counted separately.
            </Text>
          </Panel>
        </Grid>
      </Stack>
    </Stack>
  );
};
