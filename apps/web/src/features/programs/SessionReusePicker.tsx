import { Box, Button, Flex, Input, Stack, Text } from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { FormField, Notice } from "../../components/ui";
import { apiRequest } from "../../lib/api/request";
import { useSession } from "../auth/session";
import { templatesApi, templateKey } from "../templates/templates";
import { useSessionLibrary } from "./sessionLibraryApi";
import { templateContent, sameRef, type SessionVersion } from "./sessionReuseModel";
import type { PhaseComponent, PhaseWorkout } from "./PhasePatternEditor";
import type { SourcePrescription } from "./structuralWorkspaceModel";
export const SessionReusePicker = ({
  onChoose,
  selected,
  usage,
  onCreate,
  onTemplate,
}: {
  onChoose: (v: SessionVersion) => void;
  selected?: SessionVersion;
  usage?: (v: SessionVersion) => number;
  onCreate: () => void;
  onTemplate: (p: SourcePrescription) => void;
}) => {
  const session = useSession(),
    owner = session.status === "signed-in" ? session.ownerId : "";
  const library = useSessionLibrary();
  const templates = useQuery({
    queryKey: templateKey(owner),
    queryFn: ({ signal }) => templatesApi.list(signal),
    enabled: !!owner,
    retry: false,
  });
  const [search, setSearch] = useState("");
  const [template, setTemplate] = useState("");
  const preview = useQuery({
    queryKey: ["native-session-template-preview", owner, template],
    queryFn: ({ signal }) =>
      apiRequest<{
        session: Omit<PhaseWorkout, "key" | "type" | "components"> & {
          components: Omit<PhaseComponent, "key">[];
        };
      }>(
        "/api/paideuo/templates/" + encodeURIComponent(template) + "/native-session",
        "GET",
        undefined,
        signal,
      ),
    enabled: !!template && !!owner,
    retry: false,
  });
  const matches = (name: string) => name.toLowerCase().includes(search.trim().toLowerCase());
  return (
    <Stack gap="4">
      <FormField>
        Search the library
        <Input
          aria-label="Search session library"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </FormField>
      <Text fontWeight="medium">Use an existing session</Text>
      {library.isPending && <Notice>Loading sessions…</Notice>}
      {library.isError && (
        <Notice role="alert">
          Session library unavailable.{" "}
          <Button size="xs" onClick={() => void library.refetch()}>
            Retry
          </Button>
        </Notice>
      )}
      {library.data
        ?.filter((c) => c.latest.payload.status === "active" && matches(c.latest.payload.title))
        .map((c) => (
          <Flex
            key={c.key}
            align="center"
            justify="space-between"
            gap="2"
            p="3"
            borderWidth="1px"
            borderRadius="md"
            bg="bg.subtle"
            borderColor={sameRef(c.latest, selected) ? "focusRing" : "border"}
          >
            <Box>
              <Text fontWeight="medium">{c.latest.payload.title}</Text>
              <Text color="fg.muted" fontSize="xs">
                {c.latest.payload.prescription.plannedDurationMin ?? "Unspecified"} min ·{" "}
                {c.latest.payload.prescription.components?.length ?? 0} components · v
                {c.latest.version}
                {usage && usage(c.latest) > 0 ? " · used in " + usage(c.latest) + " cycles" : ""}
              </Text>
            </Box>
            <Button
              variant="outline"
              size="sm"
              aria-label={"Select session " + c.latest.payload.title}
              aria-pressed={sameRef(c.latest, selected)}
              onClick={() => onChoose(c.latest)}
            >
              {sameRef(c.latest, selected) ? "Selected" : "Select ›"}
            </Button>
          </Flex>
        ))}
      {library.isSuccess &&
        !library.data.some(
          (c) => c.latest.payload.status === "active" && matches(c.latest.payload.title),
        ) && (
          <Text fontSize="sm" color="fg.muted">
            No matching reusable sessions.
          </Text>
        )}
      <Box p="3" borderWidth="1px" borderRadius="md">
        <Flex justify="space-between" align="center" gap="2">
          <Box>
            <Text fontWeight="medium">Create a new session</Text>
            <Text fontSize="sm" color="fg.muted">
              Build a prescription from library components.
            </Text>
          </Box>
          <Button size="sm" onClick={onCreate}>
            Create ›
          </Button>
        </Flex>
      </Box>
      {templates.data?.some((t) => matches(t.name)) && (
        <>
          <Text fontWeight="medium">Workout templates · local copies</Text>
          {templates.data
            .filter((t) => matches(t.name))
            .map((t) => (
              <Box key={t.id} p="3" borderWidth="1px" borderRadius="md">
                <Flex align="center" justify="space-between" gap="2">
                  <Text>{t.name}</Text>
                  <Button size="sm" variant="outline" onClick={() => setTemplate(t.id)}>
                    Select ›
                  </Button>
                </Flex>
                {template === t.id && (
                  <Stack mt="2">
                    {preview.isError ? (
                      <Notice role="alert">Unable to read template.</Notice>
                    ) : preview.isPending ? (
                      <Text>Loading template…</Text>
                    ) : (
                      preview.data && (
                        <>
                          <Text fontSize="sm">
                            {preview.data.session.components.length} components
                          </Text>
                          <Button
                            disabled={preview.isFetching}
                            onClick={() => onTemplate(templateContent(preview.data!.session))}
                          >
                            Use local copy
                          </Button>
                        </>
                      )
                    )}
                  </Stack>
                )}
              </Box>
            ))}
        </>
      )}
      {templates.isError && (
        <Notice>
          Workout templates unavailable; reusable sessions and new sessions remain available.
        </Notice>
      )}
      <Notice>
        Reuse without duplicating. Choose a session, then decide whether the assignment pins that
        version or uses a local copy.
      </Notice>
    </Stack>
  );
};
