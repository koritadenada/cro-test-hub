"""Synthetic A/B testing data for the CRO test hub.

Writes five Delta tables into <catalog>.<schema>:

  projects             the web products and their funnels
  experiments          one row per test: idea, planned, running or completed (seeds the app's registry)
  experiment_daily     visitors, conversions and revenue per test, variant and day
  experiment_results   one row per test and variant: rate, lift against control, interval, p-value
  experiment_summary   one row per test: best variant, verdict, sample progress, split check, revenue impact

Everything derives from --seed and --as-of, so a re-run on the same day gives the same data.
Pure Python statistics (no scipy): two-proportion z-test, delta-method interval for the relative lift,
chi-square test of the traffic split (sample ratio mismatch).
"""
import argparse
import math
import random
from datetime import date, datetime, timedelta

PROJECTS = [
    # id, name, area, funnel, tool, daily visitors, baseline conversion, average order value
    ("career-resume", "ResumeLift", "Career", "Builder to paywall", "PostHog", 38000, 0.041, 24.0),
    ("career-interview", "InterviewPath", "Career", "Quiz to subscription", "PostHog", 12500, 0.032, 29.0),
    ("career-cover", "CoverNote", "Career", "Builder to paywall", "GrowthBook", 9200, 0.047, 14.0),
    ("self-traits", "TraitMap", "Self-Discovery", "Quiz to report", "PostHog", 44000, 0.058, 19.0),
    ("self-strengths", "StrengthsLab", "Self-Discovery", "Quiz to report", "VWO", 17500, 0.049, 22.0),
    ("self-mind", "MindType", "Self-Discovery", "Quiz to subscription", "PostHog", 8400, 0.036, 34.0),
    ("prod-docs", "DocSwift", "Productivity", "Trial to subscription", "GrowthBook", 21000, 0.027, 39.0),
    ("prod-focus", "FocusBoard", "Productivity", "Trial to subscription", "PostHog", 6800, 0.022, 36.0),
    ("prod-notes", "ClipNote", "Productivity", "Freemium upgrade", "VWO", 15200, 0.018, 27.0),
    ("ess-pdf", "PDFPress", "Digital Essentials", "Tool to paywall", "PostHog", 52000, 0.064, 9.0),
    ("ess-scan", "ScanKit", "Digital Essentials", "Tool to paywall", "GrowthBook", 26500, 0.052, 11.0),
    ("ess-image", "ImageTidy", "Digital Essentials", "Tool to paywall", "PostHog", 19800, 0.071, 9.0),
]

# funnel step, test name, hypothesis, metric
IDEAS = [
    ("Landing page", "Outcome-led hero headline", "A headline that names the result lifts starts", "Start rate"),
    ("Landing page", "Social proof above the fold", "Showing ratings early builds trust and lifts starts", "Start rate"),
    ("Landing page", "Single call to action", "One primary button removes choice friction", "Start rate"),
    ("Landing page", "Short explainer video", "A 20 second explainer reduces bounce on paid traffic", "Start rate"),
    ("Quiz", "Progress bar on the quiz", "Visible progress cuts drop-off between questions", "Completion rate"),
    ("Quiz", "Shorter quiz (12 instead of 18 questions)", "Fewer questions raise completion without hurting purchase", "Purchase conversion"),
    ("Quiz", "Email capture after the result teaser", "Asking for the email later raises completion", "Purchase conversion"),
    ("Paywall", "Annual plan preselected", "Defaulting to annual lifts revenue per visitor", "Purchase conversion"),
    ("Paywall", "Three-tier pricing table", "A middle anchor plan lifts paid conversion", "Purchase conversion"),
    ("Paywall", "7-day trial for 1 USD", "A low-commitment trial lifts paid starts", "Purchase conversion"),
    ("Paywall", "Money-back guarantee badge", "Risk reversal next to the price lifts purchases", "Purchase conversion"),
    ("Paywall", "Result preview before the paywall", "Seeing part of the result raises willingness to pay", "Purchase conversion"),
    ("Checkout", "Express wallet buttons first", "Apple Pay and Google Pay on top shorten checkout", "Purchase conversion"),
    ("Checkout", "Single-page checkout", "One page instead of three reduces abandonment", "Purchase conversion"),
    ("Checkout", "Local currency prices", "Prices in the visitor's currency lift completion", "Purchase conversion"),
    ("Checkout", "Order summary on the right", "A visible summary reduces last-step doubt", "Purchase conversion"),
    ("Onboarding", "Skip account creation until export", "Deferring sign-up raises first use", "Activation rate"),
    ("Onboarding", "Template gallery as first screen", "Starting from a template speeds up first value", "Activation rate"),
    ("Pricing", "Weekly plan as entry price", "A weekly price point widens the top of the paywall", "Purchase conversion"),
    ("Pricing", "Price ending in 9 instead of round", "Charm pricing lifts conversion at equal revenue", "Purchase conversion"),
    ("Retention", "Cancel flow with pause option", "Offering a pause keeps subscribers", "Retention rate"),
    ("Retention", "Renewal reminder with usage recap", "Showing value before renewal reduces refunds", "Retention rate"),
]

OWNERS = ["Maya Lindqvist", "Jonas Petrov", "Sofia Marchetti", "Tomasz Wolak", "Elena Vasquez", "Daniel Okafor"]


def phi(z: float) -> float:
    return 0.5 * (1.0 + math.erf(z / math.sqrt(2.0)))


def binomial(rng: random.Random, n: int, p: float) -> int:
    """Normal approximation with a floor at exact sampling for small counts."""
    if n <= 0:
        return 0
    if n * p < 30:
        return sum(1 for _ in range(n) if rng.random() < p)
    return max(0, min(n, round(rng.gauss(n * p, math.sqrt(n * p * (1 - p))))))


def required_sample(baseline: float, mde: float) -> int:
    """Visitors per variant for 80% power at 5% significance (two-sided), relative effect `mde`."""
    delta = baseline * mde
    return math.ceil(2 * (1.96 + 0.84) ** 2 * baseline * (1 - baseline) / (delta * delta))


def srm_p_value(counts: list[int]) -> float:
    total, k = sum(counts), len(counts)
    if total == 0:
        return 1.0
    expected = total / k
    chi2 = sum((c - expected) ** 2 / expected for c in counts)
    return math.erfc(math.sqrt(chi2 / 2)) if k == 2 else math.exp(-chi2 / 2)  # df 1 and df 2


def build(seed: int, as_of: date):
    rng = random.Random(seed)
    projects = [dict(zip(
        ("project_id", "project_name", "area", "funnel", "tool", "daily_visitors", "baseline_cr", "avg_order_value"), p))
        for p in PROJECTS]

    plan = (["completed"] * 38) + (["running"] * 11) + (["planned"] * 10) + (["idea"] * 7)
    experiments, daily, results, summary = [], [], [], []

    for n, status in enumerate(plan, start=1):
        project = projects[(n * 5 + rng.randrange(3)) % len(projects)]
        step, name, hypothesis, metric = IDEAS[(n * 7 + rng.randrange(4)) % len(IDEAS)]
        key = f"CRO-{100 + n}"
        variants = ["Control", "Variant B"] + (["Variant C"] if rng.random() < 0.22 else [])
        traffic = rng.choice([0.5, 0.5, 0.8, 1.0])
        mde = rng.choice([0.05, 0.08, 0.10])
        duration = rng.choice([14, 21, 21, 28, 35])

        if status == "completed":
            end = as_of - timedelta(days=rng.randint(2, 250))
            start = end - timedelta(days=duration)
        elif status == "running":
            start = as_of - timedelta(days=rng.randint(3, 20))
            end = start + timedelta(days=duration)
        elif status == "planned":
            start = as_of + timedelta(days=rng.randint(4, 70))
            end = start + timedelta(days=duration)
        else:
            start = end = None

        # three fixed cases: a clear winner, a variant that hurts conversion, and an uneven traffic split
        true_lifts = [0.0]
        for _ in variants[1:]:
            draw = rng.random()
            true_lifts.append(rng.uniform(0.04, 0.16) if draw < 0.32 else rng.uniform(-0.12, -0.04) if draw < 0.5
                              else rng.uniform(-0.012, 0.012))
        split_bias = 0.0
        if key == "CRO-140":      # running, already a clear winner: ready to call
            true_lifts, start, end = [0.0, 0.14], as_of - timedelta(days=17), as_of + timedelta(days=4)
            variants = ["Control", "Variant B"]
        elif key == "CRO-143":    # running, broken traffic split: do not trust the result yet
            split_bias, variants = 0.07, ["Control", "Variant B"]
        elif key == "CRO-145":    # running, variant is hurting conversion: stop early
            true_lifts, start, end = [0.0, -0.13], as_of - timedelta(days=12), as_of + timedelta(days=9)
            variants = ["Control", "Variant B"]

        need = required_sample(project["baseline_cr"], mde)
        exp = {
            "test_key": key, "project_id": project["project_id"], "project_name": project["project_name"],
            "area": project["area"], "tool": project["tool"],
            "name": name, "hypothesis": hypothesis, "funnel_step": step, "primary_metric": metric,
            "owner": OWNERS[(n + rng.randrange(2)) % len(OWNERS)], "status": status, "decision": None,
            "start_date": start, "end_date": end, "variants": ", ".join(variants),
            "traffic_pct": int(traffic * 100), "mde_pct": round(mde * 100, 1),
            "baseline_cr": project["baseline_cr"], "required_sample": need,
        }

        if status in ("completed", "running"):
            last = min(end, as_of - timedelta(days=1))
            totals = {v: [0, 0, 0.0] for v in variants}
            day = start
            while day <= last:
                weekday = 0.82 if day.weekday() >= 5 else 1.0
                per_variant = project["daily_visitors"] * traffic * weekday * rng.uniform(0.9, 1.1) / len(variants)
                for i, variant in enumerate(variants):
                    bias = 1 + split_bias if i == 1 else 1 - split_bias if i == 0 else 1
                    visitors = round(per_variant * bias * rng.uniform(0.985, 1.015))
                    conversions = binomial(rng, visitors, project["baseline_cr"] * (1 + true_lifts[i]))
                    revenue = round(conversions * project["avg_order_value"] * rng.uniform(0.96, 1.04), 2)
                    daily.append({"test_key": key, "variant": variant, "day": day, "visitors": visitors,
                                  "conversions": conversions, "revenue": revenue})
                    t = totals[variant]
                    t[0] += visitors; t[1] += conversions; t[2] += revenue
                day += timedelta(days=1)

            cv, cc, crev = totals["Control"]
            p_c = cc / cv if cv else 0.0
            best = None
            for variant in variants:
                v, c, rev = totals[variant]
                p = c / v if v else 0.0
                row = {"test_key": key, "variant": variant, "is_control": variant == "Control", "visitors": v,
                       "conversions": c, "conversion_rate": p, "revenue": round(rev, 2),
                       "revenue_per_visitor": rev / v if v else 0.0,
                       "lift": None, "lift_ci_low": None, "lift_ci_high": None, "p_value": None, "chance_to_beat": None}
                if variant != "Control" and v and cv and p_c > 0:
                    pooled = (c + cc) / (v + cv)
                    se_pooled = math.sqrt(pooled * (1 - pooled) * (1 / v + 1 / cv))
                    z = (p - p_c) / se_pooled if se_pooled else 0.0
                    se = math.sqrt(p * (1 - p) / v + p_c * (1 - p_c) / cv)
                    row.update(lift=(p - p_c) / p_c, lift_ci_low=(p - p_c - 1.96 * se) / p_c,
                               lift_ci_high=(p - p_c + 1.96 * se) / p_c,
                               p_value=2 * (1 - phi(abs(z))), chance_to_beat=phi(z))
                    if best is None or row["lift"] > best["lift"]:
                        best = row
                results.append(row)

            split_p = srm_p_value([totals[v][0] for v in variants])
            significant = best["p_value"] < 0.05
            if split_p < 0.001:
                verdict = "Check traffic split"
            elif significant and best["lift"] > 0:
                verdict = "Winner"
            elif significant:
                verdict = "Loser"
            else:
                verdict = "No clear difference" if status == "completed" else "Collecting data"
            if status == "completed":
                exp["decision"] = {"Winner": "Shipped", "Loser": "Rejected"}.get(verdict, "Inconclusive")
            min_visitors = min(totals[v][0] for v in variants)
            # what a shipped winner is worth per month at full traffic
            impact = (best["revenue_per_visitor"] - crev / cv) * project["daily_visitors"] * 30 if verdict == "Winner" else 0.0
            summary.append({
                "test_key": key, "best_variant": best["variant"], "control_rate": p_c, "best_rate": best["conversion_rate"],
                "lift": best["lift"], "lift_ci_low": best["lift_ci_low"], "lift_ci_high": best["lift_ci_high"],
                "p_value": best["p_value"], "chance_to_beat": best["chance_to_beat"], "split_p_value": split_p,
                "visitors": sum(totals[v][0] for v in variants), "conversions": sum(totals[v][1] for v in variants),
                "revenue": round(sum(totals[v][2] for v in variants), 2),
                "sample_progress": min(1.0, min_visitors / need), "days_running": (last - start).days + 1,
                "verdict": verdict, "monthly_revenue_impact": round(impact, 2), "data_through": last,
            })
        experiments.append(exp)

    return projects, experiments, daily, results, summary


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--catalog", required=True)
    parser.add_argument("--schema", required=True)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--as-of", default="", help="YYYY-MM-DD, the date the data runs up to; default today")
    parser.add_argument("--grant-to", default="", help="comma-separated principals that need the catalog: the app's service principal, collaborators")
    args = parser.parse_args()
    as_of = datetime.strptime(args.as_of, "%Y-%m-%d").date() if args.as_of else date.today()

    projects, experiments, daily, results, summary = build(args.seed, as_of)

    from pyspark.sql import SparkSession
    spark = SparkSession.builder.getOrCreate()
    target = f"`{args.catalog}`.`{args.schema}`"
    schemas = {
        "projects": "project_id string, project_name string, area string, funnel string, tool string, "
                    "daily_visitors int, baseline_cr double, avg_order_value double",
        "experiments": "test_key string, project_id string, project_name string, area string, tool string, name string, "
                       "hypothesis string, funnel_step string, primary_metric string, owner string, status string, "
                       "decision string, start_date date, end_date date, variants string, traffic_pct int, "
                       "mde_pct double, baseline_cr double, required_sample bigint",
        "experiment_daily": "test_key string, variant string, day date, visitors bigint, conversions bigint, revenue double",
        "experiment_results": "test_key string, variant string, is_control boolean, visitors bigint, conversions bigint, "
                              "conversion_rate double, revenue double, revenue_per_visitor double, lift double, "
                              "lift_ci_low double, lift_ci_high double, p_value double, chance_to_beat double",
        "experiment_summary": "test_key string, best_variant string, control_rate double, best_rate double, lift double, "
                              "lift_ci_low double, lift_ci_high double, p_value double, chance_to_beat double, "
                              "split_p_value double, visitors bigint, conversions bigint, revenue double, "
                              "sample_progress double, days_running int, verdict string, "
                              "monthly_revenue_impact double, data_through date",
    }
    rows = {"projects": projects, "experiments": experiments, "experiment_daily": daily,
            "experiment_results": results, "experiment_summary": summary}
    for table, ddl in schemas.items():
        columns = [c.strip().split(" ")[0] for c in ddl.split(",")]
        data = [tuple(r[c] for c in columns) for r in rows[table]]
        spark.createDataFrame(data, ddl).write.mode("overwrite").option("overwriteSchema", "true").saveAsTable(f"{target}.{table}")
        print(f"{table}: {len(data)} rows")

    # Which product each test belongs to, for the row filter policy (src/governance/team_scope.py). Written from the
    # generated rows, not read back: the policy also filters the job's own reads when its owner belongs to a team.
    spark.createDataFrame([(e["test_key"], e["project_id"]) for e in experiments], "test_key string, project_id string") \
        .write.mode("overwrite").option("overwriteSchema", "true").saveAsTable(f"{target}.test_scope")
    print(f"test_scope: {len(experiments)} rows")

    # The bundle grants the app's service principal the schema; the catalog is not the bundle's, so it is granted here.
    for principal in [p.strip() for p in args.grant_to.split(",") if p.strip()]:
        spark.sql(f"GRANT USE CATALOG ON CATALOG `{args.catalog}` TO `{principal}`")
        print(f"granted USE CATALOG on {args.catalog} to {principal}")


if __name__ == "__main__":
    main()
