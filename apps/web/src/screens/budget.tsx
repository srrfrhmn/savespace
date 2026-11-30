import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";
import { meQuery } from "../auth/session";
import { CalmCard } from "../budget/calm";
import {
  type BudgetStyle,
  budgetQuery,
  type CategoryBudget,
  type MonthBudget,
  monthKey,
  monthLabel,
  setBudgetStyle,
  setPlan,
  setSpendingPlan,
  shiftMonth,
} from "../budget/data";
import { money, parseAmount } from "../format";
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

  return (
    <Page title="Budget">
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

      {budget.isError ? <Notice tone="problem">{describeError(budget.error)}</Notice> : null}
      {budget.isPending ? <p>Loading.</p> : null}
      <Notice>{message}</Notice>

      {b?.calm ? (
        <CalmCard calm={b.calm} currency={b.currency} calmMode={me?.calm_mode ?? false} />
      ) : null}

      {b ? <StyleChoice style={b.style} onMessage={setMessage} /> : null}

      {b?.style === "simple" ? (
        <SimpleBudget b={b} month={month} current={month === current} names={names} />
      ) : null}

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
}: {
  style: string;
  onMessage: (message: string | null) => void;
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
      await setBudgetStyle(next);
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

/** Days left in the current month, today included. */
function daysLeft(): number {
  const now = new Date();
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return last - now.getDate() + 1;
}

/** The one number (RFC 0002): one spending plan for day-to-day spending. */
function SimpleBudget({
  b,
  month,
  current,
  names,
}: {
  b: MonthBudget;
  month: string;
  current: boolean;
  names: Map<string, string>;
}) {
  const s = b.spending;
  const c = b.currency;
  const hasPlan = s.plan_minor !== null && s.plan_minor !== undefined;
  const previous = useQuery({ ...budgetQuery(shiftMonth(month, -1)), enabled: !hasPlan });
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  let line: string;
  if (!hasPlan) {
    const last = previous.data?.spending.spent_minor ?? 0;
    line = "You can set one number for day-to-day spending.";
    if (last > 0) {
      line += ` Last month: ${money(last, c)}.`;
    }
  } else {
    const left = s.left_minor ?? 0;
    const days = current ? daysLeft() : 0;
    const forDays = days > 0 ? ` for ${days} ${days === 1 ? "day" : "days"}` : "";
    line =
      left >= 0
        ? `${spentText(s.spent_minor, c)} of ${money(s.plan_minor, c)}. ${money(left, c)} left${forDays}.`
        : `${spentText(s.spent_minor, c)} of ${money(s.plan_minor, c)}. ${money(-left, c)} more than planned.`;
  }

  const rows = b.categories
    .filter((r) => r.kind === "flex" && r.spent_minor !== 0)
    .map((r) => ({ name: names.get(r.category_id) ?? "Category", spent: r.spent_minor }));
  if (s.no_category_minor > 0) {
    rows.push({ name: "No category", spent: s.no_category_minor });
  }
  rows.sort((x, y) => y.spent - x.spent);

  return (
    <>
      <section className="card" aria-labelledby="spending-h">
        <h2 id="spending-h">Monthly spending plan</h2>
        <p>{line}</p>
        <Notice>{message}</Notice>
        {editing ? (
          <SpendingEditor
            planMinor={hasPlan ? (s.plan_minor ?? null) : null}
            currency={c}
            month={month}
            onDone={(text) => {
              setEditing(false);
              setMessage(text);
            }}
          />
        ) : (
          <Button
            variant="quiet"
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
  month,
  onDone,
}: {
  planMinor: number | null;
  currency: string;
  month: string;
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
      await setSpendingPlan(month, plan);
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
      setError("Enter an amount, for example 2500 or 2500.50.");
      return;
    }
    void save(minor, `Saved. Your spending plan applies from ${monthLabel(month)} on.`);
  }

  return (
    <form className="form budget-panel" onSubmit={submit} aria-label="Spending plan">
      <div className="field">
        <label htmlFor={`${field}-amount`}>Monthly spending plan</label>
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
            onPress={() => save(null, `Your spending plan ends from ${monthLabel(month)}.`)}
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
