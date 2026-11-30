-- RFC 0002: the simple budget (one number), weekly or monthly. Expand only.

-- The budget style: `categories` (a plan per category) or `simple` (one
-- spending plan). The period of the spending plan: `month` or `week`
-- (Monday to Sunday). Constant defaults do not rewrite the table.
ALTER TABLE app.households
    ADD COLUMN budget_style TEXT NOT NULL DEFAULT 'categories'
        CHECK (budget_style IN ('categories', 'simple')),
    ADD COLUMN budget_period TEXT NOT NULL DEFAULT 'month'
        CHECK (budget_period IN ('month', 'week'));

-- The one number: a spending plan per period. It applies from its period
-- until a later row of the same period kind changes it. `plan_minor` NULL
-- ends the plan from that period. Weekly and monthly plans are kept apart,
-- so a change of period keeps both.
CREATE TABLE app.spending_plans (
    household_id UUID        NOT NULL REFERENCES app.households (id) ON DELETE CASCADE,
    period       TEXT        NOT NULL CHECK (period IN ('month', 'week')),
    starts_on    DATE        NOT NULL,
    plan_minor   BIGINT      CHECK (plan_minor >= 0),
    currency     CHAR(3)     NOT NULL,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (household_id, period, starts_on),
    -- A month starts on the 1st; a week starts on a Monday.
    CHECK ((period = 'month' AND extract(day FROM starts_on) = 1)
        OR (period = 'week' AND extract(isodow FROM starts_on) = 1))
);

ALTER TABLE app.spending_plans ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant ON app.spending_plans
    USING (household_id = app.current_household_id());
