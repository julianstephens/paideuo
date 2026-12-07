import { Button, Flex, Grid, Input, NativeSelect, Stack, Text } from "@chakra-ui/react";
import { useState } from "react";
import { FormField, Notice } from "../../components/ui";
import {
  formatRangeOffset,
  parseRangeOffset,
  type ComponentRange,
  type ComponentRangeState,
  type RecordingBasis,
} from "./heart-rate-trace";

type DraftRange = { id: number; componentKey: string; start: string; end: string };

export type RangeAction = {
  action: "save" | "reset";
  basis: RecordingBasis;
  revision: string | null;
  ranges?: ComponentRange[];
};

const parseDraft = (draft: DraftRange[], duration: number): ComponentRange[] | null => {
  const result: ComponentRange[] = [];
  for (const row of draft) {
    const startOffsetMs = parseRangeOffset(row.start);
    const endOffsetMs = parseRangeOffset(row.end);
    if (
      !row.componentKey ||
      startOffsetMs === null ||
      endOffsetMs === null ||
      startOffsetMs < 0 ||
      endOffsetMs <= startOffsetMs ||
      endOffsetMs > duration
    )
      return null;
    result.push({ componentKey: row.componentKey, startOffsetMs, endOffsetMs });
  }
  result.sort((a, b) => a.startOffsetMs - b.startOffsetMs);
  return result.some((row, index) => index > 0 && row.startOffsetMs < result[index - 1].endOffsetMs)
    ? null
    : result;
};

export const HeartRateRangeEditor = ({
  state,
  seed,
  pending,
  error,
  onSave,
  onCancel,
}: {
  state: ComponentRangeState;
  seed: ComponentRange[];
  pending: boolean;
  error: string | null;
  onSave: (action: RangeAction) => void;
  onCancel: () => void;
}) => {
  // Keep the original revision while the draft is open so a background query cannot mask a conflict.
  const [original] = useState(() => ({
    basis: state.basis,
    revision: state.saved?.revision ?? null,
  }));
  const [draft, setDraft] = useState<DraftRange[]>(() =>
    seed.map(({ componentKey, startOffsetMs, endOffsetMs }, id) => ({
      id,
      componentKey,
      start: formatRangeOffset(startOffsetMs),
      end: formatRangeOffset(endOffsetMs),
    })),
  );
  const duration = original.basis.stoppedAt - original.basis.startedAt;
  const ranges = parseDraft(draft, duration);
  const update = (id: number, change: Partial<Omit<DraftRange, "id">>) =>
    setDraft((rows) => rows.map((row) => (row.id === id ? { ...row, ...change } : row)));
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (ranges && !pending) onSave({ ...original, action: "save", ranges });
      }}
    >
      <Stack gap="3">
        <Text fontSize="sm" color="fg.muted">
          Use elapsed minutes and seconds (m:ss). The recording ends at{" "}
          {formatRangeOffset(duration)}.
        </Text>
        {draft.map((row, index) => (
          <Stack key={row.id} borderTopWidth="1px" pt="2" gap="2">
            <FormField>
              Component for range {index + 1}
              <NativeSelect.Root size="sm" disabled={pending}>
                <NativeSelect.Field
                  value={row.componentKey}
                  onChange={(event) => update(row.id, { componentKey: event.target.value })}
                >
                  <option value="">Choose a component</option>
                  {state.components.map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.name}
                    </option>
                  ))}
                </NativeSelect.Field>
                <NativeSelect.Indicator />
              </NativeSelect.Root>
            </FormField>
            <Grid templateColumns="repeat(2, minmax(0, 1fr))" gap="2">
              <FormField>
                Start of range {index + 1}
                <Input
                  size="sm"
                  value={row.start}
                  disabled={pending}
                  onChange={(event) => update(row.id, { start: event.target.value })}
                />
              </FormField>
              <FormField>
                End of range {index + 1}
                <Input
                  size="sm"
                  value={row.end}
                  disabled={pending}
                  onChange={(event) => update(row.id, { end: event.target.value })}
                />
              </FormField>
            </Grid>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              alignSelf="start"
              disabled={pending}
              onClick={() => setDraft((rows) => rows.filter(({ id }) => id !== row.id))}
            >
              Remove range {index + 1}
            </Button>
          </Stack>
        ))}
        {!ranges && (
          <Text fontSize="sm">
            Choose a component and enter non-overlapping times inside the recording.
          </Text>
        )}
        {error && <Notice role="alert">{error}</Notice>}
        <Flex gap="2" wrap="wrap">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending || draft.length >= 1000}
            onClick={() =>
              setDraft((rows) => [
                ...rows,
                {
                  id: (rows.at(-1)?.id ?? -1) + 1,
                  componentKey: "",
                  start: rows.at(-1)?.end ?? "0:00",
                  end: "",
                },
              ])
            }
          >
            Add range
          </Button>
          <Button type="submit" size="sm" loading={pending} disabled={!ranges}>
            Save component ranges
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
        </Flex>
      </Stack>
    </form>
  );
};
