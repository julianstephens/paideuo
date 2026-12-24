// One-time production data migration. The exact existing GPP program is the
// only eligible source; fresh installations and unrelated programs are inert.
migrate(
  (app) => {
    const programId = "hy3s0l4xzxla4u4";
    const programs = app.findRecordsByFilter("paideuo_programs", "id = {:id}", "id", 0, 0, {
      id: programId,
    });
    if (!programs.length) return;
    require(__hooks + "/program-model-v2-record-conversion.cjs").convertRelease(app, {
      programId,
      // Independently confirmed against this program's authoritative anchor;
      // migration VMs may not supply the serving VM's timezone validator.
      expectedTimezone: "America/New_York",
      restStart: "2026-12-21",
      restEnd: "2026-12-27",
    });
  },
  (app) => {
    // Never reverse a committed conversion by rebuilding legacy records.
    // Unrelated installations that did not have the target can roll back.
    const programs = app.findRecordsByFilter("paideuo_programs", "id = {:id}", "id", 0, 0, {
      id: "hy3s0l4xzxla4u4",
    });
    if (programs.length) throw Error("Restore the verified stopped release backup.");
  },
);
