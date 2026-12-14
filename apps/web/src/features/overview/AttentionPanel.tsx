import { Badge, Box, Button, Flex, Heading, Link, Stack, Text } from "@chakra-ui/react";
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
    <Panel as="section" gap="3" aria-label="Needs attention">
      <Flex justify="space-between" align="center" gap="2" wrap="wrap">
        <Heading as="h2" size="lg">
          Needs attention
        </Heading>
        {decisions.length > 0 && (
          <Badge colorPalette="orange" variant="subtle">
            {decisions.length}
            {state !== "ready" ? "+" : ""}
          </Badge>
        )}
      </Flex>
      <Text fontSize="xs" color="fg.muted">
        {scopeLabel} · All unresolved workout history
      </Text>
      <Text fontSize="xs" color="fg.muted">
        Current schedule revisions and unresolved workout evidence.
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
        <Box as="article" key={decision.key} py="3" borderBottomWidth="1px" borderColor="border">
          <Stack gap="2" align="start">
            <Flex gap="2" wrap="wrap" align="center">
              <Text fontSize="xs" fontWeight="semibold" color="fg.muted">
                {kindLabels[decision.kind]}
              </Text>
              {decision.date && (
                <Text fontSize="xs" color="fg.muted">
                  {dateLabel(decision.date)}
                </Text>
              )}
            </Flex>
            <Text fontWeight="semibold">{decision.title}</Text>
            <Text fontSize="sm" color="fg.muted">
              {decision.detail}
            </Text>
            <Stack gap="1" w="full">
              {decision.evidence.slice(0, 3).map((item, index) => (
                <Text key={index} fontSize="xs">
                  {item.label}: {item.value}
                </Text>
              ))}
              {decision.evidence.length > 3 && (
                <Box as="details">
                  <Box as="summary" cursor="pointer" fontSize="xs" color="teal.fg">
                    {decision.evidence.length - 3} more measurements
                  </Box>
                  <Stack gap="1" pt="2">
                    {decision.evidence.slice(3).map((item, index) => (
                      <Text key={index} fontSize="xs">
                        {item.label}: {item.value}
                      </Text>
                    ))}
                  </Stack>
                </Box>
              )}
            </Stack>
            <Button asChild size="sm" variant="outline" colorPalette="teal">
              <RouterLink to={decision.to}>{decision.actionLabel}</RouterLink>
            </Button>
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
