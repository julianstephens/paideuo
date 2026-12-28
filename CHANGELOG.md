## v2.0.9

## v2.0.8

- Fix bug where midday training period did not exist

## v2.0.8

- Prep for advanced V2 features

## v2.0.7

- Optimize reads across web and android

## v2.0.6

- Fix schedule page performance bug
- Fix MCP image upload bug

## v2.0.5

- Fix bug where completions could not sync past heart rate data

## v2.0.4

- Update UI

## v2.0.3

- Add full v2 program upgrade

## v2.0.2

- Fix issue with pocketbase auth middleware

## v2.0.1

- Update release workflow

## v2.0.0

- Adjust UX/MCP for v2 parity

## v1.0.0

- Add v2 programming

## v0.16.1

- Fix bug where android workouts won't sync

## v0.16.0

- Add support for Fitbit enriched daily check-ins

## v0.15.3

- Fix issue where Cloudflare blocked GHA runner requests

## v0.15.2

- Add CI gate to ensure hooks and web deploy together

## v0.15.1

- Remove legacy web training functionality

## v0.15.0

- Refactor metrics module UX

## v0.14.2

- Fix missing bottom navigation on empty measurements
- Re-order web navigation menu

## v0.14.1

- Fix observation cue display bug

## v0.14.0

- Add web redesign
- Fix bug where android did not prompt for notifications

## v0.13.2

- Fix bug in oauth scope registration

## v0.13.1

- Fix bug in web deployment pipeline

## v0.13.0

- Add exercise library and migration utilities
- Fix bug where measurement collection mutations weren't included
- Improve workout completion flow

## v0.12.2

- Fix ui bugs

## v0.12.1

- Fix bug with android APK signing configuratiion

## v0.12.0

- Add android app

## v0.11.11

- Fix build apk job permissions

## v0.11.10

- Fix use dynamic release path for APK

## v0.11.9

- Fix issues in release workflow

## v0.11.8

- Fix run CI gradle from correct path

## v0.11.7

- Fix issue with setup-java action version

## v0.11.6

- Add mobile release infrastructure

## v0.11.5

- Fix bug where docs workflow needed separate jobs

## v0.11.4

- Fix bug where one-off foods could not generate macro predictions
- Improve measurement protocol UX
- Refactor repo for mobile support

## v0.11.3

- Fix bug where missing db field rejected protocol operations

## v0.11.2

- Fix bug where workout protocols were not properly applied

## v0.11.1

- Fix bug where workout protocols were not properly saved

## v0.11.0

- Add workout protocols for measuring performance
- Add ability to delete blocks to MCP

## v0.10.5

- Add heart rate MCP support

## v0.10.4

- Improve heart rate UX in workouts

## v0.10.3

- Add ability to edit heart rate component in workouts
- Improve Google Health data synchronization capabilities

## v0.10.2

- Add heart rate information display to completed workouts

## v0.10.1

- Add workout heart rate storage

## v0.10.0

- Add workout heart rate sync

## v0.9.0

- Add nutrition dashboard

## v0.8.7

- Fix MCP `get_workout` lookup for program-scheduled sessions
- Add workout completion details to MCP `get_workout` responses

## v0.8.6

- Fix bug where projected macros were not displayed

## v0.8.5

- Improve food logging UI

## v0.8.4

- Hide nutrition summary by default

## v0.8.3

- Remove additional nutrition scope restriction

## v0.8.2

- Fix bug where MCP returned auth errors incorrectly

## v0.8.1

- Fix send recipe data with openai macro prediction

## v0.8.0

- Add a workout timer with component and routine section timing

## v0.7.5

- Fix remove superfluous messages

## v0.7.4

- Improve calendar UI
- Add component routines

## v0.7.3

- Improve macro tracking display

## v0.7.2

- Fix bug where macro tracking display was not showing

## v0.7.1

- Fix bug where log food form did not search properly
- Improve nutrition metrics display

## v0.7.0

- Add macro tracking support

## v0.6.5

- Fix bug where opening metrics triggered chart download instead of display

## v0.6.4

- Fix ensure MCP parity for program modification

## v0.6.3

- Update MCP documentation

## v0.6.2

- Fix issue with release workflow detecting changes

## v0.6.1

- Fix bug where one-off workouts were not available through MCP

## v0.6.0

- Add support for connecting a Google Health account

## v0.5.5

- Fix bug where program deletion did not skip receipt cleanup on absent collections
- Fix issue where MCP preview did not work
- Improve session drawer UI
- Add additional nutrition tracking

## v0.5.4

- Fix bug where DELETE method for programs was not properly handled

## v0.5.3

- Fix bug where archived programs could not be properly unscheduled
- Add support for deleting programs and their workouts

## v0.5.2

- Add `paideuo_mcp_oauth_grants` collection for MCP OAuth consent verification

## v0.5.1

- Fix error message specificity for MCP oauth errors

## v0.5.0

- Add additional workout session types and aerobic outcome tracking
- Add support for range values in planned duration and intensity
- Add support for rest days and recovery protocols
- Add support for template management via import
- Add oauth support for mcp integration
- Improve site UI/UX

## v0.4.1

- Prompt whether to unschedule workouts when archiving a scheduled program
- Add an explicit action to unschedule workouts for scheduled programs

## v0.4.0

- Add ability to batch import training components

## v0.3.0

- Add ability to edit and delete scheduled workouts
- Add auto-skip for uncompleted workouts

## v0.2.0

- Add ability to add one-off workouts

## v0.1.0

- Initial release
