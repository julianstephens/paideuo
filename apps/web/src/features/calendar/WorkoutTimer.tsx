import { Button, Flex, NativeSelect, Stack, Text } from "@chakra-ui/react";
import { useCallback, useEffect, useState } from "react";
import { Disclosure, FormField, Notice } from "../../components/ui";
import type { PrescriptionComponent } from "../prescriptions/components";

type SectionTarget =
  | { kind: "component"; key: string }
  | { kind: "routine"; id: string; round: number };

type TimedSection = {
  target: SectionTarget;
  label: string;
  startedAt: number;
  stoppedAt: number;
};

export type WorkoutTiming = {
  startedAt: number;
  stoppedAt: number;
  sections: TimedSection[];
};

type TimerDraft = Omit<WorkoutTiming, "stoppedAt"> & {
  stoppedAt: number | null;
  autoStopped?: boolean;
  activeSection?: Omit<TimedSection, "stoppedAt">;
};

const maxWorkoutHours = 6;
const maxWorkoutMs = maxWorkoutHours * 60 * 60 * 1000;

const stopExpiredTimer = (draft: TimerDraft, now: number): TimerDraft => {
  const stoppedAt = draft.startedAt + maxWorkoutMs;
  if (draft.stoppedAt !== null || now < stoppedAt) return draft;

  const sections = draft.activeSection
    ? [...draft.sections, { ...draft.activeSection, stoppedAt }]
    : draft.sections;
  return {
    startedAt: draft.startedAt,
    stoppedAt,
    sections: sections
      .filter((section) => section.startedAt <= stoppedAt)
      .map((section) => ({ ...section, stoppedAt: Math.min(section.stoppedAt, stoppedAt) })),
    autoStopped: true,
  };
};

const maxSections = 1000;
export const timerDraftKey = (ownerId: string, sessionId: string) =>
  `paideuo-workout-timer:${ownerId}:${sessionId}`;

const readTimerDraft = (key: string): TimerDraft | null => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") as TimerDraft | null;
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

export const useWorkoutTimer = (key: string) => {
  const [draft, setDraft] = useState(() => readTimerDraft(key));
  const [storageError, setStorageError] = useState(false);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setDraft(readTimerDraft(key));
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);

  const update = useCallback(
    (next: TimerDraft | null) => {
      setDraft(next);
      try {
        if (next) localStorage.setItem(key, JSON.stringify(next));
        else localStorage.removeItem(key);
        setStorageError(false);
      } catch {
        setStorageError(true);
      }
    },
    [key],
  );

  useEffect(() => {
    if (!draft || draft.stoppedAt !== null) return;
    const stopIfExpired = () => {
      const now = Date.now();
      const stopped = stopExpiredTimer(draft, now);
      if (stopped !== draft) {
        update(stopped);
        return;
      }
      timeout = window.setTimeout(stopIfExpired, draft.startedAt + maxWorkoutMs - now);
    };
    let timeout: number | undefined;
    stopIfExpired();
    return () => window.clearTimeout(timeout);
  }, [draft, update]);

  const timing: WorkoutTiming | undefined =
    draft && draft.stoppedAt !== null
      ? { startedAt: draft.startedAt, stoppedAt: draft.stoppedAt, sections: draft.sections }
      : undefined;

  return { draft, timing, storageError, update };
};

const elapsed = (startedAt: number, stoppedAt: number) => {
  const seconds = Math.floor(Math.max(0, stoppedAt - startedAt) / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((unit) => String(unit).padStart(2, "0"))
    .join(":");
};

const sectionOptions = (components: PrescriptionComponent[]) => {
  const options = new Map<string, Pick<TimedSection, "target" | "label">>();
  for (const { key, name, routine } of components) {
    if (routine) {
      const target: SectionTarget = { kind: "routine", id: routine.id, round: routine.round };
      options.set(JSON.stringify(target), {
        target,
        label: `${routine.name} · Round ${routine.round}`,
      });
    }
    if (key) {
      const target: SectionTarget = { kind: "component", key };
      const label = routine ? `${name} · ${routine.name}, round ${routine.round}` : name;
      options.set(JSON.stringify(target), { target, label });
    }
  }
  return options;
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
  <Disclosure label={`Workout timer · ${elapsed(timing.startedAt, timing.stoppedAt)}`}>
    <Stack gap="2">
      <Text>Started {new Date(timing.startedAt).toLocaleString()}</Text>
      <Text>Stopped {new Date(timing.stoppedAt).toLocaleString()}</Text>
      {timing.sections.length > 0 && <SectionList sections={timing.sections} />}
    </Stack>
  </Disclosure>
);

export const WorkoutTimer = ({
  timer,
  components,
  disabled,
  onDiscard,
}: {
  timer: ReturnType<typeof useWorkoutTimer>;
  components: PrescriptionComponent[];
  disabled: boolean;
  onDiscard: () => void;
}) => {
  const { draft, storageError, update } = timer;
  const [selected, setSelected] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [now, setNow] = useState(Date.now);
  const running = draft?.stoppedAt === null;

  useEffect(() => {
    if (!running) return;
    const interval = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(interval);
  }, [running]);

  if (!draft) {
    return (
      <Button
        type="button"
        variant="outline"
        alignSelf="start"
        disabled={disabled}
        onClick={() => {
          const startedAt = Date.now();
          setNow(startedAt);
          update({ startedAt, stoppedAt: null, sections: [] });
        }}
      >
        Start workout timer
      </Button>
    );
  }

  const changeSection = (action: "start" | "end" | "stop") => {
    if (!running) return;
    const now = Date.now();
    const expired = stopExpiredTimer(draft, now);
    if (expired !== draft) {
      update(expired);
      return;
    }
    const option = sectionOptions(components).get(selected);
    if (
      action === "start" &&
      (!option || draft.sections.length + Number(Boolean(draft.activeSection)) >= maxSections)
    )
      return;
    const timestamp = Math.max(
      now,
      draft.activeSection?.startedAt ?? draft.sections.at(-1)?.stoppedAt ?? draft.startedAt,
    );
    const sections = draft.activeSection
      ? [...draft.sections, { ...draft.activeSection, stoppedAt: timestamp }]
      : draft.sections;
    setNow(timestamp);
    update({
      startedAt: draft.startedAt,
      stoppedAt: action === "stop" ? timestamp : null,
      sections,
      ...(action === "start" && option
        ? { activeSection: { ...option, startedAt: timestamp } }
        : {}),
    });
  };

  const options = running ? sectionOptions(components) : undefined;
  const sectionLimit = draft.sections.length + Number(Boolean(draft.activeSection)) >= maxSections;

  return (
    <Stack gap="2" borderWidth="1px" borderRadius="md" p="3">
      <Text fontWeight="semibold">
        {running ? "Workout timer" : "Workout time"} ·{" "}
        {elapsed(draft.startedAt, draft.stoppedAt ?? now)}
      </Text>
      {draft.autoStopped && <Text>Timer stopped automatically after {maxWorkoutHours} hours.</Text>}
      {storageError && (
        <Notice role="alert">
          Browser storage is unavailable. Keep this workout open to retain the timer.
        </Notice>
      )}
      {draft.activeSection && (
        <Text>
          {draft.activeSection.label} · {elapsed(draft.activeSection.startedAt, now)}
        </Text>
      )}
      {options && options.size > 0 && (
        <FormField>
          Timed section
          <NativeSelect.Root disabled={disabled || sectionLimit}>
            <NativeSelect.Field
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="">Choose a component or routine round</option>
              {[...options].map(([id, { label }]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        </FormField>
      )}
      {draft.sections.length > 0 && <SectionList sections={draft.sections} />}
      <Flex gap="2" wrap="wrap">
        {options && options.size > 0 && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || sectionLimit || !options.has(selected)}
            onClick={() => changeSection("start")}
          >
            Start section
          </Button>
        )}
        {running && draft.activeSection && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => changeSection("end")}
          >
            End section
          </Button>
        )}
        {running && (
          <Button type="button" size="sm" disabled={disabled} onClick={() => changeSection("stop")}>
            Stop workout timer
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
                update(null);
                setConfirmDiscard(false);
                onDiscard();
              }}
            >
              Confirm discard
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => setConfirmDiscard(false)}
            >
              Keep timer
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
            Discard timer
          </Button>
        )}
      </Flex>
    </Stack>
  );
};
