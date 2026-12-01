# Running Coach AI v0.3.0

Private read-only MCP for Garmin Personal API. Same production URL, OAuth and Redis settings.

New tools: get_sleep, get_body_battery, get_hrv_trend, get_vo2_max, get_daily_heart_rate, get_training_history, get_training_trends, get_recovery_summary, compare_activities, get_activity_workouts, get_personal_bests, predict_race_times, get_adaptive_plan_context.

The existing six tools remain available. check_connection now reports the status of additional Garmin endpoints without returning their data.

Coach rules: respond in Spanish using metric units and Europe/Madrid calendar dates. Separate recorded metrics from calculations. Compare comparable periods, identify missing values and distinguish running from strength. Race estimates use the Riegel model, not Garmin's prediction. Bests are observed splits in a bounded window, not lifetime records. Recovery context is not Garmin Training Readiness or a medical assessment. ChatGPT generates adaptive plans in conversation, never writes workouts to Garmin. No additional services or secrets.

Official reference: https://developer.garmin.com/gc-developer-program/personal/swagger-docs
Official client: https://github.com/garmin/connect-personal-api-python

To test: run check_connection, inspect features, then invoke individual tools. Refresh MCP tools in ChatGPT if only the previous six tools appear. Do not remove the working OAuth connection unless necessary.
