# RFC 0002: Simple budget (one number)

| Field | Value |
| --- | --- |
| Status | Accepted |
| Author | srrfrhmn (with Claude Code) |
| Reviewers | Owner |
| Date | 2026-11-30 |

## 1. Problem

The flex budget asks for a plan per category: 7 fixed, 11 flexible, and 3 non-monthly categories. That is a lot of setup, and each plan needs care when spending moves between categories. Some people (the owner first) want one number: "I want to spend about $X a month on day-to-day things."

Most of the product already uses one number. The calm state, the `budget.month_on_track` insight, and the worker's `MonthInput` use the total of the flexible plans and what is left of it. Bills are already handled by recurring detection, not by plans.

## 2. Proposal

A household chooses a **budget style**: `categories` (today's flex budget, the default) or `simple` (one number).

### 2.1 The one number

- **Plan:** one monthly amount, the **spending plan**. It applies from its month until a later month changes it, like a category plan. No rollover in this version.
- **Counted as spent** (the owner's choice, 2026-11-30):
  - Spending in `flex` categories, as today: refunds lower it, a split counts in each part's category, hidden transactions do not count.
  - Money out with **no category**. Only money out counts here (money in with no category could be a paycheck or a transfer). Transactions that belong to a recurring series do not count, because the calm state already counts them as bills.
- **Not counted:** `fixed` and `non_monthly` categories, income, and transfers. Bills are in the calm state. Yearly costs are not "over" the number in the month they post (§5.1, Mental accounting).
- **Left** = plan − spent. Negative means more was spent than planned.

The math is `savespace_core::budget::left(plan, 0, spent)`. No new money math.

### 2.2 What uses it

When the style is `simple` and a spending plan is set:

- **Calm state:** `flex_left` is the spending plan left (not below zero), not the sum of the category plans.
- **`budget.month_on_track`:** `MonthInput { plan, left }` comes from the spending plan. The template does not change: "You are on track for your monthly budget. {left} left for {days_left} days."
- **Budget page:** shows the one number (see 2.4).

When the style is `simple` and no spending plan is set, the calm state uses only cash and bills, as it does today with no plans.

Category plans stay stored in `app.budgets`. Switching back to `categories` shows them again.

### 2.3 API

- `GET /v1/budgets/{month}` adds:
  - `style`: `categories` or `simple`.
  - `spending`: `{ plan_minor, spent_minor, no_category_minor, left_minor }` for the month (plan and left are `null` without a plan). It is always there, so the page can show "Last month: $X" before the person picks a number.
- `PUT /v1/budgets/{month}/spending` with `{ "plan_minor": 250000 }` sets the spending plan from that month on. `null` ends it.
- `PUT /v1/budget_style` with `{ "style": "simple" }` changes the style. It writes an `app.audit_log` row.

Additive changes only (§11.2).

### 2.4 Web

The Budget page starts with a choice: **One number** or **By category**.

In **One number**:

- A card: "Monthly spending plan". "$1,240 spent of $2,500. $1,260 left for 12 days." A **Plan** button opens the editor (one amount field).
- Without a plan: "You can set one number for day-to-day spending. Last month: $2,310." (a true fact from the person's own history, §5.1).
- A short list, "Where it went": spending per flexible category and "No category", largest first. No plans per row.
- One line: "Not counted: bills and yearly costs. The money status checks your bills."

**By category** is the page as it is now.

## 3. Alternatives

- **Everything except income** (one number for all spending). The calm state would count bills twice (in "bills" and in "left"), so it needs new math. Yearly costs would show as over the number in their month (§5.1). The owner chose not to.
- **Flexible categories only** (no "no category" spending). Simpler rule, but the person must categorize to see a true number. The owner chose to count no-category spending.
- **Make the number a plan on a new "Everything" category.** Reuses `app.budgets`, but a category needs a kind, shows on the Transactions page, and would be counted by the category code paths. More special cases than a small table.
- **Rollover for the one number.** Useful later. Not in this version, to keep the first one simple.

## 4. Data model

Migration `20261130000000_simple_budget.sql` (expand only; nothing to contract):

```sql
ALTER TABLE app.households
    ADD COLUMN budget_style TEXT NOT NULL DEFAULT 'categories'
        CHECK (budget_style IN ('categories', 'simple'));

CREATE TABLE app.spending_plans (
    household_id UUID        NOT NULL REFERENCES app.households (id) ON DELETE CASCADE,
    month        DATE        NOT NULL CHECK (extract(day FROM month) = 1),
    plan_minor   BIGINT      CHECK (plan_minor >= 0),   -- NULL ends the plan
    currency     CHAR(3)     NOT NULL,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (household_id, month)
);
ALTER TABLE app.spending_plans ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.spending_plans
    USING (household_id = app.current_household_id());
```

A column with a constant default does not rewrite `households` (PostgreSQL 11 and later), so no long lock. The old code ignores both, so the deploy order (migrate first) is safe.

The data export adds `spending_plans`. Account deletion removes the rows (cascade from `households`).

## 5. Security (STRIDE)

| Threat | Risk | Mitigation |
| --- | --- | --- |
| Spoofing | Same as other budget endpoints | Session required |
| Tampering | Another household's plan changed | RLS on `spending_plans`; `household_id` comes from the session |
| Repudiation | A style change is not visible later | `audit_log` row for each style change |
| Information disclosure | Another household's plan read | RLS; the RLS test list covers the new table |
| Denial of service | None new | Same per-month query pattern |
| Elevation of privilege | None new | The runtime role gets DML only, like `budgets` |

## 6. Privacy

New stored data: one monthly amount per month and the style, per household. No new third party. It is in the export and is deleted with the account.

## 7. Behavioral review

- **Technique:** a person's own plan, in "left" framing (§5.1, loss-aversion-aware framing). "Last month" is the person's own history (personal baseline), not a population comparison.
- **Banned patterns:** none. No streaks, no red states, no countdowns. More spent than planned reads "$90 more than planned", as the category rows do today.
- **False reassurance:** spending with no category counts, so the number does not look better because a transaction has no category. A bill with no category that recurring detection does not find yet counts in the number. That makes the number look worse, not better.
- **Mental accounting guardrail:** yearly costs are not counted.

## 8. Rollout

The default style is `categories`, so nothing changes until the owner switches. Rollback: switch the style back. The table can stay.

## 9. Metrics

- The owner's insight review: `budget.month_on_track` stays correct in simple style.
- The money check-in score does not drop after the switch (guardrail, §15.3).

## 10. Open questions

- Rollover for the spending plan.
- A "fresh start" offer at the start of a month to change the number (§5.1, Offer only).
