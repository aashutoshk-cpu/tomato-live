# AI usage log

| Work | Assistance | Verification |
| --- | --- | --- |
| Design and implementation | OpenAI Codex used the saved brief and engineering plan to develop the TypeScript API, PostgreSQL schema, Redis ingestion, workers, SSE gateway, UI and simulator. | Review the architecture diagram, constraints and race tests. |
| Public demo | Codex integrated Claude Haiku 4.5 for responses to fixed order categories. Local logic supplies ETA. | Verified one live customer flow and tested fallback with the endpoint blocked. |
| Support | Codex implemented a local intent classifier and an optional tool-calling model adapter. Tools access an already authorized snapshot. | Unit tests cover unsupported questions, delay reasons and attempted order substitution. Hosted model responses were mocked. |
| Profiling and release | Codex generated test harnesses, traced GPS latency, implemented replay protection, checked simulator shutdown, reviewed the rubric and prepared deployment files. | See the raw aggregate reports in data, the [engineering review](BACKEND_REVIEW.md) and [CI](https://github.com/aashutoshk-cpu/tomato-live/actions). |

The local benchmarks use synthetic customers and riders. The external evaluation and personal code walkthrough remain separate checks.
