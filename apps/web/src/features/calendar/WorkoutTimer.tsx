import { Button, Flex, Stack, Text } from "@chakra-ui/react";
import { useEffect, useState } from "react";
import { Disclosure, Notice } from "../../components/ui";
import type { components } from "../../../../../packages/contracts/generated/api";

export type WorkoutTiming = components["schemas"]["WorkoutTiming"];
type TimedSection = components["schemas"]["TimedSection"];

type TimerDraft = Omit<WorkoutTiming, "stoppedAt"> & {
  stoppedAt: number | null;
  autoStopped?: boolean;
  activeSection?: Omit<TimedSection, "stoppedAt">;
};

const maxWorkoutHours = 6;
const maxWorkoutMs = maxWorkoutHours * 60 * 60 * 1000;

export const timerDraftKey = (ownerId: string, sessionId: string) =>
  `paideuo-workout-timer:${ownerId}:${sessionId}`;

const readTimerDraft = (key: string | undefined): TimerDraft | null => {
  try {
    return key ? (JSON.parse(localStorage.getItem(key) ?? "null") as TimerDraft | null) : null;
  } catch {
    return null;
  }
};

export const hasTimerDraft = (key: string) => Boolean(readTimerDraft(key));

export const clearTimerDraft = (key: string) => {
  try {
    localStorage.removeItem(key);
  } catch {
    // Storage may be unavailable.
  }
};

export const useLegacyWorkoutTiming = (key?: string) => {
  const [storedDraft, setDraft] = useState(() => readTimerDraft(key));
  const [storageError, setStorageError] = useState(false);
  const draft = key ? storedDraft : null;

  useEffect(() => {
    if (!key) return;
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setDraft(readTimerDraft(key));
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);

  const update = (next: TimerDraft | null) => {
    if (!key) return;
    setDraft(next);
    try {
      if (next) localStorage.setItem(key, JSON.stringify(next));
      else localStorage.removeItem(key);
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  };

  const stop = () => {
    if (draft?.stoppedAt !== null) return;
    const { startedAt, activeSection } = draft;
    const now = Date.now();
    const limit = startedAt + maxWorkoutMs;
    const stoppedAt = Math.min(
      limit,
      Math.max(now, activeSection?.startedAt ?? draft.sections.at(-1)?.stoppedAt ?? startedAt),
    );
    const sections = draft.sections
      .filter((section) => section.startedAt <= stoppedAt)
      .map((section) => ({ ...section, stoppedAt: Math.min(section.stoppedAt, stoppedAt) }));
    if (activeSection && activeSection.startedAt <= stoppedAt) {
      sections.push({ ...activeSection, stoppedAt });
    }
    update({ startedAt, stoppedAt, sections, autoStopped: now >= limit });
  };

  const timing: WorkoutTiming | undefined =
    draft && draft.stoppedAt !== null
      ? { startedAt: draft.startedAt, stoppedAt: draft.stoppedAt, sections: draft.sections }
      : undefined;

  return { draft, timing, storageError, stop, discard: () => update(null) };
};

const elapsed = (startedAt: number, stoppedAt: number) => {
  const seconds = Math.floor(Math.max(0, stoppedAt - startedAt) / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((unit) => String(unit).padStart(2, "0"))
    .join(":");
};

const SectionList = ({ sections }: { sections: TimedSection[] }) => (
  <Stack as="ol" gap="1" ps="5" listStyleType="decimal">
    {sections.map(({ label, startedAt, stoppedAt }, index) => (
      <Text as="li" key={index}>
        {label} · {elapsed(startedAt, stoppedAt)}
      </Text>
    ))}
  </Stack>
);

export const SavedWorkoutTiming = ({ timing }: { timing: WorkoutTiming }) => (
  <Disclosure label={`Saved workout timing · ${elapsed(timing.startedAt, timing.stoppedAt)}`}>
    <Stack gap="2">
      <Text>Started {new Date(timing.startedAt).toLocaleString()}</Text>
      <Text>Stopped {new Date(timing.stoppedAt).toLocaleString()}</Text>
      {timing.sections.length > 0 && <SectionList sections={timing.sections} />}
    </Stack>
  </Disclosure>
);

export const LegacyWorkoutTiming = ({
  timer,
  disabled,
}: {
  timer: ReturnType<typeof useLegacyWorkoutTiming>;
  disabled: boolean;
}) => {
  const { draft, timing, storageError, stop, discard } = timer;
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  if (!draft) {
    return storageError ? (
      <Notice role="alert">Unable to update the browser timing draft.</Notice>
    ) : null;
  }

  return (
    <Stack gap="2" borderWidth="1px" borderRadius="md" p="3">
      <Text fontWeight="semibold">Existing browser timing draft</Text>
      {timing ? (
        <SavedWorkoutTiming timing={timing} />
      ) : (
        <Text fontSize="sm">
          This draft is still open. End it to use the recorded timing, or discard timing and enter
          the duration manually.
        </Text>
      )}
      {draft.autoStopped && <Text>Workout timing was capped at {maxWorkoutHours} hours.</Text>}
      {storageError && (
        <Notice role="alert">
          Unable to update the browser timing draft. Keep this form open.
        </Notice>
      )}
      <Flex gap="2" wrap="wrap">
        {!timing && (
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={stop}>
            End old timer
          </Button>
        )}
        {confirmDiscard ? (
          <>
            <Button
              type="button"
              size="sm"
              colorPalette="red"
              disabled={disabled}
              onClick={() => {
                discard();
                setConfirmDiscard(false);
              }}
            >
              Confirm discard timing
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => setConfirmDiscard(false)}
            >
              Keep timing
            </Button>
          </>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => setConfirmDiscard(true)}
          >
            Discard timing
          </Button>
        )}
      </Flex>
    </Stack>
  );
};
