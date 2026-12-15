# CRO Test Hub

One app for a conversion rate optimization (CRO) team that runs A/B tests on many web products: launch a test, read
its results, decide, and plan the roadmap across products. The data is synthetic; everything deploys with one
Declarative Automation Bundle.

## What the app does

| Screen | Question it answers |
|---|---|
| Overview | What is running, which tests need a decision, how the programme has done |
| Tests | Every test on every product, with the lift against control and its 95% interval |
| Test detail | Result per variant, how it developed day by day, the decision and who made it |
| Roadmap | What runs when per product, and the ideas waiting for a slot |
| Launch a test | One form for any product; a planner works out sample size and run time from the product's traffic |
| Genie | A chat bubble on every page; on a test's page, questions are about that test |

## How the parts fit

![How the parts fit: data job, Unity Catalog, SQL warehouse and Genie, the app, Lakebase](assets/architecture.png)

- **Results** are computed by the data job and stored as Delta tables. The app reads them through the SQL warehouse
  (`src/app/config/queries/*.obo.sql`) and Genie, always as the signed-in user.
- **The registry** (tests, stages, dates, decisions, activity) is what the team writes. It lives in Lakebase and stays
  in step with the `experiments` table: new tests are added and imported ones refreshed, while anything changed in the
  app is kept.
- **Launching a test** is simulated in the app (`src/app/server/simulator.ts`), it doesn't call a testing tool.

## Who sees what

Teams are defined in `src/governance/teams.json`: each team is an account group with its products and members. Members
see their team's products everywhere: in the app, in SQL, in dashboards and in Genie. Someone in no team group sees
what their own grants allow. The header shows the teams of the signed-in user.

- **Unity Catalog decides the rows.** One ABAC row filter policy, `cro_team_scope`, on the schema
  (`src/governance/team_scope.py`). The key column of each table carries the governed tag `rls_filter_key`, and the
  filter function returns the products of the user's team groups (`is_account_group_member`).
- **The app inherits it.** Results and Genie run on behalf of the user. The registry is outside Unity Catalog, so the
  server filters it to the products the user can read.
- **One App Space per team** for the apps the teams build themselves, for example with Genie App Builder: apps act as
  the team's group, user scopes are read-only (`sql:restricted-query`), and the data tables are shared data.
- **To change a team**, edit its `products` or `members` in `teams.json`, then run `scripts/deploy_teams.py` and the
  data job.

## Repository

```
databricks.yml              bundle, variables, target
resources/
  schema.yml                Unity Catalog schema
  lakebase.yml              Lakebase project for the registry
  app.yml                   the app and its resources
  genie.yml                 Genie space over the test tables
  mock_data.job.yml         data job: synthetic data, row filter policy, grants
scripts/
  deploy_teams.py           team groups and members, App Spaces with shared data
src/
  mock_data/generate.py     synthetic data and the statistics, seeded
  governance/teams.json     the teams: group, products, members, App Space
  governance/team_scope.py  row filter policy, teams table, grants
  genie/                    the Genie space definition
  app/                      the app: client (React), server (Express routes), config/queries (SQL)
assets/
  architecture.html         source of the diagram above (screenshot at 1600 x 640 to update the PNG)
```

## Deploy

Needs the Databricks CLI (1.3 or later) and a profile for the workspace.

```bash
databricks bundle deploy --profile <profile> --var catalog=<catalog>   # app, Genie space, job, Lakebase
scripts/deploy_teams.py                                                 # team groups, members, App Spaces
databricks bundle run mock_data                                         # data, policy, grants
databricks bundle run cro_app                                           # build and start the app
```

Variables: `catalog`, `schema` (default `cro_test_hub`), `warehouse_id` (looked up by name), `app_name`,
`lakebase_project`, `seed`, `collaborators`.

Good to know:

- The Genie space file (`src/genie/cro_tests.geniespace.json`) names its tables in full; change the catalog there if
  it isn't `main`.
- The schema's grants are set by the data job, not the bundle: grants managed by a bundle replace all others on every
  deploy.
- App Spaces and their apps are created by the script, because bundles can't manage them yet.

## Run locally

Deploy first, then create `src/app/.env`:

```
DATABRICKS_CONFIG_PROFILE=<profile>
DATABRICKS_WAREHOUSE_ID=<warehouse id>
DATABRICKS_GENIE_SPACE_ID=<genie space id>
CRO_SCHEMA=<catalog>.cro_test_hub
PGHOST=<host of the Lakebase endpoint>
PGPORT=5432
PGDATABASE=databricks_postgres
PGUSER=<your user name>
PGSSLMODE=require
LAKEBASE_ENDPOINT=projects/cro-test-hub/branches/production/endpoints/primary
REGISTRY_SCHEMA=cro_local
```

`REGISTRY_SCHEMA` gives the local run its own Postgres schema, because the deployed app owns `cro`.

```bash
cd src/app && npm install && npm run dev
```
