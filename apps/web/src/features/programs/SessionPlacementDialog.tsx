import {
  Box,
  Button,
  Dialog,
  Flex,
  Input,
  NativeSelect,
  Portal,
  Stack,
  Text,
} from "@chakra-ui/react";
import { useState } from "react";
import { FormField, Notice } from "../../components/ui";
import {
  clockMinutes,
  clockText,
  dayPolicy,
  planSessionPlacement,
  placementIssues,
  sessionPlacement,
  type PlacementInput,
} from "./programPlanningModel";
import type { EditBasis, EditScope } from "./structuralEditingModel";
import {
  civilOffset,
  microcycles,
  sourceDays,
  type CycleInstance,
  type StructuralModel,
} from "./structuralWorkspaceModel";
type Props = {
  model: StructuralModel;
  basis: EditBasis;
  cycle: CycleInstance;
  day: number;
  assignment: string;
  scope: EditScope;
  onClose: () => void;
  onApply: (m: StructuralModel, day: number) => void;
};
export const SessionPlacementDialog = ({
  model,
  basis,
  cycle,
  day,
  assignment,
  scope: initialScope,
  onClose,
  onApply,
}: Props) => {
  const days = sourceDays(model, cycle);
  const source = days.find((d) => d.index === day)!;
  const s = source.sessions.find((s) => s.key === assignment)!;
  const old = sessionPlacement(model, cycle.cycleKey, day, assignment);
  const [destination, setDestination] = useState(day);
  const [scope, setScope] = useState<EditScope>(initialScope);
  const initialPolicy = dayPolicy(model, cycle.cycleKey, day);
  const [timed, setTimed] = useState(!!initialPolicy?.windows.length);
  const [windowKey, setWindowKey] = useState(
    old?.windowKey ?? initialPolicy?.windows[0]?.key ?? "",
  );
  const [start, setStart] = useState(
    old?.startLocalTime ?? initialPolicy?.windows[0]?.startLocalTime ?? "",
  );
  const [duration, setDuration] = useState(
    String(
      old?.durationMinutes ??
        s.prescription.plannedDurationMax ??
        s.prescription.plannedDurationMin ??
        "",
    ),
  );
  const [flex, setFlex] = useState<"fixed" | "movable">(old?.flexibility ?? "fixed");
  const [location, setLocation] = useState(old?.location ?? "");
  const [equipment, setEquipment] = useState((old?.equipment ?? []).join(", "));
  const [spacing, setSpacing] = useState(old?.minSpacingMinutes?.toString() ?? "");
  const [preview, setPreview] = useState<ReturnType<typeof planSessionPlacement>>();
  const [error, setError] = useState("");
  const [confirmedIncomplete, setConfirmedIncomplete] = useState(false);
  const policy = dayPolicy(model, cycle.cycleKey, destination);
  const target = days.find((d) => d.index === destination)!;
  const rest = target.kind === "rest" || target.protectedRest;
  const window = policy?.windows.find((w) => w.key === windowKey);
  const date = (n: number) => civilOffset(basis.startLocalDate, cycle.startRelativeDay + n - 2);
  const repeats = microcycles(model).filter(
    (c) =>
      c.cycleKey === cycle.cycleKey &&
      sourceDays(model, c)
        .find((d) => d.index === day)
        ?.sessions.some((x) => x.key === assignment),
  );
  const used = target.sessions
    .filter((x) => destination !== day || x.key !== assignment)
    .reduce(
      (sum, x) =>
        sum +
        (sessionPlacement(model, cycle.cycleKey, destination, x.key)?.durationMinutes ??
          x.prescription.plannedDurationMax ??
          x.prescription.plannedDurationMin ??
          0),
      0,
    );
  const choose = (n: number) => {
    setDestination(n);
    setError("");
    setPreview(undefined);
    setConfirmedIncomplete(false);
    const p = dayPolicy(model, cycle.cycleKey, n),
      w = p?.windows[0];
    setTimed(!!w);
    setWindowKey(w?.key ?? "");
    setStart(w?.startLocalTime ?? "");
    setLocation("");
    setEquipment("");
  };
  const prepare = () => {
    try {
      if (rest) throw Error("Protected rest blocks this move. Choose a different day.");
      if (timed && !duration) throw Error("Enter a reserved duration.");
      const input: PlacementInput | null = timed
        ? {
            windowKey,
            startLocalTime: start,
            durationMinutes: Number(duration),
            flexibility: flex,
            ...(location.trim() ? { location: location.trim() } : {}),
            ...(equipment.trim()
              ? {
                  equipment: [
                    ...new Set(
                      equipment
                        .split(",")
                        .map((v) => v.trim())
                        .filter(Boolean),
                    ),
                  ],
                }
              : {}),
            ...(spacing !== "" ? { minSpacingMinutes: Number(spacing) } : {}),
          }
        : null;
      setPreview(
        planSessionPlacement(model, basis, {
          instance: cycle.key,
          day,
          assignment,
          destination,
          scope,
          placement: input,
        }),
      );
      setConfirmedIncomplete(false);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not preview placement.");
    }
  };
  const previousIssues = [...new Set([day, destination])].flatMap((index) =>
    placementIssues(model, basis, cycle.cycleKey, index),
  );
  const blocking =
    preview?.issues.filter(
      (i) =>
        i.code !== "missing_session_placement" &&
        !previousIssues.some(
          (p) => p.code === i.code && p.date === i.date && p.message === i.message,
        ),
    ) ?? [];
  return (
    <Dialog.Root
      open
      onOpenChange={(e) => {
        if (!e.open) onClose();
      }}
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content maxW={{ base: "calc(100vw - 24px)", md: "540px" }}>
            <Dialog.Header>
              <Dialog.Title>
                {preview
                  ? "Placement impact"
                  : rest
                    ? "Placement unavailable"
                    : "Place " + s.prescription.title}
              </Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap="3">
                <Text fontSize="sm" color="fg.muted">
                  {s.prescription.title} · Day {day} · {date(day)}
                  {old ? " · " + old.startLocalTime : ""}
                </Text>
                {preview ? (
                  <>
                    <Notice>
                      {preview.dates.length} affected assignment(s) · {preview.dates.join(", ")}.
                      Existing publication and historical results are unchanged.
                    </Notice>
                    <Text fontWeight="medium">
                      {timed
                        ? "Day " +
                          destination +
                          " · " +
                          start +
                          "–" +
                          clockText(clockMinutes(start) + Number(duration)) +
                          " · " +
                          duration +
                          " min reserved"
                        : "Day " + destination + " · No explicit time reserved"}
                    </Text>
                    {preview.issues.length ? (
                      <>
                        <Text fontWeight="medium">
                          {blocking.length ? "Placement conflicts" : "Incomplete placements"}
                        </Text>
                        {preview.issues.slice(0, 12).map((p, n) => (
                          <Notice
                            role={p.code === "missing_session_placement" ? undefined : "alert"}
                            key={n}
                          >
                            {p.date} · {p.message}
                          </Notice>
                        ))}
                        {preview.issues.length > 12 && (
                          <Text fontSize="sm">{preview.issues.length - 12} more issues.</Text>
                        )}
                        {!blocking.length && (
                          <label>
                            <input
                              type="checkbox"
                              checked={confirmedIncomplete}
                              onChange={(e) => setConfirmedIncomplete(e.target.checked)}
                            />{" "}
                            Keep incomplete draft; resolve remaining placement issues before
                            publication.
                          </label>
                        )}
                      </>
                    ) : (
                      <Text fontSize="sm">No explicit placement conflicts found.</Text>
                    )}
                  </>
                ) : (
                  <>
                    <FormField>
                      Move to relative day
                      <NativeSelect.Root>
                        <NativeSelect.Field
                          value={destination}
                          onChange={(e) => choose(Number(e.target.value))}
                        >
                          {days.map((d) => (
                            <option key={d.index} value={d.index}>
                              Day {d.index} · {date(d.index)} ·{" "}
                              {d.protectedRest
                                ? "Protected rest"
                                : d.kind === "rest"
                                  ? "Rest"
                                  : dayPolicy(model, cycle.cycleKey, d.index)?.flexibility ===
                                      "movable"
                                    ? "Flexible"
                                    : "Training"}
                            </option>
                          ))}
                        </NativeSelect.Field>
                        <NativeSelect.Indicator />
                      </NativeSelect.Root>
                    </FormField>
                    {rest ? (
                      <>
                        <Notice role="alert">
                          Protected rest or rest blocks this move. Training cannot be placed here.
                          Changing day type is a separate explicit decision.
                        </Notice>
                        <Text fontWeight="medium">Choose a different placement</Text>
                        {days
                          .filter((d) => d.kind !== "rest" && !d.protectedRest)
                          .slice(0, 10)
                          .map((d) => (
                            <Button
                              key={d.index}
                              variant="outline"
                              size="sm"
                              onClick={() => choose(d.index)}
                            >
                              Day {d.index} · {date(d.index)} ·{" "}
                              {d.sessions.reduce(
                                (n, s) => n + (s.prescription.plannedDurationMin ?? 0),
                                0,
                              )}{" "}
                              min planned
                            </Button>
                          ))}
                      </>
                    ) : (
                      <>
                        <Text fontSize="sm">
                          {used} min already planned or reserved
                          {policy?.maxDurationMinutes !== undefined
                            ? " of " + policy.maxDurationMinutes + " min daily budget"
                            : ""}
                          .
                        </Text>
                        {policy?.windows.length ? (
                          <label>
                            <input
                              type="checkbox"
                              checked={timed}
                              onChange={(e) => setTimed(e.target.checked)}
                            />{" "}
                            Reserve a time within an availability window
                          </label>
                        ) : (
                          <Notice>
                            No availability window for this day. Set day availability before
                            reserving a time. You may retain or move an untimed assignment.
                          </Notice>
                        )}
                        {timed && policy?.windows.length !== 0 && (
                          <>
                            <FormField>
                              Time window
                              <NativeSelect.Root>
                                <NativeSelect.Field
                                  value={windowKey}
                                  onChange={(e) => {
                                    setWindowKey(e.target.value);
                                    const w = policy?.windows.find((w) => w.key === e.target.value);
                                    setStart(w?.startLocalTime ?? "");
                                    setLocation("");
                                    setEquipment("");
                                  }}
                                >
                                  <option value="">Choose window</option>
                                  {(policy?.windows ?? []).map((w) => (
                                    <option key={w.key} value={w.key}>
                                      {w.startLocalTime}–{w.endLocalTime}
                                      {w.location ? " · " + w.location : ""}
                                    </option>
                                  ))}
                                </NativeSelect.Field>
                                <NativeSelect.Indicator />
                              </NativeSelect.Root>
                            </FormField>
                            <Flex gap="2">
                              <Box flex="1" minW="0">
                                <FormField>
                                  Start time
                                  <Input
                                    value={start}
                                    onChange={(e) => setStart(e.target.value)}
                                    placeholder="07:00"
                                  />
                                </FormField>
                              </Box>
                              <Box flex="1" minW="0">
                                <FormField>
                                  Reserved minutes
                                  <Input
                                    type="number"
                                    min={1}
                                    max={1440}
                                    value={duration}
                                    onChange={(e) => setDuration(e.target.value)}
                                  />
                                </FormField>
                              </Box>
                            </Flex>
                            <FormField>
                              Placement
                              <NativeSelect.Root>
                                <NativeSelect.Field
                                  value={flex}
                                  onChange={(e) => setFlex(e.target.value as "fixed" | "movable")}
                                >
                                  <option value="fixed">Fixed</option>
                                  <option value="movable">Flexible within availability</option>
                                </NativeSelect.Field>
                                <NativeSelect.Indicator />
                              </NativeSelect.Root>
                            </FormField>
                            <FormField>
                              Required location
                              <Input
                                value={location}
                                placeholder={window?.location ?? "Any location"}
                                onChange={(e) => setLocation(e.target.value)}
                              />
                            </FormField>
                            <FormField>
                              Required equipment (comma-separated)
                              <Input
                                value={equipment}
                                placeholder={(window?.equipment ?? []).join(", ")}
                                onChange={(e) => setEquipment(e.target.value)}
                              />
                            </FormField>
                            <FormField>
                              Minimum spacing from adjacent sessions (min)
                              <Input
                                type="number"
                                min={0}
                                max={1440}
                                value={spacing}
                                onChange={(e) => setSpacing(e.target.value)}
                              />
                            </FormField>
                            <Text fontSize="sm">
                              Session order follows start times. The prescription and its required
                              targets remain unchanged.
                            </Text>
                          </>
                        )}
                        <FormField>
                          Apply placement to
                          <NativeSelect.Root>
                            <NativeSelect.Field
                              value={scope}
                              onChange={(e) => setScope(e.target.value as EditScope)}
                            >
                              <option value="pattern">
                                Shared assignment · {repeats.length} occurrences
                              </option>
                              <option value="instance">Only this cycle</option>
                            </NativeSelect.Field>
                            <NativeSelect.Indicator />
                          </NativeSelect.Root>
                        </FormField>
                        {!timed && old && (
                          <Notice>
                            Applying removes the explicit reserved time for the selected scope,
                            retaining the prescription.
                          </Notice>
                        )}
                        {scope === "instance" && repeats.length > 1 && (
                          <Notice>
                            Creates a cycle-specific assignment selector; other repeats retain their
                            original placement.
                          </Notice>
                        )}
                      </>
                    )}
                  </>
                )}
                {error && <Notice role="alert">{error}</Notice>}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <Button variant="outline" onClick={preview ? () => setPreview(undefined) : onClose}>
                {preview ? "Back" : "Cancel"}
              </Button>
              <Button
                colorPalette="teal"
                disabled={
                  rest ||
                  (!!preview &&
                    (blocking.length > 0 || (preview.issues.length > 0 && !confirmedIncomplete)))
                }
                onClick={preview ? () => onApply(preview.model, destination) : prepare}
              >
                {preview ? "Apply to draft" : "Preview placement"}
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
};
