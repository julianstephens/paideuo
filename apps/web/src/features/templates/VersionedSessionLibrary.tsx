import { Button, Flex, Heading, NativeSelect, Stack, Text } from "@chakra-ui/react";
import { useRef, useState } from "react";
import type { ReactNode } from "react";
import { Disclosure, FormField, Notice, Panel } from "../../components/ui";
import { StructuralSessionDrawer } from "../programs/StructuralSessionDrawer";
import { blankPrescription } from "../programs/structuralEditingModel";
import {
  useSessionLibrary,
  saveSessionVersion,
  type SaveSessionRequest,
} from "../programs/sessionLibraryApi";
import type { SessionVersion } from "../programs/sessionReuseModel";
import { LibraryWorkspace } from "./LibraryWorkspace";

export const VersionedSessionLibrary = ({
  search,
  onSearch,
  resourceFilters,
}: {
  search: string;
  onSearch: (v: string) => void;
  resourceFilters: ReactNode;
}) => {
  const library = useSessionLibrary();
  const [selectedId, setSelectedId] = useState("");
  const [version, setVersion] = useState<number>();
  const [editor, setEditor] = useState<{ initial?: SessionVersion }>();
  const [archive, setArchive] = useState<SessionVersion>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<SaveSessionRequest | undefined>(undefined);
  const items = (library.data ?? [])
    .filter((c) => c.latest.payload.title.toLowerCase().includes(search.trim().toLowerCase()))
    .map((c) => ({ ...c, id: c.key, name: c.latest.payload.title }));
  const selected = items.find((c) => c.id === selectedId) ?? items[0];
  const inspected = selected?.versions.find((v) => v.version === version) ?? selected?.latest;
  const create = () => {
    setError("");
    setEditor({});
  };
  const commitArchive = async () => {
    if (!archive || pending) return;
    setPending(true);
    setError("");
    if (
      !request.current ||
      request.current.key !== archive.key ||
      request.current.expectedVersion !== archive.version
    )
      request.current = {
        kind: "sessionPrescription",
        key: archive.key,
        expectedVersion: archive.version,
        operationId: "archive-" + crypto.randomUUID(),
        payload: { ...archive.payload, status: "archived" },
      };
    try {
      await saveSessionVersion(request.current);
      await library.refresh();
      setArchive(undefined);
      setVersion(undefined);
      request.current = undefined;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to archive this definition.");
    } finally {
      setPending(false);
    }
  };
  return (
    <Stack gap="3">
      <Flex gap="2" wrap="wrap" align="center">
        {resourceFilters}
        <Button size="sm" disabled={!!editor || pending} onClick={create}>
          New session
        </Button>
      </Flex>
      {library.isPending && <Notice role="status">Loading session library…</Notice>}
      {library.isError && (
        <Notice role="alert">
          Unable to load session library.{" "}
          <Button onClick={() => void library.refetch()}>Retry</Button>
        </Notice>
      )}
      {error && <Notice role="alert">{error}</Notice>}
      {archive && (
        <Panel gap="3">
          <Text>
            Archive {archive.payload.title}? New assignments will no longer offer this definition.
            Existing pinned versions and published history are retained.
          </Text>
          <Flex gap="2">
            <Button colorPalette="red" loading={pending} onClick={() => void commitArchive()}>
              Confirm archive
            </Button>
            <Button variant="outline" disabled={pending} onClick={() => setArchive(undefined)}>
              Cancel
            </Button>
          </Flex>
        </Panel>
      )}
      {library.isSuccess && (
        <LibraryWorkspace
          items={items}
          selected={selected}
          onSelect={(key) => {
            setSelectedId(key);
            setVersion(undefined);
          }}
          search={search}
          onSearch={onSearch}
          resource="sessions"
          onCreate={create}
          metadata={(c) =>
            "v" +
            c.latest.version +
            " · " +
            c.latest.payload.status +
            " · " +
            (c.latest.payload.prescription.components?.length ?? 0) +
            " components"
          }
          detail={(cover) =>
            inspected &&
            selected && (
              <>
                <Heading as="h2" size="md">
                  {inspected.payload.title}
                </Heading>
                {cover}
                <FormField>
                  Definition version
                  <NativeSelect.Root>
                    <NativeSelect.Field
                      aria-label="Definition version"
                      value={inspected.version}
                      onChange={(e) => setVersion(Number(e.target.value))}
                    >
                      {[...selected.versions].reverse().map((v) => (
                        <option key={v.version} value={v.version}>
                          v{v.version} · {v.payload.status}
                          {v.version === selected.latest.version ? " · current" : ""}
                        </option>
                      ))}
                    </NativeSelect.Field>
                    <NativeSelect.Indicator />
                  </NativeSelect.Root>
                </FormField>
                <Text color="fg.muted" fontSize="sm">
                  {inspected.payload.prescription.sessionType} ·{" "}
                  {inspected.payload.prescription.plannedDurationMin ?? "Unknown"} min
                </Text>
                {inspected.payload.prescription.notes && (
                  <Text whiteSpace="pre-wrap">{inspected.payload.prescription.notes}</Text>
                )}
                <Heading size="sm">Components</Heading>
                <Stack gap="2">
                  {inspected.payload.prescription.components?.map((c, i) => (
                    <Stack key={c.key ?? i} gap="0" borderWidth="1px" p="2" borderRadius="md">
                      <Text>{c.name}</Text>
                      <Text fontSize="xs" color="fg.muted">
                        {c.routine?.name
                          ? c.routine.name + " · Round " + c.routine.round
                          : c.classification}
                        {c.durationMin != null ? " · " + c.durationMin + " min" : ""}
                      </Text>
                      {c.targets?.sets && (
                        <Text fontSize="xs">
                          {c.targets.sets} sets · {c.targets.reps ?? "Unspecified"} reps
                        </Text>
                      )}
                      {c.instructions && <Text fontSize="sm">{c.instructions}</Text>}
                    </Stack>
                  ))}
                </Stack>
                <Text fontSize="xs" color="fg.muted">
                  Assignments pin exact versions.
                </Text>
                <Disclosure label="Version rules">
                  <Text fontSize="sm" color="fg.muted">
                    Creating or archiving a version never changes other assignments automatically.
                  </Text>
                </Disclosure>
                {inspected.version === selected.latest.version &&
                  selected.latest.payload.status === "active" && (
                    <Flex gap="2" wrap="wrap">
                      <Button
                        size="sm"
                        disabled={!!archive || !!editor}
                        onClick={() => setEditor({ initial: inspected })}
                      >
                        Create new version
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!!archive || !!editor}
                        onClick={() => {
                          setError("");
                          setArchive(inspected);
                        }}
                      >
                        Archive
                      </Button>
                    </Flex>
                  )}
              </>
            )
          }
        />
      )}
      {editor && (
        <StructuralSessionDrawer
          programId="session-library"
          initial={editor.initial?.payload.prescription ?? blankPrescription()}
          initialVersion={editor.initial}
          selectedTrack=""
          tracks={[]}
          scope="pattern"
          canPattern
          canInstance
          editing={!!editor.initial}
          context="Session library · immutable definition"
          scopeDates={[]}
          selectedCycle=""
          libraryOnly
          onClose={() => setEditor(undefined)}
          onApply={(_snapshot, _track, _scope, ref) => {
            if (ref) {
              setSelectedId(ref.key);
              setVersion(ref.version);
            }
            setEditor(undefined);
            void library.refresh();
          }}
        />
      )}
    </Stack>
  );
};
