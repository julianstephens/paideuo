# Paideuo reference guide

Paideuo helps you plan climbing training, log workouts and recovery, and review training and nutrition over time. Sign in with your Paideuo account to open **Calendar** on the web. The [Android app](android-app.md) uses the same account for gym-side workout execution, check-ins, meals and measurement entry.

| Workspace        | Use it to                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------ |
| **Train**        | Follow your schedule in **Calendar** and review results in **Metrics**.                                      |
| **Plan**         | Build **Programs**, see them on the **Annual Plan**, and manage **Nutrition**, **Library**, and **Imports**. |
| **Account menu** | Open **Settings**, change the color mode, or sign out.                                                       |

## Plan a training program

For planning, scheduling, and program management, see [Program reference](program-reference.md).

1. Open **Plan → Programs** and create a program. Add blocks in training order and set the number of weeks in each block.
2. Open a block and add session slots for the days you want to train. A slot is a recurring place in the block's weekly schedule. Use a baseline prescription for shared workout details and edit individual weeks to set their targets. Use the week copy tools to carry programming forward.
3. Define each workout's prescription with a session type, planned duration and effort, and any components and targets. Use routines to group reusable components, and add sampling protocols where you want to specify how to measure performance.
4. Return to the program and open **Schedule program**. Enter a Monday start date and a timezone such as `America/New_York`. Review the generated dates, then select **Confirm schedule** to add the workouts to Calendar. When revising a scheduled program, review the proposed changes before applying them.

Use **Annual Plan** to see scheduled programs, blocks, and weeks across the year. Zoom into a quarter or month, select a block to inspect it, and select **Show weekly planned hours** to see weekly workload.

## Use the Library

**Library** holds session templates and component routines. Reusable exercise definitions and stable exercise identities are under development; see [issue #82](https://github.com/julianstephens/paideuo/issues/82) for their implementation status. Use a session template for a complete workout prescription and a routine for a reusable group of components within a workout. Create or edit them in Library, then select them when building a prescription. Templates support duplication and JSON import. Link a workout to a template if you want it to follow future edits to that Library entry.

## Train and log from Calendar

For prescriptions, timing, completion, and heart rate, see [Workout reference](workout-reference.md). For workout execution, check-ins and Health Connect imports on a phone, see the [Android app guide](android-app.md).

- **Find your workouts.** Calendar opens to **Today** and shows any **Past workouts to log**. Move between weeks or use **Month** on wider screens. Select a workout to see its prescription, or use the add-workout control on a date to create a one-off workout.
- **Record a workout.** Open it and select **Log workout**. Enter actual duration, RPE (rating of perceived exertion), notes, and any component results or aerobic measurements. To capture timing during training, select **Start workout timer**, start sections as you go, and stop the timer before saving. Use **Resume log** to return to an active timer.
- **Manage changes.** Open **More actions** on a planned workout to edit, reschedule, or mark it skipped. Open a completed workout and select **Edit completion details** to correct the log.
- **Record recovery and food.** Use the date's check-in to log recovery measures such as sleep and energy. Use **Log food** to record what you ate. Open the day's nutrition summary for meal entries and totals when the summary is enabled.

## Review training

Open **Metrics** to compare blocks, inspect **Training load**, or chart **Recovery & nutrition**. Filter by program, block, period, or session type where available. Metrics settings control which measures appear in your charts.

In **Metrics → Overview**, select a program and the **Block** period, then open a week's review from the results. Compare planned workouts with recorded outcomes, read training and recovery summaries, and save review notes. Reopen notes from **Saved reviews** on the program page. Completed workouts show their saved component results and any associated heart-rate recording.

## Plan meals and track nutrition

- **Food Bank.** Add foods with a serving size, unit, and nutrition values. Add recipes with ingredient quantities and a yield so you can use portions in your plan or log.
- **Meal planner.** Select a week and day, then add foods to meals. Use the batch draft to review multiple additions before confirming. Select **Log eaten** on a planned food to record what you actually consumed.
- **Nutrition dashboard.** Compare daily eaten and planned totals, review averages and trends, and see differences from targets where set. Manage a program's nutrition targets from its program page.

## Import existing data

Open **Plan → Imports** and upload a file or paste its contents. Use **Supported formats and examples** to download a sample.

| Format   | Supported data                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------ |
| JSON     | Programs, session templates, workout results, daily check-ins, and heart-rate recording metadata |
| CSV      | Daily check-ins and workout results. Include a header row and match columns to fields.           |
| Markdown | Training menus that you can convert to a program draft and review before import                  |

Preview the import, resolve any errors, and confirm the changes. Review the results for individual records. For field definitions and examples, see [Import schemas](import-schemas-v1.md).

## Settings and integrations

- **Preferences.** Choose which daily check-in fields to show, whether to show nutrition summaries in Calendar, and whether **Nutrition** opens the dashboard or meal planner. Manage food categories in Settings.
- **Google Health.** On a configured instance, select **Connect Google Health** in **Settings → Google Health**. Use the sync controls to import exercises and set automatic sync preferences. Open a completed workout to check for a matching exercise and review its saved heart-rate trace and component ranges.
- **OpenAI.** When enabled for your instance, save an API key and model in **Settings → OpenAI** to request nutrition estimates for foods. Review estimates before saving them.
- **Service credentials.** Create scoped tokens for authorized scripts or agents in **Settings → Service credentials**. Copy the token when it appears and revoke credentials you no longer use. For MCP connection details, see [MCP tools](import-schemas-v1.md#mcp-tools).
