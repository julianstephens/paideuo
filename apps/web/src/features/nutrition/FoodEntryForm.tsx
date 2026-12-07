import {
  Box,
  Button,
  Flex,
  Grid,
  Heading,
  Input,
  NativeSelect,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
} from "@chakra-ui/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { FormField, Notice, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { foodCategoriesKey, useFoodCategories } from "./foodCategories";
import { FoodForm } from "./FoodForm";
import { FoodMacroPrediction } from "./FoodMacroPrediction";
import { foodQueryKey, foodsApi, macroFields } from "./foods";
import type { Food, FoodFields } from "./foods";
import { foodMutation } from "./operation";
import type { Change, DraftEntry, FoodSource, PlannedEntry, PlannedInput } from "./planned";

import type { ConsumedChange, ConsumedDraft, ConsumedEntry } from "./consumed";

import { mealLabels } from "./meals";

const servingLabel = ({ description, size, unit }: FoodFields["serving"]) =>
  `${description} · ${size} ${unit}`;

type FormContext = {
  date: string;
  ownerId: string;
  programId?: string;
  timezone?: string;
  hideHeading?: boolean;
  pending: boolean;
  onClose: () => void;
};

type PlannedForm = {
  kind: "planned";
  entry?: PlannedEntry;
  order: number;
  onSave: (change: Change) => void;
  onQueue?: (draft: DraftEntry, title: string) => void;
};

type ConsumedForm = {
  kind: "consumed";
  entry?: ConsumedEntry;
  linkedPlan?: PlannedEntry;
  onSave: (change: ConsumedChange) => void;
  onQueue?: (draft: ConsumedDraft, title: string) => void;
};

const localTimestamp = (date: Date) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);

const macroEstimate = (perServing: number, quantity: number) =>
  Math.floor((Math.round(perServing * 1000) * Math.round(quantity * 1000) + 500) / 1000) / 1000;

export const FoodEntryForm = (props: FormContext & (PlannedForm | ConsumedForm)) => {
  const { entry, date, ownerId, programId, timezone, pending, onClose } = props;
  const linked = props.kind === "consumed" ? props.linkedPlan : undefined;
  const [source, setSource] = useState<FoodSource["kind"] | "planned">(linked ? "planned" : "bank");
  const [timeError, setTimeError] = useState<string>();
  const savedTime = props.kind === "consumed" ? props.entry?.data.consumedAt : undefined;
  const initialTime = savedTime ? localTimestamp(new Date(savedTime)) : "";
  const [search, setSearch] = useState("");
  const searchTerm = search.trim();
  const [after, setAfter] = useState<string[]>([]);
  const [selected, setSelected] = useState<Food>();
  const [newFoodTitle, setNewFoodTitle] = useState<string>();
  const creatingFood = newFoodTitle !== undefined;
  const searchInput = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const queryClient = useQueryClient();
  const categories = useFoodCategories(ownerId, creatingFood);
  const closeFoodForm = () => {
    setNewFoodTitle(undefined);
    requestAnimationFrame(() => searchInput.current?.focus());
  };
  const createFood = useMutation({
    mutationFn: foodsApi.mutate,
    onSuccess: async (food) => {
      setSelected(food);
      setSearch(food.data.title);
      setAfter([]);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: foodQueryKey(ownerId) }),
        queryClient.invalidateQueries({ queryKey: foodCategoriesKey(ownerId) }),
      ]);
      closeFoodForm();
    },
  });
  const [quantity, setQuantity] = useState(
    String(entry?.data.quantity ?? linked?.data.quantity ?? 1),
  );
  const food =
    entry?.data.snapshot ??
    (source === "bank" ? selected?.data : source === "planned" ? linked?.data.snapshot : undefined);
  const servings = quantity === "" ? NaN : Number(quantity);
  const validServings = Number.isFinite(servings) && servings >= 0 && servings <= 1000;
  const canSave = !!entry || source !== "bank" || !!selected;
  const externalId = useRef<string>(undefined);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panel.current?.focus();
  }, []);
  const logging = props.kind === "consumed";
  const searchingBank = !entry && source === "bank" && !creatingFood;
  const foods = useQuery({
    queryKey: [...foodQueryKey(ownerId), "planner", searchTerm, after.at(-1)],
    queryFn: ({ signal }) =>
      foodsApi.list({ search: searchTerm, category: "", status: "active" }, after.at(-1), signal),
    enabled: searchingBank && !logging,
  });
  const matches = useInfiniteQuery({
    queryKey: [...foodQueryKey(ownerId), "log-search", searchTerm],
    queryFn: ({ signal, pageParam }) =>
      foodsApi.list({ search: searchTerm, category: "", status: "active" }, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next ?? undefined,
    enabled: searchingBank && logging && !!searchTerm,
  });
  const resultsBox = useRef<HTMLDivElement>(null);
  const servingId = useId();
  const moreResults = useRef<HTMLDivElement>(null);
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } = matches;
  useEffect(() => {
    const sentinel = moreResults.current;
    const root = resultsBox.current;
    if (!sentinel || !root || !hasNextPage || isFetching || isFetchNextPageError) return;
    const observer = new IntersectionObserver(
      ([result]) => {
        if (result?.isIntersecting) void fetchNextPage({ cancelRefetch: false });
      },
      { root, rootMargin: "0px 0px 48px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [fetchNextPage, hasNextPage, isFetching, isFetchNextPageError, searchTerm, searchingBank]);

  const results = logging ? matches.data?.pages.flatMap(({ items }) => items) : foods.data?.items;
  const searchQuery = logging ? matches : foods;
  const noMatches =
    !!searchTerm && searchQuery.isSuccess && !searchQuery.isFetching && results?.length === 0;
  const initialMeal = entry?.data.meal ?? linked?.data.meal ?? "";
  const [meal, setMeal] = useState(
    initialMeal && !mealLabels.includes(initialMeal) ? "custom" : initialMeal,
  );

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || creatingFood) return;
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? "").trim();
    const overrides: NonNullable<PlannedInput["overrides"]> = {};
    const macros: FoodFields["macros"] = {};
    for (const { key } of macroFields) {
      const override = field("entry-" + key);
      if (override) overrides[key] = Number(override);
      else if (form.has("unknown-" + key)) overrides[key] = null;
      const estimate = field("food-" + key);
      if (estimate) macros[key] = Number(estimate);
    }
    const label = meal === "custom" ? field("custom") : meal;
    const data = {
      date: field("date"),
      quantity: Number(field("quantity")),
      notes: field("notes"),
      overrides,
    };
    let consumedAt: string | undefined;
    const time = field("consumedAt");
    if (time) {
      const normalized = time.length === 16 ? time + ":00" : time;
      const instant = new Date(normalized);
      if (!Number.isFinite(instant.getTime()) || localTimestamp(instant) !== normalized) {
        setTimeError(
          "Choose a valid local date and time. The clock may skip some times when daylight saving begins.",
        );
        return;
      }
      consumedAt = normalized === initialTime ? savedTime : instant.toISOString();
    }
    setTimeError(undefined);
    if (props.kind === "consumed" && props.entry) {
      props.onSave({
        action: "update",
        id: props.entry.id,
        data: { ...data, meal: label || null, consumedAt: consumedAt ?? null },
      });
      return;
    }
    const order = Number(field("order"));
    if (props.kind === "planned" && props.entry) {
      props.onSave({
        action: "update",
        id: props.entry.id,
        data: { ...data, order, meal: label || null },
      });
      return;
    }
    if (source === "bank" && !selected) return;
    const chosenSource: FoodSource =
      selected && source === "bank"
        ? { kind: "bank", foodId: selected.id }
        : {
            kind: "inline",
            food: {
              title: field("title"),
              serving: {
                description: field("servingDescription"),
                size: Number(field("size")),
                unit: field("unit"),
              },
              macros,
            },
          };
    const createData = {
      ...data,
      ...(label ? { meal: label } : {}),
      ...(linked ? {} : { programId, timezone }),
    };
    const id = (externalId.current ??= crypto.randomUUID());
    const queue = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "queue";
    const title =
      source === "planned"
        ? (linked?.data.snapshot.title ?? "")
        : chosenSource.kind === "inline"
          ? chosenSource.food.title
          : (selected?.data.title ?? "");
    if (props.kind === "consumed") {
      const draft: ConsumedDraft = {
        externalId: id,
        data: {
          ...createData,
          source: source === "planned" ? { kind: "planned" } : chosenSource,
          ...(linked ? { plannedId: linked.id } : {}),
          ...(consumedAt ? { consumedAt } : {}),
        },
      };
      if (queue) props.onQueue?.(draft, title);
      else props.onSave({ action: "create", ...draft });
      return;
    }
    const draft = { externalId: id, data: { ...createData, order, source: chosenSource } };
    if (queue) props.onQueue?.(draft, title);
    else props.onSave({ action: "create", ...draft });
  };

  return (
    <Panel ref={panel} tabIndex={-1}>
      {!props.hideHeading && (
        <Heading size="md">
          {entry
            ? "Edit " + entry.data.snapshot.title
            : props.kind === "planned"
              ? "Add planned food"
              : linked
                ? "Log " + linked.data.snapshot.title
                : "Log food"}
        </Heading>
      )}
      {creatingFood &&
        (categories.data ? (
          <FoodForm
            ownerId={ownerId}
            editor={{ action: "create", title: newFoodTitle }}
            categories={categories.data.categories}
            pending={createFood.isPending}
            error={
              createFood.isError
                ? errorMessage(createFood.error, "Unable to save the food. Try again.")
                : undefined
            }
            close={closeFoodForm}
            save={(change) =>
              createFood.mutate(
                foodMutation(change, createFood.isError ? createFood.variables : undefined),
              )
            }
          />
        ) : (
          <Stack align="start">
            {categories.isError ? (
              <>
                <Notice role="alert">Unable to load food categories.</Notice>
                <Button type="button" size="sm" onClick={() => void categories.refetch()}>
                  Retry
                </Button>
              </>
            ) : (
              <Notice role="status">Loading food categories…</Notice>
            )}
            <Button type="button" variant="outline" onClick={closeFoodForm}>
              Cancel
            </Button>
          </Stack>
        ))}
      <form ref={formRef} hidden={creatingFood} onSubmit={submit}>
        <Stack gap="4">
          {!entry && (
            <FormField>
              Food source
              <NativeSelect.Root>
                <NativeSelect.Field
                  value={source}
                  onChange={(event) => {
                    const value = event.target.value;
                    setSource(value === "bank" || value === "planned" ? value : "inline");
                  }}
                >
                  {linked && <option value="planned">Planned food</option>}
                  <option value="bank">Food bank</option>
                  <option value="inline">One-off food</option>
                </NativeSelect.Field>
                <NativeSelect.Indicator />
              </NativeSelect.Root>
            </FormField>
          )}
          {!entry && source === "bank" && (
            <Stack>
              <FormField>
                Search food bank
                <Input
                  ref={searchInput}
                  type="search"
                  maxLength={200}
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setAfter([]);
                    if (resultsBox.current) resultsBox.current.scrollTop = 0;
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing)
                      event.preventDefault();
                  }}
                />
              </FormField>
              {(logging ? !!searchTerm && matches.isPending : foods.isPending) && (
                <Notice role="status">Loading foods…</Notice>
              )}
              {!logging && foods.isError && (
                <Notice role="alert">{errorMessage(foods.error, "Unable to load foods.")}</Notice>
              )}
              {logging && !!searchTerm && matches.isError && !matches.data && (
                <Notice role="alert">
                  {errorMessage(matches.error, "Unable to search foods.")}
                </Notice>
              )}
              {(noMatches || (!logging && !searchTerm && foods.data?.items.length === 0)) && (
                <Notice role="status">
                  {searchTerm ? "No foods match your search." : "No active foods in the food bank."}
                </Notice>
              )}
              {noMatches && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  alignSelf="start"
                  disabled={pending}
                  onClick={() => {
                    createFood.reset();
                    setNewFoodTitle(searchTerm);
                  }}
                >
                  Add food to food bank
                </Button>
              )}
              {selected && (logging || searchTerm) && (
                <Notice>Selected food: {selected.data.title}</Notice>
              )}
              {searchTerm
                ? !!results?.length && (
                    <Stack
                      ref={resultsBox}
                      role="group"
                      aria-label="Matching foods"
                      gap="1"
                      maxH="64"
                      overflowY="auto"
                    >
                      {results.map((food) => (
                        <Button
                          key={food.id}
                          type="button"
                          aria-pressed={selected?.id === food.id}
                          variant={selected?.id === food.id ? "solid" : "outline"}
                          justifyContent="start"
                          whiteSpace="normal"
                          textAlign="start"
                          h="auto"
                          minH="10"
                          py="2"
                          onClick={() => setSelected(food)}
                        >
                          <Stack gap="0" align="start">
                            <Text>{food.data.title}</Text>
                            {logging && (
                              <Text fontSize="xs">{servingLabel(food.data.serving)}</Text>
                            )}
                          </Stack>
                        </Button>
                      ))}
                      {logging && hasNextPage && <Box ref={moreResults} h="2px" flexShrink="0" />}
                      {logging && matches.isFetchingNextPage && (
                        <Text role="status">Loading more results…</Text>
                      )}
                      {logging && isFetchNextPageError && (
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => void fetchNextPage()}
                        >
                          Retry loading results
                        </Button>
                      )}
                    </Stack>
                  )
                : !logging && (
                    <FormField>
                      Bank food
                      <NativeSelect.Root>
                        <NativeSelect.Field
                          value={selected?.id ?? ""}
                          onChange={(event) =>
                            setSelected(
                              foods.data?.items.find(({ id }) => id === event.target.value),
                            )
                          }
                        >
                          <option value="">Choose a food</option>
                          {selected && !foods.data?.items.some(({ id }) => id === selected.id) && (
                            <option value={selected.id}>{selected.data.title}</option>
                          )}
                          {foods.data?.items.map(({ id, data }) => (
                            <option key={id} value={id}>
                              {data.title}
                            </option>
                          ))}
                        </NativeSelect.Field>
                        <NativeSelect.Indicator />
                      </NativeSelect.Root>
                    </FormField>
                  )}
              {!logging && (after.length > 0 || foods.data?.next) && (
                <Flex gap="2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={!after.length}
                    onClick={() => setAfter(after.slice(0, -1))}
                  >
                    Previous foods
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!foods.data?.next}
                    onClick={() => {
                      if (foods.data?.next) setAfter([...after, foods.data.next]);
                    }}
                  >
                    More foods
                  </Button>
                </Flex>
              )}
            </Stack>
          )}
          {!entry && source === "inline" && (
            <Stack>
              <SimpleGrid columns={{ base: 1, sm: 2 }} gap="3">
                <FormField>
                  Food name
                  <Input name="title" required maxLength={200} />
                </FormField>
                <FormField>
                  Serving description
                  <Input name="servingDescription" required maxLength={200} placeholder="1 bowl" />
                </FormField>
                <FormField>
                  Serving size
                  <Input
                    name="size"
                    required
                    type="number"
                    min={0}
                    max={1000}
                    step={0.001}
                    defaultValue={1}
                  />
                </FormField>
                <FormField>
                  Serving unit
                  <Input name="unit" required maxLength={100} placeholder="bowl" />
                </FormField>
              </SimpleGrid>
              <FoodMacroPrediction formRef={formRef} ownerId={ownerId} pending={pending} oneOff />
              <SimpleGrid minChildWidth="min(100%, 10rem)" gap="3">
                {macroFields.map(({ key, label, unit }) => (
                  <FormField key={key} gridRow="span 2" gridTemplateRows="subgrid">
                    {label} per serving ({unit})
                    <Input name={"food-" + key} type="number" min={0} max={1000000} step={0.001} />
                  </FormField>
                ))}
              </SimpleGrid>
            </Stack>
          )}
          <SimpleGrid
            columns={props.kind === "planned" ? { base: 1, sm: 3 } : undefined}
            minChildWidth={props.kind === "consumed" ? "min(100%, 10rem)" : undefined}
            alignItems="start"
            gap="3"
          >
            <FormField>
              Date
              <Input
                type="date"
                name="date"
                defaultValue={entry?.data.date ?? linked?.data.date ?? date}
                min="0001-01-01"
                max="9999-12-31"
                required
              />
            </FormField>
            <Stack gap="1.5">
              <FormField>
                Servings
                <Input
                  name="quantity"
                  required
                  type="number"
                  min={0}
                  max={1000}
                  step={0.001}
                  value={quantity}
                  onChange={(event) => setQuantity(event.target.value)}
                  aria-describedby={food ? servingId : undefined}
                />
              </FormField>
              {food && (
                <Text id={servingId} fontSize="sm" color="fg.muted">
                  One serving: {servingLabel(food.serving)}
                </Text>
              )}
            </Stack>
            {props.kind === "planned" && (
              <FormField>
                Order
                <Input
                  name="order"
                  required
                  type="number"
                  min={0}
                  max={1000000}
                  defaultValue={props.entry ? (props.entry.data.order ?? 0) : props.order}
                />
              </FormField>
            )}
          </SimpleGrid>
          {props.kind === "consumed" && (
            <FormField>
              Time ({Intl.DateTimeFormat().resolvedOptions().timeZone}, optional)
              <Input type="datetime-local" name="consumedAt" step={1} defaultValue={initialTime} />
            </FormField>
          )}
          {timeError && <Notice role="alert">{timeError}</Notice>}
          <FormField>
            Meal
            <NativeSelect.Root>
              <NativeSelect.Field value={meal} onChange={(event) => setMeal(event.target.value)}>
                <option value="">No label</option>
                {mealLabels.map((label) => (
                  <option key={label}>{label}</option>
                ))}
                <option value="custom">Custom</option>
              </NativeSelect.Field>
              <NativeSelect.Indicator />
            </NativeSelect.Root>
          </FormField>
          {meal === "custom" && (
            <FormField>
              Custom meal label
              <Input name="custom" defaultValue={initialMeal} required maxLength={100} />
            </FormField>
          )}
          <Heading as="h3" size="sm">
            Macro overrides for the entire entry
          </Heading>
          {food && (
            <Text fontSize="sm" color="fg.muted">
              Blank fields use the food’s estimates for the number of servings entered.
            </Text>
          )}
          <SimpleGrid minChildWidth="min(100%, 10rem)" gap="3">
            {macroFields.map(({ key, label, unit }) => (
              <Grid key={key} gridRow="span 3" templateRows="subgrid" rowGap="1.5">
                <FormField gridRow="span 2" gridTemplateRows="subgrid">
                  {label} ({unit})
                  <Input
                    name={"entry-" + key}
                    type="number"
                    min={0}
                    max={1000000}
                    step={0.001}
                    defaultValue={entry?.data.overrides?.[key] ?? ""}
                    placeholder={
                      food?.macros[key] != null && validServings
                        ? String(macroEstimate(food.macros[key], servings))
                        : food && food.macros[key] == null
                          ? "Unknown"
                          : "Use estimate"
                    }
                  />
                </FormField>
                <FormField display="flex" alignItems="baseline">
                  <input
                    type="checkbox"
                    name={"unknown-" + key}
                    defaultChecked={entry?.data.overrides?.[key] === null}
                  />
                  <span>Unknown {label.toLowerCase()}</span>
                </FormField>
              </Grid>
            ))}
          </SimpleGrid>
          <FormField>
            Notes
            <Textarea name="notes" defaultValue={entry?.data.notes} maxLength={4000} />
          </FormField>
          <Flex gap="2" wrap="wrap">
            <Button type="submit" colorPalette="teal" loading={pending} disabled={!canSave}>
              Save
            </Button>
            {props.onQueue && !entry && (
              <Button type="submit" value="queue" variant="outline" disabled={pending || !canSave}>
                Add to batch
              </Button>
            )}
            <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
          </Flex>
        </Stack>
      </form>
    </Panel>
  );
};
