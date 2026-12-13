import { Badge, Box, Button, Flex, Grid, Heading, Link, Stack, Text } from "@chakra-ui/react";
import { Link as RouterLink } from "react-router";
import { Disclosure, Notice, Panel } from "../../components/ui";
import { sessionCalendarUrl } from "../calendar/session-links";
import { blockEditorPath } from "../programs/programs";
import type { AnalysisCounts, AnalysisEvidence, MetricsReport } from "../compliance/metrics";
import type { DurationUnit } from "../recovery/recovery";

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const percent = (value: number | null) => value === null ? "Not available" : number.format(value * 100) + "%";
const duration = (value: number | null, unit: DurationUnit) => value === null ? "Not measured" : number.format(unit === "hours" ? value / 60 : value) + (unit === "hours" ? " h" : " min");
const coverage = (counts: AnalysisCounts) => counts.eligible ? percent(counts.recorded / counts.eligible) : "No eligible requirements";

export const AnalysisOverview = ({ report, unit, programId }: { report: MetricsReport; unit: DurationUnit; programId?: string }) => {
  const { total, analysis } = report;
  const cards = [
    { label: "Compliance", value: percent(total.compliance.adherence), detail: "Required workouts due or resolved" },
    { label: "Recorded strength volume", value: analysis?.strengthVolumeKg == null ? "Not measured" : number.format(analysis.strengthVolumeKg) + " kg", detail: analysis ? analysis.measuredSets + " measured sets · load × reps" : "Evidence unavailable" },
    { label: "Session RPE", value: total.averageRpe == null ? "Not measured" : number.format(total.averageRpe), detail: total.measuredRpe + " measured sessions" },
    { label: "Aerobic time", value: duration(total.compliance.aerobicMinutes, unit), detail: "Recorded in selected period" },
  ];
  const exportReport = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url; anchor.download = "paideuo-analysis.json"; anchor.click();
    URL.revokeObjectURL(url);
  };
  return <Stack gap="4">
    <Flex justify="end"><Button size="sm" variant="outline" onClick={exportReport}>Export report (JSON)</Button></Flex>
    <Grid templateColumns={{ base:"repeat(2, minmax(0, 1fr))", lg:"repeat(4, minmax(0, 1fr))" }} gap="3">
      {cards.map(card => <Panel key={card.label} gap="1"><Text fontSize="xs" color="fg.muted" textTransform="uppercase">{card.label}</Text><Heading size="xl">{card.value}</Heading><Text fontSize="xs" color="fg.muted">{card.detail}</Text></Panel>)}
    </Grid>
    <Panel gap="3">
      <Heading size="md" as="h2">Evidence for plan adjustments</Heading>
      {total.compliance.unresolved > 0 && <Text>{total.compliance.unresolved} past workouts remain unresolved. Review their execution status before changing the plan.</Text>}
      {analysis && analysis.counts.missing > 0 && <Text>{analysis.counts.missing} known required measurements are missing. Review source records below.</Text>}
      {analysis && analysis.counts.indeterminate > 0 && <Text>{analysis.counts.indeterminate} components have unknown cue eligibility; coverage cannot establish those opportunities.</Text>}
      <Text fontSize="sm" color="fg.muted">Use recorded evidence and review notes to decide adjustments. No automatic progression recommendation is inferred.</Text>
      <Flex gap="2" wrap="wrap">
        <Button asChild size="sm" variant="outline"><RouterLink to="/schedule">Review schedule</RouterLink></Button>
        {programId && report.blockId && <Button asChild size="sm" variant="outline"><RouterLink to={blockEditorPath(programId, report.blockId)}>Adjust block</RouterLink></Button>}
        {programId && <Button asChild size="sm" variant="outline"><RouterLink to={"/analysis?" + new URLSearchParams({view:"reviews",program:programId})}>Weekly reviews</RouterLink></Button>}
      </Flex>
    </Panel>
  </Stack>;
};

export const MeasurementEvidence = ({ evidence }: { evidence?: AnalysisEvidence }) => {
  if (!evidence) return <Notice>Required measurement evidence is unavailable for this report.</Notice>;
  const { counts, groups, rows } = evidence;
  return <Panel as="section" gap="3">
    <Heading as="h2" size="md">Required measurement coverage</Heading>
    <Text fontSize="xl" fontWeight="semibold">{coverage(counts)}</Text>
    <Text>{counts.recorded} recorded · {counts.missing} missing · {counts.unavailable} acknowledged unavailable · {counts.indeterminate} components with unknown eligibility</Text>
    <Text fontSize="sm" color="fg.muted">Coverage counts recorded outcomes over known eligible requirements; unavailable outcomes stay in the denominator. Unknown and unreached opportunities are excluded. This is not workout adherence.</Text>
    <Text fontSize="sm">{evidence.restDays} scheduled rest dates · {evidence.completed} completed workouts. Missing HR is not inferred from missing timing or required measurement coverage; unsynced device-only records are not included.</Text>
    {groups.length > 0 && <Stack gap="2">
      <Heading as="h3" size="sm">Coverage by component classification</Heading>
      {groups.map(group => <Box key={group.name}>
        <Flex justify="space-between" gap="2"><Text textTransform="capitalize">{group.name}</Text><Text>{coverage(group)}</Text></Flex>
        {group.eligible > 0 && <Flex h="2" bg="bg.muted" borderRadius="full" overflow="hidden" aria-hidden="true">
          <Box bg="teal.solid" w={100 * group.recorded / group.eligible + "%"} />
          <Box bg="orange.solid" w={100 * group.missing / group.eligible + "%"} />
          <Box bg="gray.solid" w={100 * group.unavailable / group.eligible + "%"} />
        </Flex>}
        <Text fontSize="xs" color="fg.muted">{group.recorded} recorded / {group.eligible} eligible · {group.missing} missing · {group.unavailable} unavailable · {group.indeterminate} unknown components</Text>
      </Box>)}
      <Text fontSize="xs" color="fg.muted">Teal: recorded · orange: missing · gray: unavailable</Text>
    </Stack>}
    {!rows.length && <Notice>No completed workout records in this scope.</Notice>}
    {rows.length > 0 && <Disclosure label={"Workout evidence (" + rows.length + ")"}>
      <Stack gap="3">{rows.map(row => <Box key={row.id} borderTopWidth="1px" pt="3">
        <Flex justify="space-between" align="center" wrap="wrap"><Link asChild variant="underline"><RouterLink to={sessionCalendarUrl(row.date,row.id)}>{row.title} · {row.date}</RouterLink></Link>
          <Badge variant="surface">{row.completeness.state}</Badge></Flex>
        <Text fontSize="xs" color="fg.muted">{row.hasTiming ? "Timing recorded" : "No workout timer recorded"} · Open source workout for heart-rate recording and component results.</Text>
        {row.completeness.outcomes.map(outcome => <Text key={JSON.stringify(outcome.measurement)} fontSize="sm">{outcome.component} · {outcome.measurement.scope} {outcome.measurement.field}{outcome.measurement.scope === "cue" ? " · " + outcome.measurement.cueKey : ""}: {outcome.state}{outcome.reason ? " — " + outcome.reason : ""}</Text>)}
        {row.notReached.map(outcome => <Text key={JSON.stringify(outcome.measurement)} fontSize="sm">{outcome.component} · {outcome.measurement.scope === "cue" ? outcome.measurement.cueKey : ""} · {outcome.measurement.field}: not reached</Text>)}
        {row.completeness.indeterminate.map(item => <Text key={item.componentKey} fontSize="sm">{item.component}: unknown eligibility — {item.reason}</Text>)}
        {row.completeness.counts.missing > 0 && <Link asChild variant="underline" fontSize="sm"><RouterLink to={sessionCalendarUrl(row.date,row.id,true)}>Review incomplete record</RouterLink></Link>}
      </Box>)}</Stack>
    </Disclosure>}
  </Panel>;
};
