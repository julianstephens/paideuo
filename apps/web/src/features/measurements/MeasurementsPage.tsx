import {
  Badge,
  Box,
  Button,
  Flex,
  Grid,
  Heading,
  Input,
  Select,
  Stack,
  Table,
  Text,
  Textarea,
} from "@chakra-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { FormField, Notice, PageHeader, Panel } from "../../components/ui";
import { errorMessage } from "../../lib/api/request";
import { useSession } from "../auth/session";
import {
  type CreateDefinitionBody,
  type DefinitionCategory,
  type FieldDefinition,
  type FieldType,
  type PerformanceDefinition,
  categoryLabels,
  categoryOptions,
  fieldTypeLabels,
  measurementKeys,
  measurementsApi,
  statusColorPalette,
  statusLabels,
} from "./measurements";

// ── page shell ────────────────────────────────────────────────────────────────

export const MeasurementsPage = () => {
  const session = useSession();
  return session.status === "signed-in" ? (
    <Measurements key={session.ownerId} ownerId={session.ownerId} />
  ) : null;
};

// ── main content ──────────────────────────────────────────────────────────────

type View =
  | { kind: "list" }
  | { kind: "create" }
  | { kind: "detail"; def: PerformanceDefinition }
  | { kind: "edit"; def: PerformanceDefinition };

const Measurements = ({ ownerId }: { ownerId: string }) => {
  const [view, setView] = useState<View>({ kind: "list" });
  const [includeArchived, setIncludeArchived] = useState(false);
  const queryClient = useQueryClient();
  const queryKey = measurementKeys.definitions(ownerId);

  const defs = useQuery({
    queryKey,
    queryFn: ({ signal }) => measurementsApi.listDefinitions(includeArchived, signal),
    retry: false,
  });

  const action = useMutation({
    mutationFn: (
      cmd:
        | { op: "publish" | "archive" | "clone"; id: string }
        | { op: "new-version"; id: string }
        | { op: "delete-def"; id: string },
    ) => {
      if (cmd.op === "publish") return measurementsApi.publishDefinition(cmd.id);
      if (cmd.op === "archive") return measurementsApi.archiveDefinition(cmd.id);
      if (cmd.op === "clone") return measurementsApi.cloneDefinition(cmd.id);
      return measurementsApi.newVersionDefinition(cmd.id);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey });
      setView({ kind: "list" });
    },
  });

  const busy = action.isPending || defs.isFetching;
  const failure = action.isError
    ? errorMessage(action.error, "Unable to complete the action. Try again.")
    : undefined;

  const definitions = defs.data?.definitions ?? [];
  const systemDefs = definitions.filter((d) => d.source === "system");
  const userDefs = definitions.filter((d) => d.source === "user");

  if (view.kind === "create") {
    return (
      <DefinitionForm
        ownerId={ownerId}
        onSaved={() => {
          void queryClient.invalidateQueries({ queryKey });
          setView({ kind: "list" });
        }}
        onCancel={() => setView({ kind: "list" })}
      />
    );
  }

  if (view.kind === "edit" || view.kind === "detail") {
    return (
      <DefinitionDetail
        def={view.def}
        ownerId={ownerId}
        editable={view.kind === "edit"}
        busy={busy}
        error={failure}
        onEdit={() => setView({ kind: "edit", def: view.def })}
        onPublish={() => action.mutate({ op: "publish", id: view.def.id })}
        onArchive={() => action.mutate({ op: "archive", id: view.def.id })}
        onClone={() => action.mutate({ op: "clone", id: view.def.id })}
        onNewVersion={() => action.mutate({ op: "new-version", id: view.def.id })}
        onSaved={(updated) => {
          void queryClient.invalidateQueries({ queryKey });
          setView({ kind: "detail", def: updated });
        }}
        onBack={() => setView({ kind: "list" })}
      />
    );
  }

  return (
    <Stack gap="6">
      <PageHeader
        title="Measurements"
        action={
          <Button onClick={() => setView({ kind: "create" })}>New definition</Button>
        }
      />
      <Panel as="section" gap="3">
        <Text fontSize="sm" color="fg.muted">
          Performance measurement definitions let you record repeatable tests—like a max hang—and
          compare results over time. System definitions are shared and read-only; create your own or
          clone a system definition to customise it. Android can render any published definition
          generically without additional configuration.
        </Text>
        <Flex align="center" gap="3">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setIncludeArchived((v) => !v);
              void queryClient.invalidateQueries({ queryKey });
            }}
          >
            {includeArchived ? "Hide archived" : "Show archived"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void defs.refetch()}
            disabled={busy}
          >
            Refresh
          </Button>
        </Flex>
      </Panel>

      {defs.isPending && <Notice role="status">Loading definitions…</Notice>}
      {defs.isError && (
        <Notice role="alert">{errorMessage(defs.error, "Unable to load definitions.")}</Notice>
      )}
      {failure && <Notice role="alert">{failure}</Notice>}

      {systemDefs.length > 0 && (
        <Panel as="section" gap="3">
          <Heading as="h2" size="md">
            System definitions
          </Heading>
          <DefinitionTable
            definitions={systemDefs}
            busy={busy}
            onView={(def) => setView({ kind: "detail", def })}
            onClone={(id) => action.mutate({ op: "clone", id })}
          />
        </Panel>
      )}

      {userDefs.length > 0 && (
        <Panel as="section" gap="3">
          <Heading as="h2" size="md">
            My definitions
          </Heading>
          <DefinitionTable
            definitions={userDefs}
            busy={busy}
            onView={(def) => setView({ kind: "detail", def })}
            onPublish={(id) => action.mutate({ op: "publish", id })}
            onArchive={(id) => action.mutate({ op: "archive", id })}
          />
        </Panel>
      )}

      {defs.isSuccess && definitions.length === 0 && (
        <Notice>No definitions found. Create a new one to get started.</Notice>
      )}
    </Stack>
  );
};

// ── definition table ──────────────────────────────────────────────────────────

const DefinitionTable = ({
  definitions,
  busy,
  onView,
  onPublish,
  onArchive,
  onClone,
}: {
  definitions: PerformanceDefinition[];
  busy: boolean;
  onView: (def: PerformanceDefinition) => void;
  onPublish?: (id: string) => void;
  onArchive?: (id: string) => void;
  onClone?: (id: string) => void;
}) => (
  <Box overflowX="auto">
    <Table.Root size="sm" variant="outline" aria-label="Measurement definitions">
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeader>Name</Table.ColumnHeader>
          <Table.ColumnHeader>Category</Table.ColumnHeader>
          <Table.ColumnHeader>Version</Table.ColumnHeader>
          <Table.ColumnHeader>Status</Table.ColumnHeader>
          <Table.ColumnHeader>Fields</Table.ColumnHeader>
          <Table.ColumnHeader />
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {definitions.map((def) => (
          <Table.Row key={def.id}>
            <Table.Cell>
              <Text fontWeight="medium">{def.name}</Text>
              {def.description && (
                <Text fontSize="xs" color="fg.muted" noOfLines={1}>
                  {def.description}
                </Text>
              )}
            </Table.Cell>
            <Table.Cell>{categoryLabels[def.category]}</Table.Cell>
            <Table.Cell>v{def.version}</Table.Cell>
            <Table.Cell>
              <Badge colorPalette={statusColorPalette[def.status]} variant="subtle">
                {statusLabels[def.status]}
              </Badge>
            </Table.Cell>
            <Table.Cell>{def.fields.length}</Table.Cell>
            <Table.Cell>
              <Flex gap="1" wrap="wrap">
                <Button size="xs" variant="ghost" onClick={() => onView(def)} disabled={busy}>
                  View
                </Button>
                {onPublish && def.status === "draft" && (
                  <Button
                    size="xs"
                    variant="ghost"
                    colorPalette="teal"
                    disabled={busy}
                    onClick={() => onPublish(def.id)}
                  >
                    Publish
                  </Button>
                )}
                {onArchive && def.status !== "archived" && (
                  <Button
                    size="xs"
                    variant="ghost"
                    colorPalette="red"
                    disabled={busy}
                    onClick={() => onArchive(def.id)}
                  >
                    Archive
                  </Button>
                )}
                {onClone && (
                  <Button size="xs" variant="ghost" disabled={busy} onClick={() => onClone(def.id)}>
                    Clone
                  </Button>
                )}
              </Flex>
            </Table.Cell>
          </Table.Row>
        ))}
      </Table.Body>
    </Table.Root>
  </Box>
);

// ── definition detail / preview ───────────────────────────────────────────────

const DefinitionDetail = ({
  def,
  ownerId,
  editable,
  busy,
  error,
  onEdit,
  onPublish,
  onArchive,
  onClone,
  onNewVersion,
  onSaved,
  onBack,
}: {
  def: PerformanceDefinition;
  ownerId: string;
  editable: boolean;
  busy: boolean;
  error?: string;
  onEdit: () => void;
  onPublish: () => void;
  onArchive: () => void;
  onClone: () => void;
  onNewVersion: () => void;
  onSaved: (updated: PerformanceDefinition) => void;
  onBack: () => void;
}) => {
  const isOwner = def.source === "user" && def.ownerId === ownerId;

  if (editable && isOwner && def.status === "draft") {
    return (
      <DefinitionForm
        ownerId={ownerId}
        existing={def}
        onSaved={onSaved}
        onCancel={onBack}
      />
    );
  }

  return (
    <Stack gap="5">
      <PageHeader
        title={def.name}
        action={
          <Flex gap="2" wrap="wrap">
            <Button variant="outline" onClick={onBack}>
              Back
            </Button>
            {def.source === "system" && (
              <Button onClick={onClone} disabled={busy}>
                Clone
              </Button>
            )}
            {isOwner && def.status === "draft" && (
              <>
                <Button variant="outline" onClick={onEdit} disabled={busy}>
                  Edit
                </Button>
                <Button colorPalette="teal" onClick={onPublish} disabled={busy}>
                  Publish
                </Button>
              </>
            )}
            {isOwner && def.status === "published" && (
              <>
                <Button variant="outline" onClick={onNewVersion} disabled={busy}>
                  New version
                </Button>
                <Button
                  variant="outline"
                  colorPalette="red"
                  onClick={onArchive}
                  disabled={busy}
                >
                  Archive
                </Button>
              </>
            )}
          </Flex>
        }
      />
      {error && <Notice role="alert">{error}</Notice>}

      <Grid templateColumns={{ base: "1fr", md: "repeat(2, 1fr)" }} gap="4">
        <Panel gap="2">
          <Heading as="h2" size="sm" color="fg.muted">
            Details
          </Heading>
          <Stack gap="1">
            <Flex gap="2">
              <Text fontSize="sm" color="fg.muted" w="24" flexShrink={0}>
                Category
              </Text>
              <Text fontSize="sm">{categoryLabels[def.category]}</Text>
            </Flex>
            <Flex gap="2">
              <Text fontSize="sm" color="fg.muted" w="24" flexShrink={0}>
                Status
              </Text>
              <Badge colorPalette={statusColorPalette[def.status]} variant="subtle">
                {statusLabels[def.status]}
              </Badge>
            </Flex>
            <Flex gap="2">
              <Text fontSize="sm" color="fg.muted" w="24" flexShrink={0}>
                Version
              </Text>
              <Text fontSize="sm">v{def.version}</Text>
            </Flex>
            <Flex gap="2">
              <Text fontSize="sm" color="fg.muted" w="24" flexShrink={0}>
                Source
              </Text>
              <Text fontSize="sm" textTransform="capitalize">
                {def.source}
              </Text>
            </Flex>
            <Flex gap="2">
              <Text fontSize="sm" color="fg.muted" w="24" flexShrink={0}>
                Slug
              </Text>
              <Text fontSize="sm" fontFamily="mono">
                {def.slug}
              </Text>
            </Flex>
          </Stack>
        </Panel>

        {(def.description || def.instructions) && (
          <Panel gap="2">
            <Heading as="h2" size="sm" color="fg.muted">
              Instructions
            </Heading>
            {def.description && <Text fontSize="sm">{def.description}</Text>}
            {def.instructions && (
              <Text fontSize="sm" color="fg.muted">
                {def.instructions}
              </Text>
            )}
          </Panel>
        )}
      </Grid>

      <Panel as="section" gap="3">
        <Heading as="h2" size="sm">
          Input form preview
        </Heading>
        <Text fontSize="sm" color="fg.muted">
          This is the form Android will render for recording. Fields marked * are required.
        </Text>
        <FieldFormPreview fields={def.fields} />
      </Panel>

      {def.comparison && (
        <Panel gap="2">
          <Heading as="h2" size="sm">
            Comparison
          </Heading>
          <Text fontSize="sm">
            Results are compared using{" "}
            <strong>
              {def.fields.find((f) => f.key === def.comparison?.metric)?.label ??
                def.comparison.metric}
            </strong>
            {def.comparison.unit ? ` (${def.comparison.unit})` : ""}.{" "}
            {def.comparison.direction === "higher"
              ? "Higher values are better."
              : def.comparison.direction === "lower"
                ? "Lower values are better."
                : "No ranking—history shown chronologically."}
          </Text>
        </Panel>
      )}
    </Stack>
  );
};

// ── field form preview ────────────────────────────────────────────────────────

const FieldFormPreview = ({ fields }: { fields: FieldDefinition[] }) => (
  <Stack gap="3">
    {fields.map((field) => (
      <Box key={field.key} p="3" bg="bg.inset" borderRadius="md">
        <Flex align="baseline" gap="1" mb="1">
          <Text fontSize="sm" fontWeight="medium">
            {field.label}
          </Text>
          {field.required && (
            <Text fontSize="xs" color="red.fg">
              *
            </Text>
          )}
          <Badge variant="subtle" ml="1" fontSize="xs">
            {fieldTypeLabels[field.type]}
            {field.unit ? ` · ${field.unit}` : ""}
          </Badge>
        </Flex>
        {field.type === "enum" && field.choices && (
          <Flex gap="1" wrap="wrap">
            {field.choices.map((choice) => (
              <Badge key={choice} variant="outline" fontSize="xs">
                {choice}
              </Badge>
            ))}
          </Flex>
        )}
        {(field.min !== undefined || field.max !== undefined) && (
          <Text fontSize="xs" color="fg.muted">
            Range:{" "}
            {field.min !== undefined ? field.min : "−∞"} –{" "}
            {field.max !== undefined ? field.max : "∞"}
            {field.step ? `, step ${field.step}` : ""}
          </Text>
        )}
        {field.help && (
          <Text fontSize="xs" color="fg.muted" mt="1">
            {field.help}
          </Text>
        )}
      </Box>
    ))}
  </Stack>
);

// ── definition form (create / edit draft) ────────────────────────────────────

const emptyField = (): FieldDefinition => ({
  key: "",
  label: "",
  type: "number",
  required: true,
});

const DefinitionForm = ({
  ownerId: _ownerId,
  existing,
  onSaved,
  onCancel,
}: {
  ownerId: string;
  existing?: PerformanceDefinition;
  onSaved: (def: PerformanceDefinition) => void;
  onCancel: () => void;
}) => {
  const isEdit = existing !== undefined;
  const [slug, setSlug] = useState(existing?.slug ?? "");
  const [name, setName] = useState(existing?.name ?? "");
  const [description, setDescription] = useState(existing?.description ?? "");
  const [instructions, setInstructions] = useState(existing?.instructions ?? "");
  const [category, setCategory] = useState<DefinitionCategory>(existing?.category ?? "climbing");
  const [fields, setFields] = useState<FieldDefinition[]>(
    existing?.fields.length ? existing.fields : [emptyField()],
  );
  const [error, setError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const save = useMutation({
    mutationFn: () => {
      if (isEdit && existing) {
        return measurementsApi.patchDefinition(existing.id, {
          name,
          description,
          instructions,
          category,
          fields,
        });
      }
      return measurementsApi.createDefinition({
        slug,
        name,
        description,
        instructions,
        category,
        fields,
      } as CreateDefinitionBody);
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["perf-definitions"] });
      onSaved(result);
    },
    onError: (err) => {
      setError(errorMessage(err, "Unable to save the definition. Check all fields and try again."));
    },
  });

  const addField = () => setFields((fs) => [...fs, emptyField()]);
  const removeField = (index: number) => setFields((fs) => fs.filter((_, i) => i !== index));
  const updateField = (index: number, patch: Partial<FieldDefinition>) =>
    setFields((fs) => fs.map((f, i) => (i === index ? { ...f, ...patch } : f)));

  return (
    <Stack gap="5">
      <PageHeader title={isEdit ? `Edit: ${existing?.name}` : "New measurement definition"} />

      <Panel as="section" gap="4">
        <Heading as="h2" size="sm">
          Basic information
        </Heading>
        <Grid templateColumns={{ base: "1fr", md: "repeat(2, 1fr)" }} gap="3">
          {!isEdit && (
            <FormField>
              Slug *
              <Input
                value={slug}
                maxLength={100}
                placeholder="my_definition_name"
                fontFamily="mono"
                onChange={(e) => setSlug(e.target.value)}
                disabled={save.isPending}
              />
            </FormField>
          )}
          <FormField>
            Name *
            <Input
              value={name}
              maxLength={200}
              placeholder="Definition name"
              onChange={(e) => setName(e.target.value)}
              disabled={save.isPending}
            />
          </FormField>
          <FormField>
            Category *
            <Select.Root
              value={[category]}
              onValueChange={(details) =>
                setCategory((details.value[0] as DefinitionCategory) ?? "other")
              }
              disabled={save.isPending}
            >
              <Select.HiddenSelect />
              <Select.Control>
                <Select.Trigger>
                  <Select.ValueText />
                </Select.Trigger>
              </Select.Control>
              <Select.Positioner>
                <Select.Content>
                  {categoryOptions.map((cat) => (
                    <Select.Item key={cat} item={cat}>
                      <Select.ItemText>{categoryLabels[cat]}</Select.ItemText>
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Positioner>
            </Select.Root>
          </FormField>
        </Grid>
        <FormField>
          Description
          <Textarea
            value={description}
            maxLength={2000}
            placeholder="Short description"
            onChange={(e) => setDescription(e.target.value)}
            disabled={save.isPending}
          />
        </FormField>
        <FormField>
          Instructions
          <Textarea
            value={instructions}
            maxLength={10000}
            rows={4}
            placeholder="Step-by-step instructions for performing the test"
            onChange={(e) => setInstructions(e.target.value)}
            disabled={save.isPending}
          />
        </FormField>
      </Panel>

      <Panel as="section" gap="4">
        <Flex align="center" justify="space-between" wrap="wrap" gap="2">
          <Heading as="h2" size="sm">
            Fields ({fields.length} / 20)
          </Heading>
          <Button
            size="sm"
            variant="outline"
            onClick={addField}
            disabled={save.isPending || fields.length >= 20}
          >
            Add field
          </Button>
        </Flex>

        {fields.map((field, index) => (
          <FieldEditor
            key={index}
            field={field}
            index={index}
            disabled={save.isPending}
            onChange={(patch) => updateField(index, patch)}
            onRemove={() => removeField(index)}
          />
        ))}
      </Panel>

      {error && <Notice role="alert">{error}</Notice>}

      <Flex gap="3">
        <Button
          colorPalette="teal"
          onClick={() => {
            setError(null);
            save.mutate();
          }}
          disabled={save.isPending}
        >
          {isEdit ? "Save changes" : "Create draft"}
        </Button>
        <Button variant="outline" onClick={onCancel} disabled={save.isPending}>
          Cancel
        </Button>
      </Flex>
    </Stack>
  );
};

// ── field editor ──────────────────────────────────────────────────────────────

const FIELD_TYPES: FieldType[] = ["number", "duration", "enum", "text"];

const FieldEditor = ({
  field,
  index,
  disabled,
  onChange,
  onRemove,
}: {
  field: FieldDefinition;
  index: number;
  disabled: boolean;
  onChange: (patch: Partial<FieldDefinition>) => void;
  onRemove: () => void;
}) => (
  <Box p="3" bg="bg.inset" borderRadius="md" position="relative">
    <Flex align="center" justify="space-between" mb="3">
      <Text fontSize="sm" fontWeight="medium">
        Field {index + 1}
      </Text>
      <Button size="xs" variant="ghost" colorPalette="red" onClick={onRemove} disabled={disabled}>
        Remove
      </Button>
    </Flex>
    <Grid templateColumns={{ base: "1fr", md: "repeat(2, 1fr)" }} gap="2">
      <FormField>
        Key *
        <Input
          value={field.key}
          maxLength={50}
          placeholder="field_key"
          fontFamily="mono"
          disabled={disabled}
          onChange={(e) => onChange({ key: e.target.value })}
        />
      </FormField>
      <FormField>
        Label *
        <Input
          value={field.label}
          maxLength={200}
          placeholder="Field label"
          disabled={disabled}
          onChange={(e) => onChange({ label: e.target.value })}
        />
      </FormField>
      <FormField>
        Type *
        <Select.Root
          value={[field.type]}
          onValueChange={(details) => onChange({ type: (details.value[0] as FieldType) ?? "text" })}
          disabled={disabled}
        >
          <Select.HiddenSelect />
          <Select.Control>
            <Select.Trigger>
              <Select.ValueText />
            </Select.Trigger>
          </Select.Control>
          <Select.Positioner>
            <Select.Content>
              {FIELD_TYPES.map((t) => (
                <Select.Item key={t} item={t}>
                  <Select.ItemText>{fieldTypeLabels[t]}</Select.ItemText>
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Positioner>
        </Select.Root>
      </FormField>
      {field.type === "number" && (
        <FormField>
          Unit (optional)
          <Input
            value={field.unit ?? ""}
            maxLength={20}
            placeholder="kg, lb, m, …"
            disabled={disabled}
            onChange={(e) => onChange({ unit: e.target.value || undefined })}
          />
        </FormField>
      )}
      {(field.type === "number" || field.type === "duration") && (
        <>
          <FormField>
            Min (optional)
            <Input
              type="number"
              value={field.min ?? ""}
              disabled={disabled}
              onChange={(e) =>
                onChange({ min: e.target.value !== "" ? Number(e.target.value) : undefined })
              }
            />
          </FormField>
          <FormField>
            Max (optional)
            <Input
              type="number"
              value={field.max ?? ""}
              disabled={disabled}
              onChange={(e) =>
                onChange({ max: e.target.value !== "" ? Number(e.target.value) : undefined })
              }
            />
          </FormField>
        </>
      )}
      {field.type === "enum" && (
        <FormField>
          Choices (comma-separated) *
          <Input
            value={field.choices?.join(", ") ?? ""}
            placeholder="option1, option2, option3"
            disabled={disabled}
            onChange={(e) =>
              onChange({
                choices: e.target.value
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
        </FormField>
      )}
      <FormField>
        Help text (optional)
        <Input
          value={field.help ?? ""}
          maxLength={500}
          placeholder="Hint shown to the athlete"
          disabled={disabled}
          onChange={(e) => onChange({ help: e.target.value || undefined })}
        />
      </FormField>
    </Grid>
    <Flex align="center" gap="3" mt="2">
      <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "0.875rem" }}>
        <input
          type="checkbox"
          checked={field.required}
          disabled={disabled}
          onChange={(e) => onChange({ required: e.target.checked })}
        />
        Required
      </label>
    </Flex>
  </Box>
);
