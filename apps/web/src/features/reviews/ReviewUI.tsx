import {
  Badge,
  Box,
  Button,
  Dialog,
  Flex,
  Heading,
  NativeSelect,
  Portal,
  Stack,
  Text,
} from "@chakra-ui/react";
import type { ReactNode } from "react";
import { Notice, Panel } from "../../components/ui";
import { displayNumber, human, type Change, type Evaluation } from "./reviewModel";

export const Select = ({
  label,
  value,
  onChange,
  children,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  children: ReactNode;
  disabled?: boolean;
}) => (
  <Stack gap="1">
    <Text fontSize="sm" fontWeight="medium">
      {label}
    </Text>
    <NativeSelect.Root disabled={disabled}>
      <NativeSelect.Field
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {children}
      </NativeSelect.Field>
      <NativeSelect.Indicator />
    </NativeSelect.Root>
  </Stack>
);
export const ReviewDialog = ({
  title,
  children,
  onClose,
  locked = false,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  locked?: boolean;
  wide?: boolean;
}) => (
  <Dialog.Root
    open
    size="xl"
    scrollBehavior="inside"
    closeOnInteractOutside={!locked}
    closeOnEscape={!locked}
    onOpenChange={(e) => {
      if (!e.open && !locked) onClose();
    }}
  >
    <Portal>
      <Dialog.Backdrop />
      <Dialog.Positioner>
        <Dialog.Content maxW={wide ? "min(1120px, calc(100vw - 2rem))" : undefined}>
          <Dialog.Header>
            <Flex align="center" justify="space-between" gap="3" w="full">
              <Dialog.Title fontSize="xl">{title}</Dialog.Title>
              <Button size="sm" variant="ghost" onClick={onClose} disabled={locked}>
                Close
              </Button>
            </Flex>
          </Dialog.Header>
          <Dialog.Body pb="5">
            <Stack gap="2">{children}</Stack>
          </Dialog.Body>
        </Dialog.Content>
      </Dialog.Positioner>
    </Portal>
  </Dialog.Root>
);
export const WriteStatus = ({
  state,
}: {
  state: { message?: string; locked: boolean; isPending: boolean; retrySame: () => void };
}) =>
  state.message ? (
    <Notice role="alert">
      {state.message}
      {state.locked && (
        <Button size="sm" ml="2" disabled={state.isPending} onClick={state.retrySame}>
          Retry same save
        </Button>
      )}
    </Notice>
  ) : null;
export const EvaluationRows = ({
  evaluations,
  onSuggest,
}: {
  evaluations: Evaluation[];
  onSuggest?: (e: Evaluation) => void;
}) => (
  <Stack gap="2">
    {!evaluations.length && (
      <Text fontSize="sm" color="fg.muted">
        No active progression rules for this period.
      </Text>
    )}
    {evaluations.map((e) => (
      <Panel key={e.rule.key} gap="2">
        <Flex justify="space-between" align="start" gap="2" wrap="wrap">
          <Text fontWeight="medium">
            {e.title} · v{e.rule.version}
          </Text>
          <Badge colorPalette={e.status === "eligible" ? "teal" : "gray"}>{human(e.status)}</Badge>
        </Flex>
        <Text fontSize="sm">
          {human(e.criterion.aggregation)} · {human(e.criterion.comparison)} {e.criterion.threshold}{" "}
          {e.metric.unit} · minimum {e.criterion.minimumSamples} samples
        </Text>
        <Text fontSize="sm" color="fg.muted">
          Measured: {displayNumber(e.value, " " + e.metric.unit)} · {e.measured} measured /{" "}
          {e.missing} missing
        </Text>
        <Text fontSize="sm">
          {human(e.recommendation.action)} · {human(e.recommendation.scope)} —{" "}
          {e.recommendation.description}
        </Text>
        {!!e.samples.length && (
          <Box as="details">
            <Box as="summary" cursor="pointer" fontSize="sm">
              Inspect {e.samples.length} evidence samples
            </Box>
            <Stack gap="1" maxH="180px" overflowY="auto">
              {e.samples.map((sample, index) => (
                <Text key={index} fontSize="xs">
                  {sample.kind === "component"
                    ? sample.date + " · " + sample.componentKey
                    : (sample.localDate ?? sample.recordedAt)}{" "}
                  · {displayNumber(sample.value, " " + sample.unit)}
                </Text>
              ))}
            </Stack>
          </Box>
        )}
        {e.status === "eligible" && onSuggest && (
          <Button size="sm" alignSelf="start" variant="outline" onClick={() => onSuggest(e)}>
            Review suggestion
          </Button>
        )}
      </Panel>
    ))}
  </Stack>
);
const changeValue = (v: unknown) =>
  v == null ? "None" : typeof v === "string" ? v : JSON.stringify(v, null, 2);
export const ChangeList = ({ changes }: { changes: Change[] }) => (
  <Stack gap="2">
    <Heading size="sm">Changes to publication</Heading>
    {!changes.length && <Notice>No changes returned by preview.</Notice>}
    {changes.map((c, i) => (
      <Box key={c.identity + ":" + i} borderBottomWidth="1px" py="2" minW="0">
        <Text fontWeight="medium">{human(c.kind)}</Text>
        <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere">
          {c.identity}
        </Text>
        <Flex gap="3" wrap="wrap" mt="2">
          {[
            ["Before", c.before],
            ["After", c.after],
          ].map(([label, value]) => (
            <Box key={String(label)} flex="1 1 130px" minW="0">
              <Text fontSize="xs" color="fg.muted">
                {String(label)}
              </Text>
              <Text
                fontSize="sm"
                whiteSpace="pre-wrap"
                overflowWrap="anywhere"
                maxH="250px"
                overflowY="auto"
              >
                {changeValue(value)}
              </Text>
            </Box>
          ))}
        </Flex>
      </Box>
    ))}
  </Stack>
);
