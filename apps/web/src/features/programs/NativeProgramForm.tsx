import { Box, Button, Grid, Heading, Input, Stack, Text, Textarea } from "@chakra-ui/react";
import { useMutation } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useId, useRef, useState } from "react";
import type { SubmitEvent } from "react";
import { FormField, Notice, Panel } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { errorMessage } from "./programs";
import { localToday, dateKey } from "../calendar/dates";
import { inspectNativeCreation, nativeProgramRequest, validateNativeProgram, validateNativeProgramDetails } from "./nativeProgramModel";
import type { NativeProgramFields, NativeProgramRequest } from "./nativeProgramModel";

export const NativeProgramForm = ({ onCreated, onLockChange, onCancel }: {
  onCreated: (id: string) => Promise<void>;
  onLockChange: (locked: boolean) => void;
  onCancel: () => void;
}) => {
  const [fields, setFields] = useState<NativeProgramFields>(() => ({
    name: "", objective: "", startLocalDate: dateKey(localToday()),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    microcycleDays: "9", repeatCount: "1",
  }));
  const [step, setStep] = useState<"details" | "structure">("details");
  const [submitted, setSubmitted] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const previous = useRef<NativeProgramRequest | undefined>(undefined);
  const title = useRef<HTMLHeadingElement | null>(null);
  const id = useId();
  const details = validateNativeProgramDetails(fields);
  const validation = validateNativeProgram(fields);
  const errors = step === "details" ? details.errors : validation.errors;
  const errorCount = submitted ? Object.keys(errors).length : 0;
  const [zones] = useState(() => [...new Set(["UTC", fields.timezone,
    ...(typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [])])].sort());
  const create = useMutation({
    mutationFn: async (request: NativeProgramRequest) =>
      inspectNativeCreation(await apiRequest<unknown>("/api/paideuo/v2/programs", "POST", request), request),
    retry: false,
    onSuccess: async ({ id }) => { await onCreated(id); },
    onError: (error) => {
      const rejected = error instanceof ClientResponseError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
      setUncertain(!rejected);
      onLockChange(!rejected);
    },
  });
  const locked = create.isPending || uncertain;
  const change = (key: keyof NativeProgramFields, value: string) =>
    setFields(old => ({ ...old, [key]: value }));
  const fieldError = (key: keyof NativeProgramFields) => submitted ? errors[key] : undefined;
  const fieldProps = (key: keyof NativeProgramFields) => ({
    name: key, id: id + key, value: fields[key], disabled: locked,
    bg: "bg.inset", borderColor: fieldError(key) ? "red.fg" : "border",
    "aria-invalid": !!fieldError(key), "aria-describedby": id + key + "-hint",
  });
  const hint = (key: keyof NativeProgramFields, helper: string) => (
    <Text id={id + key + "-hint"} fontSize="xs" fontWeight="normal" color={fieldError(key) ? "red.fg" : "fg.muted"}>
      {fieldError(key) || helper}
    </Text>
  );
  const navigateStep = (next: typeof step) => {
    setSubmitted(false);
    setStep(next);
    create.reset();
    // The heading remains mounted across steps, giving keyboard users a
    // predictable focus target instead of leaving focus on a removed button.
    title.current?.focus();
  };
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    if (create.isPending) return;
    if (Object.keys(errors).length) {
      const first = Object.keys(errors)[0];
      const field = event.currentTarget.elements.namedItem(first);
      if (field instanceof HTMLElement) field.focus();
      return;
    }
    if (step === "details") {
      navigateStep("structure");
      return;
    }
    if (!validation.input) return;
    previous.current = nativeProgramRequest(validation.input, previous.current, () => crypto.randomUUID());
    onLockChange(true);
    create.mutate(previous.current);
  };
  return (
    <Stack gap="5" minW="0" aria-label="Create a training program">
      <Stack gap="3">
        <Heading ref={title} tabIndex={-1} as="h1" fontSize={{ base: "2xl", md: "32px" }} lineHeight="1.25" fontWeight="bold">
          {step === "details" ? "Create a training program" : "Program structure"}
        </Heading>
        <Text fontSize="sm" color="fg.muted">
          {step === "details" ? "Define your training objective and schedule anchor before configuring cycles and tracks."
            : "Set your initial training pattern independently of calendar weeks."}
        </Text>
        <Text fontSize="sm" color="teal.fg" fontWeight="medium" aria-live="polite">
          {step === "details" ? "Step 1 of 2 · Program details" : "Step 2 of 2 · Initial structure"}
        </Text>
      </Stack>
      <form noValidate onSubmit={submit}>
        <Grid templateColumns={{ base: "minmax(0, 1fr)", xl: "minmax(0, 2.2fr) minmax(0, 1fr)" }} gap="5" alignItems="start">
          <Panel gap="4" p="5">
            <Heading as="h2" size="md">{step === "details" ? "Program details" : "Initial training pattern"}</Heading>
            {errorCount > 0 && (
              <Stack role="alert" bg="bg.inset" borderWidth="1px" borderColor="red.fg" borderRadius="md" p="3" gap="1">
                <Text fontSize="sm" fontWeight="semibold" color="red.fg">{errorCount} {errorCount === 1 ? "field needs" : "fields need"} attention</Text>
                <Text fontSize="sm" color="fg.muted">Your entries are preserved; no draft was saved.</Text>
              </Stack>
            )}
            {step === "details" ? <>
              <FormField minW="0" htmlFor={id + "name"}>
                Program name *
                <Input {...fieldProps("name")} required maxLength={100} minH="11"
                  onChange={event => change("name", event.target.value)} placeholder="Enter a program name" />
                {hint("name", "Required · 1–100 characters")}
              </FormField>
              <FormField minW="0" htmlFor={id + "objective"}>
                Training objective
                <Textarea {...fieldProps("objective")} rows={1} minH="11" maxLength={10000}
                  onChange={event => change("objective", event.target.value)} />
                {hint("objective", "Optional")}
              </FormField>
              <Grid templateColumns={{ base: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" }} gap="3">
                <FormField minW="0" htmlFor={id + "startLocalDate"}>
                  Start date *
                  <Input {...fieldProps("startLocalDate")} type="date" required minH="11" minW="0"
                    onChange={event => change("startLocalDate", event.target.value)} />
                  {hint("startLocalDate", "Required")}
                </FormField>
                <FormField minW="0" htmlFor={id + "timezone"}>
                  Timezone *
                  <Input {...fieldProps("timezone")} list={id + "-timezones"} required maxLength={100} minH="11" minW="0"
                    onChange={event => change("timezone", event.target.value)} />
                  <datalist id={id + "-timezones"}>{zones.map(zone => <option key={zone} value={zone} />)}</datalist>
                  {hint("timezone", "IANA timezone")}
                </FormField>
              </Grid>
            </> : <>
              <Stack gap="1" bg="bg.inset" borderWidth="1px" borderRadius="md" p="3">
                <Text fontWeight="semibold" overflowWrap="anywhere">{fields.name.trim()}</Text>
                <Text fontSize="sm" color="fg.muted">{fields.startLocalDate} · {fields.timezone}</Text>
              </Stack>
              <Grid templateColumns={{ base: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" }} gap="3">
                <FormField minW="0" htmlFor={id + "microcycleDays"}>
                  Microcycle length (days) *
                  <Input {...fieldProps("microcycleDays")} type="number" required min={1} max={365} step={1} minH="11"
                    onChange={event => change("microcycleDays", event.target.value)} />
                  {hint("microcycleDays", "Length of one repeating training pattern")}
                </FormField>
                <FormField minW="0" htmlFor={id + "repeatCount"}>
                  Number of repeats *
                  <Input {...fieldProps("repeatCount")} type="number" required min={1} max={520} step={1} minH="11"
                    onChange={event => change("repeatCount", event.target.value)} />
                  {hint("repeatCount", "Sets the initial program horizon")}
                </FormField>
              </Grid>
              <Text fontSize="sm" color="fg.muted">Choose the initial pattern here. Optional phases, day types and training tracks are configured in the program builder.</Text>
            </>}
            {create.isError && <Notice role="alert">
              {uncertain ? "The outcome is unknown. Retry the unchanged request to avoid creating a duplicate."
                : errorMessage(create.error, "Unable to create the draft.")}
            </Notice>}
            <Stack gap="1" borderWidth="1px" borderRadius="md" p="3.5" bg="bg.inset">
              <Text color="teal.fg" fontSize="sm" fontWeight="semibold">Draft only</Text>
              <Text fontSize="sm" color="fg.muted">No workouts are scheduled until publication.</Text>
            </Stack>
            <Grid templateColumns={{ base: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" }} gap="3">
              <Button type="button" variant="outline" minH="11" disabled={locked}
                onClick={() => step === "details" ? onCancel() : navigateStep("details")}>{step === "details" ? "Cancel" : "Back"}</Button>
              <Button type="submit" colorPalette="teal" minH="11" loading={create.isPending} disabled={create.isPending}>
                {uncertain ? "Retry creation" : step === "details" ? "Continue to structure →" : "Create draft →"}
              </Button>
            </Grid>
          </Panel>
          <Panel gap="4" p="5" aria-label={errorCount ? "Save blocked" : "Initial structure"}>
            {errorCount > 0 ? <>
              <Heading as="h2" size="md">Save blocked</Heading>
              <Text fontSize="sm" color="fg.muted">Errors appear beside the affected fields. Correct them before continuing.</Text>
              <Text fontSize="sm" color="fg.muted">No draft was created.</Text>
            </> : <>
              <Heading as="h2" size="md">Initial structure</Heading>
              <Stack gap="3">
                <Box><Text fontSize="xs" color="fg.muted">Macrocycle</Text><Text fontSize="sm">Optional · add in builder</Text></Box>
                <Box><Text fontSize="xs" color="fg.muted">Mesocycle</Text><Text fontSize="sm">Optional · add in builder</Text></Box>
                <Box><Text fontSize="xs" color="fg.muted">Microcycle</Text>
                  <Text fontSize="sm">{step === "details" ? "Choose length and repeats next" : validation.endLocalDate
                    ? fields.microcycleDays + " days · " + fields.repeatCount + (fields.repeatCount === "1" ? " repeat" : " repeats")
                    : "Choose a valid length and repeat count"}</Text></Box>
                {step === "structure" && validation.endLocalDate && <Box>
                  <Text fontSize="xs" color="fg.muted">Program dates</Text>
                  <Text fontSize="sm">{fields.startLocalDate} – {validation.endLocalDate}</Text>
                </Box>}
              </Stack>
              <Stack gap="1" borderWidth="1px" bg="bg.inset" borderRadius="md" p="3.5">
                <Text fontSize="sm" color="teal.fg" fontWeight="medium">Publishing and activation are separate</Text>
                <Text fontSize="sm" color="fg.muted">Published execution identities remain immutable.</Text>
              </Stack>
            </>}
          </Panel>
        </Grid>
      </form>
    </Stack>
  );
};
