import { currentPrescriptionSnapshot } from "./pmv2-shadow-authoring.mjs";

export const id = (n) => String(n).padStart(15, "0");
export const fixture = () => {
  const program = { id: id(1), owner: id(2), name: "GPP" };
  const schedule = {
    id: id(3),
    program: id(1),
    start_date: "2026-11-30",
    timezone: "America/New_York",
  };
  const blocks = [{ id: id(4), program: id(1), position: 1, duration_weeks: 1 }];
  const weeks = [{ id: id(5), block: id(4), position: 1, week_type: "normal" }];
  const slots = [
    { id: id(6), block: id(4), weekday: 1, position: 1 },
    { id: id(14), block: id(4), weekday: 1, position: 2 },
    { id: id(7), block: id(4), weekday: 3, position: 1 },
  ];
  const base = {
    program_week: id(5),
    slot: id(6),
    title: "Strength",
    session_type: "strength",
    optional: 0,
    required_measurements: '["heart_rate"]',
    description: "Strength day",
    notes: "",
    planned_duration_min: 0,
    duration_specified: 1,
    planned_duration_max: 60,
    duration_max_specified: 1,
    planned_rpe_min: 0,
    planned_rpe_max: 8,
    planned_intensity: "moderate",
    source_template_id: "",
  };
  const prescriptions = [
    { ...base, id: id(8) },
    { ...base, id: id(9), slot: id(7), title: "Rest", session_type: "rest" },
    { ...base, id: id(15), slot: id(14), title: "Mobility", session_type: "mobility" },
  ];
  const component = {
    id: id(10),
    prescription: id(8),
    position: 1,
    external_key: "squat",
    name: "Squat",
    exercise_id: id(20),
    instructions: "3 sets",
    duration_min: 0,
    duration_specified: 0,
    duration_max: 0,
    duration_max_specified: 0,
    classification: "strength",
    optional: 0,
    targets: '{"sets":3}',
    sampling_protocol: "null",
    routine: "null",
  };
  const components = [component];
  const r = {
    schedule: id(3),
    source_prescription_id: id(8),
    source_attribution: JSON.stringify({ blockId: id(4), weekId: id(5) }),
    original_date: "2026-11-30",
    program_date: "2026-11-30",
    scheduled_date: "2026-12-01",
    slot_position: 1,
    status: "completed",
    deleted: 0,
    manually_moved: 1,
    manually_edited: 0,
    source_removal_acknowledged: 0,
    prescription_snapshot: JSON.stringify({
      title: "Historical squat",
      sessionType: "strength",
      components: [],
    }),
  };
  const sessions = [
    { ...r, id: id(11) },
    {
      ...r,
      id: id(12),
      source_prescription_id: id(9),
      original_date: "2026-12-02",
      program_date: "2026-12-02",
      scheduled_date: "2026-12-02",
      status: "planned",
      manually_moved: 0,
      prescription_snapshot: JSON.stringify(currentPrescriptionSnapshot(prescriptions[1], [])),
    },
    {
      ...r,
      id: id(16),
      source_prescription_id: id(15),
      scheduled_date: "2026-11-30",
      slot_position: 2,
      status: "planned",
      manually_moved: 0,
      deleted: 1,
      prescription_snapshot: JSON.stringify(currentPrescriptionSnapshot(prescriptions[2], [])),
    },
    {
      ...r,
      id: id(13),
      source_prescription_id: id(98),
      status: "skipped",
      source_removal_acknowledged: 1,
    },
  ];
  return { program, schedule, blocks, weeks, slots, prescriptions, components, sessions };
};
