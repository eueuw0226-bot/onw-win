# Project conventions — stack-specific HOW

Authoritative idioms the spec does not encode. The driver injects this whole file
into every P4 build / fix / diagnose window, so the builder writes
convention-correct code and tests on the FIRST attempt instead of rediscovering
these quirks through red checkpoints.

Maintained by the human, between runs. The Pilot proposes additions at end-of-run
(see PILOT.md §10) but never edits this file. Keep each entry to a concrete,
testable rule — what to do and why — not general style advice.

---

## Stack-generic (Antd + React Testing Library) — true for any project on this stack

- **Antd inserts a space into 2-char CJK button labels.** A `<Button>` (or
  Popconfirm ok/cancel button) whose visible text is two CJK characters — 確認,
  取消, 刪除, 送出 — renders with a space between them, so its accessible name
  becomes `確 認`. `getByRole('button', { name: '確認' })` then fails to find it.
  **Do:** set `autoInsertSpace={false}` on such buttons (for Popconfirm, via
  `okButtonProps={{ autoInsertSpace: false }}` / `cancelButtonProps`), keeping the
  visible text and handlers unchanged. Equivalently, give the button an explicit
  `aria-label`. Tests then query by the exact label.

- **icon-only buttons need an explicit `aria-label`.** A `<Button icon={...} />`
  with no text has no accessible name, so role+name queries cannot reach it. Always
  add `aria-label`.

- **React Testing Library queries must be narrow.** A broad text regex such as
  `getByText(/通知/)` or `getByText(/未讀/)` matches multiple nodes and throws
  "found multiple elements". **Do:** for a presence assertion use
  `getAllByText(/…/).length >= 1`; to target one node, scope with
  `within(container)` or query by `role` + exact `name`. Never assert on a broad
  `getByText` regex that can hit more than one element.

- **Money-format assertions must target ONE field (a `testid`), never a whole
  container.** Playwright's `toContainText` / `not.toContainText` matches against a
  node's `textContent`, which concatenates every descendant's text with **no
  separator**. So an integer amount span `NT$ 15,345` sitting next to a decimal
  percentage span `45.6%` fuses into `NT$ 15,34545.6`, and a whole-dashboard
  `not.toContainText(/NT\$\s*-?\d[\d,]*\.\d/)` fires a **false** "money has
  decimals" — even though every amount is a whole number. **Do:** assert the
  no-decimal / format rule on each money `testid` individually
  (`getByTestId('kpi-total-income')`, `category-amount-*`, `account-balance-*`,
  transaction-detail amounts, …), never by scanning the fused text of a parent that
  also holds percentages/ratios. This still goes red if a real amount ever renders a
  decimal, so it is stricter, not weaker.

- **"No decimals" applies to MONEY only — percentages and ratios keep their
  decimals.** A "台幣顯示整數" (whole-TWD) requirement governs currency, not every
  number on the page. A category share of `45.6%`, a rate, or a ratio is correct
  with a decimal and must NOT be rounded to satisfy a money rule. Never round a
  percentage to appease a currency assertion — fix the assertion to be per-money-
  field (rule above) instead. (Pilot run us040-monthly-dashboard-cg4: three fix
  rounds were burned rounding `formatShare` before we saw the amounts were already
  integer and the red was a fused-textContent false positive.)

- **Visual / responsive / viewport requirements need a vitest leg, not e2e-only.**
  In ONW2 Playwright e2e is advisory — it never gates and never counts as the
  L-track FAIL→PASS pair, and the fast-suite checkpoint does not run e2e at all. So
  a `[test]` task that covers a mobile-readability / responsive-layout / viewport
  requirement with a Playwright test only produces a green checkpoint with no red
  leg, and P5 fails with "FAIL→PASS evidence missing". **Do:** when a `[test]` task
  covers a visual / responsive / mobile requirement, write a **vitest component
  test** that asserts the responsive markup (Antd `Row`/`Col` responsive
  `xs`/`sm`/`md` props, a responsive `className`, or media-query-driven structure)
  and fails before the layout impl, then passes after — even if the task text says
  "E2E coverage". Keep the Playwright test too if useful, but the vitest test is
  what gates.

---

## Project-specific (this repo)

<!-- Grow this section as runs surface repo-specific quirks. The Pilot will offer
     a paste-ready block at end-of-run; paste confirmed entries here. -->

- _(none yet — add repo-specific idioms here: where i18n keys live, entity field
  names, the authorization model, etc.)_
