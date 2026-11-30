# RFC 0002: Simple budget (one number, weekly or monthly)

| Field | Value |
| --- | --- |
| Status | Accepted |
| Author | srrfrhmn (with Claude Code) |
| Reviewers | Owner |
| Date | 2026-11-30 |

## 1. Problem

The flex budget asks for a plan per category: 7 fixed, 11 flexible, and 3 non-monthly categories. That is a lot of setup, and each plan needs care when spending moves between categories. Some people (the owner first) want one number: "I want to spend about $X a week (or a month) on day-to-day things."

Most of the product already uses one number. The calm state, the `budget.month_on_track` insight, and the worker's `MonthInput` use the total of the flexible plans and what is left of it. Bills are already handled by recurring detection, not by plans.

## 2. Proposal

A household chooses a **budget style**: `categories` (today's flex budget, the default) or `simple` (one number). In the simple style it also chooses a **period**: `month` (the default) or `week`.

### 2.1 The one number

- **Plan:** one amount per period, the **spending plan**. It applies from its period until a later period changes it, like a category plan. No rollover in this version.
- **Period** (the owner's choice, 2026-11-30): a calendar month, or a week from Monday to Sunday (the same weeks as the weekly reflection and the weekly insights). Weekly and monthly plans are stored apart, so switching the period back finds the old plan again. Category budgets stay monthly.
- **Counted as spent** (the owner's choice, 2026-11-30):
  - Spending in `flex` categories, as today: refunds lower it, a split counts in each part's category, hidden transactions do not count.
  - Money out with **no category**. Only money out counts here (money in with no category could be a paycheck or a transfer). Transactions that belong to a recurring series do not count, because the calm state already counts them as bills.
- **Not counted:** `fixed` and `non_monthly` categories, income, and transfers. Bills are in the calm state. Yearly costs are not "over" the number in the month they post (§5.1, Mental accounting).
- **Left** = plan − spent. Negative means more was spent than planned.

The math is `savespace_core::budget::left(plan, 0, spent)`. The period dates are `savespace_core::budget::Period` (`start`, `next_start`) and `Day::week_start`, so all clients get the same weeks.

### 2.2 What uses it

When the style is `simple` and a spending plan is set for the current period:

- **Calm state:** `flex_left` is what is left of the current period's plan (not below zero), not the sum of the category plans. The bill window (RFC 0001) already reaches at least 7 days ahead, so it always covers the end of the current week.
- **Insights:** the worker passes `MonthInput { period, plan, left }`.
  - Monthly: `budget.month_on_track`, unchanged ("You are on track for your monthly budget. {left} left for {days_left} days.").
  - Weekly: a new rule, **`budget.week_on_track`** (reassurance). Same linear pace (spent ≤ plan × day ÷ 7 × 1.05, nothing over the plan), from Tuesday (day 2). Scope `week:YYYY-MM-DD` (the Monday). Template: "You are on track for your weekly budget. {left} left for {days_left} days." A separate rule ID keeps its review numbers, mute, and kill switch apart.
- **Budget page:** shows the one number (see 2.4).

When the style is `simple` and no spending plan is set, the calm state uses only cash and bills, as it does today with no plans.

Category plans stay stored in `app.budgets`. Switching back to `categories` shows them again.

### 2.3 API

Additive changes only (§11.2):

- `GET /v1/budgets/{month}` adds `style` (`categories` or `simple`) and `period` (`week` or `month`).
- `GET /v1/spending?date=YYYY-MM-DD` (default today) returns the period that contains the day, in the household's period: `period`, `start`, `end`, `plan_minor`, `spent_minor`, `no_category_minor`, `left_minor`, `days_left` (only for the current period), `previous_spent_minor` (for "Last week: $X"), and `categories` (spent per flexible category, largest first).
- `PUT /v1/spending` with `{ "from": "2026-12-01", "plan_minor": 50000 }` sets the plan from the period that contains `from` on. `null` ends it.
- `PATCH /v1/budget_settings` with `{ "style": "simple", "period": "week" }` (each field optional). Each change writes an `app.audit_log` row (`budget.style_changed`, `budget.period_changed`).

### 2.4 Web

The Budget page starts with a choice: **One number** or **By category**.

In **One number**:

- A choice: "Plan for each" **Week (Monday to Sunday)** or **Month**.
- Previous and next buttons move by the period ("Week of Nov 30", "November 2026").
- A card: "Weekly spending plan" or "Monthly spending plan". "$240 spent of $500. $260 left for 4 days." A **Plan** button opens the editor (one amount field).
- Without a plan: "You can set one number for day-to-day spending each week. Last week: $410." (a true fact from the person's own history, §5.1).
- A short list, "Where it went": spending per flexible category and "No category" in the period, largest first. No plans per row.
- One line: "Not counted: bills and yearly costs. The money status checks your bills."

**By category** is the page as it is now (monthly).

## 3. Alternatives

- **Everything except income** (one number for all spending). The calm state would count bills twice (in "bills" and in "left"), so it needs new math. Yearly costs would show as over the number in their month (§5.1). The owner chose not to.
- **Flexible categories only** (no "no category" spending). Simpler rule, but the person must categorize to see a true number. The owner chose to count no-category spending.
- **Every 2 weeks, from a payday.** Fits a biweekly paycheck. It needs an anchor date and a rule for a changed payday. The owner chose week or month for now.
- **A period for category budgets too.** Rollover and the 1/12 yearly set-aside are monthly; a weekly version needs new rules. Not now.
- **A monthly plan shown per week** (plan ÷ 4.33). Not a real weekly plan: the weeks do not line up with months, so "left" would not match spending.
- **Make the number a plan on a new "Everything" category.** Reuses `app.budgets`, but a category needs a kind, shows on the Transactions page, and would be counted by the category code paths.
- **Rollover for the one number.** Useful later. Not in this version.

## 4. Data model

Migration `20261130000000_simple_budget.sql` (expand only; nothing to contract):

```sql
ALTER TABLE app.households
    ADD COLUMN budget_style TEXT NOT NULL DEFAULT 'categories'
        CHECK (budget_style IN ('categories', 'simple')),
    ADD COLUMN budget_period TEXT NOT NULL DEFAULT 'month'
        CHECK (budget_period IN ('month', 'week'));

CREATE TABLE app.spending_plans (
    household_id UUID        NOT NULL REFERENCES app.households (id) ON DELETE CASCADE,
    period       TEXT        NOT NULL CHECK (period IN ('month', 'week')),
    starts_on    DATE        NOT NULL,
    plan_minor   BIGINT      CHECK (plan_minor >= 0),   -- NULL ends the plan
    currency     CHAR(3)     NOT NULL,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (household_id, period, starts_on),
    CHECK ((period = 'month' AND extract(day FROM starts_on) = 1)
        OR (period = 'week' AND extract(isodow FROM starts_on) = 1))
);
-- RLS on, policy `tenant` (household_id = app.current_household_id()).
```

Columns with a constant default do not rewrite `households` (PostgreSQL 11 and later), so no long lock. The old code ignores them, so the deploy order (migrate first) is safe.

The data export adds `spending_plans`. Account deletion removes the rows (cascade from `households`).

## 5. Security (STRIDE)

| Threat | Risk | Mitigation |
| --- | --- | --- |
| Spoofing | Same as other budget endpoints | Session required |
| Tampering | Another household's plan changed | RLS on `spending_plans`; `household_id` comes from the session |
| Repudiation | A style or period change is not visible later | `audit_log` row for each change |
| Information disclosure | Another household's plan read | RLS; tested with a second household |
| Denial of service | None new | Two range queries per request, on the existing date index |
| Elevation of privilege | None new | The runtime role gets DML only, like `budgets` |

## 6. Privacy

New stored data: one amount per period, the style, and the period, per household. No new third party. It is in the export and is deleted with the account.

## 7. Behavioral review

- **Technique:** a person's own plan, in "left" framing (§5.1, loss-aversion-aware framing). "Last week" or "Last month" is the person's own history (personal baseline), not a population comparison. A weekly period is a natural fresh start each Monday (§5.1, Fresh-start effect); nothing is pushed.
- **Banned patterns:** none. No streaks, no red states, no countdowns. More spent than planned reads "$90 more than planned", as the category rows do today.
- **False reassurance:** spending with no category counts, so the number does not look better because a transaction has no category. A bill with no category that recurring detection does not find yet counts in the number. That makes the number look worse, not better. `budget.week_on_track` waits until Tuesday, so one day of data does not give a pace.
- **Mental accounting guardrail:** yearly costs are not counted.

## 8. Rollout

The default style is `categories` and the default period is `month`, so nothing changes until the owner switches. `budget.week_on_track` has its own kill switch (`app.insight_rule_flags`). Rollback: switch the style back. The table can stay.

## 9. Metrics

- The owner's insight review: `budget.month_on_track` and `budget.week_on_track` stay correct in simple style.
- The money check-in score does not drop after the switch (guardrail, §15.3).

## 10. Open questions

- Every 2 weeks from a payday.
- Rollover for the spending plan.
- A "fresh start" offer at the start of a period to change the number (§5.1, Offer only).
