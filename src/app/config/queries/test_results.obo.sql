-- The variants of one test: rate, lift against control with its 95% interval, p-value.
-- @param schema STRING = main.cro_test_hub
-- @param test_key STRING = CRO-140
SELECT variant, is_control, visitors, conversions, conversion_rate, revenue, revenue_per_visitor,
       lift, lift_ci_low, lift_ci_high, p_value, chance_to_beat
FROM IDENTIFIER(:schema || '.experiment_results')
WHERE test_key = :test_key
ORDER BY is_control DESC, variant
