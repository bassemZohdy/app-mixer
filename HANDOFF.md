# Handoff

State on 2026-12-26, for the owner and for whoever continues. The tasks are in [TODO.md](TODO.md), and what blocks each one is in [docs/plans/evidence-lane.md](docs/plans/evidence-lane.md).

## State

- All development work is merged up to [pull request 329](https://github.com/bassemZohdy/app-mixer/pull/329) (`0037a38`), and every check on that commit passed. No other pull request was open.
- 17 tasks are open. None can be finished with work in this repository alone.
- The owner wants development for now, not operations. Google Cloud is therefore on hold: nothing exists there, and nothing costs money.

## What waits on the owner

| What                                                                                                                                                 | Unblocks                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| The Google Cloud project and the GitHub environment `staging` (steps below)                                                                          | TASK-053                                                                         |
| A production environment, with its identity provider, alert routes and notice channel                                                                | the boxes that say "production", in every open task except TASK-031 and TASK-053 |
| A test account with Shopify, Stripe, Slack, Twilio, Linear, PagerDuty, Paddle, Discord or SendGrid; one is enough to continue. There is none for now | TASK-031                                                                         |
| The list of providers the agents may call, and of the model providers in production                                                                  | TASK-032, TASK-040                                                               |

### Google Cloud, only if it is wanted

[docs/staging-google-cloud.md](docs/staging-google-cloud.md) has the details and the costs. In this order:

1. Create a Google Cloud account and a new, empty project with billing.
2. On GitHub, under Settings, Environments, create `staging`. Add yourself under "Required reviewers", and leave "Prevent self-review" off.
3. In the Google Cloud Shell, run the two commands of the guide. They create nothing that costs money.
4. Save the two values they print as variables of `staging`, not as secrets.

Then start the workflow "Google Cloud staging" with `status` first. The script has not run against a real project yet, so expect small repairs. `up` costs about $0.18 an hour until `down`: ask the owner before each `up`.

### Old branches to delete

On the [branches page](https://github.com/bassemZohdy/app-mixer/branches); a cloud session is refused when it tries.

- `dependabot/docker/deploy/kubernetes/test-support/agent-recovery/base-image-b80eb11bb6` (merged with pull request 325)
- `dependabot/github_actions/actions-2fe4df5559` (321)
- `dependabot/npm_and_yarn/other-minor-and-patch-c5868df59a` (326)
- `claude/jolly-franklin-qae7k0`, once this file is in `main`

## What the next session needs to know

- The conventions are in [CONTRIBUTING.md](CONTRIBUTING.md). The next free numbers are FIX-082, FEAT-058 and TASK-054.
- Do not merge, release, publish or delete without a separate yes from the owner.
- A box is ticked only with the evidence it asks for. Results from staging tick no box that says "production".
- The iOS simulator gets stuck after some of its boots. The tests boot it again, and rest a minute after each boot (FIX-078). A slow iOS job is therefore not yet a broken one.
- Once, after all its tests had passed, the Android emulator did not shut down and the React Native job ran into its limit of 45 minutes ([pull request 321](https://github.com/bassemZohdy/app-mixer/pull/321)). It passed when repeated, and nothing was changed. If it happens again, look for the cause.
- pgvector before 0.8.7 has a security hole ([docs/agent-memory.md](docs/agent-memory.md)). In December 2026, Google and AWS still listed older versions, so check that before choosing a database for production.
