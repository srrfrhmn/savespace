-- RFC 0002: the simple budget (one number). Expand only.

-- The budget style: `categories` (a plan per category) or `simple` (one
-- spending plan). A constant default does not rewrite the table.
ALTER TABLE app.households
    ADD COLUMN budget_style TEXT NOT NULL DEFAULT 'categories'
        CHECK (budget_style IN ('categories', 'simple'));

-- The one number: a monthly spending plan. It applies from its month until a
-- later row changes it. `plan_minor` NULL ends the plan from that month.
CREATE TABLE app.spending_plans (
    household_id UUID        NOT NULL REFERENCES app.households (id) ON DELETE CASCADE,
    month        DATE        NOT NULL CHECK (extract(day FROM month) = 1),
    plan_minor   BIGINT      CHECK (plan_minor >= 0),
    currency     CHAR(3)     NOT NULL,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (household_id, month)
);

ALTER TABLE app.spending_plans ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant ON app.spending_plans
    USING (household_id = app.current_household_id());
