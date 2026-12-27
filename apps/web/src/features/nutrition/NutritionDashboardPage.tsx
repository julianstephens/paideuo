import { routeRead } from "../../lib/api/routeRead";
import {
  Box,
  Button,
  Flex,
  Heading,
  Input,
  NativeSelect,
  SimpleGrid,
  Stack,
  Table,
  Text,
} from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { FormField, Notice, PageHeader, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { useSession } from "../auth/session";
import { addDays, dateKey, formatDate, fullDate, localToday, parseDate } from "../calendar/dates";
import { programKeys, programsApi } from "../programs/programs";
import { completeAmount, estimate, formatAmount, nutritionNumber } from "./amounts";
import { consumedApi, consumedKey } from "./consumed";
import type { NutritionDaySummary } from "./consumed";
import { macroFields } from "./foods";
import { MealSelect, mealValue } from "./meals";

type Macro = (typeof macroFields)[number]["key"];
type DateRange = { start: string; end: string };

const presetRange = (today: Date, days: number): DateRange => ({
  start: dateKey(addDays(today, 1 - days)),
  end: dateKey(today),
});
const validRange = ({ start, end }: DateRange) => {
  const first = parseDate(start);
  const last = parseDate(end);
  return !!first && !!last && first <= last && last <= addDays(first, 61);
};

const shortDate = (date: string) =>
  formatDate(new Date(date + "T00:00:00Z"), { month: "short", day: "numeric" });
const signedAmount = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 3,
  signDisplay: "exceptZero",
});

const macroRow = (day: NutritionDaySummary, macro: Macro, meal: string, unit: string) => {
  const totals = meal ? day.meals?.find((item) => mealValue(item.meal) === meal) : day;
  const eaten = totals && estimate(totals.consumed, macro);
  const planned = totals && estimate(totals.planned, macro);
  const target = meal ? null : (day.target.macros?.[macro].value ?? null);
  const actual = eaten ? completeAmount(eaten) : null;
  return {
    date: day.date,
    eaten: eaten?.subtotal ?? null,
    planned: planned?.subtotal ?? null,
    target,
    eatenLabel: eaten?.available ? formatAmount(eaten, unit) : "No logs",
    plannedLabel: planned?.available ? formatAmount(planned, unit) : "No plan",
    targetLabel: target === null ? "No target" : `${nutritionNumber.format(target)} ${unit}`,
    difference:
      actual !== null && target !== null
        ? `${signedAmount.format(Math.round((actual - target) * 1000) / 1000)} ${unit}`
        : "—",
  };
};

type MacroRow = ReturnType<typeof macroRow>;

const TrendChart = ({
  rows,
  unit,
  showTarget,
}: {
  rows: MacroRow[];
  unit: string;
  showTarget: boolean;
}) => (
  <Box aria-hidden="true" minW="0" h="72">
    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
      <LineChart data={rows} margin={{ top: 12, right: 16, bottom: 8, left: 0 }}>
        <CartesianGrid stroke="var(--chakra-colors-border)" vertical={false} />
        <XAxis
          dataKey="date"
          tickFormatter={shortDate}
          minTickGap={20}
          tick={{ fill: "var(--chakra-colors-fg-muted)", fontSize: 12 }}
        />
        <YAxis
          unit={` ${unit}`}
          width={75}
          tick={{ fill: "var(--chakra-colors-fg-muted)", fontSize: 12 }}
        />
        <Tooltip
          filterNull={false}
          content={({ active, label }) => {
            const row = active && rows.find(({ date }) => date === label);
            return row ? (
              <Stack bg="bg.panel" borderWidth="1px" borderRadius="md" p="3" gap="1" fontSize="sm">
                <Text fontWeight="semibold">{fullDate(row.date)}</Text>
                <Text>Eaten · {row.eatenLabel}</Text>
                <Text>Planned · {row.plannedLabel}</Text>
                {showTarget && <Text>Target · {row.targetLabel}</Text>}
              </Stack>
            ) : null;
          }}
        />
        <Legend />
        <Line
          name="Eaten"
          dataKey="eaten"
          stroke="var(--chakra-colors-teal-solid)"
          strokeWidth={2}
          dot={{ r: 2 }}
          isAnimationActive={false}
        />
        <Line
          name="Planned"
          dataKey="planned"
          stroke="var(--chakra-colors-blue-fg)"
          strokeDasharray="5 3"
          strokeWidth={2}
          dot={{ r: 2 }}
          isAnimationActive={false}
        />
        {showTarget && (
          <Line
            name="Target"
            dataKey="target"
            stroke="var(--chakra-colors-purple-solid)"
            strokeDasharray="2 3"
            strokeWidth={2}
            dot={{ r: 2 }}
            isAnimationActive={false}
          />
        )}
      </LineChart>
    </ResponsiveContainer>
  </Box>
);

const Dashboard = ({ ownerId }: { ownerId: string }) => {
  const today = localToday();
  const todayKey = dateKey(today);
  const [range, setRange] = useState(() => presetRange(today, 30));
  const [macro, setMacro] = useState<Macro>("calories");
  const [meal, setMeal] = useState("");
  const [program, setProgram] = useState("");
  const valid = validRange(range);
  const includesToday = valid && range.start <= todayKey && todayKey <= range.end;
  const programs = useQuery({
    queryKey: programKeys.list(ownerId),
    ...routeRead(() => programsApi.list()),
  });
  const summaryQuery = (start: string, end: string, enabled: boolean) => ({
    queryKey: [...consumedKey(ownerId), "summary", "dashboard", start, end, program],
    ...routeRead(() =>
      consumedApi.summaryRange(start, end, program || undefined, undefined, !program, true),
    ),
    enabled,
  });
  const history = useQuery(summaryQuery(range.start, range.end, valid));
  const singleDay = useQuery(summaryQuery(todayKey, todayKey, !includesToday));
  const todayQuery = includesToday ? history : singleDay;
  const todaySummary = todayQuery.data?.days.find(({ date }) => date === todayKey);
  const meals = [
    ...(todaySummary?.meals ?? []),
    ...(history.data?.days.flatMap(({ meals }) => meals ?? []) ?? []),
  ].map(({ meal }) => meal);
  const selectedMeal = meals.some((label) => mealValue(label) === meal) ? meal : "";
  const showTarget = !selectedMeal;
  const field = macroFields.find(({ key }) => key === macro) ?? macroFields[0];
  const rows =
    history.data?.days.map((day) => macroRow(day, macro, selectedMeal, field.unit)) ?? [];
  const programName = programs.data?.find(({ id }) => id === program)?.name;

  return (
    <Stack gap="4">
      <PageHeader
        title="Nutrition dashboard"
        action={
          <Flex gap="2" wrap="wrap">
            <Button asChild variant="outline">
              <Link to="/nutrition/planner">Meal Planner</Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/nutrition/foods">Food Bank</Link>
            </Button>
          </Flex>
        }
      />
      <Panel>
        <Flex gap="4" wrap="wrap" align="end">
          <FormField>
            Program targets
            <NativeSelect.Root maxW="xs">
              <NativeSelect.Field
                value={program}
                onChange={(event) => setProgram(event.target.value)}
              >
                <option value="">Automatic</option>
                {programs.data?.map(({ id, name }) => (
                  <option value={id} key={id}>
                    {name}
                  </option>
                ))}
              </NativeSelect.Field>
              <NativeSelect.Indicator />
            </NativeSelect.Root>
          </FormField>
          <MealSelect meals={meals} value={selectedMeal} onChange={setMeal} />
        </Flex>
        {programs.isError && (
          <Notice role="alert">{errorMessage(programs.error, "Unable to load programs.")}</Notice>
        )}
        <Text fontSize="sm" color="fg.muted">
          {programName
            ? `Targets use the current rules and date overrides for ${programName}.`
            : "Automatic targets use the current rules of the single active program for each date."}
          {selectedMeal && " Program targets apply to the full day."}
        </Text>
      </Panel>
      <Panel as="section">
        <Heading as="h2" size="md">
          Today
        </Heading>
        {todayQuery.isPending && <Text role="status">Loading today’s nutrition…</Text>}
        {todayQuery.isError && (
          <Notice role="alert">
            {errorMessage(todayQuery.error, "Unable to load today’s nutrition.")}
          </Notice>
        )}
        {todaySummary && (
          <SimpleGrid columns={{ base: 1, sm: 2, xl: 4 }} gap="3">
            {macroFields.map(({ key, label, unit }) => {
              const row = macroRow(todaySummary, key, selectedMeal, unit);
              return (
                <Stack key={key} borderWidth="1px" borderRadius="md" p="3" gap="1">
                  <Heading as="h3" size="sm">
                    {label}
                  </Heading>
                  <Text fontWeight="semibold">Eaten · {row.eatenLabel}</Text>
                  <Text fontSize="sm">Planned · {row.plannedLabel}</Text>
                  {showTarget && <Text fontSize="sm">Target · {row.targetLabel}</Text>}
                  {showTarget && row.difference !== "—" && (
                    <Text fontSize="sm">From target · {row.difference}</Text>
                  )}
                </Stack>
              );
            })}
          </SimpleGrid>
        )}
      </Panel>
      <Panel as="section">
        <Heading as="h2" size="md">
          Daily trends
        </Heading>
        <Flex gap="2" wrap="wrap">
          {[7, 30].map((days) => (
            <Button
              key={days}
              size="sm"
              variant="outline"
              onClick={() => setRange(presetRange(today, days))}
            >
              Last {days} days
            </Button>
          ))}
        </Flex>
        <Flex gap="4" wrap="wrap" align="end">
          <FormField>
            Start date
            <Input
              type="date"
              max="9999-12-31"
              value={range.start}
              onChange={(event) => setRange({ ...range, start: event.target.value })}
            />
          </FormField>
          <FormField>
            End date
            <Input
              type="date"
              max="9999-12-31"
              value={range.end}
              onChange={(event) => setRange({ ...range, end: event.target.value })}
            />
          </FormField>
          <FormField>
            Macro
            <NativeSelect.Root>
              <NativeSelect.Field
                value={macro}
                onChange={(event) => setMacro(event.target.value as Macro)}
              >
                {macroFields.map(({ key, label }) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </NativeSelect.Field>
              <NativeSelect.Indicator />
            </NativeSelect.Root>
          </FormField>
        </Flex>
        {!valid && <Notice role="status">Choose an ordered date range of up to 62 days.</Notice>}
        {valid && history.isPending && <Text role="status">Loading daily trends…</Text>}
        {valid && history.isError && (
          <Notice role="alert">
            {errorMessage(history.error, "Unable to load daily trends.")}
          </Notice>
        )}
        {valid && !!rows.length && (
          <>
            {rows.some(
              ({ eaten, planned, target }) => eaten !== null || planned !== null || target !== null,
            ) ? (
              <TrendChart rows={rows} unit={field.unit} showTarget={showTarget} />
            ) : (
              <Text color="fg.muted">No values to chart for this selection.</Text>
            )}
            <Table.ScrollArea>
              <Table.Root
                size="sm"
                striped
                aria-label={`Daily ${field.label.toLowerCase()} totals`}
              >
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeader>Date</Table.ColumnHeader>
                    <Table.ColumnHeader>Eaten</Table.ColumnHeader>
                    <Table.ColumnHeader>Planned</Table.ColumnHeader>
                    {showTarget && <Table.ColumnHeader>Target</Table.ColumnHeader>}
                    {showTarget && <Table.ColumnHeader>From target</Table.ColumnHeader>}
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {rows.map((row) => (
                    <Table.Row key={row.date}>
                      <Table.Cell whiteSpace="nowrap">
                        <time dateTime={row.date}>{fullDate(row.date)}</time>
                      </Table.Cell>
                      <Table.Cell>{row.eatenLabel}</Table.Cell>
                      <Table.Cell>{row.plannedLabel}</Table.Cell>
                      {showTarget && <Table.Cell>{row.targetLabel}</Table.Cell>}
                      {showTarget && <Table.Cell>{row.difference}</Table.Cell>}
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table.Root>
            </Table.ScrollArea>
          </>
        )}
      </Panel>
    </Stack>
  );
};

export const NutritionDashboardPage = () => {
  const session = useSession();
  return session.status === "signed-in" ? (
    <Dashboard key={session.ownerId} ownerId={session.ownerId} />
  ) : null;
};
