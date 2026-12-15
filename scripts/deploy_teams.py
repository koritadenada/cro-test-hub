#!/usr/bin/env python3
"""Sets up the CRO teams (src/governance/teams.json). Safe to run again; run after `databricks bundle deploy`.

For each team:
  group      an account group whose members are the team (teams.json "members"), assigned to the workspace with SQL
             access and CAN_USE on the warehouse. The row filter policy gives its members the team's products, in the
             app, in SQL, in dashboards and in Genie: everything runs as the signed-in user, nobody switches.
             The membership in teams.json is the full list: members not listed are removed from the group.
  App Space  bound to the group as its role ("only the selected role"), read-only user scopes, the SQL warehouse as a
             shared resource and the data tables as shared data. Apps built in it (for example with Genie App
             Builder) act as the group. The CRO test hub itself is one app outside the spaces.

The role of a space can only be set when the space is created, and bundles have no App Space resource yet, hence
this script.

Usage: scripts/deploy_teams.py [target]      then: databricks bundle run mock_data   (data, policy, grants)
"""
import json
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TARGET = sys.argv[1] if len(sys.argv) > 1 else "dev"
TABLES = ["projects", "experiments", "experiment_summary", "experiment_results", "experiment_daily"]
SCOPES = ["sql:restricted-query", "catalog.catalogs:read", "catalog.schemas:read", "catalog.tables:read"]


def run(*args, check=True):
    result = subprocess.run(["databricks", *args], capture_output=True, text=True, cwd=ROOT)
    if check and result.returncode != 0:
        sys.exit(f"databricks {' '.join(args[:3])} failed:\n{result.stderr or result.stdout}")
    return result


def api(*args, profile, check=True):
    result = run(*args, "--profile", profile, "-o", "json", check=check)
    return json.loads(result.stdout) if result.returncode == 0 and result.stdout.strip() else None


config = json.loads((ROOT / "src/governance/teams.json").read_text())
bundle = json.loads(run("bundle", "validate", "-t", TARGET, "-o", "json").stdout)
var = {k: v.get("value", v.get("default")) for k, v in bundle["variables"].items()}
profile = bundle["workspace"]["profile"]
catalog, schema, warehouse = var["catalog"], var["schema"], var["warehouse_id"]

for t in config["teams"]:
    role, space = t["role"], t["space"]
    print(f"== {t['label']}: {role}, {space}")

    # Role: account group assigned to the workspace, with the warehouse
    # the account's group filter is not an exact match (role-finance also finds other groups whose name contains it), so compare
    found = [g for g in api("workspace-iam-v2", "list-groups-proxy", "--filter", f'group_name eq "{role}"', profile=profile) or []
             if g["group_name"] == role]
    group = found[0] if found else api("workspace-iam-v2", "create-group-proxy", "--group-name", role, profile=profile)
    api("workspace-iam-v2", "create-workspace-assignment-proxy", "--json", json.dumps(
        {"principal_id": int(group["group_id"]), "entitlements": ["WORKSPACE_ACCESS", "DATABRICKS_SQL_ACCESS"]}),
        profile=profile, check=False)
    for attempt in range(12):  # a new account group takes a moment to show up in the workspace
        granted = run("permissions", "update", "sql/warehouses", warehouse, "--json", json.dumps(
            {"access_control_list": [{"group_name": role, "permission_level": "CAN_USE"}]}), "--profile", profile, check=False)
        if granted.returncode == 0:
            break
        if "does not exist" not in granted.stderr or attempt == 11:
            sys.exit(f"CAN_USE on the warehouse for {role} failed:\n{granted.stderr}")
        time.sleep(10)

    # Members: exactly the people in teams.json; nobody (and no app) gets the Assume permission on top
    want = {}
    for u in t["members"]:
        found = [x for x in api("workspace-iam-v2", "list-users-proxy", "--filter", f'username eq "{u}"', profile=profile) or []
                 if x.get("username", "").lower() == u.lower()]
        if not found:
            sys.exit(f"user {u} not found in the account")
        want[str(found[0]["user_id"])] = u
    have = {str(m.get("principal_id") or m.get("member_id") or m.get("id")): m
            for m in api("workspace-iam-v2", "list-direct-group-members-proxy", str(group["group_id"]), profile=profile) or []}
    for pid in want.keys() - have.keys():
        api("workspace-iam-v2", "create-direct-group-member-proxy", str(group["group_id"]), pid, profile=profile)
    for pid in have.keys() - want.keys():
        api("workspace-iam-v2", "delete-direct-group-member-proxy", str(group["group_id"]), pid, profile=profile)
    ruleset = f"accounts/{group['account_id']}/groups/{group['group_id']}/ruleSets/default"
    current = api("api", "get", f"/api/2.0/preview/accounts/access-control/rule-sets?name={ruleset}&etag=", profile=profile)
    rules = [r for r in current.get("grant_rules", []) if r["role"] != "roles/group.assumer"]
    if len(rules) != len(current.get("grant_rules", [])):
        api("api", "put", "/api/2.0/preview/accounts/access-control/rule-sets", "--json", json.dumps(
            {"name": ruleset, "rule_set": {"name": ruleset, "etag": current["etag"], "grant_rules": rules}}), profile=profile)
    print(f"   members: {', '.join(t['members']) or 'nobody yet'}")

    # App Space bound to the role, with the warehouse and the data tables shared with its apps
    if not api("api", "get", f"/api/2.0/app-spaces/{space}", profile=profile, check=False):
        api("api", "post", "/api/2.0/app-spaces", "--json", json.dumps({
            "name": space, "assume_group_id": str(group["group_id"]), "user_api_scopes": SCOPES,
            "description": t.get("description") or f"Apps for the {t['label']}. Users act as {role}, so apps see only the team's products."}),
            profile=profile)
    for _ in range(60):
        if api("api", "get", f"/api/2.0/app-spaces/{space}", profile=profile)["status"]["state"] != "SPACE_CREATING":
            break
        time.sleep(10)
    resources = [{"name": "sql-warehouse", "sql_warehouse": {"id": warehouse, "permission": "CAN_USE"}}] + [
        {"name": x, "uc_securable": {"securable_full_name": f"{catalog}.{schema}.{x}", "securable_type": "TABLE",
                                     "permission": "SELECT"}} for x in t.get("tables", TABLES)]
    api("api", "patch", f"/api/2.0/app-spaces/{space}?update_mask=resources", "--json",
        json.dumps({"name": space, "resources": resources}), profile=profile)

print(f"Next: databricks bundle run mock_data -t {TARGET}   (data, policy, teams, grants)")
