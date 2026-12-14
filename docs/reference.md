# Paideuo reference guide

Paideuo helps you plan climbing training, record workouts and recovery, and review training and nutrition over time. Use **Schedule** on the web to plan and review workouts. The [Android app](android-app.md) uses the same account for live workout timing, set logging, and recording results at the gym.

| Workspace        | Use it to                                                                              |
| ---------------- | -------------------------------------------------------------------------------------- |
| **Planning**     | Build **Programs**, inspect the **Annual Plan**, and arrange workouts in **Schedule**. |
| **Review**       | Review workouts in **Schedule** and compare training results in **Analysis**.          |
| **Account menu** | Open **Settings**, change the color mode, or sign out.                                 |

## Plan a training program

For planning, scheduling, and program management, see [Program reference](program-reference.md).

1. Open **Programs** and create a program. Add blocks in training order and set the number of weeks in each block.
2. Open a block and add session slots for the days you want to train. A slot is a recurring place in the block's weekly schedule. Use a baseline prescription for shared workout details and edit individual weeks to set their targets. Use the week copy tools to carry programming forward.
3. Define each workout's prescription with a session type, planned duration and effort, and any components and targets. Use routines to group reusable components, and add sampling protocols where you want to specify how to measure performance.
4. Return to the program and open **Schedule program**. Enter a Monday start date and a timezone such as `America/New_York`. Review the generated dates, then select **Confirm schedule** to add the workouts to Schedule. When revising a scheduled program, review the proposed changes before applying them.

Use **Annual Plan** to see scheduled programs, blocks, and weeks across the year. Zoom into a quarter or month, select a block to inspect it, and select **Show weekly planned hours** to see weekly workload.

## Use the Library

**Library** holds session templates and component routines. Reusable exercise definitions and stable exercise identities are under development; see [issue #82](https://github.com/julianstephens/paideuo/issues/82) for their implementation status. Use a session template for a complete workout prescription and a routine for a reusable group of components within a workout. Create or edit them in Library, then select them when building a prescription. Templates support duplication and JSON import. Link a workout to a template if you want it to follow future edits to that Library entry.

## Plan and review workouts in Schedule

For prescriptions, timing, completion, and heart rate, see [Workout reference](workout-reference.md). For workout execution, check-ins and Health Connect imports on a phone, see the [Android app guide](android-app.md).

- **Find your workouts.** Move between weeks or use **Month** on wider screens. Select a workout to see its prescription, or use the add-workout control on a date to create a one-off workout.
- **Train on Android.** Use the app to run the timer, follow sections and cues, and record individual sets. When the workout syncs, open it in web Schedule to review the saved timing, sets, and measurements.
- **Record or correct results on the web.** Open a workout and select **Record completed workout** to enter results after training. Use **Edit completion details** to correct a saved result. **Daily check-ins and workout records** contains **Past workouts to resolve** when there are overdue workouts.
- **Manage changes.** Open **More actions** on a planned workout to edit, reschedule, or mark it skipped.
- **Record recovery and food.** Expand **Daily details** for a date to open its check-in, log food, or inspect nutrition totals. Check-ins record daily recovery measures such as sleep and energy.

## Review training

Open **Analysis** to compare blocks, inspect training load, or review recovery and nutrition. Filter by program, period, or focus where available. Settings control which recovery measures appear in your charts.

In **Analysis**, open a weekly review to compare planned workouts with recorded outcomes, read training and recovery summaries, and save review notes. Open a source workout to see saved component results and any associated heart-rate recording.

## Plan meals and track nutrition

- **Food Bank.** Add foods with a serving size, unit, and nutrition values. Add recipes with ingredient quantities and a yield so you can use portions in your plan or log.
- **Meal planner.** Select a week and day, then add foods to meals. Use the batch draft to review multiple additions before confirming. Select **Log eaten** on a planned food to record what you actually consumed.
- **Nutrition dashboard.** Compare daily eaten and planned totals, review averages and trends, and see differences from targets where set. Manage a program's nutrition targets from its program page.

## Import existing data

Open **Imports** and upload a file or paste its contents. Use **Supported formats and examples** to download a sample.

| Format   | Supported data                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------ |
| JSON     | Programs, session templates, workout results, daily check-ins, and heart-rate recording metadata |
| CSV      | Daily check-ins and workout results. Include a header row and match columns to fields.           |
| Markdown | Training menus that you can convert to a program draft and review before import                  |

Preview the import, resolve any errors, and confirm the changes. Review the results for individual records. For field definitions and examples, see [Import schemas](import-schemas-v1.md).

## Settings and integrations

- **Preferences.** Choose which daily check-in fields to show, whether to show nutrition summaries in Schedule, and whether **Nutrition** opens the dashboard or meal planner. Manage food categories in Settings.
- **Google Health.** On a configured instance, select **Connect Google Health** in **Settings → Google Health**. Use the sync controls to import exercises and set automatic sync preferences. Open a completed workout to check for a matching exercise and review its saved heart-rate trace and component ranges.
- **OpenAI.** When enabled for your instance, save an API key and model in **Settings → OpenAI** to request nutrition estimates for foods. Review estimates before saving them.
- **Service credentials.** Create scoped tokens for authorized scripts or agents in **Settings → Service credentials**. Copy the token when it appears and revoke credentials you no longer use. For MCP connection details, see [MCP tools](import-schemas-v1.md#mcp-tools).
