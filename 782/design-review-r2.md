# #782 bill amount limit: Design review of spec r2, with visual r2

24 Dec 2026 · SharedMoney Design

## Verdict

**Not approved yet. Spec r2 is right as far as it goes; r3 needs the 9 edits below. The boards (visual r2) are ready, so r3 can be approved by hash as soon as the text matches them.**

- Reviewed file: `spec-r2.md`, sha256 `2f321720d10e5e53d4e5647fc083ad71b32f5b303bd425226445c7fd66517393`.
- All 10 edits from my r1 review are in r2, correctly.
- Why not approved by hash: the three decisions of 24 Dec (stacked bill row, one-line People amounts, typed amount size out of scope) are drawn on the boards but are not in r2's text, and the review found three more points (edits 3, 6 and 7).
- No code read beyond main `07ccec4`. Nothing built. No GitHub change made by me.

## Boards: visual r2

Six boards in this folder, listed in `visual-r2.sha256` (sha256 of that file: `09edd12cee8e55232822f60b2a8f2f922f049b85d1e402670750d366b0dffa10`).

| Board | Covers | sha256 |
|---|---|---|
| `L3-r2.png` | L3, L5, L6; L18 for this form | `32ff1e03cc3d169671ce148d9db92d2ed89909391cbbf15bcbdd9111e83afe2a` |
| `L8-L9-r2.png` | L8, L9, L9a drawn; L8a, L8b in words; L18 for this form | `611c9c8b84bd5c1c61470a8b9c97fc46086a307b9493596d8d376d19bfd25702` |
| `L10-L11-r2.png` | L10 (phone, dark, 3.1×, web), L11 | `6120a78fb280a5ae078e8f3f145fe052095a11c66aae76233cbd8a08c465d906` |
| `L11a-r2.png` | L11a; L18 for this screen | `9f81dac3fafc65c2d991ecb5b0899341a314b032ed21bd5ce93c245f9f5dbfb7` |
| `L17-r2.png` | L17: group page, bill page, People, Balances, person's page | `f30f44bf2d42970206a536de4639e9ebdf3834df63568bc658c376df3062573e` |
| `L18-r2.png` | L18: bill rows today and with the new rule | `c4a389d9b932ebc87a7a02fc1cd42cd689836514752b6acec508b3692e0bb430` |

**Why visual r2 and not r1:** visual r1 is pinned to spec r1 and already published, so I left it and its hash file untouched. Visual r2 replaces all six boards. `QS-r1.png` is now `L11a-r2.png`.

**What changed from visual r1:**

- New row IDs on the boards: L8a, L8b, L9a, L11a.
- L17: People row amounts follow the one-line rule. Two new columns for the group's Balances screen.
- L18: the stacked bill row is drawn as the rule, for iPhone at 3.1× and Android at font size 2.0.
- L11a: an Android column at font size 2.0.
- L11: the Subtotal field is wide enough for its amount (edit 6).
- Digit counts corrected (edit 7).
- A yellow outline marks every place where a new or proposed rule takes effect.

**Not drawn, and why:**

- **L8a (edit a saved payment), L8b (Pay via UPI):** the same field and the same message place as L8. Described on the L8 board.
- **L20 web for L3, L8, L17:** the same forms in a wider window with the message in the same place. Checked by a web screenshot at build. L10 has a web column.
- **Bill page, person's page and People at the largest text:** checked by one iPhone and one Android screenshot at build (decision 2). These cannot exist before the build, because today's limit is 1,000,000.
- **Settle up plan rows:** the amount is small text on its own line under the name, so it has room.

## Edits for r3

1. **Bill rows at large text (L18, What, Accessibility). Decision 1.** Write the rule: at large text the amount moves under the bill name, on one line, and shrinks only if it is still too wide. The bill name keeps its two-line rule. The "paid" line wraps so its amount is not cut. **Proposed start: from 1.3×**, the step #748 uses for its moves; below that the row stays as on L17. Please confirm or change the step.
2. **People row amounts (L17). Decision 2.** The amount stays on one line and shrinks only if it is wider than its space. It never wraps. Add the build gate: one iPhone and one Android screenshot at the largest text with 99,999,999, for the bill page, the person's page and People.
3. **The two totals on the group's Balances screen (L17). New, proposed.** Give them the same one-line rule. Each total has half the width and no one-line rule today. In the drawing even a total of 99,999,999 is a few points wider than its half (154 of 150 at 390 wide, 141 of 135 at 360), and a longer total can break in the middle of the number. The exact widths depend on the phone's font; the rule makes it safe either way.
4. **Accessibility line.** Replace "Large numbers in rows and balances must wrap or shrink, not clip, at the largest text size" with: "A saved amount stays on one line and shrinks to fit. It is never cut and never broken inside the number." This matches decisions 1 and 2.
5. **Out of scope. Decision 3.** Widen the line about the typed amount to cover today's bill form, the payment form and the quick split screen: the typed amount grows with the text setting and does not shrink. Today's behaviour.
6. **#329's Subtotal and Tax fields (L11). New, proposed.** #329 draws these fields 112 wide, enough for 7 digits, which is all today's limit allows. With the new limit an 8-digit amount is wider and its currency sign was cut on visual r1. Rule: the field grows to fit its amount. #329's approved pictures stay true, because none of them has an amount that long.
7. **Digit counts. My miss on visual r1.** 99,999,999 has 8 digits, not 9. I counted it as 9 on visual r1, and decisions 2 and 3 repeat that. In r3 please name the number instead of counting: "with 99,999,999" for the build gate, and "one 10-digit total, for example ₫1,249,999,998" in L17 and in the test numbers.
8. **Mockup cells.** Fill them from the table above. L8a and L8b point to the L8 board. L20 reads "L10 web on the L10 board; L3, L8, L17 by web screenshot at build".
9. **Design approval section.** Replace "Boards to come" with the six boards and `visual-r2.sha256`.

## Not flagged

- The Settle screen shows one converted amount and one Record button when a person owes in two or more currencies. That is intended (owner decision, 17 Dec 2026).

## Not checked

- Anything on a real phone: real dark mode, a screen reader, and where a phone breaks a long number. The boards are drawings from the code at main `07ccec4`, not screenshots.
- The live issue body against `spec-r2.md`.
- The US dollar values in r2 (from the app's exchange rate table, per Product).
- Activity rows.
- The web layout, beyond seeing that both forms sit in the app's fixed-width web container.
- Whether an 8-digit typed amount fits the payment form's field at 3.1×. The board shows 100,000,000, which does not.
