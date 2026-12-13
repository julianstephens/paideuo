# Exercise library and historical load conversion

Issue: [#82](https://github.com/julianstephens/paideuo/issues/82)

## Identity model

An `exerciseId` identifies the **owner's reusable exercise definition**. It is distinct from a
workout component `key`, which identifies a single occurrence in a workout and is used to
join logged sets, timed sections and component results.

Exercise definitions have `name`, required `isLoaded`, optional `equipment` (barbell,
dumbbell, kettlebell, exercise band) and optional `instructions`. Renaming a definition
does not change its identifier. A prescribed component may have a different display
name while retaining the same `exerciseId`. Loaded and unloaded variations should use distinct exercise definitions and IDs. Last-load guidance is only shown for loaded definitions; historical records are preserved.

Existing prescriptions without `exerciseId` remain readable. Reusable routines already exist
and retain independently keyed component occurrences. The exercise association lives on the
contained components, not the routine identity.

## Web workflow

1. Open **Library → Exercises**. Create reusable exercise definitions.
2. In a workout prescription editor, select a **Library exercise** for a component. This
   copies the name and instructions and stores the exercise ID separately from the component key.
3. Use the Library's **Load history** control to inspect all completed recorded loads for an
   exercise. Only completed workouts already linked to the exercise are included.
4. For legacy programming, choose **Convert past components**. Preview all unlinked occurrences
   across **scheduled and completed workouts, session templates, routines and program
   prescriptions**. Choose the destination exercise and select individual occurrences.
5. Confirm the conversion. Every occurrence is rechecked for owner, component key, display
   name, and still-unlinked state. A stale or unauthorized selection aborts the entire batch.
   Conversion modifies only the exercise identity reference; it does **not** add or change
   completed sets or their recorded weights.

## Android workflow

An active strength component linked to an exercise ID requests the last completed load for that
ID. The **Show recent loads** control expands up to eight recent recorded sets. The existing
unlinked-component name fallback continues to work until historical data is reconciled.

## MCP

Tools: `list_exercises`, `save_exercise`, `get_exercise_history`,
`preview_exercise_conversion`, and `apply_exercise_conversion`. Conversion takes an explicit
exercise ID and a list of previewed `{kind, resourceId, componentKey, name}` selections.

## Security and non-goals

- Owner authorization is enforced on definitions, load history and every conversion write.
- New linked workout/program/template/routine prescriptions check that their exercise IDs
  belong to the same owner.
- The backend never attempts automatic alias or synonym matching; same-name movements may
  be distinct. Conversion is an explicit choice.
- Converting a **past completed session** does not rewrite the original log, workout timing,
  or saved set records.
- This does not introduce a global taxonomy, infer weights from prescriptions, or convert
  kilograms to pounds.

## Acceptance checks

- Create and edit a loaded barbell exercise and an unloaded bodyweight exercise.
- Schedule the loaded exercise in two programs and a standalone workout; verify its ID
  survives authoring and scheduling while occurrence keys stay unique.
- Complete sets at different weights in both workouts. Verify history and Android last-load
  match only that exercise ID, keeping original units and timestamps.
- Create another identically named exercise and confirm it does not share load history.
- Preview legacy occurrences from each of the four source types, select only the intended
  entries, convert, and verify history appears without any modifications to recorded sets.
- Attempt conversion with a stale name/key and with another owner's resource ID. Confirm
  rejection without partial writes.
- Verify old unlinked workout snapshots and Android offline progress still decode.
- Confirm a renamed exercise definition retains its past history by ID.

Backend unit tests are in `services/backend/pb_hooks/exercise-library.test.cjs`. Android,
web and service integration behavior additionally require CI and device verification.
