import { Button, Flex, Input, Stack, Text } from "@chakra-ui/react";
import { useMutation } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useState } from "react";
import { FormField, Notice } from "../../components/ui";
import { apiRequest, errorMessage } from "../../lib/api/request";

const civilDate = (date: Date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");

const initialRange = () => {
  const today = new Date();
  const start = new Date(today);
  start.setDate(start.getDate() - 6);
  return { startDate: civilDate(start), endDate: civilDate(today) };
};

type Counts = { created: number; updated: number; unchanged: number; skipped: number };

export const GoogleHealthExerciseSync = ({ endpoint }: { endpoint: string }) => {
  const [range, setRange] = useState(initialRange);
  const sync = useMutation({
    mutationFn: (dates: typeof range) =>
      apiRequest<Counts>(endpoint + "/exercises/sync", "POST", dates),
  });
  const days = (Date.parse(range.endDate) - Date.parse(range.startDate)) / 86400000 + 1;
  const valid = days > 0 && days <= 7;
  const counts = sync.data;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && !sync.isPending) sync.mutate(range);
      }}
    >
      <Stack gap="2" align="start">
        <Flex gap="2" wrap="wrap">
          <FormField>
            Exercise start date
            <Input
              type="date"
              required
              value={range.startDate}
              onChange={(event) => setRange({ ...range, startDate: event.target.value })}
            />
          </FormField>
          <FormField>
            Exercise end date
            <Input
              type="date"
              required
              value={range.endDate}
              onChange={(event) => setRange({ ...range, endDate: event.target.value })}
            />
          </FormField>
        </Flex>
        {!valid && <Text fontSize="sm">Choose a date range of up to seven days.</Text>}
        <Button
          type="submit"
          variant="outline"
          size="sm"
          loading={sync.isPending}
          disabled={!valid}
        >
          Sync Google Health exercises
        </Button>
        {sync.isError && (
          <Notice role="alert">
            {sync.error instanceof ClientResponseError &&
            sync.error.status === 502 &&
            sync.error.response.message
              ? sync.error.response.message
              : errorMessage(sync.error, "Unable to sync Google Health exercises. Try again.")}
          </Notice>
        )}
        {counts && (
          <Text role="status" fontSize="sm">
            {Object.values(counts).some(Boolean)
              ? `${counts.created} added · ${counts.updated} updated · ${counts.unchanged} unchanged · ${counts.skipped} skipped`
              : "Google Health returned no exercises for these dates."}
          </Text>
        )}
      </Stack>
    </form>
  );
};
