import { Button, Flex, Heading, Input, Stack, Tabs, Text } from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link as RouterLink } from "react-router";
import { Disclosure, FormField, Notice, PageHeader, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { useSession } from "../auth/session";
import { PrescriptionComponents } from "../prescriptions/PrescriptionComponents";
import { componentDraft, componentPayload } from "../prescriptions/components";
import type { ComponentDraft } from "../prescriptions/components";
import type { Routine } from "../prescriptions/routines";
import { routineKey, routinesApi } from "../prescriptions/routines";
import { programKeys } from "../programs/programs";
import { TemplateForm } from "./TemplateForm";
import { ExerciseLibrary } from "./ExerciseLibrary";
import { templateKey, templatesApi } from "./templates";
import type { SessionTemplate, TemplateFields } from "./templates";

export const LibraryPage = () => {
  const session = useSession();
  return session.status === "signed-in" ? (
    <Library key={session.ownerId} ownerId={session.ownerId} />
  ) : null;
};

type Command =
  | { action: "save"; fields: TemplateFields; template?: SessionTemplate }
  | { action: "duplicate" | "remove"; id: string };

const Library = ({ ownerId }: { ownerId: string }) => {
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState("exercises");
  const [editor, setEditor] = useState<{ template?: SessionTemplate }>();
  const [removing, setRemoving] = useState<SessionTemplate>();
  const queryClient = useQueryClient();
  const queryKey = templateKey(ownerId);
  const templates = useQuery({
    queryKey,
    queryFn: ({ signal }) => templatesApi.list(signal),
    retry: false,
  });
  const change = useMutation({
    mutationFn: (command: Command) => {
      if (command.action === "save") {
        return command.template
          ? templatesApi.update(command.template, command.fields)
          : templatesApi.create(command.fields);
      }
      return command.action === "duplicate"
        ? templatesApi.duplicate(command.id)
        : templatesApi.remove(command.id);
    },
    onError: (_error, command) => {
      if (command.action === "save" && command.template) {
        void queryClient.invalidateQueries({ queryKey });
      }
    },
    onSuccess: async (_result, command) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey }),
        queryClient.invalidateQueries({ queryKey: programKeys.owner(ownerId) }),
      ]);
      if (command.action === "save") setEditor(undefined);
      if (command.action === "remove") setRemoving(undefined);
    },
  });
  const visible = templates.data?.filter(({ name }) =>
    name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const locked = change.isPending || editor !== undefined || removing !== undefined;
  const failure = change.isError
    ? errorMessage(change.error, "Unable to save the template change. Try again.")
    : undefined;
  const open = (template?: SessionTemplate) => {
    change.reset();
    setEditor({ template });
  };

  return (
    <Stack gap="5">
      <PageHeader
        title="Library"
        action={tab === "templates" ? (
          <Flex gap="2" wrap="wrap">
            <Button variant="outline" asChild>
              <RouterLink to="/imports?kind=session-templates">Import templates</RouterLink>
            </Button>
            <Button onClick={() => open()} disabled={locked}>
              New template
            </Button>
          </Flex>
        ) : undefined}
      />
      {tab === "templates" && editor && (
        <TemplateForm
          key={editor.template?.id ?? "new"}
          template={editor.template}
          pending={change.isPending}
          error={failure}
          onSave={(fields) => change.mutate({ action: "save", fields, template: editor.template })}
          onCancel={() => {
            change.reset();
            setEditor(undefined);
          }}
        />
      )}
      <FormField maxW="sm">
        Search library
        <Input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
      </FormField>
      <Tabs.Root value={tab} onValueChange={({ value }) => setTab(value)} variant="line">
        <Tabs.List aria-label="Library asset types" flexWrap="wrap">
          <Tabs.Trigger value="exercises">Exercises</Tabs.Trigger>
          <Tabs.Trigger value="routines">Routines</Tabs.Trigger>
          <Tabs.Trigger value="templates">Workout templates</Tabs.Trigger>
        </Tabs.List>
      </Tabs.Root>
      {tab === "exercises" && <ExerciseLibrary ownerId={ownerId} search={search} />}
      {tab === "routines" && <RoutineLibrary ownerId={ownerId} search={search} />}
      {tab === "templates" && <Stack gap="3">
      <Heading as="h2" size="md">
        Session templates
      </Heading>
      {templates.isPending && <Notice role="status">Loading templates…</Notice>}
      {templates.isError && (
        <Stack align="start">
          <Notice role="alert">{errorMessage(templates.error, "Unable to load templates.")}</Notice>
          <Button onClick={() => void templates.refetch()}>Retry</Button>
        </Stack>
      )}
      {removing && (
        <Panel role="group" aria-label="Confirm template deletion" bg="orange.subtle">
          <Text>
            Delete {removing.name}? Assigned baselines and prescriptions will keep their saved
            content.
          </Text>
          <Flex gap="2" wrap="wrap">
            <Button
              colorPalette="red"
              loading={change.isPending}
              onClick={() => change.mutate({ action: "remove", id: removing.id })}
            >
              Confirm deletion
            </Button>
            <Button
              variant="outline"
              disabled={change.isPending}
              onClick={() => {
                change.reset();
                setRemoving(undefined);
              }}
            >
              Cancel deletion
            </Button>
          </Flex>
        </Panel>
      )}
      {!editor && failure && <Notice role="alert">{failure}</Notice>}
      {visible?.length === 0 && (
        <Notice>{search.trim() ? "No matching templates." : "No session templates yet."}</Notice>
      )}
      {visible?.map((template) => (
        <Panel key={template.id}>
          <Heading as="h2" size="md">
            {template.name}
          </Heading>
          <Flex wrap="wrap" gap="3">
            <Text textTransform="capitalize">{template.sessionType}</Text>
            {template.plannedIntensity && (
              <Text textTransform="capitalize">{template.plannedIntensity}</Text>
            )}
            {template.plannedDurationMin !== null && <Text>{template.plannedDurationMin} min</Text>}
            <Text>
              {template.components.length}{" "}
              {template.components.length === 1 ? "component" : "components"}
            </Text>
          </Flex>
          {template.externalId && (
            <Text fontSize="sm" color="fg.muted">
              Import ID <code>{template.externalId}</code>
            </Text>
          )}
          {template.description && <Text whiteSpace="pre-wrap">{template.description}</Text>}
          <Flex gap="2" wrap="wrap">
            <Button
              size="sm"
              variant="outline"
              disabled={locked}
              aria-label={`Edit ${template.name}`}
              onClick={() => open(template)}
            >
              Edit
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={locked}
              aria-label={`Duplicate ${template.name}`}
              onClick={() => change.mutate({ action: "duplicate", id: template.id })}
            >
              Duplicate
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={locked}
              aria-label={`Delete ${template.name}`}
              onClick={() => {
                change.reset();
                setRemoving(template);
              }}
            >
              Delete
            </Button>
          </Flex>
        </Panel>
      ))}
      </Stack>}
    </Stack>
  );
};

const RoutineLibrary = ({ ownerId, search }: { ownerId: string; search: string }) => {
  const [removing, setRemoving] = useState<string>();
  const [editor, setEditor] = useState<{ routine?: Routine }>();
  const queryClient = useQueryClient();
  const queryKey = routineKey(ownerId);
  const routines = useQuery({
    queryKey,
    queryFn: ({ signal }) => routinesApi.list(signal),
    retry: false,
  });
  const remove = useMutation({
    mutationFn: routinesApi.remove,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey });
      setRemoving(undefined);
    },
  });
  const visible = routines.data?.filter(({ name }) =>
    name.toLowerCase().includes(search.trim().toLowerCase()),
  );

  return (
    <Stack gap="3">
      <Heading as="h2" size="md">
        Routines
      </Heading>
      <Button alignSelf="start" onClick={() => setEditor({})}>New routine</Button>
      {editor && <RoutineEditor key={editor.routine?.id ?? "new"} routine={editor.routine} ownerId={ownerId} close={() => setEditor(undefined)} />}
      {routines.isPending && <Notice role="status">Loading routines…</Notice>}
      {routines.isError && (
        <Stack align="start">
          <Notice role="alert">{errorMessage(routines.error, "Unable to load routines.")}</Notice>
          <Button onClick={() => void routines.refetch()}>Retry</Button>
        </Stack>
      )}
      {visible?.length === 0 && (
        <Notice>
          {search.trim()
            ? "No matching routines."
            : "No routines yet. Create one here or from a workout editor."}
        </Notice>
      )}
      {visible?.map((routine) => (
        <Panel key={routine.id}>
          <Heading as="h3" size="sm">
            {routine.name}
          </Heading>
          <Button size="sm" variant="outline" alignSelf="start" onClick={() => setEditor({ routine })}>Edit {routine.name}</Button>
          <Disclosure
            label={`${routine.components.length} ${routine.components.length === 1 ? "component" : "components"}`}
          >
            <Stack as="ol" ps="5" gap="2">
              {routine.components.map((component) => (
                <Text as="li" key={component.key}>
                  {component.name}
                </Text>
              ))}
            </Stack>
          </Disclosure>
          {removing === routine.id ? (
            <Stack align="start">
              <Text>Delete {routine.name} from the Library?</Text>
              {remove.isError && (
                <Notice role="alert">
                  {errorMessage(remove.error, "Unable to delete the routine.")}
                </Notice>
              )}
              <Flex gap="2" wrap="wrap">
                <Button
                  size="sm"
                  colorPalette="red"
                  loading={remove.isPending}
                  onClick={() => remove.mutate(routine.id)}
                >
                  Confirm deletion
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={remove.isPending}
                  onClick={() => setRemoving(undefined)}
                >
                  Cancel
                </Button>
              </Flex>
            </Stack>
          ) : (
            <Button
              size="sm"
              variant="outline"
              alignSelf="start"
              disabled={remove.isPending}
              aria-label={`Delete routine ${routine.name}`}
              onClick={() => {
                remove.reset();
                setRemoving(routine.id);
              }}
            >
              Delete
            </Button>
          )}
        </Panel>
      ))}
    </Stack>
  );
};

function RoutineEditor({ routine, ownerId, close }: { routine?: Routine; ownerId: string; close: () => void }) {
  const [name, setName] = useState(routine?.name ?? "");
  const [components, setComponents] = useState<ComponentDraft[]>(() => routine?.components.map((entry, index) => componentDraft(index, entry)) ?? []);
  const next = useRef(components.length);
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: () => routine ? routinesApi.update(routine.id, name, components.map(componentPayload)) : routinesApi.create(name, components.map(componentPayload)),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: routineKey(ownerId) }); close(); },
  });
  return <Panel>
    <Heading size="md">{routine ? "Edit routine" : "New routine"}</Heading>
    <FormField>Routine name<Input value={name} maxLength={200} onChange={(event) => setName(event.target.value)} /></FormField>
    <PrescriptionComponents components={components} change={setComponents} nextKey={() => next.current++} disabled={save.isPending} />
    {save.isError && <Notice role="alert">{errorMessage(save.error, "Unable to save routine.")}</Notice>}
    <Flex gap="2"><Button loading={save.isPending} disabled={!name.trim() || !components.length || components.some((entry) => !entry.name.trim())} onClick={() => save.mutate()}>Save routine</Button><Button variant="outline" disabled={save.isPending} onClick={close}>Cancel</Button></Flex>
  </Panel>;
}
