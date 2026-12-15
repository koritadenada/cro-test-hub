-- One row per test that has data: best variant against control, verdict, sample progress and split check.
-- @param schema STRING = main.cro_test_hub
SELECT test_key, best_variant, control_rate, best_rate, lift, lift_ci_low, lift_ci_high, p_value, chance_to_beat,
       split_p_value, visitors, conversions, revenue, sample_progress, days_running, verdict, monthly_revenue_impact,
       CAST(data_through AS STRING) AS data_through
FROM IDENTIFIER(:schema || '.experiment_summary')
