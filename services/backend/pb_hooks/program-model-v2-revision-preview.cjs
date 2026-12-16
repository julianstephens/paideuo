/* oxlint-disable import/no-commonjs */
const { serialize } = require("./program-model-v2-domain.cjs");
const { evaluateScheduleConstraints } = require("./program-model-v2-constraints.cjs");

// This module creates a PROPOSAL ONLY. Its input evidence must come from
// owner-scoped server reads in the eventual API, never a client-supplied status.
// There is deliberately no persistence or confirmation path in this module.
const dateMs = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("Invalid local civil date");
  }
  const ms = Date.parse(value + "T00:00:00.000Z");
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value) {
    throw new Error("Invalid local civil date");
  }
  return ms;
};
const plusDays = (date, days) =>
  new Date(dateMs(date) + days * 86400000).toISOString().slice(0, 10);
const key = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(value);
const commandTypes = new Set(["move", "postpone", "skip"]);
const previewRevision = ({
  projection,
  command,
  evidence,
  expectedRevision,
  currentRevision,
  todayLocalDate,
  protectedDates = [],
  hostBindings = [],
}) => {
  if (
    !projection ||
    !Array.isArray(projection.prescriptionContributions) ||
    !Array.isArray(evidence) ||
    !Array.isArray(protectedDates) ||
    !Array.isArray(hostBindings) ||
    !key(expectedRevision) ||
    !key(currentRevision)
  ) {
    throw new Error("Revision preview requires complete server evidence and revision tokens");
  }
  dateMs(todayLocalDate);
  if (expectedRevision !== currentRevision) {
    return {
      ready: false,
      conflicts: [{ code: "stale_revision", severity: "hard" }],
      changes: [],
      baseRevision: currentRevision,
    };
  }
  if (
    !command ||
    typeof command !== "object" ||
    Array.isArray(command) ||
    !commandTypes.has(command.kind) ||
    !key(command.contributionIdentity) ||
    Object.keys(command).some(
      (k) =>
        ![
          "kind",
          "contributionIdentity",
          "toLocalDate",
          "postponeDays",
          "reason",
          "scope",
        ].includes(k),
    ) ||
    (command.reason != null &&
      (typeof command.reason !== "string" ||
        !command.reason.trim() ||
        command.reason.length > 1000))
  ) {
    throw new Error("Invalid V2 revision command");
  }
  if (command.scope != null && command.scope !== "contribution") {
    throw new Error("Only explicitly attributed contribution scope is supported");
  }
  const usedDate = command.kind === "move";
  if (usedDate) {
    if (command.postponeDays !== undefined) throw new Error("Move cannot specify postponeDays");
    dateMs(command.toLocalDate);
  } else if (command.kind === "postpone") {
    if (
      command.toLocalDate !== undefined ||
      !Number.isSafeInteger(command.postponeDays) ||
      command.postponeDays < 1 ||
      command.postponeDays > 365
    )
      throw new Error("Postpone requires 1–365 civil days");
  } else if (command.toLocalDate !== undefined || command.postponeDays !== undefined) {
    throw new Error("Skip cannot specify a target date");
  }
  const byId = new Map();
  for (const c of projection.prescriptionContributions) {
    if (!key(c.identity) || byId.has(c.identity))
      throw new Error("Duplicate or invalid projection identity");
    dateMs(c.plannedLocalDate);
    byId.set(c.identity, c);
  }
  const base = byId.get(command.contributionIdentity);
  if (!base) throw new Error("Requested contribution is not in the validated projection");
  const proof = new Map();
  for (const item of evidence) {
    if (!key(item.identity) || proof.has(item.identity))
      throw new Error("Duplicate or invalid evidence identity");
    proof.set(item.identity, item);
  }
  // Absence of evidence is UNKNOWN, not evidence that a draft can be
  // modified. A server may supply {state:"draft"} explicitly.
  const record = proof.get(base.identity);
  if (!record || !["draft", "planned", "completed", "skipped", "deleted"].includes(record.state)) {
    return {
      ready: false,
      baseRevision: currentRevision,
      changes: [],
      conflicts: [
        {
          code: "historical_evidence_unverified",
          severity: "hard",
          contributionIdentity: base.identity,
        },
      ],
    };
  }
  const issues = [];
  const hard = (code, details = {}) =>
    issues.push({ code, severity: "hard", contributionIdentity: base.identity, ...details });
  if (record.state === "completed" || record.state === "skipped" || record.state === "deleted")
    hard("immutable_execution_or_deletion", { state: record.state });
  if (record.state === "planned" && base.plannedLocalDate < todayLocalDate)
    hard("historical_planned_date");
  if (projection.conflicts?.length)
    hard("baseline_projection_conflicts", { count: projection.conflicts.length });
  if (projection.unknown?.length)
    hard("baseline_projection_unverified", { count: projection.unknown.length });
  if (projection.warnings?.length)
    hard("baseline_projection_warnings_unacknowledged", { count: projection.warnings.length });
  const targetDate =
    command.kind === "skip"
      ? null
      : usedDate
        ? command.toLocalDate
        : plusDays(base.plannedLocalDate, command.postponeDays);
  if (targetDate != null && targetDate < todayLocalDate) hard("target_date_in_past");
  if (targetDate != null && targetDate === base.plannedLocalDate) hard("no_op_revision");
  if (command.kind === "skip" && record.state !== "planned") hard("skip_requires_planned");
  if (command.kind !== "skip" && !["draft", "planned"].includes(record.state))
    hard("move_requires_draft_or_planned");
  if (hostBindings.some((b) => b.contributionIdentity === base.identity))
    hard("host_revalidation_required", { message: "#135 must revalidate composition host" });
  // Do not erase historical source attribution, prescription version or
  // snapshot. A proposed change references only the stable identity.
  const after =
    command.kind === "skip"
      ? { plannedLocalDate: base.plannedLocalDate, state: "skipped" }
      : { plannedLocalDate: targetDate, state: record.state };
  const change = {
    identity: base.identity,
    trackKey: base.trackKey,
    occurrenceId: base.occurrenceId,
    kind: command.kind,
    before: { plannedLocalDate: base.plannedLocalDate, state: record.state },
    after,
  };
  const other = projection.prescriptionContributions.filter((x) => x.identity !== base.identity);
  if (command.kind === "skip") {
    for (const dependent of other) {
      if (
        (dependent.dependencies ?? []).some((d) => d.beforeContributionIdentity === base.identity)
      )
        hard("dependent_requires_resolution_on_skip", { dependentIdentity: dependent.identity });
    }
  }
  if (targetDate != null) {
    const newPlacement = { ...base, plannedLocalDate: targetDate };
    const constraints = { ...base.constraints, dependencies: base.dependencies };
    const candidate = evaluateScheduleConstraints({
      occurrences: [newPlacement],
      byOccurrence: { [base.identity]: constraints },
      protectedDates,
      range: projection.range,
    });
    issues.push(...candidate.conflicts.map((c) => ({ ...c, severity: "hard" })));
    issues.push(
      ...candidate.unknown.map((c) => ({
        ...c,
        severity: "hard",
        code: "constraint_unverified",
        originalCode: c.code,
      })),
    );
    if (candidate.warnings.length)
      hard("constraint_warning_requires_confirmation", { warnings: candidate.warnings });
    // Co-dated independent contributions require a host/standalone check
    // under #135; a calendar collision is not automatic composition.
    // This blocks confirmation until that domain is integrated.
    for (const peer of other) {
      if (peer.plannedLocalDate === targetDate)
        hard("co_dated_contributions_require_composition_review", {
          otherContributionIdentity: peer.identity,
        });
    }
    // Contribution-scope movement never implicitly shifts dependents.
    for (const dependent of other) {
      for (const dependency of dependent.dependencies ?? []) {
        if (dependency.beforeContributionIdentity !== base.identity) continue;
        const min = dependency.minSeparationDays ?? 0;
        const earliest = plusDays(targetDate, min);
        if (dependent.plannedLocalDate < earliest)
          hard("dependent_contribution_requires_separate_proposal", {
            dependentIdentity: dependent.identity,
            earliestLocalDate: earliest,
          });
      }
    }
  }
  issues.sort((a, b) => serialize(a).localeCompare(serialize(b)));
  const ready = issues.length === 0;
  const receiptInput = serialize({ baseRevision: currentRevision, command, change, issues });
  return {
    ready,
    baseRevision: currentRevision,
    changes: [change],
    conflicts: issues,
    receiptInput,
    requiresExplicitConfirmation: true,
  };
};
module.exports = { previewRevision };
