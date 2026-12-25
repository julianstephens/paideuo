/* oxlint-disable import/no-commonjs */
const { serialize } = require("./program-model-v2-domain.cjs");
const {
  validatePublishedExecution,
} = require("./program-model-v2-published-execution-contract.cjs");
const nativeRead = require("./program-model-v2-native-read.cjs");
const { ownerContext, inspectExecution } = require("./program-model-v2-download-authority.cjs");
const {
  prescriptionFor,
  syntheticExecution,
} = require("./program-model-v2-successor-prescription.cjs");
const rows = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const hash = (value) => $security.sha256(serialize(value));
const clone = (value) => JSON.parse(JSON.stringify(value));
const digest = /^[a-f0-9]{64}$/;
const operationPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const supported = new Set(["move", "postpone", "skip", "insert", "replace-prescription"]);
const plusDays = (date, days) => {
  if (!datePattern.test(date)) throw new BadRequestError("Invalid local civil date.");
  const timestamp = Date.parse(date + "T00:00:00Z");
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date)
    throw new BadRequestError("Invalid local civil date.");
  return new Date(timestamp + days * 86400000).toISOString().slice(0, 10);
};
const fields = (input, names) =>
  input &&
  typeof input === "object" &&
  !Array.isArray(input) &&
  names.every((name) => Object.prototype.hasOwnProperty.call(input, name)) &&
  Object.keys(input).every((name) => names.includes(name));
const validatePreviewInput = (input) => {
  if (
    !fields(input, ["commands", "expectedPublicationVersion", "expectedAuthorityBasis"]) ||
    !Array.isArray(input.commands) ||
    !input.commands.length ||
    input.commands.length > 100 ||
    !Number.isSafeInteger(input.expectedPublicationVersion) ||
    input.expectedPublicationVersion < 1 ||
    !digest.test(input.expectedAuthorityBasis)
  )
    throw new BadRequestError("Invalid V2 successor revision preview request.");
  const commandIds = new Set();
  for (const command of input.commands) {
    const common =
      command &&
      typeof command === "object" &&
      !Array.isArray(command) &&
      operationPattern.test(command.commandId ?? "") &&
      ["contribution", "occurrence", "source-prescription", "cycle"].includes(command.scope) &&
      typeof command.kind === "string" &&
      (command.reason == null ||
        (typeof command.reason === "string" &&
          command.reason.trim() &&
          command.reason.length <= 1000)) &&
      !commandIds.has(command.commandId);
    const placement =
      ["move", "postpone", "skip"].includes(command?.kind) &&
      ["contribution", "occurrence"].includes(command.scope) &&
      operationPattern.test(command.contributionIdentity ?? "") &&
      Object.keys(command).every((key) =>
        [
          "commandId",
          "scope",
          "kind",
          "contributionIdentity",
          "toLocalDate",
          "postponeDays",
          "reason",
        ].includes(key),
      );
    const prescription =
      ["insert", "replace-prescription"].includes(command?.kind) &&
      command.scope === "occurrence" &&
      operationPattern.test(command.targetIdentity ?? "") &&
      operationPattern.test(command.prescriptionSourceId ?? "") &&
      Object.keys(command).every((key) =>
        [
          "commandId",
          "scope",
          "kind",
          "targetIdentity",
          "prescriptionSourceId",
          "localDate",
          "reason",
        ].includes(key),
      ) &&
      (command.kind === "insert"
        ? datePattern.test(command.localDate ?? "")
        : command.localDate === undefined);
    const sourceEdit =
      command?.kind === "edit-source" &&
      command.scope === "source-prescription" &&
      operationPattern.test(command.sourcePrescriptionId ?? "") &&
      Array.isArray(command.futureOccurrenceIds) &&
      command.futureOccurrenceIds.length > 0 &&
      command.futureOccurrenceIds.length <= 100 &&
      command.futureOccurrenceIds.every((id) => operationPattern.test(id)) &&
      Object.keys(command).every((key) =>
        [
          "commandId",
          "scope",
          "kind",
          "sourcePrescriptionId",
          "futureOccurrenceIds",
          "reason",
        ].includes(key),
      );
    const compensate =
      command?.kind === "compensate" &&
      command.scope === "occurrence" &&
      operationPattern.test(command.revisionReceiptId ?? "") &&
      Object.keys(command).every((key) =>
        ["commandId", "scope", "kind", "revisionReceiptId", "reason"].includes(key),
      );
    const resize =
      command?.kind === "resize-cycle" &&
      command.scope === "cycle" &&
      operationPattern.test(command.cycleId ?? "") &&
      Number.isSafeInteger(command.newDayCount) &&
      command.newDayCount > 0 &&
      Object.keys(command).every((key) =>
        ["commandId", "scope", "kind", "cycleId", "newDayCount", "reason"].includes(key),
      );
    if (!common || (!placement && !prescription && !sourceEdit && !resize && !compensate))
      throw new BadRequestError("Invalid V2 successor revision command.");
    commandIds.add(command.commandId);
  }
  return input;
};
const todayFor = (timezone) => {
  const calendar = require("./calendar-sessions.js");
  const date = calendar.calendarTodayIn(timezone);
  if (!datePattern.test(date ?? ""))
    throw new ApiError(409, "Schedule timezone cannot be verified.");
  return date;
};
const downloadEvents = (db, programId, owner) => {
  const events = ownerContext(db, programId, owner);
  if (!events.length) return events;
  const publications = rows(db, "paideuo_v2_published_executions", "program = {:programId}", {
    programId,
  });
  const byId = new Map(publications.map((record) => [record.id, record]));
  for (const event of events) {
    const record = byId.get(event.publicationId);
    if (
      !record ||
      record.getString("owner") !== owner ||
      record.getString("reservation") !== event.executionId ||
      record.getString("snapshot_hash") !== event.snapshotHash ||
      record.getInt("revision") !== event.publicationVersion
    )
      throw new ApiError(409, "Downloaded V2 publication provenance requires reconciliation.");
  }
  for (const id of new Set(events.map((event) => event.executionId))) inspectExecution(events, id);
  return events;
};
const conflict = (command, code, execution, details = {}) => ({
  code,
  severity: "hard",
  commandId: command.commandId,
  contributionIdentity: command.contributionIdentity,
  executionId: execution?.executionId,
  message: code.replaceAll("_", " "),
  ...details,
});
const executionFor = (plan, identity) =>
  plan.items.find(
    (item) =>
      item.executionId === identity ||
      item.members.some((member) => member.contributionIdentity === identity),
  );
const expandCommands = (db, programId, owner, selection, commands) => {
  const expanded = [];
  const preConflicts = [];
  for (const command of commands) {
    if (command.kind === "compensate") {
      const receipts = rows(db, "paideuo_v2_revisions", "program = {:programId}", { programId });
      const receipt = receipts.find(
        (row) =>
          row.id === command.revisionReceiptId ||
          row.getString("operation_id") === command.revisionReceiptId,
      );
      let saved;
      try {
        saved = receipt ? JSON.parse(receipt.getString("after_state") || "null") : null;
      } catch {
        saved = null;
      }
      const selectedReceipt = rows(
        db,
        "paideuo_v2_publication_selections",
        "program = {:programId}",
        { programId },
      ).some((row) => row.getString("publication_receipt") === receipt?.id);
      if (
        !receipt ||
        receipt.getString("owner") !== owner ||
        receipt.getString("kind") !== "publish_revision" ||
        !selectedReceipt ||
        !Array.isArray(saved?.changes) ||
        !saved?.revisionPublicationResult
      ) {
        preConflicts.push({
          code: "compensation_receipt_unavailable",
          severity: "hard",
          commandId: command.commandId,
          message: "The selected revision receipt cannot be compensated.",
        });
        continue;
      }
      const compensated = new Set();
      for (const change of saved.changes) {
        if (!["move", "postpone"].includes(change.kind)) {
          preConflicts.push({
            code: "compensation_effect_not_reversible",
            severity: "hard",
            commandId: command.commandId,
            contributionIdentity: change.identity,
            message:
              "This revision effect requires a dedicated forward replacement or restoration.",
          });
          continue;
        }
        const execution = executionFor(selection.plan, change.occurrenceId ?? change.identity);
        if (
          !execution ||
          !execution.members.some((member) => member.contributionIdentity === change.identity) ||
          execution.plannedLocalDate !== change.after?.plannedLocalDate
        ) {
          preConflicts.push({
            code: "compensation_target_changed",
            severity: "hard",
            commandId: command.commandId,
            contributionIdentity: change.identity,
            executionId: execution?.executionId,
            message: "A later change supersedes this revision effect.",
          });
          continue;
        }
        if (compensated.has(execution.executionId)) continue;
        compensated.add(execution.executionId);
        expanded.push({
          commandId: command.commandId,
          scope: "occurrence",
          kind: "move",
          contributionIdentity:
            execution.members.find((member) => member.contributionIdentity === change.identity)
              ?.contributionIdentity ?? execution.members[0].contributionIdentity,
          toLocalDate: change.before.plannedLocalDate,
          ...(command.reason ? { reason: command.reason } : {}),
        });
      }
      continue;
    }
    if (command.kind === "resize-cycle") {
      preConflicts.push({
        code: "cycle_revision_not_supported",
        severity: "hard",
        commandId: command.commandId,
        message:
          "Cycle resizing requires an explicit structural draft and reviewed cycle boundaries.",
      });
      continue;
    }
    if (command.kind !== "edit-source") {
      expanded.push(command);
      continue;
    }
    for (const occurrenceId of command.futureOccurrenceIds) {
      const execution = executionFor(selection.plan, occurrenceId);
      if (!execution) {
        expanded.push({
          ...command,
          kind: "replace-prescription",
          scope: "occurrence",
          targetIdentity: occurrenceId,
          prescriptionSourceId: command.sourcePrescriptionId,
          sourceCommandKind: "edit-source",
        });
        continue;
      }
      const members =
        execution.executionId === occurrenceId
          ? execution.members.length === 1
            ? execution.members
            : []
          : execution.members.filter((member) => member.contributionIdentity === occurrenceId);
      for (const member of members) {
        expanded.push({
          commandId: command.commandId,
          scope: "occurrence",
          kind: "replace-prescription",
          targetIdentity: member.contributionIdentity,
          prescriptionSourceId: command.sourcePrescriptionId,
          ...(command.reason ? { reason: command.reason } : {}),
        });
      }
      if (!members.length) {
        expanded.push({
          commandId: command.commandId,
          scope: "occurrence",
          kind: "replace-prescription",
          targetIdentity: occurrenceId,
          prescriptionSourceId: command.sourcePrescriptionId,
          ...(command.reason ? { reason: command.reason } : {}),
        });
      }
    }
  }
  return { commands: expanded, preConflicts };
};
const publicationImpactCodes = new Set([
  "published_revision_transaction_required",
  "offline_execution_evidence_unverified",
  "sealed_composition_impact_review_required",
  "sealed_execution_completed",
]);
const validateScheduling = (db, programId, owner, command, targetDate, todayOverride) => {
  const sourceCommand = {
    kind: targetDate ? "move" : command.kind,
    contributionIdentity: command.contributionIdentity,
    ...(targetDate ? { toLocalDate: targetDate } : {}),
    ...(command.reason ? { reason: command.reason } : {}),
    scope: command.scope,
  };
  const request = (expectedRevision) =>
    require("./program-model-v2-revision-api.cjs").assessRevision(
      {
        app: db,
        auth: { id: owner },
        request: { pathValue: () => programId },
        requestInfo: () => ({ body: { command: sourceCommand, expectedRevision } }),
      },
      todayOverride,
      true,
    );
  try {
    const base = request(undefined);
    if (!base.baseRevision) throw new Error("Missing V2 projection revision.");
    const assessed = request(base.baseRevision);
    return assessed.conflicts.filter((item) => !publicationImpactCodes.has(item.code));
  } catch (error) {
    return [
      {
        code: "schedule_projection_unverified",
        severity: "hard",
        commandId: command.commandId,
        contributionIdentity: command.contributionIdentity,
        message: error?.message || "Schedule constraints could not be verified.",
      },
    ];
  }
};
const assess = (
  db,
  programId,
  owner,
  input,
  todayOverride,
  validateSchedule = validateScheduling,
) => {
  validatePreviewInput(input);
  require("./program-model-v2-lifecycle.cjs").assertOpen(db, programId, owner);
  const selection = nativeRead.read(db, programId, owner);
  if (!selection) throw new ApiError(409, "Native V2 authority selection is required.");
  if (
    selection.authorityVersion !== input.expectedPublicationVersion ||
    selection.basis.basisHash !== input.expectedAuthorityBasis
  )
    return {
      ready: false,
      commitEnabled: false,
      requiresExplicitConfirmation: true,
      publicationVersion: selection.authorityVersion,
      proposedPublicationVersion: selection.authorityVersion + 1,
      commands: input.commands,
      previewId:
        "stale-preview:" +
        hash({
          staleAuthority: true,
          version: selection.authorityVersion,
          basis: selection.basis.basisHash,
          commands: input.commands,
        }),
      previewHash: hash({
        staleAuthority: true,
        version: selection.authorityVersion,
        basis: selection.basis.basisHash,
        commands: input.commands,
      }),
      changes: [],
      conflicts: [
        {
          code: "stale_preview",
          severity: "hard",
          message: "Selected publication authority changed.",
        },
      ],
      selectedPublicationIds: [],
      candidateItems: [],
    };
  const events = downloadEvents(db, programId, owner);
  const expansion = expandCommands(db, programId, owner, selection, input.commands);
  const commands = expansion.commands;
  const candidate = new Map(selection.plan.items.map((item) => [item.executionId, clone(item)]));
  const changed = new Map();
  const additions = new Map();
  const removed = new Set();
  const targeted = new Map();
  const replacements = new Map();
  const replacementOrigins = new Map();
  const changes = [],
    conflicts = [...expansion.preConflicts];
  for (const command of commands) {
    const targetIdentity = command.contributionIdentity ?? command.targetIdentity;
    const execution = executionFor(selection.plan, targetIdentity);
    if (!execution) {
      conflicts.push(conflict(command, "contribution_not_selected"));
      continue;
    }
    const priorTargets = targeted.get(execution.executionId);
    if (
      command.kind !== "insert" &&
      priorTargets &&
      (command.kind !== "replace-prescription" ||
        priorTargets.kind !== command.kind ||
        priorTargets.members.has(targetIdentity))
    ) {
      conflicts.push(conflict(command, "execution_has_multiple_commands", execution));
      continue;
    }
    if (command.kind !== "insert") {
      const targets = priorTargets ?? { kind: command.kind, members: new Set() };
      targets.members.add(targetIdentity);
      targeted.set(execution.executionId, targets);
    }
    if (!supported.has(command.kind)) {
      conflicts.push(conflict(command, "operation_not_yet_supported", execution));
      continue;
    }
    const placement = ["move", "postpone", "skip"].includes(command.kind);
    if (
      placement &&
      !execution.members.some((member) => member.contributionIdentity === targetIdentity)
    ) {
      conflicts.push(conflict(command, "contribution_not_selected", execution));
      continue;
    }
    const partial = placement && execution.members.length > 1 && command.scope === "contribution";
    if (
      partial &&
      (targetIdentity === execution.hostIdentity ||
        !execution.members.some((member) => member.contributionIdentity === execution.hostIdentity))
    ) {
      conflicts.push(
        conflict(command, "sealed_composition_requires_occurrence_scope", execution, {
          message:
            "The host must remain in the composed workout. Select the whole workout or a verified non-host member.",
        }),
      );
      continue;
    }
    const placementMembers = partial
      ? execution.members.filter((member) => member.contributionIdentity === targetIdentity)
      : execution.members;
    const retainHost = () => {
      const retained = validatePublishedExecution({
        ...clone(execution),
        members: execution.members.filter(
          (member) => member.contributionIdentity !== targetIdentity,
        ),
        revision: selection.authorityVersion + 1,
      });
      candidate.set(execution.executionId, retained);
      changed.set(execution.executionId, retained);
    };
    const completed = selection.completed.has(execution.executionId);
    const download = inspectExecution(events, execution.executionId);
    if (completed) conflicts.push(conflict(command, "completed", execution));
    if (download.protected)
      conflicts.push(
        conflict(command, "downloaded_unreconciled", execution, {
          protectedDevices: download.protectedDevices,
        }),
      );
    const today = todayOverride ?? todayFor(execution.timezone);
    if (execution.plannedLocalDate < today)
      conflicts.push(conflict(command, "historical", execution));
    if (command.kind === "insert" || command.kind === "replace-prescription") {
      const sourceMember = execution.members.find(
        (member) => member.contributionIdentity === targetIdentity,
      );
      if (!sourceMember) {
        conflicts.push(conflict(command, "contribution_not_selected", execution));
        continue;
      }
      let source;
      try {
        source = prescriptionFor(db, owner, command.prescriptionSourceId);
      } catch (error) {
        conflicts.push(
          conflict(command, "prescription_source_unverified", execution, {
            message: error?.message || "Prescription source could not be verified.",
          }),
        );
        continue;
      }
      const targetDate = command.kind === "insert" ? command.localDate : execution.plannedLocalDate;
      if (targetDate < today) conflicts.push(conflict(command, "target_date_in_past", execution));
      const scheduling = validateSchedule(
        db,
        programId,
        owner,
        { ...command, contributionIdentity: targetIdentity, scope: "contribution" },
        targetDate,
        todayOverride,
      );
      conflicts.push(
        ...scheduling
          .filter(
            (item) =>
              command.kind !== "replace-prescription" ||
              !["no_op_revision", "co_dated_contributions_require_composition_review"].includes(
                item.code,
              ),
          )
          .map((item) => ({ ...item, commandId: item.commandId ?? command.commandId })),
      );
      const created = syntheticExecution({
        selection,
        command,
        sourceMember,
        sourceExecution: execution,
        prescription: source.prescription,
        plannedLocalDate: targetDate,
      });
      let next = validatePublishedExecution(created.execution);
      const successorMember = next.members.find(
        (member) =>
          member.contributionIdentity !== targetIdentity && member.order === sourceMember.order,
      );
      if (command.kind === "replace-prescription") {
        const prior = replacements.get(execution.executionId);
        if (prior) {
          // One fresh sealed workout for all explicit member replacements.
          // Unselected members keep their exact snapshots and member keys.
          next = validatePublishedExecution({
            ...prior,
            members: prior.members.map((member) =>
              member.contributionIdentity === targetIdentity ? successorMember : member,
            ),
          });
        }
        // Retain a verifiable host across replacements, including when the host
        // member itself receives a new contribution identity.
        if (sourceMember.contributionIdentity === execution.hostIdentity)
          next.hostIdentity = successorMember.contributionIdentity;
        else if (
          !prior &&
          execution.members.some((m) => m.contributionIdentity === execution.hostIdentity)
        )
          next.hostIdentity = execution.hostIdentity;
        replacements.set(execution.executionId, next);
        replacementOrigins.set(next.executionId, execution.executionId);
        removed.add(execution.executionId);
        candidate.delete(execution.executionId);
      }
      candidate.set(next.executionId, next);
      additions.set(next.executionId, next);
      changes.push({
        commandId: command.commandId,
        identity: targetIdentity,
        trackKey: sourceMember.trackKey,
        occurrenceId: execution.executionId,
        kind: command.kind,
        before: { plannedLocalDate: execution.plannedLocalDate, state: "published" },
        after: {
          plannedLocalDate: targetDate,
          state: "published",
          prescriptionSourceId: source.sourceId,
          successorContributionIdentity: successorMember.contributionIdentity,
        },
      });
      continue;
    }
    const placementConflicts = (targetDate) =>
      placementMembers.flatMap((member) =>
        validateSchedule(
          db,
          programId,
          owner,
          {
            ...command,
            contributionIdentity: member.contributionIdentity,
            scope: "contribution",
          },
          targetDate,
          todayOverride,
        ).map((item) => ({ ...item, commandId: item.commandId ?? command.commandId })),
      );
    const placementChanges = (targetDate, state) =>
      placementMembers.map((member) => ({
        commandId: command.commandId,
        identity: member.contributionIdentity,
        trackKey: member.trackKey,
        occurrenceId: execution.executionId,
        kind: command.kind,
        before: { plannedLocalDate: execution.plannedLocalDate, state: "published" },
        after: { plannedLocalDate: targetDate, state },
      }));
    if (command.kind === "skip") {
      if (command.toLocalDate !== undefined || command.postponeDays !== undefined)
        conflicts.push(conflict(command, "skip_has_target_date", execution));
      conflicts.push(...placementConflicts(undefined));
      if (partial) retainHost();
      else removed.add(execution.executionId);
      changes.push(...placementChanges(execution.plannedLocalDate, "skipped"));
      continue;
    }
    let targetDate;
    if (command.kind === "move") {
      if (command.postponeDays !== undefined || !datePattern.test(command.toLocalDate ?? ""))
        conflicts.push(conflict(command, "invalid_move", execution));
      else targetDate = command.toLocalDate;
    } else if (
      command.toLocalDate !== undefined ||
      !Number.isSafeInteger(command.postponeDays) ||
      command.postponeDays < 1 ||
      command.postponeDays > 365
    )
      conflicts.push(conflict(command, "invalid_postpone", execution));
    else targetDate = plusDays(execution.plannedLocalDate, command.postponeDays);
    if (targetDate === execution.plannedLocalDate)
      conflicts.push(conflict(command, "no_op_revision", execution));
    if (targetDate && targetDate < today)
      conflicts.push(conflict(command, "target_date_in_past", execution));
    conflicts.push(...placementConflicts(targetDate));
    if (
      targetDate &&
      selection.plan.items.some(
        (peer) =>
          peer.executionId !== execution.executionId && peer.plannedLocalDate === targetDate,
      )
    )
      conflicts.push(conflict(command, "composition_review_required", execution, { targetDate }));
    if (!targetDate) continue;
    if (partial) {
      retainHost();
      // A detached member is an independent new execution, never an implicit
      // attachment to another workout. Keep the member identity and snapshot.
      const identity = hash({
        selection: selection.selectionId,
        command,
        targetIdentity,
      }).slice(0, 32);
      const next = validatePublishedExecution({
        ...clone(execution),
        executionId: "revision-execution:" + identity,
        stagingId: "revision-stage:" + identity,
        logicalKey: "revision-logical:" + identity,
        hostIdentity: targetIdentity,
        members: clone(placementMembers),
        plannedLocalDate: targetDate,
        revision: selection.authorityVersion + 1,
      });
      candidate.set(next.executionId, next);
      additions.set(next.executionId, next);
    } else {
      const next = validatePublishedExecution({
        ...clone(execution),
        plannedLocalDate: targetDate,
        revision: selection.authorityVersion + 1,
      });
      candidate.set(execution.executionId, next);
      changed.set(execution.executionId, next);
    }
    changes.push(...placementChanges(targetDate, "published"));
  }
  const proposed = [...candidate.values()]
    .filter((item) => !removed.has(item.executionId))
    .sort(
      (left, right) =>
        left.plannedLocalDate.localeCompare(right.plannedLocalDate) ||
        left.logicalKey.localeCompare(right.logicalKey),
    );
  // Existing independent same-day workouts are valid. Only a newly
  // introduced collision requires a separate composition decision.
  const baselineDates = new Map(
    selection.plan.items.map((item) => [item.executionId, item.plannedLocalDate]),
  );
  const origin = (item) => replacementOrigins.get(item.executionId) ?? item.executionId;
  const targetDates = new Map();
  for (const item of proposed) {
    const peers = targetDates.get(item.plannedLocalDate) ?? [];
    for (const peer of peers) {
      if (
        origin(peer) !== origin(item) &&
        baselineDates.get(origin(peer)) === item.plannedLocalDate &&
        baselineDates.get(origin(item)) === item.plannedLocalDate
      )
        continue;
      conflicts.push(
        conflict(
          commands.find((command) =>
            item.members.some(
              (member) => member.contributionIdentity === command.contributionIdentity,
            ),
          ) ?? commands[0],
          "batch_date_collision",
          item,
          { targetDate: item.plannedLocalDate },
        ),
      );
    }
    peers.push(item);
    targetDates.set(item.plannedLocalDate, peers);
  }
  // The occurrence editor has no time/window input. It cannot safely move,
  // insert or re-prescribe work on governed days; use a reviewed structural
  // revision to edit the placement and prescription together. Skips remove
  // capacity demand and do not rewrite the original planned placement.
  const chosen = require("./program-model-v2-selected-publication.cjs").selectedStructure(
    db,
    programId,
    owner,
    selection.selectionId,
  );
  if (chosen?.model.planning?.dayPolicies?.length) {
    const workspace = require("./program-model-v2-published-workspace.cjs").build(
      chosen.model,
      chosen.anchor,
      selection.plan,
      selection.authorityVersion,
    );
    const governed = new Set(
      workspace.cycles.flatMap((c) => c.days.filter((d) => d.dayPolicy).map((d) => d.date)),
    );
    const old = new Map(selection.plan.items.map((item) => [item.executionId, item]));
    for (const item of proposed) {
      const prior = old.get(origin(item));
      if (
        (!prior ||
          serialize(item.members) !== serialize(prior.members) ||
          item.plannedLocalDate !== prior.plannedLocalDate) &&
        (governed.has(item.plannedLocalDate) || governed.has(prior?.plannedLocalDate))
      ) {
        conflicts.push({
          code: "explicit_session_placement_required",
          severity: "hard",
          executionId: item.executionId,
          message: "Review the governed day and session placement through structural editing.",
        });
      }
    }
  }
  if (!proposed.length) {
    conflicts.push({
      code: "empty_successor_publication",
      severity: "hard",
      message:
        "At least one selected execution must remain; an empty publication is not supported.",
    });
  }
  if (!conflicts.length) {
    let compatible = false;
    try {
      compatible = !!nativeRead.ready(
        {
          ...selection,
          plan: {
            ...selection.plan,
            items: proposed,
            seals: proposed.map((item) => ({
              executionId: item.executionId,
              snapshotHash: hash(item),
            })),
          },
        },
        null,
      );
    } catch {
      // The existing selection is already audited. An incompatible proposed
      // snapshot is a preview conflict, not a successful draft or a write.
    }
    if (!compatible)
      conflicts.push({
        code: "successor_execution_contract",
        severity: "hard",
        message: "The proposed workout cannot be represented by the ordinary execution consumers.",
      });
  }
  const sortedConflicts = conflicts.sort((left, right) =>
    serialize(left).localeCompare(serialize(right)),
  );
  const ready =
    sortedConflicts.length === 0 && (changed.size > 0 || additions.size > 0 || removed.size > 0);
  const candidateHash = hash(proposed);
  const previewHash = hash({
    publicationVersion: selection.authorityVersion,
    basisHash: selection.basis.basisHash,
    commands: input.commands,
    candidateHash,
    conflicts: sortedConflicts,
    downloadFingerprint: hash(events),
  });
  const previewId = "successor-preview:" + previewHash;
  return {
    ready,
    commitEnabled: ready,
    requiresExplicitConfirmation: true,
    publicationVersion: selection.authorityVersion,
    proposedPublicationVersion: selection.authorityVersion + 1,
    commands: input.commands,
    previewId,
    previewHash,
    changes,
    conflicts: sortedConflicts,
    selectedPublicationIds: selection.basis.executions.map((execution) => execution.publicationId),
    candidateItems: proposed,
    changed,
    additions,
    removed,
    selection,
  };
};
const preview = (event, todayOverride) => {
  const input = event.requestInfo().body;
  let result;
  event.app.runInTransaction((tx) => {
    result = assess(tx, event.request.pathValue("programId"), event.auth.id, input, todayOverride);
  });
  const publicResult = { ...result };
  delete publicResult.candidateItems;
  delete publicResult.changed;
  delete publicResult.additions;
  delete publicResult.removed;
  delete publicResult.selection;
  return event.json(200, publicResult);
};
const validateCommitInput = (input) => {
  if (
    !fields(input, [
      "operationId",
      "previewId",
      "previewHash",
      "expectedPublicationVersion",
      "expectedAuthorityBasis",
      "commands",
    ]) ||
    !operationPattern.test(input.operationId) ||
    typeof input.previewId !== "string" ||
    !digest.test(input.previewHash)
  )
    throw new BadRequestError("Invalid V2 successor revision commit request.");
  validatePreviewInput({
    commands: input.commands,
    expectedPublicationVersion: input.expectedPublicationVersion,
    expectedAuthorityBasis: input.expectedAuthorityBasis,
  });
  return input;
};
const commitAssessed = (event, input, assessor, response = (result) => result) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const requestHash = hash(input);
  let result,
    replayed = false;
  event.app.runInTransaction((tx) => {
    const revisions = rows(tx, "paideuo_v2_revisions", "program = {:programId}", { programId });
    const prior = revisions.find((row) => row.getString("operation_id") === input.operationId);
    if (prior) {
      if (
        prior.getString("owner") !== owner ||
        prior.getString("kind") !== "publish_revision" ||
        prior.getString("request_hash") !== requestHash
      )
        throw new ApiError(409, "Revision operation ID reused with different content.");
      result = JSON.parse(prior.getString("after_state") || "null")?.revisionPublicationResult;
      if (!result || result.status !== "published")
        throw new ApiError(409, "Stored successor publication receipt is incomplete.");
      replayed = true;
      return;
    }
    require("./program-model-v2-lifecycle.cjs").assertOpen(tx, programId, owner);
    const assessment = assessor(tx, programId, owner);
    if (
      !assessment.ready ||
      assessment.previewId !== input.previewId ||
      assessment.previewHash !== input.previewHash
    )
      throw new ApiError(409, "Successor preview is stale, conflicted or changed.");
    const version = assessment.proposedPublicationVersion;
    const created = new Map();
    const materialized = new Map();
    const published = [];
    for (const [executionId, snapshot] of [...assessment.changed].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const reservation = rows(tx, "paideuo_v2_execution_reservations", "id = {:id}", {
        id: executionId,
      })[0];
      if (
        !reservation ||
        reservation.getString("owner") !== owner ||
        reservation.getString("program") !== programId
      )
        throw new ApiError(409, "Successor execution reservation is missing.");
      const record = new Record(tx.findCollectionByNameOrId("paideuo_v2_published_executions"), {
        owner,
        program: programId,
        reservation: executionId,
        logical_key: snapshot.logicalKey,
        execution_key: reservation.getString("execution_key"),
        snapshot_hash: hash(snapshot),
        snapshot,
        operation_id: input.operationId,
        revision: version,
      });
      tx.save(record);
      created.set(executionId, record.id);
      published.push({ publicationId: record.id, executionId, logicalKey: snapshot.logicalKey });
      materialized.set(executionId, snapshot);
    }
    for (const [syntheticId, proposed] of [...assessment.additions].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const stage = new Record(tx.findCollectionByNameOrId("paideuo_v2_execution_staging"), {
        owner,
        program: programId,
        logical_key: proposed.logicalKey,
        host_identity: proposed.hostIdentity,
        planned_local_date: proposed.plannedLocalDate,
        timezone: proposed.timezone,
        preflight_hash: input.previewHash,
        member_snapshots: proposed.members,
        state: "staged",
        revision: version,
        operation_id: input.operationId,
      });
      tx.save(stage);
      const stagingHash = hash({
        id: stage.id,
        program: programId,
        owner,
        logicalKey: proposed.logicalKey,
        hostIdentity: proposed.hostIdentity,
        plannedLocalDate: proposed.plannedLocalDate,
        timezone: proposed.timezone,
        state: "staged",
        revision: version,
        preflightHash: input.previewHash,
        members: proposed.members,
      });
      const reservation = new Record(
        tx.findCollectionByNameOrId("paideuo_v2_execution_reservations"),
        {
          owner,
          program: programId,
          staging: stage.id,
          logical_key: proposed.logicalKey,
          execution_key:
            "revision-reservation:" + hash({ operationId: input.operationId, syntheticId }),
          snapshot_hash: stagingHash,
          operation_id: input.operationId,
          state: "reserved",
          revision: version,
        },
      );
      tx.save(reservation);
      const snapshot = validatePublishedExecution({
        ...proposed,
        executionId: reservation.id,
        stagingId: stage.id,
      });
      const publication = new Record(
        tx.findCollectionByNameOrId("paideuo_v2_published_executions"),
        {
          owner,
          program: programId,
          reservation: reservation.id,
          logical_key: snapshot.logicalKey,
          execution_key: reservation.getString("execution_key"),
          snapshot_hash: hash(snapshot),
          snapshot,
          operation_id: input.operationId,
          revision: version,
        },
      );
      tx.save(publication);
      created.set(syntheticId, publication.id);
      materialized.set(syntheticId, snapshot);
      published.push({
        publicationId: publication.id,
        executionId: reservation.id,
        logicalKey: snapshot.logicalKey,
      });
    }
    const previousPublicationIds = new Map(
      assessment.selection.basis.executions.map((item) => [item.executionId, item.publicationId]),
    );
    // The receipt membership and fingerprint must describe the exact same ordered list.
    const selectedPublicationIds = assessment.candidateItems.map(
      (item) => created.get(item.executionId) ?? previousPublicationIds.get(item.executionId),
    );
    if (selectedPublicationIds.some((id) => !id))
      throw new ApiError(409, "Successor publication membership could not be materialized.");
    const selectedItems = assessment.candidateItems.map(
      (item) => materialized.get(item.executionId) ?? item,
    );
    const seals = selectedItems.map((item) => ({
      executionId: item.executionId,
      snapshotHash: hash(item),
    }));
    const publicationFingerprint = hash(
      selectedItems.map((item) => ({
        executionId: item.executionId,
        snapshotHash: seals.find((seal) => seal.executionId === item.executionId).snapshotHash,
      })),
    );
    const basisHash = hash({
      kind: "v2_successor_authority_basis",
      programId,
      previousSelectionId: assessment.selection.selectionId,
      version,
      publicationFingerprint,
      selectedPublicationIds,
      ...(assessment.structure ? { structureHash: hash(assessment.structure) } : {}),
    });
    result = {
      kind: "v2_successor_publication",
      status: "published",
      programId,
      version,
      previousSelectionId: assessment.selection.selectionId,
      publicationFingerprint,
      basisHash,
      selectedPublicationIds,
      published,
      operationId: input.operationId,
      previewId: input.previewId,
      previewHash: input.previewHash,
      previousPublicationVersion: assessment.publicationVersion,
      ...(assessment.structure ? { structureHash: hash(assessment.structure) } : {}),
    };
    const receipt = new Record(tx.findCollectionByNameOrId("paideuo_v2_revisions"), {
      owner,
      program: programId,
      operation_id: input.operationId,
      request_hash: requestHash,
      kind: "publish_revision",
      reason: assessment.structure
        ? "Commit reviewed structural revision"
        : input.commands.map((command) => command.reason || command.kind).join("; "),
      before_state: {
        publicationVersion: assessment.publicationVersion,
        selectionId: assessment.selection.selectionId,
        basisHash: assessment.selection.basis.basisHash,
      },
      after_state: {},
      // Removal-only revisions still affect immutable publication records.
      // PocketBase requires a nonempty audit list, even with zero new seals.
      affected_ids: [
        ...new Set([
          ...published.map((item) => item.publicationId),
          ...[...assessment.removed].map((id) => previousPublicationIds.get(id)),
        ]),
      ],
    });
    const receiptId = $security.randomStringWithAlphabet(
      15,
      "abcdefghijklmnopqrstuvwxyz0123456789",
    );
    receipt.set("id", receiptId);
    result.revisionReceiptId = receiptId;
    receipt.set("after_state", {
      revisionPublicationResult: result,
      changes: assessment.changes,
      ...(assessment.structure ? { structure: assessment.structure } : {}),
    });
    tx.save(receipt);
    const selection = new Record(tx.findCollectionByNameOrId("paideuo_v2_publication_selections"), {
      owner,
      program: programId,
      authority: assessment.selection.authorityId,
      publication_receipt: receipt.id,
      version,
      previous_selection: assessment.selection.selectionId,
      operation_id: input.operationId,
      request_hash: requestHash,
      basis_hash: basisHash,
    });
    tx.save(selection);
    if (assessment.termination) {
      // Terminal selection and lifecycle receipt become visible together.
      // The selected reader accepts an empty successor only with this exact
      // owner-scoped immutable completion proof.
      require("./program-model-v2-lifecycle.cjs").recordCompletion(
        tx,
        programId,
        owner,
        version,
        basisHash,
      );
    }
    // A successful write must be immediately readable through the production authority path.
    const verified = nativeRead.read(tx, programId, owner);
    if (
      !verified ||
      verified.authorityVersion !== version ||
      verified.basis.basisHash !== basisHash ||
      !nativeRead.ready(verified, null)
    )
      throw new ApiError(409, "Successor publication readback failed.");
    if (assessment.structure)
      require("./program-model-v2-published-workspace.cjs").workspace(
        tx,
        programId,
        owner,
        verified.plan,
      );
  });
  return event.json(
    replayed ? 200 : 201,
    response({
      status: "committed",
      operationId: input.operationId,
      previewId: input.previewId,
      previewHash: input.previewHash,
      previousPublicationVersion: result.previousPublicationVersion ?? result.version - 1,
      publicationVersion: result.version,
      revisionReceiptId: result.revisionReceiptId ?? input.operationId,
      replayed,
    }),
  );
};
const commit = (event, todayOverride, validateSchedule = validateScheduling) => {
  const input = validateCommitInput(event.requestInfo().body);
  return commitAssessed(event, input, (tx, programId, owner) =>
    assess(
      tx,
      programId,
      owner,
      {
        commands: input.commands,
        expectedPublicationVersion: input.expectedPublicationVersion,
        expectedAuthorityBasis: input.expectedAuthorityBasis,
      },
      todayOverride,
      validateSchedule,
    ),
  );
};
const list = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  let result;
  event.app.runInTransaction((db) => {
    const selection = nativeRead.read(db, programId, owner);
    if (!selection) throw new ApiError(409, "Native V2 authority selection is required.");
    const selections = rows(db, "paideuo_v2_publication_selections", "program = {:programId}", {
      programId,
    }).filter((row) => row.getInt("version") > 1);
    if (selections.some((row) => row.getString("owner") !== owner))
      throw new ApiError(409, "Revision history contains foreign ownership.");
    result = selections
      .sort((left, right) => right.getInt("version") - left.getInt("version"))
      .map((row) => {
        const receipt = rows(db, "paideuo_v2_revisions", "id = {:id}", {
          id: row.getString("publication_receipt"),
        })[0];
        let saved;
        try {
          saved = receipt ? JSON.parse(receipt.getString("after_state") || "null") : null;
        } catch {
          saved = null;
        }
        const publication = saved?.revisionPublicationResult;
        if (
          !receipt ||
          receipt.getString("owner") !== owner ||
          receipt.getString("program") !== programId ||
          !publication ||
          publication.version !== row.getInt("version") ||
          publication.basisHash !== row.getString("basis_hash") ||
          !Array.isArray(saved.changes) ||
          !saved.changes.length
        )
          throw new ApiError(409, "Revision history receipt requires reconciliation.");
        return {
          revisionReceiptId: receipt.id,
          operationId: receipt.getString("operation_id"),
          publicationVersion: publication.version,
          previousPublicationVersion: publication.previousPublicationVersion,
          previewHash: publication.previewHash,
          changeCount: saved.changes.length,
          kinds: [...new Set(saved.changes.map((change) => change.kind))].sort(),
          created: receipt.getString("created"),
        };
      });
  });
  return event.json(200, result);
};
module.exports = {
  preview,
  commit,
  assess,
  list,
  commitAssessed,
  downloadEvents,
  todayFor,
  validatePreviewInput,
};
