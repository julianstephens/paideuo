import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import { relationIds } from "./pmv2-evidence-relations.mjs";

const hash = (x) => createHash("sha256").update(domain.serialize(x)).digest("hex");
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
const legacy = (name) => name.startsWith("paideuo_") && !name.startsWith("paideuo_v2_");
const sessionTable = "paideuo_scheduled_sessions";
const nodeKey = (table, id) => JSON.stringify([table, id]);
const sort = (a, b) => domain.serialize(a).localeCompare(domain.serialize(b));

// Follow only declared inbound V1 relations from scheduled sessions, never
// from shared exercise dictionaries, owners, programs or equal-looking dates.
// Distances are per root, so shared descendants are not silently reassigned.
export const inspectSessionEvidenceGraph = (path, programId) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const declarations = db
      .prepare("SELECT id,name,fields FROM _collections ORDER BY name")
      .all()
      .filter((r) => legacy(r.name));
    const byCollection = new Map(declarations.map((r) => [r.id, r.name]));
    const nodes = new Map(),
      edges = [],
      inbound = new Map();
    for (const d of declarations) {
      const columns = db
        .prepare("PRAGMA table_info(" + quote(d.name) + ")")
        .all()
        .map((c) => c.name);
      const fields = JSON.parse(d.fields).filter(
        (f) => f.type === "relation" && byCollection.has(f.collectionId),
      );
      const select = [
        ...new Set([
          "id",
          ...(columns.includes("owner") ? ["owner"] : []),
          ...fields.map((f) => f.name),
        ]),
      ];
      for (const row of db
        .prepare(
          "SELECT " + select.map(quote).join(",") + " FROM " + quote(d.name) + " ORDER BY id",
        )
        .iterate()) {
        const from = nodeKey(d.name, row.id);
        assert(typeof row.id === "string" && !nodes.has(from), "Invalid legacy graph identity.");
        nodes.set(from, { table: d.name, owner: row.owner ?? null });
        for (const field of fields)
          for (const id of relationIds(row[field.name], field)) {
            const to = nodeKey(byCollection.get(field.collectionId), id);
            const edge = { from, field: field.name, to };
            edges.push(edge);
            if (!inbound.has(to)) inbound.set(to, []);
            inbound.get(to).push(edge);
          }
      }
    }
    assert(
      edges.every((e) => nodes.has(e.to)),
      "Unresolved legacy graph relation.",
    );
    // V1 owns scheduled workouts through schedule.program.owner, but
    // one-off workouts have no schedule and belong directly to session.owner
    // (see calendar-sessions.js ownerFilter). Never assign a one-off to the
    // selected program just because the same athlete owns it.
    const roots = db
      .prepare(
        "SELECT s.id,s.schedule,p.id AS program,p.owner FROM paideuo_scheduled_sessions s " +
          "LEFT JOIN paideuo_program_schedules sc ON s.schedule=sc.id LEFT JOIN paideuo_programs p ON sc.program=p.id ORDER BY s.id",
      )
      .all()
      .map((row) => {
        const node = nodes.get(nodeKey(sessionTable, row.id));
        const standalone = row.schedule === "" || row.schedule === null;
        const owner = standalone ? node?.owner : row.owner;
        assert(
          node &&
            ((standalone && row.program === null) ||
              (!standalone && typeof row.program === "string" && row.program.length > 0)) &&
            typeof owner === "string" &&
            owner.length > 0 &&
            nodes.has(nodeKey("paideuo_users", owner)),
          "Unresolved session graph ownership.",
        );
        return {
          id: row.id,
          program: standalone ? null : row.program,
          owner,
          scope: standalone ? "standalone" : row.program === programId ? "target" : "other_program",
        };
      });
    assert(
      roots.length === [...nodes.values()].filter((n) => n.table === sessionTable).length,
      "Unresolved session graph ownership.",
    );
    const distances = new Map(),
      diagnostics = {};
    const count = (code) => (diagnostics[code] = (diagnostics[code] ?? 0) + 1);
    for (const root of roots) {
      const key = nodeKey(sessionTable, root.id),
        seen = new Map([[key, 0]]),
        queue = [key];
      for (let i = 0; i < queue.length; i++) {
        const parent = queue[i],
          depth = seen.get(parent);
        for (const edge of inbound.get(parent) ?? []) {
          const node = nodes.get(edge.from);
          // A session is its own root; never bridge two session subgraphs.
          if (node.table === sessionTable) continue;
          if (seen.has(edge.from)) continue;
          seen.set(edge.from, depth + 1);
          queue.push(edge.from);
          if (root.program === programId && node.owner !== null && node.owner !== root.owner)
            count("cross_owner_session_evidence");
          if (!distances.has(edge.from)) distances.set(edge.from, []);
          distances.get(edge.from).push({
            sessionId: root.id,
            depth: depth + 1,
            inProgram: root.scope === "target",
            scope: root.scope,
          });
        }
      }
    }
    const inventory = {
      targetSessions: 0,
      otherSessions: 0,
      standaloneSessions: 0,
      targetDirectRows: 0,
      targetTransitiveRows: 0,
      otherSessionEvidenceRows: 0,
      standaloneSessionEvidenceRows: 0,
      independentLegacyRows: 0,
      sharedTargetEvidenceRows: 0,
      sharedNonTargetEvidenceRows: 0,
      targetDirectLinks: 0,
    };
    const byTable = {};
    const bump = (table, category) => {
      inventory[category]++;
      const counts = byTable[table] ?? (byTable[table] = {});
      counts[category] = (counts[category] ?? 0) + 1;
    };
    const rootScopes = new Map(roots.map((r) => [nodeKey(sessionTable, r.id), r.scope]));
    const targetRoots = new Set(
      roots.filter((r) => r.scope === "target").map((r) => nodeKey(sessionTable, r.id)),
    );
    const ownership = [];
    for (const [key, node] of nodes) {
      const paths = (distances.get(key) ?? []).sort(sort);
      let category;
      if (node.table === sessionTable)
        category = targetRoots.has(key)
          ? "targetSessions"
          : rootScopes.get(key) === "standalone"
            ? "standaloneSessions"
            : "otherSessions";
      else if (paths.some((p) => p.inProgram)) {
        category = paths.some((p) => p.inProgram && p.depth === 1)
          ? "targetDirectRows"
          : "targetTransitiveRows";
        if (paths.length > 1) bump(node.table, "sharedTargetEvidenceRows");
      } else {
        // Shared non-target descendants remain counted once. Prefer the
        // scheduled-other category if reached from both other and standalone.
        category = paths.some((p) => p.scope === "other_program")
          ? "otherSessionEvidenceRows"
          : paths.length
            ? "standaloneSessionEvidenceRows"
            : "independentLegacyRows";
        if (paths.length > 1) bump(node.table, "sharedNonTargetEvidenceRows");
      }
      bump(node.table, category);
      ownership.push({ key, category, paths });
    }
    for (const edge of edges)
      if (targetRoots.has(edge.to)) {
        bump(nodes.get(edge.from).table, "targetDirectLinks");
      }
    // Hash only the graph, not arbitrary content; exact storage values are
    // checked separately by the full DB retention audit.
    return {
      inventory,
      byTable,
      diagnostics,
      graphHash: hash({ roots, edges: edges.sort(sort), ownership: ownership.sort(sort) }),
    };
  } finally {
    db.close();
  }
};

const parseOptional = (value, fallback) =>
  value == null || value === "" ? fallback : (JSON.parse(value) ?? fallback);
const array = (value) => {
  assert(Array.isArray(value), "Invalid legacy completion array.");
  return value;
};

// Known V1 component-reference contracts, checked against the *dated*
// prescription. No title-based inference, current prescription lookup, or
// guessed interpretation of arbitrary JSON or synthetic result creation.
export const inspectComponentEvidence = (path, occurrences) => {
  const db = new DatabaseSync(path, { readOnly: true });
  const totals = {
    componentResultRows: 0,
    componentResultReferences: 0,
    aerobicLogReferences: 0,
    timingComponentReferences: 0,
    timingRoutineReferences: 0,
    unavailableComponentReferences: 0,
  };
  const diagnostics = {};
  const issue = (code) => (diagnostics[code] = (diagnostics[code] ?? 0) + 1);
  const checked = [];
  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => r.name),
    );
    const results = tables.has("paideuo_workout_component_results")
      ? db.prepare(
          "SELECT id,component_key,planned_position FROM paideuo_workout_component_results WHERE session=? ORDER BY id",
        )
      : null;
    const completions = tables.has("paideuo_session_completions")
      ? db.prepare("SELECT * FROM paideuo_session_completions WHERE session=? ORDER BY id")
      : null;
    for (const o of occurrences) {
      const session = o.mapping.sourceId,
        snapshot = JSON.parse(o.source.row.prescription_snapshot);
      const components = array(snapshot.components),
        keys = new Map(components.map((c, i) => [c.key, i + 1]));
      const routines = new Set(
        components
          .filter((c) => c.routine)
          .map((c) => JSON.stringify([c.routine.id, c.routine.round])),
      );
      const check = (kind, recordId, key, valid) => {
        totals[kind]++;
        checked.push([session, recordId, kind, key, valid]);
        if (!valid) issue("unresolved_" + kind);
      };
      const seen = new Set();
      for (const r of results?.all(session) ?? []) {
        totals.componentResultRows++;
        check(
          "componentResultReferences",
          r.id,
          r.component_key,
          keys.get(r.component_key) === r.planned_position && !seen.has(r.component_key),
        );
        seen.add(r.component_key);
      }
      for (const r of completions?.all(session) ?? []) {
        try {
          for (const log of array(parseOptional(r.aerobic_measurements, [])))
            check("aerobicLogReferences", r.id, log.componentKey, keys.has(log.componentKey));
          const timing = parseOptional(r.timing, null);
          if (timing !== null)
            for (const section of array(timing.sections)) {
              const target = section.target;
              if (target?.kind === "component")
                check("timingComponentReferences", r.id, target.key, keys.has(target.key));
              else if (target?.kind === "routine") {
                const key = JSON.stringify([target.id, target.round]);
                check("timingRoutineReferences", r.id, key, routines.has(key));
              } else issue("unknown_timing_target");
            }
          for (const entry of array(parseOptional(r.unavailable_measurements, []))) {
            const ref = entry.measurement;
            if (ref?.scope === "component" || ref?.scope === "cue")
              check(
                "unavailableComponentReferences",
                r.id,
                ref.componentKey,
                keys.has(ref.componentKey),
              );
            else if (ref?.scope !== "session") issue("unknown_unavailable_measurement_scope");
          }
        } catch {
          issue("invalid_legacy_completion_reference_payload");
        }
      }
    }
    return { totals, diagnostics, referenceHash: hash(checked.sort(sort)) };
  } finally {
    db.close();
  }
};
