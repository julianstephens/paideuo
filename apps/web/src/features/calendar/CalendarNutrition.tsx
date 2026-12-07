import { Box, Button, Dialog, Flex, Grid, Link, Portal, Stack, Text } from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useRef, useState } from "react";
import { Link as RouterLink } from "react-router";
import { AppIcon } from "../../app/AppIcon";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { Notice } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { metricsKey } from "../compliance/metrics";
import type {
  ConsumedChange,
  ConsumedEntry,
  MealNutritionTotals,
  NutritionDaySummary,
} from "../nutrition/consumed";
import { consumedApi, consumedKey } from "../nutrition/consumed";
import { FoodEntryForm } from "../nutrition/FoodEntryForm";
import { macroFields } from "../nutrition/foods";
import { compareMeals, mealLabel, mealName, MealSelect, mealValue } from "../nutrition/meals";
import { completeAmount, estimate, formatAmount, nutritionNumber } from "../nutrition/amounts";
import { nutritionOperation } from "../nutrition/operation";
import type { Change, PlannedEntry } from "../nutrition/planned";
import { plannedApi, plannedKey } from "../nutrition/planned";
import type { CalendarMacroTolerance } from "../recovery/recovery";
import { CalendarAction } from "./CalendarAction";
import { fullDate } from "./dates";

const hasCalendarNutrition = (day?: NutritionDaySummary) =>
  !!day && (day.target.active || day.planned.entryCount > 0 || day.consumed.entryCount > 0);

const nutritionValues = (day: MealNutritionTotals, target?: NutritionDaySummary["target"]) =>
  macroFields.map((field) => ({
    ...field,
    planned: estimate(day.planned, field.key),
    projected: estimate(day.projected, field.key),
    eaten: estimate(day.consumed, field.key),
    target: target?.active ? target.macros?.[field.key].value : undefined,
  }));

const adherenceColors = {
  within: { bar: "teal.solid", text: "teal.fg", label: "Within tolerance" },
  warning: {
    bar: "color-mix(in srgb, var(--chakra-colors-yellow-solid) 70%, var(--chakra-colors-fg-muted))",
    text: "color-mix(in srgb, var(--chakra-colors-yellow-fg) 70%, var(--chakra-colors-fg-muted))",
    label: "Outside preferred range",
  },
  outside: {
    bar: "color-mix(in srgb, var(--chakra-colors-red-solid) 70%, var(--chakra-colors-fg-muted))",
    text: "color-mix(in srgb, var(--chakra-colors-red-fg) 70%, var(--chakra-colors-fg-muted))",
    label: "Outside warning range",
  },
} as const;

const adherence = (
  planned: number | null,
  eaten: number | null,
  tolerance: CalendarMacroTolerance | undefined,
) => {
  if (!tolerance || planned === null || eaten === null) return undefined;
  if (planned === 0) return eaten === 0 ? adherenceColors.within : adherenceColors.outside;

  const difference = Math.abs(eaten - planned);
  const roundingMargin = Number.EPSILON * Math.max(planned, eaten) * 4;
  const withinLimit = (percent: number) => difference <= (percent / 100) * planned + roundingMargin;
  if (withinLimit(tolerance.withinPercent)) return adherenceColors.within;
  if (withinLimit(tolerance.warningPercent)) return adherenceColors.warning;
  return adherenceColors.outside;
};

const isAbovePlan = (planned: number | null, actual: number | null) =>
  planned !== null && actual !== null && actual > planned;

const NutritionBar = ({
  planned,
  eaten,
  target,
  status,
  tolerance,
}: {
  planned: number | null;
  eaten: number | null;
  target?: number | null;
  status?: ReturnType<typeof adherence>;
  tolerance?: CalendarMacroTolerance;
}) => {
  const scale = Math.max(planned ?? 0, eaten ?? 0, target ?? 0);
  const position = (amount: number) => `${scale > 0 ? (amount / scale) * 95 : 0}%`;

  let bands: string | undefined;
  if (tolerance && planned !== null && planned > 0 && eaten !== null && eaten > planned) {
    const limit = (percent: number) => `${Math.min(100, (planned / eaten) * (100 + percent))}%`;
    const tealEnd = limit(tolerance.withinPercent);
    const teal = `var(--chakra-colors-teal-solid) 0 ${tealEnd}`;
    if (status === adherenceColors.warning) {
      bands = `linear-gradient(90deg, ${teal}, ${adherenceColors.warning.bar} ${tealEnd} 100%)`;
    } else if (status === adherenceColors.outside) {
      const yellowEnd = limit(tolerance.warningPercent);
      bands = `linear-gradient(90deg, ${teal}, ${adherenceColors.warning.bar} ${tealEnd} ${yellowEnd}, ${adherenceColors.outside.bar} ${yellowEnd} 100%)`;
    }
  }

  return (
    <Box
      as="span"
      aria-hidden="true"
      display="block"
      position="relative"
      h="1"
      bg="bg.emphasized"
      borderRadius="full"
    >
      {eaten !== null && (
        <Box
          as="span"
          display="block"
          h="full"
          w={position(eaten)}
          minW={eaten === 0 && status ? "2px" : undefined}
          bg={status?.bar ?? "teal.solid"}
          bgImage={bands}
          borderRadius="full"
        />
      )}
      {target != null && (
        <Box
          as="span"
          position="absolute"
          insetBlock="-1"
          insetInlineStart={position(target)}
          w="2px"
          bg="purple.solid"
        />
      )}
      {planned !== null && (
        <Box
          as="span"
          position="absolute"
          insetBlock="-0.5"
          insetInlineStart={position(planned)}
          w="0.5"
          borderRadius="full"
          bg="fg.muted"
        />
      )}
    </Box>
  );
};

export const CalendarNutrition = ({
  id,
  day,
  compact,
  onOpen,
}: {
  id: string;
  day?: NutritionDaySummary;
  compact?: boolean;
  onOpen: (date: string, trigger: HTMLButtonElement) => void;
}) => {
  if (!day) return null;
  const hasSummary = hasCalendarNutrition(day);
  if (compact && !hasSummary) return null;
  const openButton = (
    <Button
      id={id}
      type="button"
      size={compact ? "xs" : "sm"}
      variant="ghost"
      minH={compact ? "32px" : "44px"}
      px={compact ? "1.5" : "2"}
      maxW="full"
      alignSelf="start"
      aria-label={`${hasSummary ? "View meals" : "Add food"} for ${fullDate(day.date)}`}
      aria-haspopup="dialog"
      onClick={(event) => onOpen(day.date, event.currentTarget)}
    >
      {compact && <AppIcon name="nutrition" size={15} />}
      {compact ? "Nutrition" : hasSummary ? "View meals" : "Add food"}
    </Button>
  );
  if (compact || !hasSummary) return openButton;

  const logged = day.consumed.entryCount;
  return (
    <Stack
      as="section"
      aria-label={`Nutrition for ${fullDate(day.date)}`}
      gap="3"
      borderWidth="1px"
      borderRadius="md"
      px="3"
      pt="3"
      pb="1"
      minW="0"
      css={{ containerType: "inline-size" }}
    >
      <Flex align="baseline" justify="space-between" gapX="3" gapY="1" wrap="wrap">
        <Text as="h3" fontSize="sm" fontWeight="semibold">
          Nutrition
        </Text>
        <Text fontSize="xs" color="fg.muted">
          {logged === 0
            ? "No food logged"
            : `${logged} ${logged === 1 ? "entry" : "entries"} logged`}
        </Text>
      </Flex>
      <Grid
        templateColumns="repeat(2, minmax(0, 1fr))"
        gap="3"
        css={{
          "@container (min-width: 32rem)": {
            gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
          },
        }}
      >
        {nutritionValues(day, day.target).map(({ key, label, unit, eaten, target }) => {
          const actual = completeAmount(eaten);
          const showProgress = target != null && target > 0 && (!eaten.available || actual != null);
          return (
            <Stack key={key} gap="1" minW="0" overflowWrap="anywhere">
              <Text fontSize="xs">{key === "carbohydrate" ? "Carbs" : label}</Text>
              <Text as="span" color="fg" fontSize="sm" fontWeight="semibold">
                {formatAmount(eaten, unit)}
              </Text>
              <Box
                aria-hidden="true"
                h="2"
                my="0.5"
                bg={showProgress ? "bg.emphasized" : undefined}
                borderRadius="full"
              >
                {showProgress && (
                  <Box
                    h="full"
                    w={`${Math.min(100, ((actual ?? 0) / target) * 100)}%`}
                    bg="teal.solid"
                    borderRadius="full"
                  />
                )}
              </Box>
              <Text fontSize="sm" color="fg.muted">
                of {target == null ? "—" : `${nutritionNumber.format(target)} ${unit}`}
              </Text>
            </Stack>
          );
        })}
      </Grid>
      <Flex justify="end" borderTopWidth="1px">
        {openButton}
      </Flex>
    </Stack>
  );
};

type FoodEditor =
  | { kind: "planned"; entry?: PlannedEntry }
  | { kind: "consumed"; entry?: ConsumedEntry; linkedPlan?: PlannedEntry };

type FoodChange =
  | { kind: "planned"; change: Change }
  | { kind: "consumed"; change: ConsumedChange };

export const CalendarNutritionDialog = ({
  day,
  date,
  ownerId,
  programId,
  timezone,
  today,
  tolerance,
  open,
  close,
  trigger,
}: {
  day?: NutritionDaySummary;
  date: string;
  ownerId: string;
  programId?: string;
  timezone?: string;
  today: string;
  tolerance: CalendarMacroTolerance;
  open: boolean;
  close: () => void;
  trigger: () => HTMLElement | null;
}) => {
  const client = useQueryClient();
  const [editor, setEditor] = useState<FoodEditor>();
  const [deletion, setDeletion] = useState<{
    kind: FoodChange["kind"];
    entry: PlannedEntry | ConsumedEntry;
    trigger: HTMLButtonElement;
  }>();
  const editorTrigger = useRef<HTMLButtonElement>(null);
  const closeTrigger = useRef<HTMLButtonElement>(null);
  const [meal, setMeal] = useState("");
  const closeEditor = () => {
    setEditor(undefined);
    requestAnimationFrame(() => {
      const button = editorTrigger.current;
      (button?.isConnected ? button : closeTrigger.current)?.focus();
    });
  };
  const planned = useQuery({
    queryKey: [...plannedKey(ownerId), "date", date],
    queryFn: ({ signal }) => plannedApi.list(date, signal),
    enabled: open && !!day,
  });
  const eaten = useQuery({
    queryKey: [...consumedKey(ownerId), "date", date],
    queryFn: ({ signal }) => consumedApi.list({ date }, signal),
    enabled: open && !!day,
  });
  const mealSummary = useQuery({
    queryKey: [...consumedKey(ownerId), "summary", "meals", date],
    queryFn: ({ signal }) => consumedApi.summaryRange(date, date, undefined, signal, false, true),
    enabled: open && !!day && !!meal,
  });
  const mutation = useMutation({
    mutationFn: ({ change, operationId }: { change: FoodChange; operationId: string }) =>
      change.kind === "planned"
        ? plannedApi.mutate({ change: change.change, operationId })
        : consumedApi.mutate({ change: change.change, operationId }),
    onSuccess: async (_, { change }) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: metricsKey(ownerId) }),
        ...(change.kind === "planned"
          ? [
              client.invalidateQueries({ queryKey: plannedKey(ownerId) }),
              client.invalidateQueries({ queryKey: [...consumedKey(ownerId), "summary"] }),
            ]
          : [client.invalidateQueries({ queryKey: consumedKey(ownerId) })]),
      ]);
      if (day) closeEditor();
      else close();
    },
    onError: (_, { change }) => {
      if (change.change.action === "delete") closeEditor();
    },
  });
  const startEditor = (next: FoodEditor, button: HTMLButtonElement) => {
    editorTrigger.current = button;
    mutation.reset();
    setEditor(next);
  };
  const save = (change: FoodChange) =>
    mutation.mutate(nutritionOperation(change, mutation.isError ? mutation.variables : undefined));
  const closeDialog = () => {
    if (mutation.isPending || deletion) return;
    setEditor(undefined);
    mutation.reset();
    setMeal("");
    close();
  };
  const formContext = {
    date,
    ownerId,
    programId,
    timezone,
    pending: mutation.isPending,
    onClose: () => {
      if (!day) {
        closeDialog();
        return;
      }
      mutation.reset();
      closeEditor();
    },
  };
  const plannedEntries = planned.data ?? [];
  const eatenEntries = eaten.data ?? [];
  const loggedIds = new Set(eatenEntries.map(({ data }) => data.plannedId));
  const pendingPlans = plannedEntries.filter(({ id }) => !loggedIds.has(id));
  const loggedPlans = plannedEntries.filter(({ id }) => loggedIds.has(id));
  const nextOrder = Math.min(
    1000000,
    plannedEntries.reduce((highest, { data }) => Math.max(highest, data.order ?? 0), -1) + 1,
  );
  const meals = [...plannedEntries.filter(({ data }) => !data.canceled), ...eatenEntries].map(
    ({ data }) => mealLabel(data.meal),
  );
  const selectedMeal = meals.some((label) => mealValue(label) === meal) ? meal : "";
  const totals = selectedMeal
    ? mealSummary.data?.days[0]?.meals?.find(({ meal }) => mealValue(meal) === selectedMeal)
    : day;
  const target = selectedMeal ? undefined : day?.target;
  const showPlan = !!totals?.planned.entryCount;
  const historical = !!day && day.date < today;
  const actionsDisabled = !!editor || mutation.isPending;
  const params = new URLSearchParams({ date });
  if (programId) params.set("program", programId);

  const renderPlanned = (entry: PlannedEntry) => (
    <Flex key={entry.id} justify="space-between" align="start" wrap="wrap" gap="2">
      <CalendarFoodLabel entry={entry} detail={entry.data.canceled ? "Canceled" : undefined} />
      <Flex wrap="wrap" gap="1">
        <Button
          size="sm"
          variant="outline"
          aria-label={`Log eaten portion of ${entry.data.snapshot.title}`}
          disabled={actionsDisabled || entry.data.canceled}
          onClick={(event) =>
            startEditor({ kind: "consumed", linkedPlan: entry }, event.currentTarget)
          }
        >
          {loggedIds.has(entry.id) ? "Log another portion" : "Log eaten"}
        </Button>
        <CalendarAction
          icon="edit"
          label={`Edit planned ${entry.data.snapshot.title}`}
          hasPopup={false}
          disabled={actionsDisabled}
          onClick={(event) => startEditor({ kind: "planned", entry }, event.currentTarget)}
        />
        <CalendarAction
          icon="trash"
          label={`Remove planned ${entry.data.snapshot.title}`}
          disabled={actionsDisabled}
          onClick={(event) =>
            setDeletion({
              kind: "planned",
              entry,
              trigger: event.currentTarget,
            })
          }
        />
      </Flex>
    </Flex>
  );
  const renderEaten = (entry: ConsumedEntry) => (
    <Flex key={entry.id} justify="space-between" align="start" wrap="wrap" gap="2">
      <CalendarFoodLabel
        entry={entry}
        detail={
          entry.data.plannedId &&
          (entry.data.source.kind === "planned" ? "Linked to plan" : "Substitution")
        }
      />
      <Flex wrap="wrap" gap="1">
        <CalendarAction
          icon="edit"
          label={`Edit eaten ${entry.data.snapshot.title}`}
          hasPopup={false}
          disabled={actionsDisabled}
          onClick={(event) => startEditor({ kind: "consumed", entry }, event.currentTarget)}
        />
        <CalendarAction
          icon="trash"
          label={`Remove eaten ${entry.data.snapshot.title}`}
          disabled={actionsDisabled}
          onClick={(event) =>
            setDeletion({
              kind: "consumed",
              entry,
              trigger: event.currentTarget,
            })
          }
        />
      </Flex>
    </Flex>
  );

  return (
    <Dialog.Root
      open={open}
      unmountOnExit={!day}
      onOpenChange={({ open }) => !open && closeDialog()}
      closeOnEscape={!mutation.isPending}
      closeOnInteractOutside={!mutation.isPending}
      finalFocusEl={trigger}
      onExitComplete={() => requestAnimationFrame(() => trigger()?.focus())}
      size={{ smDown: "full", sm: "md" }}
      placement="center"
      scrollBehavior="inside"
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>
                {day ? "Nutrition" : "Log food"} · {fullDate(date)}
              </Dialog.Title>
            </Dialog.Header>
            <Dialog.CloseTrigger
              ref={closeTrigger}
              aria-label={day ? "Close nutrition details" : "Close food log"}
              disabled={mutation.isPending}
            >
              ×
            </Dialog.CloseTrigger>
            <Dialog.Body>
              <Stack gap="4">
                {day && (
                  <>
                    <Text fontSize="sm" color="fg.muted">
                      {historical && showPlan && `${day.planned.entryCount} planned · `}
                      {day.consumed.entryCount} consumed
                    </Text>
                    {!!meals.length && (
                      <MealSelect meals={meals} value={selectedMeal} onChange={setMeal} />
                    )}
                    {selectedMeal && mealSummary.isPending && (
                      <Text role="status">Loading meal macros…</Text>
                    )}
                    {selectedMeal && mealSummary.isError && (
                      <Notice role="alert">
                        {errorMessage(mealSummary.error, "Unable to load meal macros.")}
                      </Notice>
                    )}
                    {totals && (showPlan || totals.consumed.entryCount > 0 || target?.active) && (
                      <Flex gap="3" wrap="wrap" fontSize="xs" color="fg.muted">
                        <Flex align="center" gap="1">
                          <Box boxSize="2" bg="teal.solid" />
                          Eaten (fill)
                        </Flex>
                        {showPlan && (
                          <Flex align="center" gap="1">
                            <Box w="0.5" h="2" bg="fg.muted" />
                            {historical ? "Planned (short tick)" : "Projected (short tick)"}
                          </Flex>
                        )}
                        {target?.active && (
                          <Flex align="center" gap="1">
                            <Box w="0.5" h="3" bg="purple.solid" />
                            Program target (tall tick)
                          </Flex>
                        )}
                      </Flex>
                    )}
                    {totals &&
                      (showPlan || totals.consumed.entryCount > 0 || target?.active) &&
                      nutritionValues(totals, target).map(
                        ({ key, label, unit, planned, projected, eaten, target }) => {
                          const comparison = historical ? planned : projected;
                          const marker = showPlan ? completeAmount(comparison) : null;
                          const actual = completeAmount(eaten);
                          const pastTolerance = historical ? tolerance : undefined;
                          const status = adherence(marker, actual, pastTolerance);
                          return (
                            <Stack key={key} as="section" aria-label={label} gap="2">
                              <Text fontWeight="semibold">
                                {label} ({unit})
                              </Text>
                              <NutritionBar
                                planned={marker}
                                eaten={actual}
                                target={target}
                                status={status}
                                tolerance={pastTolerance}
                              />
                              <Flex gapX="4" gapY="1" wrap="wrap" fontSize="sm">
                                {showPlan && (
                                  <Text>
                                    {historical ? "Planned" : "Projected"}{" "}
                                    {formatAmount(comparison)}
                                  </Text>
                                )}
                                {!!selectedMeal && !historical && showPlan && (
                                  <Text>Planned {formatAmount(planned)}</Text>
                                )}
                                <Text>
                                  Consumed{" "}
                                  <Text as="span" color={status?.text}>
                                    {formatAmount(eaten)}
                                  </Text>
                                </Text>
                                {target != null && <Text>Target {target}</Text>}
                              </Flex>
                              {status && (
                                <Text fontSize="xs" color="fg.muted">
                                  {isAbovePlan(marker, actual)
                                    ? `Above plan · ${status.label}`
                                    : status.label}
                                </Text>
                              )}
                            </Stack>
                          );
                        },
                      )}
                    <Stack as="section" aria-label="Planned foods" gap="2">
                      <Flex justify="space-between" align="center" wrap="wrap" gap="2">
                        <Text as="h3" fontWeight="semibold">
                          Planned
                        </Text>
                        <Button
                          size="sm"
                          disabled={actionsDisabled || !planned.isSuccess}
                          onClick={(event) => startEditor({ kind: "planned" }, event.currentTarget)}
                        >
                          Add planned food
                        </Button>
                      </Flex>
                      {planned.isPending && <Text role="status">Loading planned foods…</Text>}
                      {planned.isError && (
                        <Notice role="alert">
                          {errorMessage(planned.error, "Unable to load planned foods.")}
                        </Notice>
                      )}
                      {planned.isSuccess && eaten.isSuccess && !pendingPlans.length && (
                        <Text color="fg.muted">
                          {loggedPlans.length
                            ? "All planned foods have a log."
                            : "No food scheduled."}
                        </Text>
                      )}
                      {(!eaten.isPending || !!eaten.data) && (
                        <MealGroups
                          entries={pendingPlans}
                          compare={comparePlanned}
                          render={renderPlanned}
                        />
                      )}
                    </Stack>
                    {!!loggedPlans.length && (
                      <Stack as="section" aria-label="Logged from plan" gap="2">
                        <Text as="h3" fontWeight="semibold">
                          Logged from plan
                        </Text>
                        <MealGroups
                          entries={loggedPlans}
                          compare={comparePlanned}
                          render={renderPlanned}
                        />
                      </Stack>
                    )}
                    <Stack as="section" aria-label="Eaten foods" gap="2">
                      <Flex justify="space-between" align="center" wrap="wrap" gap="2">
                        <Text as="h3" fontWeight="semibold">
                          Eaten
                        </Text>
                        <Button
                          size="sm"
                          disabled={actionsDisabled}
                          onClick={(event) =>
                            startEditor({ kind: "consumed" }, event.currentTarget)
                          }
                        >
                          Log food
                        </Button>
                      </Flex>
                      {eaten.isPending && <Text role="status">Loading eaten foods…</Text>}
                      {eaten.isError && (
                        <Notice role="alert">
                          {errorMessage(eaten.error, "Unable to load eaten foods.")}
                        </Notice>
                      )}
                      {eaten.data?.length === 0 && <Text color="fg.muted">No food logged.</Text>}
                      <MealGroups
                        entries={eatenEntries}
                        compare={compareEaten}
                        render={renderEaten}
                      />
                    </Stack>
                  </>
                )}
                {mutation.isError && (
                  <Notice role="alert">
                    {errorMessage(
                      mutation.error,
                      mutation.variables?.change.change.action === "delete"
                        ? "Unable to remove food. Try again."
                        : "Unable to save food. Try again.",
                    )}
                  </Notice>
                )}
                {editor?.kind === "planned" && (
                  <FoodEntryForm
                    {...formContext}
                    kind="planned"
                    entry={editor.entry}
                    order={nextOrder}
                    onSave={(change) => save({ kind: "planned", change })}
                  />
                )}
                {(!day || editor?.kind === "consumed") && (
                  <FoodEntryForm
                    {...formContext}
                    kind="consumed"
                    hideHeading={!day}
                    entry={editor?.kind === "consumed" ? editor.entry : undefined}
                    linkedPlan={editor?.kind === "consumed" ? editor.linkedPlan : undefined}
                    onSave={(change) => save({ kind: "consumed", change })}
                  />
                )}
              </Stack>
            </Dialog.Body>
            {day && (
              <Dialog.Footer justifyContent="start">
                <Link
                  asChild
                  variant="underline"
                  minH="44px"
                  display="inline-flex"
                  alignItems="center"
                >
                  <RouterLink to={"/nutrition/planner?" + params}>Open meal planner</RouterLink>
                </Link>
              </Dialog.Footer>
            )}
            {deletion && (
              <ConfirmationDialog
                title={deletion.kind === "planned" ? "Remove planned food" : "Remove eaten food"}
                description={`Remove ${deletion.entry.data.snapshot.title} from the ${deletion.kind === "planned" ? "schedule" : "food log"}?`}
                confirmLabel="Remove"
                destructive
                returnFocus={() => deletion.trigger}
                onDismiss={() => setDeletion(undefined)}
                onConfirm={() => {
                  editorTrigger.current = deletion.trigger;
                  save({
                    kind: deletion.kind,
                    change: { action: "delete", id: deletion.entry.id },
                  });
                }}
              />
            )}
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
};

const comparePlanned = (left: PlannedEntry, right: PlannedEntry) =>
  (left.data.order ?? 0) - (right.data.order ?? 0);

const compareEaten = (left: ConsumedEntry, right: ConsumedEntry) => {
  const leftTime = left.data.consumedAt;
  const rightTime = right.data.consumedAt;
  if (leftTime && rightTime) return Date.parse(leftTime) - Date.parse(rightTime);
  return Number(!leftTime) - Number(!rightTime);
};

const MealGroups = <Entry extends PlannedEntry | ConsumedEntry>({
  entries,
  compare,
  render,
}: {
  entries: Entry[];
  compare: (left: Entry, right: Entry) => number;
  render: (entry: Entry) => ReactNode;
}) => {
  const groups = new Map<string | null, Entry[]>();
  for (const entry of entries) {
    const meal = mealLabel(entry.data.meal);
    if (!groups.has(meal)) groups.set(meal, []);
    groups.get(meal)?.push(entry);
  }
  return Array.from(groups)
    .sort(([left], [right]) => compareMeals(left, right))
    .map(([meal, items]) => (
      <Stack key={mealValue(meal)} role="group" aria-label={mealName(meal)} gap="2">
        <Text fontSize="sm" fontWeight="medium" color="fg.muted">
          {mealName(meal)}
        </Text>
        {items
          .sort(
            (left, right) =>
              compare(left, right) ||
              left.data.snapshot.title.localeCompare(right.data.snapshot.title) ||
              left.id.localeCompare(right.id),
          )
          .map(render)}
      </Stack>
    ));
};

const CalendarFoodLabel = ({
  entry: { data },
  detail,
}: {
  entry: PlannedEntry | ConsumedEntry;
  detail?: string;
}) => (
  <Stack gap="0">
    <Text fontWeight="medium">{data.snapshot.title}</Text>
    <Text fontSize="sm" color="fg.muted">
      {[data.meal, data.quantity + " × " + data.snapshot.serving.description, detail]
        .filter(Boolean)
        .join(" · ")}
    </Text>
  </Stack>
);
