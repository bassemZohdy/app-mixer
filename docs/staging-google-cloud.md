# Staging on Google Cloud

On 2026-12-26 the owner chose Google Cloud for a staging environment, for testing only. Results from it are evidence for staging: a box in [acceptance-checklists.md](acceptance-checklists.md) that says "production" stays open. As of that date nothing has been created yet, and the script below has only been tested against a stand-in for `gcloud`.

## What it creates and costs

`node deploy/google-cloud/staging.mjs up` creates the following in `us-central1`. The prices are Google's list prices, read on 2026-12-26, for a month of 730 hours in which everything runs.

| What | Price per month |
| --- | --- |
| Cluster fee | $73, covered by the [monthly credit of $74.40](https://cloud.google.com/kubernetes-engine/pricing) that every billing account has for one zonal cluster |
| Three `e2-medium` nodes (2 shared vCPUs and 4 GB each) | about $73 |
| PostgreSQL 17 `db-g1-small` with a standby in another zone, 10 GB | about [$55](https://cloud.google.com/sql/pricing) |
| Node disks, stored images, database backups and network traffic | not worked out; small for tests |

That is about $130 a month, or $0.18 an hour, so `down` after each test saves most of it. `down` deletes the cluster, the database with its backups, and the images. It keeps the accounts, the address range and the network connection, which are free. New customers get [$300 for 90 days](https://docs.cloud.google.com/free/docs/free-cloud-features). A trial may run at most eight cores at the same time ([terms](https://cloud.google.com/terms/trial)); this uses six.

Limits of this environment: a shared-core database is not covered by Google's SLA and is meant for tests, and the nodes are all in one zone. Google's release notes list pgvector 0.8.5, which is older than [agent-memory.md](agent-memory.md) allows in production.

## Access without a stored key

The workflow `google-staging.yml` signs in with the short-lived token that GitHub gives to one job. Google accepts it only from a job of this repository (by its id, which a copy or a renamed repository does not have) that runs in the environment `staging`. That environment asks the owner to approve every run. The account it then uses can manage clusters, databases, images and networks in this one project, and cannot change permissions or billing.

## Setting it up, once

1. Create a Google Cloud account and a new, empty project with billing. Do not reuse a project that holds anything else.
2. In this repository on GitHub, open Settings, Environments, and create an environment named `staging`. Tick "Required reviewers" and add yourself. Leave "Prevent self-review" off, or you cannot approve runs that are started in your name. Do this before the next step: without it, runs would not wait for you.
3. Open the [Cloud Shell](https://shell.cloud.google.com) and run this with the id of the project. It creates nothing that costs money, and can be repeated.

   ```bash
   git clone https://github.com/bassemZohdy/app-mixer
   node app-mixer/deploy/google-cloud/staging.mjs access PROJECT_ID
   ```

4. Save the two values it prints as environment variables (not secrets) of `staging`. They appear in the public logs of the workflow; they give nobody access.

`access` also sets up a budget that emails the billing administrators at 50, 90 and 100 % of 50 a month in the currency of the account, counted before credits. A budget only warns. It does not stop anything.

## Using it

Start the workflow "Google Cloud staging" with `status`, `up` or `down`, and approve the run. Each run ends with a list of everything in the project that costs money, including disks and load balancers that a deleted cluster can leave behind.

To undo the access, delete the project. `node deploy/google-cloud/staging.mjs verify` checks, without signing in, that the installed `gcloud` accepts every command; CI does that weekly.
