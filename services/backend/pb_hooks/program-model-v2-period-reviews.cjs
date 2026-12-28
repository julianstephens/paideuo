/* oxlint-disable import/no-commonjs */
const { fields, key, integer, text, ref } = require("./program-model-v2-planning-library.cjs");
const ledger = require("./program-model-v2-review-ledger.cjs");
const { hash, bad, conflict } = ledger;
const { civil, progressionFor } = require("./program-model-v2-review-rules.cjs");
const { addCivilDays } = require("./program-model-v2-projection.cjs");
const { serialize } = require("./program-model-v2-domain.cjs");
const same = (a, b) => serialize(a) === serialize(b);
const notesFields = ["worked", "didNotWork", "recoveryObservations", "adjustments"];
const notesValid = (notes) =>
  fields(notes, notesFields) &&
  Object.values(notes).every((v) => typeof v === "string" && v.length <= 10000);
const scope = (db, programId, owner) => {
  const [program] = db.findRecordsByFilter(
    "paideuo_programs",
    "id = {:id} && owner = {:owner}",
    "",
    1,
    0,
    { id: programId, owner },
  );
  if (!program || program.id !== programId || program.getString("owner") !== owner)
    throw new NotFoundError("Program not found.");
  const native = require("./program-model-v2-native-read.cjs");
  const selection = native.read(db, programId, owner);
  if (!selection) conflict("A selected native V2 publication is required for period review.");
  const workspace = require("./program-model-v2-published-workspace.cjs").workspace(
    db,
    programId,
    owner,
    selection.plan,
  );
  return { program, selection, workspace };
};
const periods = (programId, workspace) => {
  const { startLocalDate: start, endLocalDate: end } = workspace.anchor;
  const list = [];
  const add = (selector, window, label) =>
    list.push({
      key: "period:" + hash({ programId, selector }),
      selector,
      window,
      label,
    });
  add({ kind: "program" }, { start, end }, "Program");
  let weekStart = addCivilDays(start, -((new Date(start).getUTCDay() + 6) % 7));
  while (weekStart <= end) {
    const weekEnd = addCivilDays(weekStart, 6);
    add(
      { kind: "calendarWeek", weekStart },
      { start: weekStart < start ? start : weekStart, end: weekEnd > end ? end : weekEnd },
      "Week of " + weekStart,
    );
    weekStart = addCivilDays(weekStart, 7);
  }
  const phases = new Map();
  for (const c of workspace.cycles) {
    add(
      { kind: "microcycle", cycleInstanceKey: c.key },
      { start: c.startLocalDate, end: c.endLocalDate },
      c.cycleName,
    );
    if (!c.phaseKey) continue;
    if (!phases.has(c.phaseKey))
      phases.set(c.phaseKey, { start: c.startLocalDate, end: c.endLocalDate, label: c.phaseName });
    else phases.get(c.phaseKey).end = c.endLocalDate;
  }
  for (const [cycleInstanceKey, p] of phases)
    add({ kind: "mesocycle", cycleInstanceKey }, { start: p.start, end: p.end }, p.label);
  return list;
};
const selectorValid = (p) =>
  (fields(p, ["kind"]) && p.kind === "program") ||
  (fields(p, ["kind", "weekStart"]) && p.kind === "calendarWeek" && civil(p.weekStart)) ||
  (fields(p, ["kind", "cycleInstanceKey"]) &&
    ["microcycle", "mesocycle"].includes(p.kind) &&
    typeof p.cycleInstanceKey === "string" &&
    p.cycleInstanceKey.length > 0 &&
    p.cycleInstanceKey.length <= 200);
const capture = (db, programId, owner, selector, context = scope(db, programId, owner)) => {
  if (!selectorValid(selector)) bad("Choose a calendar week, cycle instance or program.");
  const { workspace, selection } = context;
  const period = periods(programId, workspace).find((p) => same(p.selector, selector));
  if (!period) bad("Period is not in the selected publication.");
  const { window } = period;
  const native = require("./program-model-v2-native-read.cjs");
  const selected = native.ready(selection, null);
  if (!selected) conflict("Selected execution evidence is not compatible with review.");
  const retained = require("./program-model-v2-recorded-workouts.cjs").read(
    db,
    programId,
    owner,
    null,
    new Set(selection.plan.items.map((i) => i.executionId)),
  );
  const asOfLocalDate = require("./program-model-v2-successor-revision.cjs").todayFor(
    workspace.anchor.timezone,
  );
  const sessions = [...selected, ...retained]
    .filter((s) => s.scheduledDate >= window.start && s.scheduledDate <= window.end)
    .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.id.localeCompare(b.id))
    .map((s) => ({
      ...s,
      today: asOfLocalDate,
      planned: s.prescription.plannedDurationMin ?? null,
      plannedIntensity: s.prescription.plannedIntensity ?? null,
      actual: s.completion?.actualDurationMin ?? null,
    }));
  if (new Set(sessions.map((s) => s.id)).size !== sessions.length)
    conflict("Duplicate review session identity.");
  const metrics = require("./metrics.js");
  const checkInRows = db.findRecordsByFilter(
    "paideuo_daily_recovery",
    "owner = {:owner} && date >= {:start} && date <= {:end}",
    "date,id",
    0,
    0,
    { owner, ...window },
  );
  const entries = checkInRows.map((r) => {
    if (
      r.getString("owner") !== owner ||
      r.getString("date") < window.start ||
      r.getString("date") > window.end
    )
      conflict("Foreign or out-of-period check-in evidence.");
    return require("./daily-check-ins.js").entryData(r);
  });
  const progression = progressionFor(db, owner, programId, window, sessions);
  const proof = {
    programId,
    period,
    asOfLocalDate,
    publicationVersion: selection.authorityVersion,
    selectionId: selection.selectionId,
    authorityBasis: selection.basis.basisHash,
    sessions: sessions.map((s) => ({
      id: s.id,
      date: s.scheduledDate,
      revision: s.revision,
      status: s.status,
      evidenceHash: hash({
        prescription: s.prescription,
        completion: s.completion,
        componentResults: s.componentResults,
        ...(s.componentExecutions === undefined
          ? {}
          : { componentExecutions: s.componentExecutions }),
        ...(s.componentExecutionRevision === undefined
          ? {}
          : { componentExecutionRevision: s.componentExecutionRevision }),
      }),
    })),
    checkIns: checkInRows.map((r, i) => ({
      id: r.id,
      date: entries[i].date,
      evidenceHash: hash(entries[i]),
    })),
    progression,
  };
  const reviewEvidence = require("./program-model-v2-review-evidence.cjs");
  return {
    period,
    evidence: proof,
    evidenceHash: hash(proof),
    total: metrics.summarize(sessions, entries, window),
    protectedRestDays: reviewEvidence.protectedRestDays(workspace, window),
    trackEvidence: reviewEvidence.trackEvidence(selection.plan, workspace, sessions, {
      native: true,
    }),
    analysis: require("./analysis-evidence.cjs").analysisEvidence(sessions),
  };
};
const programEvent = (event) => ({
  programId: event.request.pathValue("programId"),
  owner: event.auth.id,
});
const txEvent = (event, handler) => {
  let result;
  event.app.runInTransaction((db) => {
    result = handler(db, programEvent(event));
  });
  return event.json(result.replayed === false ? 201 : 200, result);
};
const verifyApplied = (db, owner, decision) => {
  const p = decision.payload,
    result = p.resultingRevision;
  if (p.status !== "applied") return;
  if (!result || result.status !== "committed") conflict("Review decision receipt is missing.");
  const [receipt] = db.findRecordsByFilter(
    "paideuo_v2_revisions",
    "program = {:programId} && operation_id = {:operationId}",
    "",
    2,
    0,
    { programId: p.programId, operationId: result.operationId },
  );
  const saved = receipt
    ? JSON.parse(receipt.getString("after_state") || "{}").revisionPublicationResult
    : null;
  if (
    !receipt ||
    receipt.getString("owner") !== owner ||
    receipt.getString("kind") !== "publish_revision" ||
    saved?.revisionReceiptId !== result.revisionReceiptId ||
    saved.version !== result.publicationVersion ||
    saved.previewHash !== p.previewHash ||
    saved.previewId !== p.previewId
  )
    conflict("Review decision revision receipt requires reconciliation.");
};
const list = (event) =>
  txEvent(event, (db, { programId, owner }) => {
    const context = scope(db, programId, owner);
    const reviews = ledger.read(db, owner, "review"),
      decisions = ledger.read(db, owner, "decision");
    const filter = (p) => p.programId === programId;
    for (const chain of decisions.chains.values())
      for (const decision of chain)
        if (filter(decision.payload)) verifyApplied(db, owner, decision);
    return {
      programId,
      publicationVersion: context.selection.authorityVersion,
      authorityBasis: context.selection.basis.basisHash,
      periods: periods(programId, context.workspace),
      reviews: ledger.groups(reviews, filter),
      decisions: ledger.groups(decisions, filter),
    };
  });
const preview = (event) => {
  const input = event.requestInfo().body;
  if (!fields(input, ["period"])) bad();
  return txEvent(event, (db, { programId, owner }) => {
    const result = capture(db, programId, owner, input.period);
    return {
      ...result,
      version: ledger.read(db, owner, "review").chains.get(result.period.key)?.at(-1)?.version ?? 0,
    };
  });
};
const requestValid = (input) =>
  key(input.operationId) && integer(input.expectedVersion, 0, 2147483646);
const digest = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const save = (event) => {
  const input = event.requestInfo().body;
  if (
    !fields(input, ["period", "expectedVersion", "expectedEvidenceHash", "operationId", "notes"]) ||
    !requestValid(input) ||
    !selectorValid(input.period) ||
    !digest(input.expectedEvidenceHash) ||
    !notesValid(input.notes)
  )
    bad();
  return txEvent(event, (db, { programId, owner }) => {
    // The durable identity is the selected cycle instance (not its mutable
    // dates), calendar week, or program. Each saved version pins the window.
    const request = { ...input, key: "period:" + hash({ programId, selector: input.period }) };
    const records = ledger.read(db, owner, "review");
    const prior = ledger.replay(records, request);
    if (prior) return prior;
    const result = capture(db, programId, owner, input.period);
    if (result.evidenceHash !== input.expectedEvidenceHash)
      conflict("Review evidence changed; refresh the preview.");
    return ledger.append(db, owner, "review", records, request, {
      programId,
      period: result.period,
      evidenceHash: result.evidenceHash,
      evidence: result.evidence,
      notes: input.notes,
    });
  });
};
const currentReview = (db, programId, owner, reviewRef) => {
  const records = ledger.read(db, owner, "review"),
    found = ledger.resolve(records, reviewRef);
  if (
    found.payload.programId !== programId ||
    records.chains.get(found.key).at(-1).version !== found.version
  )
    conflict("Select the latest review of this program.");
  const reviewed = capture(db, programId, owner, found.payload.period.selector);
  if (
    hash({ ...reviewed.evidence, asOfLocalDate: found.payload.evidence.asOfLocalDate }) !==
    found.payload.evidenceHash
  )
    conflict("Review evidence or publication changed; save a fresh review.");
  return found;
};
const proposalValid = (p) =>
  (fields(p, ["kind", "commands"]) &&
    p.kind === "occurrence" &&
    Array.isArray(p.commands) &&
    p.commands.length > 0 &&
    p.commands.length <= 100) ||
  (fields(p, ["kind", "draftId"]) && p.kind === "structural" && key(p.draftId));
const assess = (db, programId, owner, proposed, selection) => {
  const successor = require("./program-model-v2-successor-revision.cjs");
  if (proposed.kind === "occurrence")
    return successor.assess(db, programId, owner, {
      commands: proposed.commands,
      expectedPublicationVersion: selection.authorityVersion,
      expectedAuthorityBasis: selection.basis.basisHash,
    });
  const structural = require("./program-model-v2-structural-revision.cjs");
  return structural.inspect(
    db,
    programId,
    owner,
    selection,
    structural.readDraft(db, programId, owner, proposed.draftId).draft,
  );
};
const propose = (event) => {
  const input = event.requestInfo().body;
  if (
    !fields(
      input,
      ["key", "operationId", "expectedVersion", "review", "interpretation", "proposal"],
      ["progressionRule"],
    ) ||
    !requestValid(input) ||
    !key(input.key) ||
    input.expectedVersion !== 0 ||
    !ref(input.review) ||
    !text(input.interpretation, 10000) ||
    !proposalValid(input.proposal) ||
    (input.progressionRule !== undefined && !ref(input.progressionRule))
  )
    bad();
  return txEvent(event, (db, { programId, owner }) => {
    const request = { ...input, programId, action: "propose" };
    const decisions = ledger.read(db, owner, "decision"),
      prior = ledger.replay(decisions, request);
    if (prior) return prior;
    const review = currentReview(db, programId, owner, input.review);
    const progression =
      input.progressionRule &&
      review.payload.evidence.progression.find((p) => same(p.rule, input.progressionRule));
    if (input.progressionRule && progression?.status !== "eligible")
      bad("The reviewed progression rule is not eligible.");
    if (progression) {
      const scope = progression.recommendation.scope;
      if (
        (scope === "occurrence" &&
          (input.proposal.kind !== "occurrence" ||
            input.proposal.commands.some(
              (c) => !["occurrence", "contribution"].includes(c.scope),
            ))) ||
        (scope === "source-prescription" &&
          (input.proposal.kind !== "occurrence" ||
            input.proposal.commands.some((c) => c.scope !== "source-prescription"))) ||
        (["cycle", "program"].includes(scope) && input.proposal.kind !== "structural")
      )
        bad("Proposal must match the progression recommendation scope.");
    }
    const { selection } = scope(db, programId, owner);
    const assessment = assess(db, programId, owner, input.proposal, selection);
    if (!assessment.ready) conflict("Proposed revision is blocked; review the revision preview.");
    return ledger.append(db, owner, "decision", decisions, request, {
      programId,
      review: input.review,
      evidenceHash: review.payload.evidenceHash,
      interpretation: input.interpretation,
      proposal: input.proposal,
      scope:
        input.proposal.kind === "structural"
          ? ["cycle", "program"]
          : [...new Set(input.proposal.commands.map((c) => c.scope))].sort(),
      progressionRule: input.progressionRule ?? null,
      status: "proposed",
      previewId: assessment.previewId,
      previewHash: assessment.previewHash,
      publicationVersion: selection.authorityVersion,
      authorityBasis: selection.basis.basisHash,
      changes: assessment.changes,
      resultingRevision: null,
    });
  });
};
const transition = (event, action) => {
  const input = event.requestInfo().body;
  if (
    !fields(input, [
      "key",
      "expectedVersion",
      "operationId",
      "decision",
      ...(action === "apply" ? ["confirm"] : ["reason"]),
    ]) ||
    !requestValid(input) ||
    !key(input.key) ||
    !ref(input.decision) ||
    input.decision.key !== input.key ||
    input.expectedVersion !== input.decision.version ||
    (action === "apply" ? input.confirm !== true : !text(input.reason, 2000))
  )
    bad();
  return txEvent(event, (db, { programId, owner }) => {
    const request = { ...input, programId, action };
    const decisions = ledger.read(db, owner, "decision"),
      prior = ledger.replay(decisions, request);
    if (prior) {
      verifyApplied(db, owner, prior);
      return prior;
    }
    const decision = ledger.resolve(decisions, input.decision);
    ledger.head(decisions, request);
    const p = decision.payload;
    if (p.programId !== programId || p.status !== "proposed")
      conflict("Only an owned proposed decision can be resolved.");
    if (action === "dismiss")
      return ledger.append(db, owner, "decision", decisions, request, {
        ...p,
        status: "dismissed",
        resolution: input.reason,
      });
    currentReview(db, programId, owner, p.review);
    const { selection } = scope(db, programId, owner);
    if (
      selection.authorityVersion !== p.publicationVersion ||
      selection.basis.basisHash !== p.authorityBasis
    )
      conflict("Decision publication changed; review a new proposal.");
    const assessment = assess(db, programId, owner, p.proposal, selection);
    if (
      !assessment.ready ||
      assessment.previewId !== p.previewId ||
      assessment.previewHash !== p.previewHash
    )
      conflict("Decision preview changed; review a new proposal.");
    const successor = require("./program-model-v2-successor-revision.cjs");
    const revisionOperation =
      "review:" + hash({ programId, owner, key: input.key, operationId: input.operationId });
    const existing = db.findRecordsByFilter(
      "paideuo_v2_revisions",
      "program = {:programId} && operation_id = {:operationId}",
      "",
      1,
      0,
      { programId, operationId: revisionOperation },
    );
    if (existing.length) conflict("Revision operation already exists.");
    const revisionInput = {
      operationId: revisionOperation,
      previewId: p.previewId,
      previewHash: p.previewHash,
      ...(p.proposal.kind === "structural"
        ? { draftId: p.proposal.draftId }
        : {
            commands: p.proposal.commands,
            expectedPublicationVersion: p.publicationVersion,
            expectedAuthorityBasis: p.authorityBasis,
          }),
    };
    // The existing canonical successor service owns all publication writes.
    // Bind its transaction to this open transaction so decision and receipt
    // either commit together or roll back together, including failed readback.
    const revision = successor.commitAssessed(
      {
        app: { runInTransaction: (fn) => fn(db) },
        auth: { id: owner },
        request: { pathValue: () => programId },
        json: (_status, result) => result,
      },
      revisionInput,
      () => assessment,
    );
    if (revision.replayed || !revision.revisionReceiptId)
      conflict("Review revision receipt is missing.");
    return ledger.append(db, owner, "decision", decisions, request, {
      ...p,
      status: "applied",
      resultingRevision: revision,
    });
  });
};
const apply = (event) => transition(event, "apply");
const dismiss = (event) => transition(event, "dismiss");
module.exports = { list, preview, save, propose, apply, dismiss, periods, capture };
