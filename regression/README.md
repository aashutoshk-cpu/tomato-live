# Release regression baselines

[Release checks](../.github/workflows/release-checks.yml) runs on GitHub without a personal token, model key or hosted load generator. Manual runs validate every suite and dry-run the push. Scheduled runs on December 24–27, 2026 capture one new baseline per day after two matching runs. The retry skips existing files. Bot-authored JSON records are generated test data. They are not evidence of personal coding activity.

- **fleet** tests all pickup and delivery boundaries, loop seams and changes of simulation speed.
- **intents** tests routing, case changes and grounded replies before and after delivery.
- **mobile** checks narrow layouts, labels, order progress and ETA interaction with reduced motion enabled. External tiles are blocked.
- **contract** captures the public API methods, paths, required fields and parameter names. Checks anonymous admin denial and demo isolation.

Run the workflow manually to compare against recorded baselines. Review differences before modifying any expectation. No baseline is refreshed automatically. The separate availability workflow continues checking the live site.
