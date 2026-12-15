-- The web products a test can run on, with the traffic and baseline the sample size planner uses.
-- @param schema STRING = main.cro_test_hub
SELECT project_id, project_name, area, funnel, tool, daily_visitors, baseline_cr, avg_order_value
FROM IDENTIFIER(:schema || '.projects')
ORDER BY area, project_name
