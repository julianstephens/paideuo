import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import domain from "../pb_hooks/program-model-v2-domain.cjs";
import preparation from "../pb_hooks/program-model-v2-legacy-publication-preparation.cjs";
import materialization from "../pb_hooks/program-model-v2-legacy-execution-materialization.cjs";
import publication from "../pb_hooks/program-model-v2-legacy-publication-seal.cjs";
import { inspectShadow } from "../../../scripts/pmv2-shadow.mjs";
import {
  buildIdentityLedger,
  persistIdentityLedger,
} from "../../../scripts/pmv2-shadow-reconcile.mjs";
import {
  buildCandidatePayload,
  generatedMigration,
  verifyCandidateDraft,
} from "../../../scripts/pmv2-candidate-migrate.mjs";
import { buildLegacyIdentityClaims } from "../../../scripts/pmv2-legacy-identity-claims.mjs";
import { buildPublicationReconciliation } from "../../../scripts/pmv2-publication-plan.mjs";
import { readHistoryEvidence } from "../../../scripts/pmv2-legacy-history.mjs";
import { installAuthority } from "../../../scripts/pmv2-production-cutover.mjs";

const root = resolve(import.meta.dirname, "../../..");
const migrations = join(root, "services/backend/pb_migrations");
const hooks = join(root, "services/backend/pb_hooks");
const conversion = "1760000102_gpp_native_record_conversion.js";
const schema = "1760000101_v2_recorded_workouts.js";
const programId = "hy3s0l4xzxla4u4";
const id = (n) => String(n).padStart(15, "0");
const owner = id(1);
const hash = (x) => createHash("sha256").update(domain.serialize(x)).digest("hex");
const pb = (dir, ms, hs) =>
  spawnSync(
    "pocketbase",
    [
      "migrate",
      "up",
      "--dir=" + dir,
      "--migrationsDir=" + ms,
      "--hooksDir=" + hs,
      "--automigrate=false",
    ],
    { encoding: "utf8", timeout: 60000, maxBuffer: 32 * 1024 * 1024 },
  );
const requireSuccess = (result) =>
  assert.equal(result.status, 0, (result.stdout + "\n" + result.stderr).slice(-3000));

test(
  "release migration converts only the existing GPP, journals once, and fails closed without authority",
  { timeout: 120000, skip: process.env.PMV2_SKIP_POCKETBASE === "1" },
  (t) => {
    const home = mkdtempSync(join(tmpdir(), "pmv2-release-conversion-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const source = join(home, "source"),
      before = join(home, "before"),
      sourceMigrations = join(home, "source-migrations"),
      pending = join(home, "pending"),
      libraryHooks = join(home, "migration-hooks"),
      imported = join(home, "imported");
    for (const dir of [source, sourceMigrations, pending, libraryHooks, imported]) mkdirSync(dir);
    // Same helper-only staging as deploy-pocketbase-native.sh.
    for (const f of readdirSync(hooks))
      if (/\.(?:js|cjs)$/.test(f) && !f.endsWith(".pb.js") && !f.includes(".test."))
        cpSync(join(hooks, f), join(libraryHooks, f));
    for (const f of readdirSync(migrations))
      if (f !== conversion && f !== schema) cpSync(join(migrations, f), join(sourceMigrations, f));
    writeFileSync(
      join(sourceMigrations, "1999999999_seed.js"),
      `migrate((app)=>{
    const save=(table,fields)=>{const r=new Record(app.findCollectionByNameOrId("paideuo_"+table),fields);app.save(r);return r;};
    const user=new Record(app.findCollectionByNameOrId("paideuo_users"),{id:"${owner}",email:"release@example.test"});user.setPassword("PocketBase-test-password-2027!");app.save(user);
    save("programs",{id:"${programId}",owner:user.id,name:"GPP fixture",status:"active"});
    save("programs",{id:"${id(50)}",owner:user.id,name:"Unrelated program",status:"draft"});
    save("blocks",{id:"${id(2)}",program:"${programId}",name:"Phase 1",position:1,duration_weeks:3});
    save("session_slots",{id:"${id(3)}",block:"${id(2)}",weekday:1,position:1,label:"Strength"});
    save("program_schedules",{id:"${id(4)}",program:"${programId}",start_date:"2026-12-14",timezone:"America/New_York",source_revision:"fixture",status:"active"});
    for(let i=0;i<3;i++){
      const week=String(10+i).padStart(15,"0"),prescription=String(20+i).padStart(15,"0"),component=String(30+i).padStart(15,"0"),session=String(40+i).padStart(15,"0"), date=["2026-12-14","2026-12-21","2026-12-28"][i];
      save("program_weeks",{id:week,block:"${id(2)}",position:i+1,week_type:"normal"});
      save("session_prescriptions",{id:prescription,program_week:week,slot:"${id(3)}",title:"Strength",session_type:"strength"});
      save("training_components",{id:component,prescription,position:1,name:"Pull-up",classification:"strength",targets:{sets:3,reps:"5"}});
      save("scheduled_sessions",{id:session,schedule:"${id(4)}",source_prescription_id:prescription,source_attribution:{blockId:"${id(2)}",weekId:week},original_date:date,scheduled_date:date,program_date:date,slot_position:1,status:i===0?"completed":"planned",prescription_snapshot:{title:"Strength",sessionType:"strength",description:"",notes:"",plannedDurationMin:null,plannedDurationMax:null,plannedRpeMin:null,plannedRpeMax:null,plannedIntensity:null,components:[{key:component,name:"Pull-up",instructions:"",durationMin:null,durationMax:null,classification:"strength",optional:false,targets:{sets:3,reps:"5"}}]}});
      if(i===0)save("session_completions",{id:"${id(60)}",session,completed_date:date,actual_duration_min:35,notes:"Actual completed workout"});
    }
  });`,
    );
    requireSuccess(pb(source, sourceMigrations, libraryHooks));
    // Derive genuine cutover graph and evidence using the original import helpers.
    const path = join(source, "data.db"),
      fresh = inspectShadow(path, programId);
    const ledger = persistIdentityLedger(
      join(home, "ledger.db"),
      buildIdentityLedger(fresh, fresh),
    );
    const payload = buildCandidatePayload(fresh, ledger);
    payload.identityClaims = buildLegacyIdentityClaims(path, payload);
    payload.publicationPlan = buildPublicationReconciliation(fresh, payload);
    payload.publicationPlanHash = hash(payload.publicationPlan);
    const schedule = fresh.source.schedule[0].row,
      status = fresh.source.program[0].row.status;
    payload.materializationPreparationHash = preparation.preparationRecords(
      payload,
      schedule,
      status,
      hash,
    ).report.publicationPreparationHash;
    payload.publicationMaterializationHash = materialization.materializationRecords(
      payload,
      schedule,
      status,
      hash,
    ).report.executionIdentityMaterializationHash;
    payload.historyPublicationHash = publication.publicationRecords(
      payload,
      schedule,
      status,
      hash,
    ).report.migrationPublicationHash;
    payload.historyEvidence = readHistoryEvidence(path, payload);
    writeFileSync(
      join(imported, "1999999998_import.js"),
      generatedMigration(payload, join(libraryHooks, "program-model-v2-disposable-import.cjs")),
    );
    requireSuccess(pb(source, imported, libraryHooks));
    const readback = verifyCandidateDraft(path, payload);
    cpSync(source, before, { recursive: true });
    {
      using db = new DatabaseSync(path);
      installAuthority(db, {
        programId,
        owner,
        semanticHash: "a".repeat(64),
        publicationFingerprint: readback.migrationPublicationFingerprint,
        publishedCount: readback.publishedExecutionCount,
        legacyCount: readback.legacyHistoryCount,
      });
    }
    const plan = (dir, verify = false) =>
      spawnSync(
        "python3",
        [
          join(root, "scripts/pocketbase-deployment-plan.py"),
          join(dir, "data.db"),
          migrations,
          "--stopped",
          ...(verify ? ["--verify"] : []),
        ],
        { encoding: "utf8" },
      );
    const initial = plan(source);
    requireSuccess(initial);
    assert.deepEqual(initial.stdout.trim().split("\n"), ["native", schema, conversion]);
    cpSync(join(migrations, schema), join(pending, schema));
    const sourceMigration = readFileSync(join(migrations, conversion), "utf8");
    writeFileSync(
      join(pending, conversion),
      sourceMigration.replace(
        "(app) => {",
        `(app) => {
      // Simulate the production JSVM without server-only globals.
      for (const name of ["Timezone", "Intl", "BadRequestError", "ApiError", "NotFoundError"])
        globalThis[name] = undefined;
    `,
      ),
    );
    // No cutover marker: fail instead of treating an incompletely migrated target as a native program.
    const blocked = pb(before, pending, libraryHooks);
    assert.notEqual(blocked.status, 0);
    assert.match(
      blocked.stderr + blocked.stdout,
      /Native conversion blocked: missing native authority/,
    );
    assert.doesNotMatch(blocked.stderr + blocked.stdout, /ReferenceError/);
    {
      using db = new DatabaseSync(join(before, "data.db"), { readOnly: true });
      assert.equal(
        db.prepare("SELECT count(*) AS n FROM _migrations WHERE file=?").get(conversion).n,
        0,
      );
      assert.equal(db.prepare("SELECT count(*) AS n FROM paideuo_scheduled_sessions").get().n, 3);
    }
    // A falsely journaled conversion must also trigger stopped verification failure.
    {
      using db = new DatabaseSync(join(before, "data.db"));
      db.prepare("INSERT INTO _migrations(file,applied) VALUES (?,?)").run(conversion, Date.now());
    }
    const inconsistent = plan(before, true);
    assert.notEqual(inconsistent.status, 0);
    assert.match(inconsistent.stderr, /no unique native authority/);
    requireSuccess(pb(source, pending, libraryHooks));
    const after = plan(source, true);
    requireSuccess(after);
    assert.equal(after.stdout.trim(), "native");
    const read = () => {
      using db = new DatabaseSync(path, { readOnly: true });
      assert.equal(
        db.prepare("SELECT count(*) AS n FROM _migrations WHERE file=?").get(conversion).n,
        1,
      );
      assert.equal(
        db
          .prepare("SELECT count(*) AS n FROM paideuo_v2_cutover_authority WHERE program=?")
          .get(programId).n,
        0,
      );
      assert.equal(
        db
          .prepare("SELECT count(*) AS n FROM paideuo_v2_native_authority WHERE program=?")
          .get(programId).n,
        1,
      );
      assert.equal(
        db
          .prepare("SELECT count(*) AS n FROM paideuo_v2_published_executions WHERE program=?")
          .get(programId).n,
        1,
      );
      assert.equal(
        db.prepare("SELECT name FROM paideuo_programs WHERE id=?").get(id(50)).name,
        "Unrelated program",
      );
      const record = db
        .prepare("SELECT id,record,record_hash FROM paideuo_v2_recorded_workouts WHERE program=?")
        .all(programId);
      assert.equal(record.length, 1);
      assert.equal(record[0].id, id(40));
      assert.equal(JSON.parse(record[0].record).completion.actualDurationMin, 35);
      return record;
    };
    const records = read();
    // In a separate VM, no migration timezone decision survives. Emulate a
    // host whose Go timezone resolver returns UTC instead of the persisted
    // IANA name. Assert actual post-migration reads, not just stored row counts.
    const verifyDir = join(home, "verify-runtime");
    mkdirSync(verifyDir);
    writeFileSync(
      join(verifyDir, "1999999997_verify_runtime.js"),
      `migrate((app)=>{
      globalThis.Timezone = class { string(){return "UTC";} };
      globalThis.Intl = undefined;
      const ctx = require(__hooks + "/program-model-v2-migration-context.cjs");
      if(ctx.timezoneDecision("America/New_York")!==undefined) throw Error("Unexpected timezone pin");
      ctx.run(undefined,()=>{
        const programId="${programId}",owner="${owner}";
        const reader=require(__hooks+"/program-model-v2-native-read.cjs");
        const selection=reader.read(app,programId,owner);
        if(!reader.ready(selection,"GPP")) throw Error("Selected native workout unreadable after migration");
        const workspace=require(__hooks+"/program-model-v2-published-workspace.cjs").workspace(app,programId,owner,selection.plan);
        if(workspace.cycles.flatMap(c=>c.days).filter(d=>d.date>="2026-12-21"&&d.date<="2026-12-27"&&d.protectedRest).length!==7) throw Error("Rest week unavailable after migration");
        const sessions=require(__hooks+"/program-model-v2-native-calendar.cjs").read(app,{programId,owner});
        const completed=sessions.filter(s=>s.status==="completed");
        if(completed.length!==1||completed[0].id!=="v2-runtime:${id(40)}"||completed[0].completion.actualDurationMin!==35)throw Error("Recorded history unreadable after migration");
        if(!require(__hooks+"/program-model-v2-runtime.cjs").access(app,programId,owner).enabled) throw Error("Native runtime unavailable after migration");
      });
    });`,
    );
    requireSuccess(pb(source, verifyDir, libraryHooks));
    assert.deepEqual(read(), records);
    requireSuccess(pb(source, pending, libraryHooks));
    assert.deepEqual(read(), records);
    assert.equal(plan(source, true).stdout.trim(), "native");
    // Simulate a previously converted candidate (the journal entry is absent).
    // An already-native target is verified, not republished when first released.
    {
      using db = new DatabaseSync(path);
      db.prepare("DELETE FROM _migrations WHERE file=?").run(conversion);
    }
    requireSuccess(pb(source, pending, libraryHooks));
    assert.deepEqual(read(), records);
    // A new install without the target program gets a harmless journal entry.
    const freshDir = join(home, "fresh"),
      freshMigrations = join(home, "fresh-migrations");
    mkdirSync(freshDir);
    mkdirSync(freshMigrations);
    cpSync(migrations, freshMigrations, { recursive: true });
    requireSuccess(pb(freshDir, freshMigrations, libraryHooks));
    assert.equal(plan(freshDir, true).stdout.trim(), "native");
  },
);
