import { Button, Flex, Grid, Heading, Input, Stack, Text, Textarea } from "@chakra-ui/react";
import { useMutation } from "@tanstack/react-query";
import { ClientResponseError } from "pocketbase";
import { useRef, useState } from "react";
import type { SubmitEvent } from "react";
import { FormField, Notice, Panel } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { errorMessage } from "./programs";
import { localToday, dateKey } from "../calendar/dates";
import { inspectNativeCreation, nativeProgramRequest, validateNativeProgram } from "./nativeProgramModel";
import type { NativeProgramFields, NativeProgramRequest } from "./nativeProgramModel";

export const NativeProgramForm = ({ onCreated, onLockChange }: {
  onCreated: (id: string) => Promise<void>;
  onLockChange: (locked: boolean) => void;
}) => {
  const [fields, setFields] = useState<NativeProgramFields>(() => ({
    name: "", objective: "", startLocalDate: dateKey(localToday()),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    microcycleDays: "9", repeatCount: "1",
  }));
  const [submitted, setSubmitted] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const previous = useRef<NativeProgramRequest | undefined>(undefined);
  const validation = validateNativeProgram(fields);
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
  const fieldError = (key: keyof NativeProgramFields) => submitted ? validation.errors[key] : undefined;
  const detail = (key: keyof NativeProgramFields, helper?: string) => (
    <Text fontSize="xs" color={fieldError(key) ? "red.fg" : "fg.muted"} role={fieldError(key) ? "alert" : undefined}>
      {fieldError(key) || helper}
    </Text>
  );
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    if (create.isPending) return;
    if (!validation.input) {
      const first = Object.keys(validation.errors)[0];
      const field = event.currentTarget.elements.namedItem(first);
      if (field instanceof HTMLElement) field.focus();
      return;
    }
    previous.current = nativeProgramRequest(validation.input, previous.current, () => crypto.randomUUID());
    onLockChange(true);
    create.mutate(previous.current);
  };
  return (
    <form noValidate onSubmit={submit}>
      <Grid templateColumns={{ base: "minmax(0, 1fr)", xl: "minmax(0, 2fr) minmax(0, 1fr)" }} gap="4" alignItems="start">
        <Stack gap="4" minW="0">
          <FormField>
            Program name *
            <Input name="name" required maxLength={100} value={fields.name} disabled={locked}
              aria-invalid={!!fieldError("name")} onChange={event => change("name", event.target.value)} />
            {detail("name", "Required · unique within your programs")}
          </FormField>
          <FormField>
            Training objective
            <Textarea name="objective" maxLength={10000} value={fields.objective} disabled={locked}
              aria-invalid={!!fieldError("objective")} onChange={event => change("objective", event.target.value)} />
            {fieldError("objective") && detail("objective")}
          </FormField>
          <Grid templateColumns={{ base: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" }} gap="3">
            <FormField>
              Start date *
              <Input name="startLocalDate" type="date" required value={fields.startLocalDate} disabled={locked}
                aria-invalid={!!fieldError("startLocalDate")} onChange={event => change("startLocalDate", event.target.value)} />
              {detail("startLocalDate", "Any calendar day")}
            </FormField>
            <FormField>
              Timezone *
              <Input name="timezone" required maxLength={100} value={fields.timezone} disabled={locked}
                aria-invalid={!!fieldError("timezone")} onChange={event => change("timezone", event.target.value)} />
              {detail("timezone", "Named IANA timezone")}
            </FormField>
            <FormField>
              Microcycle length (days) *
              <Input name="microcycleDays" type="number" required min={1} max={365} step={1} value={fields.microcycleDays}
                disabled={locked} aria-invalid={!!fieldError("microcycleDays")} onChange={event => change("microcycleDays", event.target.value)} />
              {detail("microcycleDays", "Independent of calendar weeks")}
            </FormField>
            <FormField>
              Number of repeats *
              <Input name="repeatCount" type="number" required min={1} max={520} step={1} value={fields.repeatCount}
                disabled={locked} aria-invalid={!!fieldError("repeatCount")} onChange={event => change("repeatCount", event.target.value)} />
              {detail("repeatCount", "Sets the initial schedule horizon")}
            </FormField>
          </Grid>
          {create.isError && <Notice role="alert">
            {uncertain ? "The outcome is unknown. Retry the unchanged request to avoid creating a duplicate."
              : errorMessage(create.error, "Unable to create the draft.")}
          </Notice>}
          <Notice>Draft only. No workouts are created or scheduled until you author prescriptions and publish.</Notice>
          <Flex justify="end">
            <Button type="submit" colorPalette="teal" loading={create.isPending} disabled={create.isPending} w={{ base: "full", sm: "auto" }}>
              {uncertain ? "Retry creation" : "Create draft"}
            </Button>
          </Flex>
        </Stack>
        <Panel gap="3" minW="0">
          <Heading as="h3" size="md">Initial structure</Heading>
          <Text color="fg.muted">One microcycle definition, repeated across the selected horizon. Days and tracks will be authored separately.</Text>
          {validation.endLocalDate && (
            <Stack gap="1">
              <Text>{fields.microcycleDays} days × {fields.repeatCount} repeats</Text>
              <Text fontSize="sm" color="fg.muted">{fields.startLocalDate} – {validation.endLocalDate}</Text>
            </Stack>
          )}
        </Panel>
      </Grid>
    </form>
  );
};
