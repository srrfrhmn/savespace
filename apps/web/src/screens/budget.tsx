import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";
import { meQuery } from "../auth/session";
import { CalmCard } from "../budget/calm";
import {
  type BudgetPeriod,
  type BudgetStyle,
  budgetQuery,
  type CategoryBudget,
  dayKey,
  monthKey,
  monthLabel,
  type SpendingPeriod,
  setBudgetSettings,
  setPlan,
  setSpendingPlan,
  shiftDay,
  shiftMonth,
  spendingQuery,
} from "../budget/data";
import { bankDate, money, parseAmount } from "../format";
import { categoriesQuery } from "../transactions/data";
import { Button, describeError, Notice, Page } from "../ui";

const BUCKETS = [
  { kind: "fixed", title: "Fixed", note: "Bills that stay about the same each month." },
  { kind: "flex", title: "Flexible", note: "Day-to-day spending you can change." },
  {
    kind: "non_monthly",
    title: "Non-monthly",
    note: "Yearly or occasional costs. SaveSpace sets aside 1/12 of the yearly plan each month.",
  },
] as const;

export function Budget() {
  const current = monthKey(new Date());
  const [month, setMonth] = useState(current);
  const budget = useQuery(budgetQuery(month));
  const categories = useQuery(categoriesQuery);
  const me = useQuery(meQuery).data;
  const [editing, setEditing] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const names = new Map((categories.data ?? []).map((c) => [c.id, c.name]));
  const b = budget.data;
  const simple = b?.style === "simple";

  return (
    <Page title="Budget">
      {simple ? null : (
        <nav className="month-nav" aria-label="Month">
          <Button variant="quiet" onPress={() => setMonth(shiftMonth(month, -1))}>
            Previous month
          </Button>
          <h2 aria-live="polite">{monthLabel(month)}</h2>
          <Button
            variant="quiet"
            isDisabled={month >= current}
            onPress={() => setMonth(shiftMonth(month, 1))}
          >
            Next month
          </Button>
        </nav>
      )}

      {budget.isError ? <Notice tone="problem">{describeError(budget.error)}</Notice> : null}
      {budget.isPending ? <p>Loading.</p> : null}
      <Notice>{message}</Notice>

      {b?.calm ? (
        <CalmCard calm={b.calm} currency={b.currency} calmMode={me?.calm_mode ?? false} />
      ) : null}

      {b ? (
        <StyleChoice style={b.style} onMessage={setMessage} onChange={() => setMonth(current)} />
      ) : null}

      {b && simple ? <SimpleBudget currency={b.currency} period={b.period} names={names} /> : null}

      {b && b.style !== "simple" ? (
        <p>
          Money in this month: {money(b.income_minor, b.currency)}.
          {b.uncategorized_minor > 0
            ? ` Spent without a category: ${money(b.uncategorized_minor, b.currency)}. You can set one on the Transactions page.`
            : ""}
        </p>
      ) : null}

      {b && b.style !== "simple"
        ? BUCKETS.map((bucket) => {
            const rows = b.categories.filter((c) => c.kind === bucket.kind);
            const totals = b[bucket.kind];
            return (
              <section key={bucket.kind} className="card" aria-labelledby={`${bucket.kind}-h`}>
                <h2 id={`${bucket.kind}-h`}>{bucket.title}</h2>
                <p className="meta">{bucket.note}</p>
                <p>
                  {bucket.kind === "non_monthly"
                    ? `Set aside so far this year: ${money(totals.planned_minor, b.currency)}. This year: ${spentText(totals.spent_minor, b.currency)}.`
                    : `Planned ${money(totals.planned_minor, b.currency)}. ${spentText(totals.spent_minor, b.currency)}.`}
                </p>
                <ul className="budget-rows">
                  {rows.map((c) => (
                    <li key={c.category_id}>
                      <BudgetRow
                        row={c}
                        name={names.get(c.category_id) ?? "Category"}
                        currency={b.currency}
                        month={month}
                        open={editing === c.category_id}
                        onOpen={() => {
                          setEditing(editing === c.category_id ? null : c.category_id);
                          setMessage(null);
                        }}
                        onDone={(text) => {
                          setEditing(null);
                          setMessage(text);
                        }}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            );
          })
        : null}

      <nav className="links">
        <Link to="/recurring">Recurring</Link>
        <Link to="/transactions">Transactions</Link>
        <Link to="/">Back to home</Link>
      </nav>
    </Page>
  );
}

/** "$40 spent", or "$500 returned" when refunds were larger than spending. */
function spentText(minor: number | null | undefined, currency: string): string {
  const value = minor ?? 0;
  return value < 0 ? `${money(-value, currency)} returned` : `${money(value, currency)} spent`;
}

/** One category: what was planned, spent, and left, with an inline plan editor. */
function BudgetRow({
  row: c,
  name,
  currency,
  month,
  open,
  onOpen,
  onDone,
}: {
  row: CategoryBudget;
  name: string;
  currency: string;
  month: string;
  open: boolean;
  onOpen: () => void;
  onDone: (message: string | null) => void;
}) {
  const yearly = c.kind === "non_monthly";
  let line: string;
  if (c.plan_minor === null || c.plan_minor === undefined) {
    line = c.spent_minor !== 0 ? `${spentText(c.spent_minor, currency)}. No plan.` : "No plan.";
  } else if (yearly) {
    line = `${money(c.plan_minor, currency)} a year. Set aside so far ${money(c.set_aside_minor, currency)}. This year: ${spentText(c.spent_this_year_minor, currency)}.`;
  } else {
    const left = c.left_minor ?? 0;
    const carried =
      c.carried_minor !== 0
        ? ` Includes ${money(c.carried_minor, currency)} from earlier months.`
        : "";
    line =
      left >= 0
        ? `${spentText(c.spent_minor, currency)} of ${money(c.plan_minor, currency)}. ${money(left, currency)} left.${carried}`
        : `${spentText(c.spent_minor, currency)} of ${money(c.plan_minor, currency)}. ${money(-left, currency)} more than planned.${carried}`;
  }
  return (
    <>
      <div className="budget-row">
        <span className="budget-text">
          <strong>{name}</strong>
          <span className="meta">{line}</span>
        </span>
        <Button variant="quiet" onPress={onOpen} aria-expanded={open}>
          {open ? "Close" : "Plan"}
        </Button>
      </div>
      {open ? (
        <PlanEditor row={c} name={name} currency={currency} month={month} onDone={onDone} />
      ) : null}
    </>
  );
}

function PlanEditor({
  row: c,
  name,
  currency,
  month,
  onDone,
}: {
  row: CategoryBudget;
  name: string;
  currency: string;
  month: string;
  onDone: (message: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const field = useId();
  const yearly = c.kind === "non_monthly";
  const [amount, setAmount] = useState(
    c.plan_minor === null || c.plan_minor === undefined ? "" : money(c.plan_minor, currency),
  );
  const [rollover, setRollover] = useState(c.rollover);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(plan: number | null, text: string) {
    setBusy(true);
    setError(null);
    try {
      await setPlan(month, c.category_id, {
        plan_minor: plan,
        ...(yearly ? {} : { rollover }),
      });
      await queryClient.invalidateQueries({ queryKey: ["budget"] });
      onDone(text);
    } catch (e) {
      setError(describeError(e));
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const minor = parseAmount(amount, currency);
    if (minor === null || minor < 0) {
      setError("Enter an amount, for example 400 or 400.50.");
      return;
    }
    void save(minor, `Saved. The plan for ${name} applies from ${monthLabel(month)} on.`);
  }

  return (
    <form className="form budget-panel" onSubmit={submit} aria-label={`Plan for ${name}`}>
      <div className="field">
        <label htmlFor={`${field}-amount`}>{yearly ? "Yearly plan" : "Monthly plan"}</label>
        <input
          id={`${field}-amount`}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </div>
      {yearly ? null : (
        <label className="check">
          <input
            type="checkbox"
            checked={rollover}
            onChange={(e) => setRollover(e.target.checked)}
          />
          Carry what is left into next month
        </label>
      )}
      <div className="actions">
        <Button type="submit" isPending={busy}>
          Save plan
        </Button>
        {c.plan_minor !== null && c.plan_minor !== undefined ? (
          <Button
            variant="quiet"
            isPending={busy}
            onPress={() => save(null, `The plan for ${name} ends from ${monthLabel(month)}.`)}
          >
            Remove plan
          </Button>
        ) : null}
        <Button variant="quiet" onPress={() => onDone(null)}>
          Cancel
        </Button>
      </div>
      <Notice tone="problem">{error}</Notice>
    </form>
  );
}

/** The budget style (RFC 0002): one number, or a plan per category. */
function StyleChoice({
  style,
  onMessage,
  onChange,
}: {
  style: string;
  onMessage: (message: string | null) => void;
  onChange: () => void;
}) {
  const queryClient = useQueryClient();
  // Optimistic: the choice moves at once and moves back if the save fails.
  const [pending, setPending] = useState<BudgetStyle | null>(null);

  async function choose(next: BudgetStyle) {
    if (pending) {
      return;
    }
    setPending(next);
    onMessage(null);
    try {
      await setBudgetSettings({ style: next });
      onChange();
      await queryClient.invalidateQueries({ queryKey: ["budget"] });
      onMessage(
        next === "simple"
          ? "Saved. Your budget is one number now. Your category plans stay saved."
          : "Saved. Your budget uses a plan for each category.",
      );
    } catch (e) {
      onMessage(describeError(e));
    } finally {
      setPending(null);
    }
  }

  return (
    <fieldset className="verdict">
      <legend>Budget style</legend>
      {(
        [
          ["simple", "One number"],
          ["categories", "By category"],
        ] as const
      ).map(([value, label]) => (
        <label key={value} className="check">
          <input
            type="radio"
            name="budget-style"
            value={value}
            checked={(pending ?? style) === value}
            onChange={() => void choose(value)}
          />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

/** "Week of Nov 30" or "November 2026". */
function periodLabel(s: SpendingPeriod): string {
  return s.period === "week" ? `Week of ${bankDate(s.start)}` : monthLabel(s.start.slice(0, 7));
}

/** The one number (RFC 0002): one spending plan for each week or month. */
function SimpleBudget({
  currency: c,
  period,
  names,
}: {
  currency: string;
  period: string;
  names: Map<string, string>;
}) {
  const queryClient = useQueryClient();
  const today = dayKey(new Date());
  const [day, setDay] = useState(today);
  const spending = useQuery(spendingQuery(day));
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<BudgetPeriod | null>(null);
  const s = spending.data;
  const weekly = (pending ?? period) === "week";
  const unit = weekly ? "week" : "month";

  async function choosePeriod(next: BudgetPeriod) {
    if (pending) {
      return;
    }
    setPending(next);
    setMessage(null);
    setEditing(false);
    try {
      await setBudgetSettings({ period: next });
      setDay(today);
      await queryClient.invalidateQueries({ queryKey: ["budget"] });
      setMessage(`Saved. Your spending plan is for each ${next}.`);
    } catch (e) {
      setMessage(describeError(e));
    } finally {
      setPending(null);
    }
  }

  let line = "";
  if (s) {
    const hasPlan = s.plan_minor !== null && s.plan_minor !== undefined;
    if (!hasPlan) {
      line = `You can set one number for day-to-day spending each ${unit}.`;
      if (s.previous_spent_minor > 0) {
        line += ` Last ${unit}: ${money(s.previous_spent_minor, c)}.`;
      }
    } else {
      const left = s.left_minor ?? 0;
      const days = s.days_left ?? 0;
      const forDays = days > 0 ? ` for ${days} ${days === 1 ? "day" : "days"}` : "";
      line =
        left >= 0
          ? `${spentText(s.spent_minor, c)} of ${money(s.plan_minor, c)}. ${money(left, c)} left${forDays}.`
          : `${spentText(s.spent_minor, c)} of ${money(s.plan_minor, c)}. ${money(-left, c)} more than planned.`;
    }
  }

  const rows = (s?.categories ?? []).map((r) => ({
    name: names.get(r.category_id) ?? "Category",
    spent: r.spent_minor,
  }));
  if (s && s.no_category_minor > 0) {
    rows.push({ name: "No category", spent: s.no_category_minor });
  }
  rows.sort((x, y) => y.spent - x.spent);
  const isCurrent = s ? s.days_left !== null && s.days_left !== undefined : true;

  return (
    <>
      <fieldset className="verdict">
        <legend>Plan for each</legend>
        {(
          [
            ["week", "Week (Monday to Sunday)"],
            ["month", "Month"],
          ] as const
        ).map(([value, label]) => (
          <label key={value} className="check">
            <input
              type="radio"
              name="budget-period"
              value={value}
              checked={(pending ?? period) === value}
              onChange={() => void choosePeriod(value)}
            />
            {label}
          </label>
        ))}
      </fieldset>

      <nav className="month-nav" aria-label={weekly ? "Week" : "Month"}>
        <Button variant="quiet" isDisabled={!s} onPress={() => s && setDay(shiftDay(s.start, -1))}>
          {weekly ? "Previous week" : "Previous month"}
        </Button>
        <h2 aria-live="polite">{s ? periodLabel(s) : ""}</h2>
        <Button
          variant="quiet"
          isDisabled={!s || isCurrent}
          onPress={() => s && setDay(shiftDay(s.end, 1))}
        >
          {weekly ? "Next week" : "Next month"}
        </Button>
      </nav>

      {spending.isError ? <Notice tone="problem">{describeError(spending.error)}</Notice> : null}

      <section className="card" aria-labelledby="spending-h">
        <h2 id="spending-h">{weekly ? "Weekly spending plan" : "Monthly spending plan"}</h2>
        {s ? <p>{line}</p> : <p>Loading.</p>}
        <Notice>{message}</Notice>
        {s && editing ? (
          <SpendingEditor
            planMinor={s.plan_minor ?? null}
            currency={c}
            from={s.start}
            startText={s.period === "week" ? `the week of ${bankDate(s.start)}` : periodLabel(s)}
            weekly={weekly}
            onDone={(text) => {
              setEditing(false);
              setMessage(text);
            }}
          />
        ) : (
          <Button
            variant="quiet"
            isDisabled={!s}
            onPress={() => {
              setEditing(true);
              setMessage(null);
            }}
          >
            Plan
          </Button>
        )}
        <p className="meta">
          Counted: day-to-day categories and spending without a category. Not counted: bills and
          yearly costs. The money status checks your bills.
        </p>
      </section>

      {rows.length > 0 ? (
        <section className="card" aria-labelledby="where-h">
          <h2 id="where-h">Where it went</h2>
          <ul className="budget-rows">
            {rows.map((r) => (
              <li key={r.name}>
                <div className="budget-row">
                  <span className="budget-text">
                    <strong>{r.name}</strong>
                    <span className="meta">{spentText(r.spent, c)}</span>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

function SpendingEditor({
  planMinor,
  currency,
  from,
  startText,
  weekly,
  onDone,
}: {
  planMinor: number | null;
  currency: string;
  from: string;
  startText: string;
  weekly: boolean;
  onDone: (message: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const field = useId();
  const [amount, setAmount] = useState(planMinor === null ? "" : money(planMinor, currency));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(plan: number | null, text: string) {
    setBusy(true);
    setError(null);
    try {
      await setSpendingPlan(from, plan);
      await queryClient.invalidateQueries({ queryKey: ["budget"] });
      onDone(text);
    } catch (e) {
      setError(describeError(e));
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const minor = parseAmount(amount, currency);
    if (minor === null || minor < 0) {
      setError(
        weekly
          ? "Enter an amount, for example 500 or 500.50."
          : "Enter an amount, for example 2500 or 2500.50.",
      );
      return;
    }
    void save(minor, `Saved. Your spending plan applies from ${startText} on.`);
  }

  return (
    <form className="form budget-panel" onSubmit={submit} aria-label="Spending plan">
      <div className="field">
        <label htmlFor={`${field}-amount`}>
          {weekly ? "Weekly spending plan" : "Monthly spending plan"}
        </label>
        <input
          id={`${field}-amount`}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </div>
      <div className="actions">
        <Button type="submit" isPending={busy}>
          Save plan
        </Button>
        {planMinor !== null ? (
          <Button
            variant="quiet"
            isPending={busy}
            onPress={() => save(null, `Your spending plan ends from ${startText}.`)}
          >
            Remove plan
          </Button>
        ) : null}
        <Button variant="quiet" onPress={() => onDone(null)}>
          Cancel
        </Button>
      </div>
      <Notice tone="problem">{error}</Notice>
    </form>
  );
}
