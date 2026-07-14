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

- **Scope a text / format assertion to the element that owns the value — never
  assert over a container.** A Playwright `toContainText` / `not.toContainText`
  (and any `textContent` / `innerText` check) matches the node's `textContent`,
  which is every descendant's text concatenated with **no separator**. Two adjacent
  values therefore fuse: an amount `15,345` next to a share `45.6%` reads as
  `15,34545.6`, so a container-level `not.toContainText(/…\.\d/)` fires a **false**
  "has a decimal" even though each value is fine on its own. **Do:** target one
  `testid` (or role + exact name) per value —
  `getByTestId('total-income')`, `category-amount-*`, … — never scan the fused text
  of a parent that also holds other numbers. This is stricter, not weaker: a
  genuinely bad value still goes red.

- **A number-format rule applies only to the field it names, not to every number
  on the page.** A "money shows whole units (no decimals)" requirement governs
  currency fields; a percentage, rate, or ratio is a different kind of number and
  keeps its decimals. Never round a percentage — or reshape any other field — to
  make a money assertion pass: that mutilates correct output to satisfy a
  mis-scoped test. Fix the assertion to be per-field (rule above) instead.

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
