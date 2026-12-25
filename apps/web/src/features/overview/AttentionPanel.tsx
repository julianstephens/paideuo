import { Box, Button, Flex, Heading, Link, Stack, Text } from "@chakra-ui/react";
import { Link as RouterLink } from "react-router";
import { Notice, Panel } from "../../components/ui";
import { formatDate } from "../calendar/dates";
import type { AttentionFeed, PlanningDecision } from "./attention";

const dateLabel = (date: string) =>
  formatDate(new Date(date + "T00:00:00Z"), {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
const kindLabels: Record<PlanningDecision["kind"], string> = {
  "pending-schedule-revision": "Schedule revision",
  "incomplete-required-record": "Incomplete record",
  "missed-required-work": "Overdue workout",
};

export const AttentionPanel = ({
  feed,
  scopeLabel,
  showAll,
  onToggle,
  retry,
}: {
  feed: AttentionFeed;
  scopeLabel: string;
  showAll: boolean;
  onToggle: () => void;
  retry: () => void;
}) => {
  const { decisions, indeterminate, loading, errors, state } = feed;
  const visible = showAll ? decisions : decisions.slice(0, 3);
  return (
    <Panel as="section" p="3" gap="2" borderRadius="lg" aria-label="Needs attention">
      <Heading as="h2" size="xs" color="orange.fg" textTransform="uppercase">
        Needs attention
      </Heading>
      {decisions.length > 0 && (
        <Heading as="h3" size="lg">
          {decisions.length}
          {state !== "ready" ? "+" : ""} planning{" "}
          {decisions.length === 1 ? "decision" : "decisions"}
        </Heading>
      )}
      <Text fontSize="xs" color="fg.muted">
        {scopeLabel} · All unresolved workout history
      </Text>
      {loading.length > 0 && <Notice role="status">Checking {loading.join(" and ")}…</Notice>}
      {errors.length > 0 && (
        <Stack align="start" gap="2">
          <Notice role="alert">
            Unable to check {errors.join(" and ")}.{" "}
            {state === "partial"
              ? "Only available decisions are shown."
              : "The queue could not be fully evaluated."}
          </Notice>
          <Button size="sm" variant="outline" onClick={retry}>
            Retry attention checks
          </Button>
        </Stack>
      )}
      {state === "ready" && decisions.length === 0 && indeterminate.length === 0 && (
        <Stack gap="1">
          <Text>No planning decisions need attention</Text>
          <Text fontSize="sm" color="fg.muted">
            No unresolved decisions found in this program scope.
          </Text>
          <Link asChild colorPalette="teal" fontSize="sm">
            <RouterLink to="/schedule">Open schedule</RouterLink>
          </Link>
        </Stack>
      )}
      {indeterminate.length > 0 && (
        <Box as="details" borderWidth="1px" borderColor="border" p="2" borderRadius="md">
          <Box as="summary" cursor="pointer" fontSize="sm">
            {indeterminate.length} component{indeterminate.length === 1 ? "" : "s"} with unknown
            measurement eligibility
          </Box>
          <Text fontSize="xs" color="fg.muted" pt="2">
            No missing cues are inferred. These are not counted as planning decisions.
          </Text>
          <Stack gap="2" pt="2">
            {indeterminate.map((item, index) => (
              <Box key={index}>
                <Text fontSize="sm">
                  {item.title} · {item.component}
                </Text>
                <Text fontSize="xs" color="fg.muted">
                  {item.reason}
                </Text>
                <Link asChild colorPalette="teal" fontSize="sm">
                  <RouterLink to={item.to}>Open workout record</RouterLink>
                </Link>
              </Box>
            ))}
          </Stack>
        </Box>
      )}
      {visible.map((decision) => (
        <Box as="article" key={decision.key} py="2" borderBottomWidth="1px" borderColor="border">
          <Stack gap="1" align="start">
            <Flex w="full" gap="2" wrap="wrap" align="baseline" justify="space-between">
              <Text fontSize="sm" fontWeight="semibold">
                {decision.title}
              </Text>
              <Text fontSize="xs" color="orange.fg">
                {kindLabels[decision.kind]}
              </Text>
            </Flex>
            {decision.date && (
              <Text fontSize="xs" color="fg.muted">
                {dateLabel(decision.date)}
              </Text>
            )}
            <Box as="details" w="full">
              <Box as="summary" cursor="pointer" fontSize="xs" color="fg.muted">
                Evidence
              </Box>
              <Stack gap="1" pt="1">
                <Text fontSize="sm">{decision.detail}</Text>
                {decision.evidence.map((item, index) => (
                  <Text key={index} fontSize="xs">
                    {item.label}: {item.value}
                  </Text>
                ))}
              </Stack>
            </Box>
            <Link asChild fontSize="sm" colorPalette="teal">
              <RouterLink to={decision.to}>{decision.actionLabel}</RouterLink>
            </Link>
          </Stack>
        </Box>
      ))}
      {decisions.length > 3 && (
        <Flex justify="space-between" align="center" wrap="wrap" gap="2">
          <Text fontSize="xs" color="fg.muted">
            Showing {visible.length} of {decisions.length}
            {state !== "ready" ? " available" : ""}
          </Text>
          <Button
            size="sm"
            variant="ghost"
            colorPalette="teal"
            aria-expanded={showAll}
            onClick={onToggle}
          >
            {showAll ? "Show top three" : "View all decisions"}
          </Button>
        </Flex>
      )}
    </Panel>
  );
};
