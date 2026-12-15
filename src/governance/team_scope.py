"""Who sees which products: one ABAC row filter policy on the schema, keyed by the session identity.

The teams are defined in teams.json. Each team is an account group (scripts/deploy_teams.py) whose members see the
team's products: the policy checks is_account_group_member, so every tagged table shows each person the products of
their teams, in SQL, dashboards, Genie and apps alike. While someone acts as the group as a role (an App Space bound
to it), session_user() returns the group's name, which the policy also matches. Apps in a team's space can also read the tables as themselves (the space's shared data); those reads
run as a member of the space's identity group, which gets the same products. Everyone else (admins, the data job,
the app acting as a user's own identity) sees every product.

Also writes `teams` (label, group, products) for the app's header and Genie bubble, and owns the schema's grants.
Runs after the data job, because rewriting the tables drops their column tags.
"""
import argparse
import json

TAG = "rls_filter_key"  # key-only governed tag that already exists in the account
KEY_COLUMNS = {"projects": "project_id", "experiments": "project_id", "experiment_daily": "test_key",
               "experiment_results": "test_key", "experiment_summary": "test_key"}


def quote(value):
    return "'" + str(value).replace("'", "''") + "'"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--catalog", required=True)
    parser.add_argument("--schema", required=True)
    parser.add_argument("--teams", required=True, help="path of teams.json")
    parser.add_argument("--readers", default="", help="comma-separated principals that read the schema (app service principals)")
    parser.add_argument("--collaborators", default="", help="comma-separated users who work on the schema")
    args = parser.parse_args()
    config = json.load(open(args.teams))

    from databricks.sdk import WorkspaceClient
    from pyspark.sql import SparkSession
    w = WorkspaceClient()
    spark = SparkSession.builder.getOrCreate()
    s = f"`{args.catalog}`.`{args.schema}`"
    sql = spark.sql

    # Each team: its role (and the role's group id, for role-scoped tokens) and the identity group of its App Space.
    # "products": "all" means no row restriction; "tables" limits which tables the team reads at all (default: every
    # table).
    scope, teams, grants = [], [], []
    for t in config["teams"]:
        principals = [t["role"]]
        try:
            space = w.api_client.do("GET", f"/api/2.0/app-spaces/{t['space']}")
            principals.append(w.groups.get(space["effective_group_id"]).display_name)
        except Exception as e:
            print(f"{t['space']}: no App Space yet ({e.__class__.__name__}), scoping the role only")
        products = None if t["products"] == "all" else t["products"]
        scope += [(p, product) for p in principals for product in products or []]
        grants += [(p, t.get("tables")) for p in principals]
        group = next(iter(w.groups.list(filter=f'displayName eq "{t["role"]}"', attributes="id")), None)
        teams.append((t["key"], t["label"], t["role"], group.id if group else None, t["space"],
                      len(products) if products else None))

    # Lookup tables: who sees which product, which product each test belongs to, and the teams for the app
    sql(f"CREATE OR REPLACE TABLE {s}.team_scope COMMENT 'Products each role or group may see (ABAC lookup)' AS "
        f"SELECT * FROM VALUES {', '.join(f'({quote(p)}, {quote(x)})' for p, x in scope)} AS v(principal, project_id)")
    # test_scope (product of each test) is written by the data generator: reading experiments here would itself be
    # filtered when the job's owner belongs to a team
    values = ", ".join("(" + ", ".join("NULL" if v is None else quote(v) if isinstance(v, str) else str(v) for v in row) + ")"
                       for row in teams)
    sql(f"CREATE OR REPLACE TABLE {s}.teams COMMENT 'Teams and their groups (app header and Genie)' AS "
        f"SELECT team, label, role, CAST(role_id AS STRING) AS role_id, space, CAST(products AS INT) AS products "
        f"FROM VALUES {values} AS v(team, label, role, role_id, space, products)")

    # One filter function for both key types: a product id (ess-scan) or a test key (CRO-140); they never collide.
    # An entry applies to the session identity (the role while assumed) or to members of the entry's group;
    # no applicable entry means no restriction.
    applies = "(t.principal = session_user() OR is_account_group_member(t.principal))"
    sql(f"""CREATE OR REPLACE FUNCTION {s}.in_team_scope(k STRING) RETURNS BOOLEAN
        COMMENT 'Row filter: products, and tests on products, of the active role or App Space group'
        RETURN NOT EXISTS (SELECT 1 FROM {s}.team_scope t WHERE {applies})
            OR EXISTS (SELECT 1 FROM {s}.team_scope t WHERE {applies} AND t.project_id = k)
            OR EXISTS (SELECT 1 FROM {s}.test_scope ts JOIN {s}.team_scope t ON t.project_id = ts.project_id
                       WHERE {applies} AND ts.test_key = k)""")

    # Tag the key column of each table (the tag is key-only), then one policy on the whole schema
    for table, column in KEY_COLUMNS.items():
        sql(f"ALTER TABLE {s}.{table} ALTER COLUMN {column} SET TAGS ('{TAG}')")
    sql(f"""CREATE OR REPLACE POLICY cro_team_scope ON SCHEMA {s}
        COMMENT 'Each CRO team sees only its products'
        ROW FILTER {s}.in_team_scope
        TO `account users`
        FOR TABLES
        MATCH COLUMNS has_tag('{TAG}') AS key
        USING COLUMNS (key)""")

    # Grants: readers (apps) and each team's role and space group, on the whole schema or on the team's tables
    # (plus the two lookup tables the row filter reads); the policy above decides which rows. Then collaborators.
    split = lambda value: [p.strip() for p in value.split(",") if p.strip()]
    readers = [(p, None) for p in split(args.readers)] + grants
    for principal, tables in readers:
        sql(f"GRANT USE CATALOG ON CATALOG `{args.catalog}` TO `{principal}`")
        if tables is None:
            sql(f"GRANT USE SCHEMA, SELECT ON SCHEMA {s} TO `{principal}`")
            continue
        sql(f"GRANT USE SCHEMA ON SCHEMA {s} TO `{principal}`")
        for table in [*tables, "team_scope", "test_scope"]:
            sql(f"GRANT SELECT ON TABLE {s}.`{table}` TO `{principal}`")
    for principal in split(args.collaborators):
        sql(f"GRANT USE CATALOG ON CATALOG `{args.catalog}` TO `{principal}`")
        sql(f"GRANT ALL PRIVILEGES, MANAGE ON SCHEMA {s} TO `{principal}`")
    print(f"policy cro_team_scope on {s}; scoped: {', '.join(sorted({p for p, _ in scope}))}; principals with grants: {len(readers)}")


if __name__ == "__main__":
    main()
