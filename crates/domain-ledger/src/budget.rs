//! The flex budget for a month and the calm state (design doc §6.1).
//!
//! - A plan applies from its month until a later plan changes it.
//! - Fixed and flexible plans are monthly. A non-monthly plan is yearly: 1/12
//!   is set aside each month, and spending is compared with what was set aside
//!   so far this year, so a yearly cost is not "over budget" in its month.
//! - Rollover carries what is left (or overspent) into the next month.
//! - Hidden transactions do not count. A split counts in each part's category.
//! - The calm state uses cash in checking and savings, the recurring bills
//!   expected in the bill window (to the end of the month, and at least the
//!   next 7 days), and what is left of the flexible plan.
//!   The math is in `savespace_core::budget`.
//! - The simple style (RFC 0002) has one spending plan, weekly (Monday to
//!   Sunday) or monthly. It counts flexible categories and money out with no
//!   category (not in a recurring series). In the simple style, the calm
//!   state and insights use it instead of the flexible category plans.

use std::collections::HashMap;

use savespace_core::budget::{self, Period};
use savespace_core::recurring::{Cadence, EXPECTED_CONFIDENCE};
use savespace_core::{Currency, Day, Money};
use serde::Serialize;
use uuid::Uuid;

use crate::{LedgerError, LedgerService, Result, invalid};

/// Rollover looks back at most this many months.
const MAX_ROLLOVER_MONTHS: i32 = 24;

/// Totals for one bucket.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Totals {
    /// The sum of the plans (for non-monthly: set aside so far this year).
    pub planned: i64,
    /// Spent (for non-monthly: spent so far this year).
    pub spent: i64,
    /// Left of the plans: the sum over categories with a plan.
    pub left: i64,
}

/// One category in a month.
#[derive(Debug, Clone, Serialize)]
pub struct CategoryBudget {
    /// The category.
    pub category_id: Uuid,
    /// `fixed`, `flex`, or `non_monthly`.
    pub kind: String,
    /// The plan: monthly, or yearly for non-monthly. `None` if no plan.
    pub plan: Option<i64>,
    /// Carried in from earlier months (rollover). Zero if rollover is off.
    pub carried: i64,
    /// Spent this month. Refunds lower it.
    pub spent: i64,
    /// Left this month: plan + carried − spent. For non-monthly: set aside so
    /// far this year − spent so far this year. `None` if no plan.
    pub left: Option<i64>,
    /// True if rollover is on.
    pub rollover: bool,
    /// Non-monthly only: set aside by the end of this month.
    pub set_aside: Option<i64>,
    /// Non-monthly only: spent from January to the end of this month.
    pub spent_this_year: Option<i64>,
}

/// The calm state and the facts behind it. Current month only.
#[derive(Debug, Clone, Serialize)]
pub struct Calm {
    /// `covered`, `tight`, or `needs_attention`.
    pub state: &'static str,
    /// Cash in checking and savings.
    pub cash: i64,
    /// Expected recurring bills from today to `until`.
    pub bills: i64,
    /// Left of the flexible plan (categories that have a plan, not below zero).
    pub flex_left: i64,
    /// The last day of the bill window: the end of the month, or 7 days
    /// from today if that is later.
    pub until: jiff::civil::Date,
}

/// The budget styles (RFC 0002).
pub const STYLES: &[&str] = &["categories", "simple"];

/// The one number (RFC 0002) for one period.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SpendingPeriod {
    /// `week` or `month`.
    pub period: &'static str,
    /// The first day of the period.
    pub start: jiff::civil::Date,
    /// The last day of the period.
    pub end: jiff::civil::Date,
    /// The spending plan for this period. `None` if no plan.
    pub plan: Option<i64>,
    /// Spent: flexible categories (refunds lower it) plus money out with no
    /// category that is not in a recurring series.
    pub spent: i64,
    /// The part of `spent` with no category.
    pub no_category: i64,
    /// plan - spent. `None` if no plan.
    pub left: Option<i64>,
    /// Days left with today, if today is in the period.
    pub days_left: Option<i32>,
    /// Spent in the period before, for a first plan.
    pub previous_spent: i64,
    /// Spent per flexible category, largest first. Categories with nothing
    /// spent are left out.
    pub by_category: Vec<(Uuid, i64)>,
}

/// A change to the budget settings. A field that is `None` does not change.
#[derive(Debug, Clone, Default)]
pub struct BudgetSettings {
    /// One of [`STYLES`].
    pub style: Option<String>,
    /// `week` or `month`.
    pub period: Option<String>,
}

/// The budget for one month.
#[derive(Debug, Clone, Serialize)]
pub struct MonthBudget {
    /// The first day of the month.
    pub month: jiff::civil::Date,
    /// The household currency.
    pub currency: String,
    /// The budget style: `categories` or `simple`.
    pub style: String,
    /// The period of the spending plan: `week` or `month`.
    pub period: &'static str,
    /// Fixed, flexible, and non-monthly categories.
    pub categories: Vec<CategoryBudget>,
    /// Fixed bucket.
    pub fixed: Totals,
    /// Flexible bucket.
    pub flex: Totals,
    /// Non-monthly bucket (year to date).
    pub non_monthly: Totals,
    /// Money in, in income categories, this month.
    pub income: i64,
    /// Spent this month without a category.
    pub uncategorized: i64,
    /// The calm state, for the current month only.
    pub calm: Option<Calm>,
}

/// A change to one category's plan.
#[derive(Debug, Clone, Copy, Default)]
pub struct PlanChange {
    /// `Some(None)` ends the plan from this month.
    pub plan: Option<Option<i64>>,
    /// Turns rollover on from this month, or off.
    pub rollover: Option<bool>,
}

fn day_of(date: jiff::civil::Date) -> Day {
    Day::from_ymd(
        i32::from(date.year()),
        u8::try_from(date.month()).unwrap_or(1),
        u8::try_from(date.day()).unwrap_or(1),
    )
    .unwrap_or(Day(0))
}

fn date_of(day: Day) -> jiff::civil::Date {
    let (y, m, d) = day.ymd();
    jiff::civil::Date::new(
        i16::try_from(y).unwrap_or(1970),
        i8::try_from(m).unwrap_or(1),
        i8::try_from(d).unwrap_or(1),
    )
    .unwrap_or_default()
}

fn money_error(e: savespace_core::MoneyError) -> LedgerError {
    tracing::warn!(error = %e, "budget math");
    invalid(
        "amount_out_of_range",
        "An amount is too large to calculate.",
        "plan_minor",
    )
}

type CategoryRow = (Uuid, String, Option<jiff_sqlx::Date>);
type SpendRow = (jiff_sqlx::Date, Option<Uuid>, i64);
type PlanRow = (Uuid, jiff_sqlx::Date, Option<i64>);
type SeriesRow = (String, i64, jiff_sqlx::Date);
type SpendingRow = (jiff_sqlx::Date, Option<i64>);

/// The budget style and the period of the spending plan.
async fn settings(conn: &mut sqlx::PgConnection) -> Result<(String, Period)> {
    let (style, period): (String, String) = sqlx::query_as(
        "SELECT budget_style, budget_period FROM app.households \
         WHERE id = app.current_household_id()",
    )
    .fetch_one(conn)
    .await?;
    Ok((style, Period::parse(&period).unwrap_or(Period::Month)))
}

/// Today in the household owner's time zone.
async fn today(conn: &mut sqlx::PgConnection) -> Result<jiff::civil::Date> {
    let zone: Option<String> = sqlx::query_scalar(
        "SELECT u.time_zone FROM app.users u \
         JOIN app.household_members m ON m.user_id = u.id \
         WHERE m.household_id = app.current_household_id() \
         ORDER BY m.created_at LIMIT 1",
    )
    .fetch_optional(conn)
    .await?;
    let tz = zone
        .and_then(|z| jiff::tz::TimeZone::get(&z).ok())
        .or_else(|| jiff::tz::TimeZone::get("America/New_York").ok())
        .unwrap_or(jiff::tz::TimeZone::UTC);
    Ok(jiff::Timestamp::now().to_zoned_datetime(tz).date())
}

/// The effective plan for `month` from rows sorted by month.
fn plan_for(rows: &[(Day, Option<i64>)], month: Day) -> Option<i64> {
    rows.iter()
        .take_while(|(m, _)| *m <= month)
        .last()
        .and_then(|(_, p)| *p)
}

impl LedgerService {
    /// The household currency.
    async fn currency(conn: &mut sqlx::PgConnection) -> Result<Currency> {
        let code: String = sqlx::query_scalar(
            "SELECT currency FROM app.households WHERE id = app.current_household_id()",
        )
        .fetch_one(conn)
        .await?;
        code.parse().map_err(|_| {
            invalid(
                "currency_unsupported",
                "The household currency is not supported.",
                "currency",
            )
        })
    }

    /// The budget for the month that starts on `month` (a first day).
    ///
    /// # Errors
    ///
    /// A database error, or an amount out of range.
    #[expect(clippy::too_many_lines, reason = "one month, step by step")]
    pub async fn budget_month(
        &self,
        household_id: Uuid,
        month: jiff::civil::Date,
    ) -> Result<MonthBudget> {
        let mut tx = platform_db::tenant_tx(&self.pool, household_id).await?;
        let currency = Self::currency(&mut tx).await?;
        let today = day_of(today(&mut tx).await?);
        let month_day = day_of(month).month_start();
        let next_month = month_day.plus_months(1);
        let (year, _, _) = month_day.ymd();
        let year_start = Day::from_ymd(year, 1, 1).unwrap_or(month_day);
        let month_of_year = month_day.ymd().1;

        let categories: Vec<CategoryRow> = sqlx::query_as(
            "SELECT id, kind, rollover_from FROM app.categories \
             WHERE kind IN ('fixed', 'flex', 'non_monthly') ORDER BY position, name",
        )
        .fetch_all(&mut *tx)
        .await?;
        let oldest_rollover = categories
            .iter()
            .filter_map(|c| c.2.map(|d| day_of(d.to_jiff())))
            .min()
            .map_or(year_start, |d| {
                d.max(month_day.plus_months(-MAX_ROLLOVER_MONTHS))
            });
        let from = year_start.min(oldest_rollover);

        let mut plans: HashMap<Uuid, Vec<(Day, Option<i64>)>> = HashMap::new();
        let plan_rows: Vec<PlanRow> = sqlx::query_as(
            "SELECT category_id, month, plan_minor FROM app.budgets \
             WHERE month < $1 AND currency = $2 ORDER BY month",
        )
        .bind(jiff_sqlx::Date::from(date_of(next_month)))
        .bind(currency.code())
        .fetch_all(&mut *tx)
        .await?;
        for (category, m, plan) in plan_rows {
            plans
                .entry(category)
                .or_default()
                .push((day_of(m.to_jiff()), plan));
        }

        // Signed sums per month and category. A split counts in each part.
        let spend_rows: Vec<SpendRow> = sqlx::query_as(
            "WITH lines AS ( \
               SELECT t.date, s.category_id, s.amount_minor FROM app.transactions t \
               JOIN app.transaction_splits s ON s.transaction_id = t.id \
               LEFT JOIN app.user_overrides o ON o.transaction_id = t.id \
               WHERE NOT coalesce(o.hidden, false) AND t.currency = $3 \
                 AND t.date >= $1 AND t.date < $2 \
               UNION ALL \
               SELECT t.date, coalesce(o.category_id, t.category_id), t.amount_minor \
               FROM app.transactions t \
               LEFT JOIN app.user_overrides o ON o.transaction_id = t.id \
               WHERE NOT coalesce(o.hidden, false) AND t.currency = $3 \
                 AND t.date >= $1 AND t.date < $2 \
                 AND NOT EXISTS (SELECT 1 FROM app.transaction_splits s \
                                 WHERE s.transaction_id = t.id)) \
             SELECT date_trunc('month', date)::date, category_id, sum(amount_minor)::bigint \
             FROM lines GROUP BY 1, 2",
        )
        .bind(jiff_sqlx::Date::from(date_of(from)))
        .bind(jiff_sqlx::Date::from(date_of(next_month)))
        .bind(currency.code())
        .fetch_all(&mut *tx)
        .await?;
        // Spending is positive: money out of a category.
        let mut spent: HashMap<(Day, Option<Uuid>), i64> = HashMap::new();
        for (m, category, sum) in spend_rows {
            spent.insert((day_of(m.to_jiff()), category), sum.saturating_neg());
        }
        let spent_in = |m: Day, c: Option<Uuid>| spent.get(&(m, c)).copied().unwrap_or(0);

        let income_ids: Vec<Uuid> =
            sqlx::query_scalar("SELECT id FROM app.categories WHERE kind = 'income'")
                .fetch_all(&mut *tx)
                .await?;
        let income: i64 = income_ids
            .iter()
            .map(|id| spent_in(month_day, Some(*id)).saturating_neg())
            .sum();

        let usd = |minor: i64| Money::from_minor(minor, currency);
        let mut out = Vec::with_capacity(categories.len());
        let (mut fixed, mut flex, mut non_monthly) =
            (Totals::default(), Totals::default(), Totals::default());
        for (id, kind, rollover_from) in categories {
            let rows = plans.remove(&id).unwrap_or_default();
            let plan = plan_for(&rows, month_day);
            let spent_now = spent_in(month_day, Some(id));
            let mut item = CategoryBudget {
                category_id: id,
                kind: kind.clone(),
                plan,
                carried: 0,
                spent: spent_now,
                left: None,
                rollover: rollover_from.is_some(),
                set_aside: None,
                spent_this_year: None,
            };
            if kind == "non_monthly" {
                let spent_year: i64 = (1..=month_of_year)
                    .filter_map(|m| Day::from_ymd(year, m, 1))
                    .map(|m| spent_in(m, Some(id)))
                    .sum();
                item.spent_this_year = Some(spent_year);
                if let Some(yearly) = plan {
                    let aside = budget::set_aside_by_month(usd(yearly), month_of_year)
                        .map_err(money_error)?
                        .minor();
                    item.set_aside = Some(aside);
                    item.left = Some(aside.saturating_sub(spent_year));
                    non_monthly.planned += aside;
                    non_monthly.left += aside.saturating_sub(spent_year);
                }
                non_monthly.spent += spent_year;
            } else {
                if let Some(start) = rollover_from.map(|d| day_of(d.to_jiff())) {
                    let mut history = Vec::new();
                    let mut m = start.max(month_day.plus_months(-MAX_ROLLOVER_MONTHS));
                    while m < month_day {
                        let p = plan_for(&rows, m).unwrap_or(0);
                        history.push((usd(p), usd(spent_in(m, Some(id)))));
                        m = m.plus_months(1);
                    }
                    item.carried = budget::rollover(currency, &history)
                        .map_err(money_error)?
                        .minor();
                }
                if let Some(p) = plan {
                    let left = budget::left(usd(p), usd(item.carried), usd(spent_now))
                        .map_err(money_error)?
                        .minor();
                    item.left = Some(left);
                }
                let totals = if kind == "fixed" {
                    &mut fixed
                } else {
                    &mut flex
                };
                totals.planned += plan.unwrap_or(0);
                totals.spent += spent_now;
                totals.left += item.left.unwrap_or(0);
            }
            out.push(item);
        }

        let (style, period) = settings(&mut tx).await?;
        let calm = if month_day == today.month_start() {
            // What is left of the flexible plan, not below zero: the
            // spending plan of the current period in the simple style, else
            // the flexible category plans.
            let flex_left = if style == "simple" {
                spending(&mut tx, currency, period, today, today)
                    .await?
                    .left
                    .unwrap_or(0)
                    .max(0)
            } else {
                out.iter()
                    .filter(|c| c.kind == "flex")
                    .filter_map(|c| c.left)
                    .map(|l| l.max(0))
                    .sum()
            };
            self::calm(&mut tx, currency, today, next_month, flex_left).await?
        } else {
            None
        };
        tx.commit().await?;
        Ok(MonthBudget {
            month: date_of(month_day),
            currency: currency.code().to_owned(),
            style,
            period: period.as_str(),
            categories: out,
            fixed,
            flex,
            non_monthly,
            income,
            uncategorized: spent_in(month_day, None),
            calm,
        })
    }

    /// Sets a category's plan from `month` on, and turns rollover on or off.
    ///
    /// # Errors
    ///
    /// [`LedgerError::NotFound`] for an unknown category, [`LedgerError::Invalid`]
    /// for a category without a budget (income, transfers), or a database error.
    pub async fn set_plan(
        &self,
        household_id: Uuid,
        category_id: Uuid,
        month: jiff::civil::Date,
        change: PlanChange,
    ) -> Result<()> {
        let mut tx = platform_db::tenant_tx(&self.pool, household_id).await?;
        let kind: Option<String> =
            sqlx::query_scalar("SELECT kind FROM app.categories WHERE id = $1 FOR UPDATE")
                .bind(category_id)
                .fetch_optional(&mut *tx)
                .await?;
        let kind = kind.ok_or(LedgerError::NotFound)?;
        if !matches!(kind.as_str(), "fixed" | "flex" | "non_monthly") {
            return Err(invalid(
                "category_not_budgeted",
                "Income and transfers do not have a plan.",
                "category_id",
            ));
        }
        let month = date_of(day_of(month).month_start());
        if let Some(plan) = change.plan {
            let currency = Self::currency(&mut tx).await?;
            sqlx::query(
                "INSERT INTO app.budgets (household_id, category_id, month, plan_minor, currency) \
                 VALUES ($1, $2, $3, $4, $5) \
                 ON CONFLICT (category_id, month) DO UPDATE SET plan_minor = EXCLUDED.plan_minor, \
                   currency = EXCLUDED.currency, updated_at = now()",
            )
            .bind(household_id)
            .bind(category_id)
            .bind(jiff_sqlx::Date::from(month))
            .bind(plan)
            .bind(currency.code())
            .execute(&mut *tx)
            .await?;
        }
        if let Some(on) = change.rollover {
            if on && kind == "non_monthly" {
                return Err(invalid(
                    "rollover_not_available",
                    "Non-monthly categories already carry their savings through the year.",
                    "rollover",
                ));
            }
            sqlx::query(
                "UPDATE app.categories SET rollover_from = CASE WHEN $2 \
                   THEN coalesce(least(rollover_from, $3), $3) ELSE NULL END WHERE id = $1",
            )
            .bind(category_id)
            .bind(on)
            .bind(jiff_sqlx::Date::from(month))
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// The spending plan for the period that contains `date` (today if
    /// `None`), in the household's period.
    ///
    /// # Errors
    ///
    /// A database error, or an amount out of range.
    pub async fn spending_period(
        &self,
        household_id: Uuid,
        date: Option<jiff::civil::Date>,
    ) -> Result<SpendingPeriod> {
        let mut tx = platform_db::tenant_tx(&self.pool, household_id).await?;
        let currency = Self::currency(&mut tx).await?;
        let today = day_of(today(&mut tx).await?);
        let (_, period) = settings(&mut tx).await?;
        let day = date.map_or(today, day_of);
        let out = spending(&mut tx, currency, period, day, today).await?;
        tx.commit().await?;
        Ok(out)
    }

    /// Sets the spending plan (the one number) from the period that contains
    /// `from` on, in the household's period. `None` ends it from that period.
    ///
    /// # Errors
    ///
    /// A database error.
    pub async fn set_spending_plan(
        &self,
        household_id: Uuid,
        from: jiff::civil::Date,
        plan: Option<i64>,
    ) -> Result<()> {
        let mut tx = platform_db::tenant_tx(&self.pool, household_id).await?;
        let currency = Self::currency(&mut tx).await?;
        let (_, period) = settings(&mut tx).await?;
        sqlx::query(
            "INSERT INTO app.spending_plans (household_id, period, starts_on, plan_minor, \
               currency) VALUES ($1, $2, $3, $4, $5) \
             ON CONFLICT (household_id, period, starts_on) DO UPDATE SET \
               plan_minor = EXCLUDED.plan_minor, currency = EXCLUDED.currency, \
               updated_at = now()",
        )
        .bind(household_id)
        .bind(period.as_str())
        .bind(jiff_sqlx::Date::from(date_of(period.start(day_of(from)))))
        .bind(plan)
        .bind(currency.code())
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Changes the budget style and the period. Writes an audit row for each
    /// value that changes.
    ///
    /// # Errors
    ///
    /// [`LedgerError::Invalid`] for an unknown style or period, or a database
    /// error.
    pub async fn set_settings(&self, household_id: Uuid, change: &BudgetSettings) -> Result<()> {
        if let Some(style) = &change.style
            && !STYLES.contains(&style.as_str())
        {
            return Err(invalid(
                "style_invalid",
                "Use categories or simple.",
                "style",
            ));
        }
        if let Some(period) = &change.period
            && Period::parse(period).is_none()
        {
            return Err(invalid("period_invalid", "Use week or month.", "period"));
        }
        let mut tx = platform_db::tenant_tx(&self.pool, household_id).await?;
        for (sql, action, key, value) in [
            (
                "UPDATE app.households SET budget_style = $2                  WHERE id = $1 AND budget_style <> $2",
                "budget.style_changed",
                "style",
                &change.style,
            ),
            (
                "UPDATE app.households SET budget_period = $2                  WHERE id = $1 AND budget_period <> $2",
                "budget.period_changed",
                "period",
                &change.period,
            ),
        ] {
            let Some(value) = value else { continue };
            let changed = sqlx::query(sql)
                .bind(household_id)
                .bind(value)
                .execute(&mut *tx)
                .await?
                .rows_affected();
            if changed > 0 {
                sqlx::query(
                    "INSERT INTO app.audit_log (household_id, action, detail) \
                     VALUES ($1, $2, jsonb_build_object($3::text, $4::text))",
                )
                .bind(household_id)
                .bind(action)
                .bind(key)
                .bind(value)
                .execute(&mut *tx)
                .await?;
            }
        }
        tx.commit().await?;
        Ok(())
    }
}

/// Spending in `[from, to)`: flexible categories (signed, so refunds lower
/// it), and money out with no category that is not in a recurring series
/// (those are bills). Money in with no category does not count: it can be a
/// paycheck or a transfer. A split counts in its parts, which always have a
/// category. Hidden transactions do not count.
async fn spent_between(
    conn: &mut sqlx::PgConnection,
    currency: Currency,
    from: Day,
    to: Day,
) -> Result<Spent> {
    // One row per flexible category, and one with no category (NULL id).
    let rows: Vec<(Option<Uuid>, i64)> = sqlx::query_as(
        "WITH lines AS ( \
           SELECT s.category_id, s.amount_minor, NULL::uuid AS series FROM app.transactions t \
           JOIN app.transaction_splits s ON s.transaction_id = t.id \
           LEFT JOIN app.user_overrides o ON o.transaction_id = t.id \
           WHERE NOT coalesce(o.hidden, false) AND t.currency = $3 \
             AND t.date >= $1 AND t.date < $2 \
           UNION ALL \
           SELECT coalesce(o.category_id, t.category_id), t.amount_minor, t.recurring_series_id \
           FROM app.transactions t \
           LEFT JOIN app.user_overrides o ON o.transaction_id = t.id \
           WHERE NOT coalesce(o.hidden, false) AND t.currency = $3 \
             AND t.date >= $1 AND t.date < $2 \
             AND NOT EXISTS (SELECT 1 FROM app.transaction_splits s \
                             WHERE s.transaction_id = t.id)) \
         SELECT l.category_id, (-sum(l.amount_minor))::bigint FROM lines l \
         LEFT JOIN app.categories c ON c.id = l.category_id \
         WHERE c.kind = 'flex' \
            OR (l.category_id IS NULL AND l.amount_minor < 0 AND l.series IS NULL) \
         GROUP BY l.category_id",
    )
    .bind(jiff_sqlx::Date::from(date_of(from)))
    .bind(jiff_sqlx::Date::from(date_of(to)))
    .bind(currency.code())
    .fetch_all(conn)
    .await?;
    let mut out = Spent::default();
    for (category, sum) in rows {
        match category {
            Some(id) => {
                out.flex = out.flex.saturating_add(sum);
                if sum != 0 {
                    out.by_category.push((id, sum));
                }
            }
            None => out.no_category = sum,
        }
    }
    out.by_category
        .sort_by_key(|(id, sum)| (std::cmp::Reverse(*sum), *id));
    Ok(out)
}

/// Spending in a date range (RFC 0002).
#[derive(Debug, Default)]
struct Spent {
    /// Flexible categories, signed (refunds lower it).
    flex: i64,
    /// Money out with no category, not in a recurring series.
    no_category: i64,
    /// Per flexible category.
    by_category: Vec<(Uuid, i64)>,
}

impl Spent {
    fn total(&self) -> i64 {
        self.flex.saturating_add(self.no_category)
    }
}

/// The spending plan for the `period` that contains `day` (RFC 0002).
async fn spending(
    conn: &mut sqlx::PgConnection,
    currency: Currency,
    period: Period,
    day: Day,
    today: Day,
) -> Result<SpendingPeriod> {
    let start = period.start(day);
    let next = period.next_start(start);
    let rows: Vec<SpendingRow> = sqlx::query_as(
        "SELECT starts_on, plan_minor FROM app.spending_plans \
         WHERE period = $1 AND starts_on < $2 AND currency = $3 ORDER BY starts_on",
    )
    .bind(period.as_str())
    .bind(jiff_sqlx::Date::from(date_of(next)))
    .bind(currency.code())
    .fetch_all(&mut *conn)
    .await?;
    let rows: Vec<(Day, Option<i64>)> = rows
        .into_iter()
        .map(|(m, p)| (day_of(m.to_jiff()), p))
        .collect();
    let plan = plan_for(&rows, start);
    let now = spent_between(conn, currency, start, next).await?;
    let previous = period.start(start.plus_days(-1));
    let before = spent_between(conn, currency, previous, start).await?;
    let spent = now.total();
    let m = |minor| Money::from_minor(minor, currency);
    let left = plan
        .map(|p| budget::left(m(p), m(0), m(spent)).map(Money::minor))
        .transpose()
        .map_err(money_error)?;
    let days_left = (start <= today && today < next).then(|| today.days_until(next));
    Ok(SpendingPeriod {
        period: period.as_str(),
        start: date_of(start),
        end: date_of(next.plus_days(-1)),
        plan,
        spent,
        no_category: now.no_category,
        left,
        days_left,
        previous_spent: before.total(),
        by_category: now.by_category,
    })
}

/// The calm state for today: cash, bills in the bill window, flex left.
async fn calm(
    conn: &mut sqlx::PgConnection,
    currency: Currency,
    today: Day,
    next_month: Day,
    flex_left: i64,
) -> Result<Option<Calm>> {
    // Cash: the lower of available and current for each account (least()
    // skips NULL). Many banks put overdraft protection into "available", and
    // that is not the person's money; pending payments lower "available".
    // Same rule as domain-insights::facts.
    let cash: Option<i64> = sqlx::query_scalar(
        "SELECT sum(least(available_minor, current_minor))::bigint FROM app.accounts \
         WHERE type = 'depository' AND currency = $1",
    )
    .bind(currency.code())
    .fetch_one(&mut *conn)
    .await?;
    let Some(cash) = cash else {
        return Ok(None);
    };
    let until = budget::bills_until(today, next_month.plus_days(-1));
    let series: Vec<SeriesRow> = sqlx::query_as(
        "SELECT cadence, amount_minor, next_date FROM app.recurring_series \
         WHERE direction = 'out' AND active AND confidence_bp >= $1 AND currency = $2",
    )
    .bind(EXPECTED_CONFIDENCE.0)
    .bind(currency.code())
    .fetch_all(&mut *conn)
    .await?;
    let mut bills: i64 = 0;
    for (cadence, amount, next) in series {
        let Some(cadence) = Cadence::parse(&cadence) else {
            continue;
        };
        let mut day = day_of(next.to_jiff());
        let mut guard = 0;
        while day <= until && guard < 64 {
            if day >= today {
                bills = bills.saturating_add(amount.saturating_abs());
            }
            day = cadence.next_after(day);
            guard += 1;
        }
    }
    let m = |minor| Money::from_minor(minor, currency);
    let state = budget::calm_state(m(cash), m(bills), m(flex_left)).map_err(money_error)?;
    Ok(Some(Calm {
        state: state.as_str(),
        cash,
        bills,
        flex_left,
        until: date_of(until),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_plan_applies_until_changed() {
        let d = |m| Day::from_ymd(2026, m, 1).unwrap();
        let rows = [(d(3), Some(40_000)), (d(6), Some(45_000)), (d(9), None)];
        assert_eq!(plan_for(&rows, d(2)), None);
        assert_eq!(plan_for(&rows, d(3)), Some(40_000));
        assert_eq!(plan_for(&rows, d(5)), Some(40_000));
        assert_eq!(plan_for(&rows, d(7)), Some(45_000));
        assert_eq!(plan_for(&rows, d(10)), None);
    }

    #[test]
    fn converts_dates() {
        let d = jiff::civil::date(2028, 2, 29);
        assert_eq!(date_of(day_of(d)), d);
    }
}
