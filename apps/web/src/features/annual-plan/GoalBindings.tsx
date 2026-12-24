import { Badge, Button, Flex, Heading, NativeSelect, Stack, Text } from "@chakra-ui/react";
import { Link as RouterLink } from "react-router";
import { Notice, Panel } from "../../components/ui";
import type { EditBasis } from "../programs/structuralEditingModel";
import { sameRef } from "../programs/sessionReuseModel";
import type { StructuralModel } from "../programs/structuralWorkspaceModel";
import { useSeasonWorkspace } from "./seasonApi";
import {
  goalAvailable,
  goalBindings,
  goalTargetText,
  resolveGoal,
  scopeEditable,
  setGoalBinding,
  type Version,
} from "./seasonModel";
import { useState } from "react";
export const GoalBindings = ({
  model,
  cycleKey,
  basis,
  locked = true,
  onChange,
}: {
  model: StructuralModel;
  cycleKey?: string;
  basis?: EditBasis;
  locked?: boolean;
  onChange?: (model: StructuralModel) => void;
}) => {
  const [error, setError] = useState("");
  const all = goalBindings(model);
  const direct = all.filter((b) => b.cycleKey === cycleKey);
  const ancestors = new Set<string>();
  let parent = model.cycles.find((c) => c.key === cycleKey)?.parentKey;
  while (parent && !ancestors.has(parent)) {
    ancestors.add(parent);
    parent = model.cycles.find((c) => c.key === parent)?.parentKey;
  }
  const inherited = cycleKey ? all.filter((b) => !b.cycleKey || ancestors.has(b.cycleKey)) : [];
  const shouldRead = direct.length > 0 || inherited.length > 0 || (!!basis && !locked);
  const library = useSeasonWorkspace(shouldRead);
  const editable =
    !!basis &&
    !!onChange &&
    !locked &&
    scopeEditable(model, basis, cycleKey) &&
    library.isSuccess &&
    !library.isError;
  const choices = library.data?.trainingGoal ?? [];
  const change = (key: string, v?: Version<"trainingGoal">) => {
    if (!editable || !basis || !onChange) return;
    try {
      onChange(setGoalBinding(model, basis, cycleKey, key, v));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to update goal binding.");
    }
  };
  return (
    <Panel gap="2" as="section" aria-label="Linked training goals">
      <Flex justify="space-between" gap="2" wrap="wrap" align="center">
        <Heading size="sm">{cycleKey ? "Cycle objectives" : "Program objectives"}</Heading>
        <Button asChild variant="ghost" size="xs">
          <RouterLink to="/annual-plan">Manage season objectives ›</RouterLink>
        </Button>
      </Flex>
      {shouldRead && library.isError && (
        <Notice role="alert">
          Unable to resolve goal versions. Existing links are preserved.{" "}
          <Button size="xs" onClick={() => void library.refetch()}>
            Retry
          </Button>
        </Notice>
      )}
      {shouldRead && library.isPending && (
        <Text fontSize="sm" color="fg.muted">
          Loading objectives…
        </Text>
      )}
      {[...inherited, ...direct].map((b) => {
        const version = resolveGoal(choices, b.goal);
        const latest = choices.find((g) => g.key === b.goal.key)?.latest;
        const local = b.cycleKey === cycleKey;
        return (
          <Stack
            key={(b.cycleKey ?? "program") + ":" + b.goal.key}
            borderWidth="1px"
            borderRadius="md"
            p="2"
            gap="1"
          >
            <Flex align="center" gap="2" wrap="wrap">
              <Text fontWeight="medium" fontSize="sm">
                {version?.payload.title ?? b.goal.key}
              </Text>
              <Badge>v{b.goal.version}</Badge>
              {!local && <Badge>Inherited</Badge>}
              {latest && !sameRef(latest, b.goal) && <Badge>Latest v{latest.version}</Badge>}
            </Flex>
            {version && (
              <Text fontSize="sm" color="fg.muted">
                {goalTargetText(version.payload)}
                {version.payload.targetDate ? " · " + version.payload.targetDate : ""}
              </Text>
            )}
            {!version && !library.isPending && (
              <Text fontSize="xs" color="fg.muted">
                Exact version unavailable
              </Text>
            )}
            {local && editable && (
              <Flex gap="2" wrap="wrap">
                {latest && goalAvailable(latest) && !sameRef(latest, b.goal) && (
                  <Button size="xs" variant="outline" onClick={() => change(b.goal.key, latest)}>
                    Pin v{latest.version}
                  </Button>
                )}
                <Button variant="ghost" size="xs" onClick={() => change(b.goal.key)}>
                  Remove link
                </Button>
              </Flex>
            )}
          </Stack>
        );
      })}
      {!direct.length && !inherited.length && (
        <Text color="fg.muted" fontSize="sm">
          No objectives linked to this scope.
        </Text>
      )}
      {editable && (
        <Stack gap="1">
          <NativeSelect.Root size="sm">
            <NativeSelect.Field
              aria-label="Link season objective"
              value=""
              onChange={(e) => {
                const v = choices.find((g) => g.key === e.target.value)?.latest;
                if (v) change(v.key, v);
              }}
            >
              <option value="">+ Link season objective</option>
              {choices
                .filter((g) => goalAvailable(g.latest) && !direct.some((b) => b.goal.key === g.key))
                .map((g) => (
                  <option key={g.key} value={g.key}>
                    {g.latest.payload.title} · v{g.latest.version}
                  </option>
                ))}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
          <Text fontSize="xs" color="fg.muted">
            Exact versions are pinned to this {cycleKey ? "cycle definition" : "program"} in the
            working copy. Save the working copy to persist.
          </Text>
        </Stack>
      )}
      {basis && !locked && !scopeEditable(model, basis, cycleKey) && (
        <Text fontSize="xs" color="fg.muted">
          This scope includes protected history. Link goals to a future cycle instead.
        </Text>
      )}
      {error && <Notice role="alert">{error}</Notice>}
    </Panel>
  );
};
