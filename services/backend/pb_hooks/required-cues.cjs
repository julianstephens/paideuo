const actualComponentSeconds = (component, completion, result) => {
  const sections = (completion?.timing?.sections ?? []).filter(
    (s) => s.target?.kind === "component" && s.target.key === component.key,
  );
  return sections.length
    ? Math.max(
        ...sections.map((s) =>
          Math.max(0, (s.activeDurationMs ?? s.stoppedAt - s.startedAt) / 1000),
        ),
      )
    : typeof result?.durationMin === "number" &&
        Number.isFinite(result.durationMin) &&
        result.durationMin >= 0
      ? result.durationMin * 60
      : null;
};
// Cue time is relative to the work portion, matching saved cueSeconds.
const reachedCueRequirements = (component, completion, result) => {
  const protocol = component.samplingProtocol;
  if (!protocol?.requiredCueMeasurements?.length || protocol.kind === "run_walk") return [];
  const targets = component.targets ?? {};
  const segments = targets.segments ?? [];
  let warmup = 0;
  for (const segment of segments) {
    if (segment.type !== "warmup") break;
    warmup += segment.duration_seconds;
  }
  const actual = actualComponentSeconds(component, completion, result);
  if (actual == null) return [];
  const reached = Math.max(0, actual - warmup);
  const cues = [];
  const add = (seconds, cueKey, fields) => {
    if (seconds > reached || seconds <= 0) return;
    for (const field of fields)
      if (protocol.requiredCueMeasurements.includes(field)) cues.push({ cueKey, field, seconds });
  };
  const cycling = protocol.kind === "cycling_4x4";
  if (cycling || protocol.kind === "walking_intervals") {
    const work = targets.work_seconds || (cycling ? 240 : 0);
    const rest = targets.rest_seconds ?? (cycling ? 180 : 0);
    const count = Math.min(targets.repetitions ?? (cycling ? 4 : 0), cycling ? 4 : 360);
    const explicit = segments.some((s) => s.type === "work");
    const phases = explicit
      ? segments
      : Array.from({ length: work > 0 ? count : 0 }, (_, i) => [
          { type: "work", duration_seconds: work },
          ...(rest && i < count - 1 ? [{ type: "recovery", duration_seconds: rest }] : []),
        ]).flat();
    let time = explicit ? -warmup : 0,
      bout = 0;
    for (const phase of phases) {
      if (phase.duration_seconds <= 0) continue;
      if (phase.type === "work") bout++;
      if (cycling && bout > 4) break;
      const end = time + phase.duration_seconds;
      if (cycling && phase.type === "work") {
        for (
          let minute = 1;
          minute <= Math.min(4, Math.floor(phase.duration_seconds / 60));
          minute++
        )
          add(time + minute * 60, `bout:${bout}:minute:${minute}`, ["watts"]);
      } else if (!cycling && bout > 0 && ["work", "recovery"].includes(phase.type))
        add(end, `bout:${bout}:${phase.type}`, ["talk"]);
      time = end;
    }
  } else {
    const benchmark = protocol.kind === "cycling_benchmark";
    const walking = protocol.kind === "walking";
    const step = benchmark
      ? 60
      : protocol.kind === "cycling_endurance"
        ? 600
        : walking
          ? (protocol.intervalMinutes ?? 10) * 60
          : 300;
    const cooldown = segments.findIndex((s) => s.type === "cooldown");
    const end =
      cooldown < 0
        ? 21600
        : segments.slice(0, cooldown).reduce((sum, s) => sum + s.duration_seconds, 0) - warmup;
    for (
      let seconds = step;
      seconds <= Math.min(reached, end, benchmark ? 900 : 21600);
      seconds += step
    )
      add(seconds, `elapsed:${seconds}`, [
        ...(!walking && (!benchmark || seconds % 180 === 0) ? ["watts"] : []),
        ...(!benchmark || seconds % 300 === 0 ? ["talk"] : []),
      ]);
  }
  return [...new Map(cues.map((c) => [c.cueKey + ":" + c.field, c])).values()];
};
// oxlint-disable-next-line import/no-commonjs
module.exports = { reachedCueRequirements, actualComponentSeconds };
