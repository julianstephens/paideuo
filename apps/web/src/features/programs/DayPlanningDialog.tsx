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
  Textarea,
} from "@chakra-ui/react";
import { useRef, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { FormField, Notice } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { editStructuralModel, type EditBasis, type EditScope } from "./structuralEditingModel";
import { clockMinutes, dayPolicy, placementIssues, saveDayPolicy } from "./programPlanningModel";
import {
  microcycles,
  sourceDays,
  type CycleInstance,
  type DayPolicy,
  type PlanningVersionRef,
  type PlanningWindow,
  type StructuralModel,
} from "./structuralWorkspaceModel";
type Recovery = {
  kind: "recoveryProtocol";
  key: string;
  version: number;
  contentHash: string;
  payload: {
    title: string;
    purpose: string;
    status: "active" | "archived";
    activities: { title: string; durationMinutes?: number; instructions?: string }[];
    assessments: string[];
  };
};
type Library = { recoveryProtocol: { key: string; latest: Recovery; versions: Recovery[] }[] };
const endpoint = "/api/paideuo/v2/planning-workspace";
const ref = (v: Recovery): PlanningVersionRef => ({
  key: v.key,
  version: v.version,
  contentHash: v.contentHash,
});
const refKey = (v: PlanningVersionRef) => v.key + ":" + v.version + ":" + v.contentHash;
const valid = (v: Recovery) =>
  v?.kind === "recoveryProtocol" &&
  typeof v.key === "string" &&
  Number.isSafeInteger(v.version) &&
  /^[a-f0-9]{64}$/.test(v.contentHash) &&
  typeof v.payload?.title === "string" &&
  Array.isArray(v.payload.activities);
const parseList = (v: string) => [
  ...new Set(
    v
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];
type Props = {
  model: StructuralModel;
  basis: EditBasis;
  cycle: CycleInstance;
  day: number;
  canPattern: boolean;
  scope: EditScope;
  onClose: () => void;
  onApply: (m: StructuralModel) => void;
};
export const DayPlanningDialog = ({
  model,
  basis,
  cycle,
  day,
  canPattern,
  scope: initialScope,
  onClose,
  onApply,
}: Props) => {
  const d = sourceDays(model, cycle).find((d) => d.index === day)!;
  const prior = dayPolicy(model, cycle.cycleKey, day);
  const repeats = microcycles(model).filter((c) => c.cycleKey === cycle.cycleKey);
  const [kind, setKind] = useState(
    d.protectedRest
      ? "protected"
      : d.kind === "mixed"
        ? "mixed"
        : d.kind === "rest"
          ? "rest"
          : "training",
  );
  const [scope, setScope] = useState<EditScope>(
    canPattern ? (prior && repeats.length > 1 ? "pattern" : initialScope) : "instance",
  );
  const [enabled, setEnabled] = useState(!!prior);
  const [flex, setFlex] = useState<"fixed" | "movable">(prior?.flexibility ?? "fixed");
  const [budget, setBudget] = useState(prior?.maxDurationMinutes?.toString() ?? "");
  const [windows, setWindows] = useState<PlanningWindow[]>(() =>
    structuredClone(prior?.windows ?? []),
  );
  const [equipmentEntries, setEquipmentEntries] = useState<Record<string, string>>(() =>
    Object.fromEntries((prior?.windows ?? []).map((w) => [w.key, (w.equipment ?? []).join(", ")])),
  );
  const [recovery, setRecovery] = useState<PlanningVersionRef | undefined>(prior?.recoveryProtocol);
  const [createRecovery, setCreateRecovery] = useState(false);
  const [title, setTitle] = useState("");
  const [purpose, setPurpose] = useState("");
  const [activities, setActivities] = useState([{ title: "", duration: "", instructions: "" }]);
  const [assessments, setAssessments] = useState("");
  const [created, setCreated] = useState<Recovery>();
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{
    model: StructuralModel;
    cycleKey: string;
    issues: ReturnType<typeof placementIssues>;
  }>();
  const library = useQuery({
    queryKey: ["planning-library", model.programKey],
    queryFn: () => apiRequest<Library>(endpoint, "GET"),
    enabled: enabled && ["rest", "mixed", "protected"].includes(kind),
    retry: false,
  });
  const versions = (library.data?.recoveryProtocol ?? [])
    .flatMap((x) => x.versions ?? [])
    .filter(valid);
  const active = (library.data?.recoveryProtocol ?? [])
    .map((x) => x.latest)
    .filter((v) => valid(v) && v.payload.status === "active");
  const choices = [
    ...new Map(
      [
        ...active,
        ...(created ? [created] : []),
        ...versions.filter((v) => recovery && refKey(v) === refKey(recovery)),
      ].map((v) => [refKey(v), v]),
    ).values(),
  ];
  const operation = useRef<{ payload: string; key: string; operationId: string } | undefined>(
    undefined,
  );
  const mutation = useMutation({
    retry: false,
    mutationFn: async () => {
      const payload = {
        title: title.trim(),
        purpose: purpose.trim(),
        status: "active",
        activities: activities.map((v) => ({
          title: v.title.trim(),
          ...(v.duration ? { durationMinutes: Number(v.duration) } : {}),
          ...(v.instructions.trim() ? { instructions: v.instructions.trim() } : {}),
        })),
        assessments: parseList(assessments),
      };
      if (
        !payload.title ||
        !payload.purpose ||
        !payload.activities.length ||
        payload.activities.some(
          (a) =>
            !a.title ||
            (a.durationMinutes !== undefined &&
              (!Number.isSafeInteger(a.durationMinutes) ||
                a.durationMinutes < 1 ||
                a.durationMinutes > 1440)),
        )
      )
        throw Error("Enter a protocol title, purpose and valid recovery activities.");
      const encoded = JSON.stringify(payload);
      if (operation.current?.payload !== encoded)
        operation.current = {
          payload: encoded,
          key: "recovery-" + crypto.randomUUID(),
          operationId: "recovery-save-" + crypto.randomUUID(),
        };
      const r = await apiRequest<Recovery>(endpoint + "/save", "POST", {
        kind: "recoveryProtocol",
        key: operation.current.key,
        expectedVersion: 0,
        operationId: operation.current.operationId,
        payload,
      });
      if (
        !valid(r) ||
        r.key !== operation.current.key ||
        r.version !== 1 ||
        r.payload.title !== payload.title
      )
        throw Error("Could not verify the saved recovery version.");
      return r;
    },
    onSuccess: (r) => {
      setCreated(r);
      setRecovery(ref(r));
      setCreateRecovery(false);
      setError("");
      void library.refetch();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Unable to save recovery protocol."),
  });
  const patchWindow = (key: string, patch: Partial<PlanningWindow>) =>
    setWindows((ws) => ws.map((w) => (w.key === key ? { ...w, ...patch } : w)));
  const prepare = () => {
    try {
      let next = model;
      const type = kind === "protected" ? "rest" : (kind as "training" | "mixed" | "rest");
      const protectedRest = kind === "protected";
      // Day type and policy form one explicit working-copy change. Clear a
      // previously selected protocol only if the user explicitly deselected it.
      if (recovery && type === "training" && enabled)
        throw Error("Remove the recovery protocol or choose a rest/mixed day.");
      if (scope === "instance" && repeats.length > 1 && prior)
        throw Error(
          "Existing shared availability or recovery metadata cannot be separated implicitly; edit the shared day or create an independent pattern first.",
        );
      if (
        prior &&
        scope === "pattern" &&
        ((prior.recoveryProtocol && type === "training") ||
          (protectedRest && prior.flexibility !== "fixed"))
      ) {
        const pre = {
          ...prior,
          flexibility: protectedRest ? ("fixed" as const) : prior.flexibility,
        };
        if (type === "training") delete pre.recoveryProtocol;
        next = saveDayPolicy(next, basis, cycle.key, pre, day);
      }
      if (
        (scope === "instance" && repeats.length > 1) ||
        d.kind !== type ||
        d.protectedRest !== protectedRest
      ) {
        next = editStructuralModel(next, basis, {
          kind: "dayKind",
          instance: cycle.key,
          days: [day],
          dayKind: type,
          protectedRest,
          scope,
        });
      }
      const updated = microcycles(next).find((i) => i.key === cycle.key)!;
      if (enabled || prior) {
        const policy: DayPolicy | null = enabled
          ? {
              cycleKey: updated.cycleKey,
              dayIndex: day,
              flexibility: protectedRest ? "fixed" : flex,
              windows: windows.map((w) => ({
                ...w,
                ...(Object.hasOwn(equipmentEntries, w.key)
                  ? { equipment: parseList(equipmentEntries[w.key]) }
                  : {}),
              })),
              ...(budget !== "" ? { maxDurationMinutes: Number(budget) } : {}),
              ...(recovery ? { recoveryProtocol: recovery } : {}),
            }
          : null;
        next = saveDayPolicy(next, basis, cycle.key, policy, day);
      }
      setPreview({
        model: next,
        cycleKey: updated.cycleKey,
        issues: placementIssues(next, basis, updated.cycleKey, day),
      });
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to preview day settings.");
    }
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(e) => {
        if (!e.open && !mutation.isPending) onClose();
      }}
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content maxW={{ base: "calc(100vw - 24px)", md: "600px" }}>
            <Dialog.Header>
              <Dialog.Title>
                {preview ? "Preview day changes" : "Day " + day + " settings"}
              </Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap="3">
                {preview ? (
                  <>
                    <Notice>
                      {
                        microcycles(preview.model).filter((c) => c.cycleKey === preview.cycleKey)
                          .length
                      }{" "}
                      pattern occurrence(s) affected. Published execution and evidence are
                      unchanged.
                    </Notice>
                    {preview.issues.length > 0 ? (
                      <>
                        <Text fontWeight="medium">
                          Placement issues to resolve before publication
                        </Text>
                        {preview.issues.slice(0, 12).map((i, n) => (
                          <Notice key={n}>
                            {i.date} · {i.message}
                          </Notice>
                        ))}
                        {preview.issues.length > 12 && (
                          <Text fontSize="sm">{preview.issues.length - 12} more issues</Text>
                        )}
                      </>
                    ) : (
                      <Text fontSize="sm">No explicit placement conflicts found.</Text>
                    )}
                  </>
                ) : (
                  <>
                    <FormField>
                      Day type
                      <NativeSelect.Root>
                        <NativeSelect.Field
                          value={kind}
                          onChange={(e) => {
                            setKind(e.target.value);
                            if (e.target.value === "protected") setFlex("fixed");
                          }}
                        >
                          <option value="training">Training</option>
                          <option value="mixed">Mixed · training and recovery</option>
                          <option value="rest">Rest</option>
                          <option value="protected">Protected rest</option>
                        </NativeSelect.Field>
                        <NativeSelect.Indicator />
                      </NativeSelect.Root>
                    </FormField>
                    {kind === "protected" && (
                      <Notice>
                        Protected rest prevents training placement. Sessions must be removed before
                        changing a training day to rest.
                      </Notice>
                    )}
                    <FormField>
                      Apply changes to
                      <NativeSelect.Root>
                        <NativeSelect.Field
                          value={scope}
                          onChange={(e) => setScope(e.target.value as EditScope)}
                        >
                          <option value="pattern" disabled={!canPattern}>
                            Shared pattern · {repeats.length} repeats
                          </option>
                          <option
                            value="instance"
                            disabled={
                              (basis.published && repeats.length > 1) ||
                              (!!prior && repeats.length > 1)
                            }
                          >
                            Only this cycle
                          </option>
                        </NativeSelect.Field>
                        <NativeSelect.Indicator />
                      </NativeSelect.Root>
                    </FormField>
                    {scope === "instance" && repeats.length > 1 && (
                      <Notice>
                        Creates an independent unpublished pattern. Existing linked planning
                        metadata will not be silently copied or detached.
                      </Notice>
                    )}
                    <label>
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={(e) => setEnabled(e.target.checked)}
                      />{" "}
                      <Text as="span" fontWeight="medium">
                        Set explicit day availability and recovery policy
                      </Text>
                    </label>
                    {enabled && (
                      <>
                        <FormField>
                          Day flexibility
                          <NativeSelect.Root disabled={kind === "protected"}>
                            <NativeSelect.Field
                              value={kind === "protected" ? "fixed" : flex}
                              onChange={(e) => setFlex(e.target.value as "fixed" | "movable")}
                            >
                              <option value="fixed">Fixed</option>
                              <option value="movable">Flexible</option>
                            </NativeSelect.Field>
                            <NativeSelect.Indicator />
                          </NativeSelect.Root>
                        </FormField>
                        <FormField>
                          Daily budget (minutes)
                          <Input
                            type="number"
                            min={0}
                            max={1440}
                            placeholder="No explicit limit"
                            value={budget}
                            onChange={(e) => setBudget(e.target.value)}
                          />
                        </FormField>
                        <Flex justify="space-between" align="center">
                          <Text fontWeight="semibold">Availability windows</Text>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={windows.length >= 48}
                            onClick={() =>
                              setWindows((ws) => [
                                ...ws,
                                {
                                  key: "window-" + crypto.randomUUID(),
                                  startLocalTime: "07:00",
                                  endLocalTime: "10:00",
                                },
                              ])
                            }
                          >
                            + Add window
                          </Button>
                        </Flex>
                        {windows.map((w, n) => (
                          <Stack key={w.key} borderWidth="1px" p="3" borderRadius="md" gap="2">
                            <Flex justify="space-between">
                              <Text fontWeight="medium" fontSize="sm">
                                Window {n + 1}
                              </Text>
                              <Button
                                variant="ghost"
                                size="xs"
                                colorPalette="red"
                                onClick={() =>
                                  setWindows((ws) => ws.filter((x) => x.key !== w.key))
                                }
                              >
                                Remove
                              </Button>
                            </Flex>
                            <Flex gap="2">
                              <Box flex="1" minW="0">
                                <FormField>
                                  Start time
                                  <Input
                                    value={w.startLocalTime}
                                    placeholder="07:00"
                                    onChange={(e) =>
                                      patchWindow(w.key, { startLocalTime: e.target.value })
                                    }
                                  />
                                </FormField>
                              </Box>
                              <Box flex="1" minW="0">
                                <FormField>
                                  End time
                                  <Input
                                    value={w.endLocalTime}
                                    placeholder="10:00"
                                    onChange={(e) =>
                                      patchWindow(w.key, { endLocalTime: e.target.value })
                                    }
                                  />
                                </FormField>
                              </Box>
                            </Flex>
                            <FormField>
                              Location
                              <Input
                                value={w.location ?? ""}
                                onChange={(e) =>
                                  patchWindow(w.key, { location: e.target.value || undefined })
                                }
                              />
                            </FormField>
                            <FormField>
                              Equipment (comma-separated)
                              <Input
                                value={equipmentEntries[w.key] ?? ""}
                                onChange={(e) =>
                                  setEquipmentEntries((v) => ({ ...v, [w.key]: e.target.value }))
                                }
                              />
                            </FormField>
                            {!Number.isFinite(clockMinutes(w.startLocalTime)) ||
                            clockMinutes(w.startLocalTime) >= clockMinutes(w.endLocalTime) ? (
                              <Text fontSize="xs" color="fg.error">
                                Use HH:MM, with start earlier than end.
                              </Text>
                            ) : null}
                          </Stack>
                        ))}
                        {(["rest", "mixed", "protected"].includes(kind) || recovery) && (
                          <>
                            <FormField>
                              Recovery protocol
                              <NativeSelect.Root>
                                <NativeSelect.Field
                                  value={recovery ? refKey(recovery) : ""}
                                  onChange={(e) =>
                                    setRecovery(
                                      choices.find((v) => refKey(v) === e.target.value)
                                        ? ref(choices.find((v) => refKey(v) === e.target.value)!)
                                        : undefined,
                                    )
                                  }
                                >
                                  <option value="">Unstructured rest</option>
                                  {recovery &&
                                    !choices.some((v) => refKey(v) === refKey(recovery)) && (
                                      <option value={refKey(recovery)}>
                                        Pinned version · {recovery.key} v{recovery.version}
                                      </option>
                                    )}
                                  {choices.map((v) => (
                                    <option key={refKey(v)} value={refKey(v)}>
                                      {v.payload.title} · v{v.version}
                                    </option>
                                  ))}
                                </NativeSelect.Field>
                                <NativeSelect.Indicator />
                              </NativeSelect.Root>
                            </FormField>
                            {library.isError && (
                              <Notice role="alert">
                                Recovery library could not be loaded. Existing pinned reference is
                                retained.
                              </Notice>
                            )}
                            {recovery &&
                              choices
                                .find((v) => refKey(v) === refKey(recovery))
                                ?.payload.activities.map((a, n) => (
                                  <Text key={n} fontSize="sm">
                                    {a.title}
                                    {a.durationMinutes ? " · " + a.durationMinutes + " min" : ""}
                                  </Text>
                                ))}
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={library.isError || createRecovery}
                              onClick={() => setCreateRecovery(true)}
                            >
                              + Create recovery protocol
                            </Button>
                            {createRecovery && (
                              <Stack borderWidth="1px" borderRadius="md" p="3" gap="2">
                                <Text fontWeight="medium">New reusable recovery protocol</Text>
                                <FormField>
                                  Protocol name
                                  <Input
                                    value={title}
                                    onChange={(e) => setTitle(e.target.value)}
                                    maxLength={200}
                                  />
                                </FormField>
                                <FormField>
                                  Purpose
                                  <Textarea
                                    value={purpose}
                                    onChange={(e) => setPurpose(e.target.value)}
                                    maxLength={2000}
                                  />
                                </FormField>
                                {activities.map((a, n) => (
                                  <Stack borderWidth="1px" p="2" key={n}>
                                    <FormField>
                                      Activity
                                      <Input
                                        value={a.title}
                                        onChange={(e) =>
                                          setActivities((xs) =>
                                            xs.map((x, i) =>
                                              i === n ? { ...x, title: e.target.value } : x,
                                            ),
                                          )
                                        }
                                      />
                                    </FormField>
                                    <FormField>
                                      Duration (min)
                                      <Input
                                        type="number"
                                        value={a.duration}
                                        onChange={(e) =>
                                          setActivities((xs) =>
                                            xs.map((x, i) =>
                                              i === n ? { ...x, duration: e.target.value } : x,
                                            ),
                                          )
                                        }
                                      />
                                    </FormField>
                                    <FormField>
                                      Instructions
                                      <Textarea
                                        value={a.instructions}
                                        onChange={(e) =>
                                          setActivities((xs) =>
                                            xs.map((x, i) =>
                                              i === n ? { ...x, instructions: e.target.value } : x,
                                            ),
                                          )
                                        }
                                      />
                                    </FormField>
                                    <Button
                                      size="xs"
                                      variant="outline"
                                      disabled={activities.length === 1}
                                      onClick={() =>
                                        setActivities((xs) => xs.filter((_, i) => i !== n))
                                      }
                                    >
                                      Remove activity
                                    </Button>
                                  </Stack>
                                ))}
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={() =>
                                    setActivities((xs) => [
                                      ...xs,
                                      { title: "", duration: "", instructions: "" },
                                    ])
                                  }
                                >
                                  + Add activity
                                </Button>
                                <FormField>
                                  Assessments (optional, comma-separated)
                                  <Input
                                    value={assessments}
                                    onChange={(e) => setAssessments(e.target.value)}
                                  />
                                </FormField>
                                <Notice>
                                  Saving creates an owned immutable library version immediately,
                                  even if this draft is later discarded.
                                </Notice>
                                <Flex gap="2">
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={mutation.isPending}
                                    onClick={() => setCreateRecovery(false)}
                                  >
                                    Cancel
                                  </Button>
                                  <Button
                                    size="sm"
                                    loading={mutation.isPending}
                                    colorPalette="teal"
                                    onClick={() => mutation.mutate()}
                                  >
                                    Save recovery protocol
                                  </Button>
                                </Flex>
                              </Stack>
                            )}
                          </>
                        )}
                        <Notice>
                          Explicit day policies require a valid placement for every scheduled
                          training assignment before publication.
                        </Notice>
                      </>
                    )}
                  </>
                )}
                {error && <Notice role="alert">{error}</Notice>}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <Button
                variant="outline"
                disabled={mutation.isPending}
                onClick={preview ? () => setPreview(undefined) : onClose}
              >
                {preview ? "Back" : "Cancel"}
              </Button>
              <Button
                colorPalette="teal"
                disabled={mutation.isPending || createRecovery}
                onClick={preview ? () => onApply(preview.model) : prepare}
              >
                {preview ? "Apply to draft" : "Preview changes"}
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
};
