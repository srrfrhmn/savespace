# RFC 0001: Bills past the end of the month

| Field | Value |
| --- | --- |
| Status | Accepted |
| Author | srrfrhmn (with Claude Code) |
| Reviewers | Owner |
| Date | 2026-11-30 |

## 1. Problem

The calm state and the `balance.may_not_cover` insight count the bills from today to the end of the month. On the last days of a month, a bill that is due early next month does not count.

Example: on Nov 30, rent of $1,800 is due on Dec 1, and cash is $1,000. The rule shows no concern, and the calm state can show "Covered". This is false reassurance (§5.2). Rent on the 1st of the month is common, so the gap occurs every month.

A database test found the gap: it failed on the last two days of November (PR #35).

## 2. Proposal

Add a **bill window** in `savespace-core`:

```rust
pub const BILL_WINDOW_MIN_DAYS: i32 = 7;
pub fn bills_until(today: Day, month_end: Day) -> Day; // max(month_end, today + 7 days)
```

The window is the end of the month or 7 days from today, whichever is later. From day 1 to about day 23 nothing changes. In the last 7 days of a month, the window reaches into the next month.

These use the window:

- `domain-ledger` calm state: `bills` and `until`. The Budget page and the home page already show "Bills expected through {until}", so the copy stays correct.
- `domain-insights` facts: `BalanceFacts.bills`. This feeds `balance.may_not_cover` and the "Your cash covers it" check of `recurring.upcoming`.

`balance.may_not_cover` goes to version 2. Its scope is now the month of the bill (`month:2026-12` for a Dec 1 bill), not the month of today. Then the insight keeps its scope when the month changes, and the 7-day dedupe and "This is wrong" apply to the same bill.

The flexible plan "left" stays the current month's amount. On the last days of a month, the calm state compares cash with next month's early bills plus this month's flexible plan left. That is a small overlap, and it can only make the state more careful, never less.

## 3. Alternatives

- **Next 7 days only.** Simple, but early in the month it would drop bills due later in the month, so the calm state would get less careful.
- **Until the next income.** The best model ("will my cash last until payday?"). It needs a reliable income series and a rule for irregular income. A good later change (§6.2 cash-flow forecast, Phase 4).
- **Next 30 days.** Counts most of next month's bills against this month's cash, while income for next month is not counted. Too many false concerns.

## 4. Data model

No change. The old open `balance.may_not_cover` insight (scope `month:YYYY-MM` of today) is not made again with that scope, so the next run expires it, and a new one opens with the bill's month if the concern still applies.

## 5. Security (STRIDE)

No new data, endpoint, or permission. All the threats are the same as before.

| Threat | Risk | Mitigation |
| --- | --- | --- |
| Spoofing | None new | Not applicable |
| Tampering | None new | Not applicable |
| Repudiation | None new | Not applicable |
| Information disclosure | None new | Same RLS queries |
| Denial of service | None new | The series loop keeps its 64-step guard |
| Elevation of privilege | None new | Not applicable |

## 6. Privacy

No new personal data. The same recurring series and balances are read.

## 7. Behavioral review

- **Technique:** gentle exposure (§5.1). A bill that cash may not cover is shown, with the fact and the date, and never hidden.
- **Banned patterns:** none. The copy does not change ("Your cash may not cover {merchant} ({amount}) on {date}. You can review your upcoming bills.").
- **False reassurance:** this change removes a case of it. The window can only add bills, so the state can only get more careful.

## 8. Rollout

No flag. The change applies at the next deploy and the next insight run. The kill switch for `balance.may_not_cover` (`app.insight_rule_flags`) still works. Rollback: revert the PR.

## 9. Metrics

- The owner's insight review (`/review`): no new "wrong" marks on `balance.may_not_cover`.
- Guardrail: the count of concern insights per month. One extra concern near the month end is expected when cash is low.

## 10. Open questions

- Use the next income date for the window (see Alternatives) when the cash-flow forecast is built.
