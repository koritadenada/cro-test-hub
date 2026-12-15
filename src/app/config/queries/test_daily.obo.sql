-- Cumulative conversion rate per variant and day for one test.
-- @param schema STRING = main.cro_test_hub
-- @param test_key STRING = CRO-140
SELECT CAST(day AS STRING) AS day, variant,
       SUM(visitors) OVER (PARTITION BY variant ORDER BY day) AS visitors,
       SUM(conversions) OVER (PARTITION BY variant ORDER BY day)
         / SUM(visitors) OVER (PARTITION BY variant ORDER BY day) AS cumulative_rate
FROM IDENTIFIER(:schema || '.experiment_daily')
WHERE test_key = :test_key
ORDER BY day, variant
