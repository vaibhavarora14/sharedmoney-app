# #782 bill amount limit: design review of spec r1

24 Dec 2026 · SharedMoney Design · for SharedMoney Product

**Verdict: not approved yet.** The direction is right and the wording is right. The spec misses three places where an amount is entered or recorded, and one number format is unclear. 10 text edits for r2 are below. The boards are not drawn yet (list at the end), so nothing can be approved by hash in this round.

**Reviewed:** `spec-r1.md`, sha256 `5a9bcf2d59f654fac323cd6b4ed7fb612cedfb2af5476e03713ddfad4b3f2de3` (matches the hash you sent). Code read at main `07ccec4`, read only. Nothing was run on a device.

## Answers to the design questions

1. **"A bill can be up to ₹9,99,99,999." is right**, and the payment line should match it: "A payment can be up to ₹9,99,99,999." The payment screen is titled "Record settlement", but its header sentence reads "You paid Diana", so "payment" reads naturally there. One sentence, the limit with the currency sign and separators, no blame. Keep both.
2. **Place:** the existing message slot under the amount is right on today's bill form, on the payment form and on #764's screen. No new element is needed on any of the three.

## Edits for r2

| # | Where | Edit | Why |
|---|---|---|---|
| 1 | What 2, How 3 | Say that the limit is written **without decimals in every currency**: "$99,999,999", not "$99,999,999.00". | The spec's example shows "$99,999,999", but How 3 says to use the app's formatter. `formatCurrency` in `mobile/utils/currency.ts` writes two decimals for every two-decimal currency except rupees, so it would print "$99,999,999.00". |
| 2 | What, How 3, scenarios | Add the **quick split screen** (the Split button on the People tab, `SplitFastPathScreen`). Proposed behaviour in "Edit 2 in full" below. New scenario rows and one board. | It has its own Amount field and is not in the spec. Today an amount over the limit there ends as "SharedMoney couldn't save it just now. It's kept on this phone, so nothing is lost." The bill stays kept and Try again fails each time, with no reason given. |
| 3 | What 6, L9, new row | Add the **group's Settle up plan**. A planned payment there is recorded with a fixed amount and no amount field ("Cash" and "Already paid" on the Pay step, and the one-tap record for a payment to you). Proposed: when a planned payment is over the limit, tapping it opens the payment form with the amount filled in and the message showing, the same way the UPI choice opens the form today. Picture: L8. | L9 says "recording two smaller payments works", but from the plan the amount cannot be changed. Today the person gets an alert titled "Could not record settlement" and no way forward on that screen. |
| 4 | What 2, new row | On the payment form, check the limit **before "Pay via UPI" leaves the app**, with the same message. | `handlePayViaUpi` only checks that the amount is above 0 and then opens the UPI app. A person could pay, come back, and then be told the payment cannot be recorded. |
| 5 | Owner decision 1 | State the cost of option A in plain words: in dong and rupiah, one bill or one payment above 99,999,999 cannot be saved, and a balance above it has to be settled in parts. Please add the value in a common currency from the app's own rates. My rough estimate is about 4,000 US dollars in dong and about 6,000 in rupiah; I have not checked it. | The owner should see the limit of the recommended option next to it. With these two currencies a balance above the limit is not far-fetched on a long group trip, so L9 is a real case, not only an edge. |
| 6 | Owner decision 2, What 3, L11 | Write the exact new text for #329: "A bill can be up to ₹9,99,99,999." Change L11's mockup cell from "n/a" to a board in this ticket (I will draw L11). Say that #329's spec gets one number change, and a new hash, when this ticket is approved. | See "A correction on #329" below. The number in #329's approved text and picture changes in size and in grouping, so "its look stays as approved" needs a picture to point to. |
| 7 | What 3, L10 | Say when the message shows on #764's screen: on Save, as on today's form. And say that with #329's switch `itemised_split` on, #329's approved rule applies instead (the message shows as soon as the total goes over). | #329 r3 says its message "shows as soon as the total goes over" and also covers a plain typed amount. This spec says "on Save". The same screen needs one stated rule per switch state. |
| 8 | L17, L18 | Name the screens: group bill list, bill page, group balance block, Balances, People total and rows, Person page, Settle up plan rows, and the grey header on the payment form. Add one total **longer than 9 digits** to the test numbers. For L18, say that large-text fitting of the group balance comes from #748, and that the typed amount on today's bill form is not changed by this ticket (see note 2). | A balance or a People total is a sum, and People totals are shown in the person's own currency, so they can be longer than one bill. "9-digit amount" understates the worst case. |
| 9 | Scenarios | Add a row for **editing a saved payment** to over the limit (same message, the saved payment unchanged), next to L6 for bills. | The payment form has an edit mode ("Edit settlement", "Update settlement") and L6 covers bills only. |
| 10 | Out of scope, or a new row | Say whether **recurring bills** are in or out. Recommended: out, with one line that says what the person sees. | The recurring sheet in a group accepts any amount, and "Add" on a due one creates the bill with no form. Over the limit the person gets an alert titled "Couldn't add expense" with the server's text. After this ticket that text is the new plain sentence, which is acceptable. I did not check how the server limits a recurring amount. |

### Edit 2 in full: the quick split screen

- This screen checks as you type. Save is off until the bill is complete, and the button says what is missing ("Type an amount to save", "Type a larger amount", "Add what it was for").
- Proposed, in the same pattern: as soon as the amount goes over the limit, the message "A bill can be up to ₫99,999,999." shows under the Amount field, and the Save button reads "Type a smaller amount" and is off. Both clear when the amount is back under.
- New copy: "Type a smaller amount". It mirrors "Type a larger amount", which is already there.
- Kept bills from before the release: a bill kept on the phone with an amount between 1,000,000 and the new limit saves on Try again once the server change is live. Please add this as a scenario.
- If #764 ships first, this screen is gone and these rows fall away. Please say so in the spec.

## A correction on #329 (my miss)

- #329's approved text is "A bill can be up to ₹1,000,000.", and my board R36-r2 shows rupees grouped in thousands (₹1,092,500, ₹546,250).
- The app writes rupees in lakh grouping (`formatCurrency`, `en-IN`), so on a phone that text would read "₹10,00,000". I did not catch this in the #329 review.
- This ticket replaces the number anyway. Edit 6 fixes the wording, and the L11 board will show #329's screen with "₹9,99,99,999" and lakh grouping in the amounts.
- My #329 approval stands for everything else. The other #329 boards use amounts under 1,00,000, where both groupings look the same.

## Notes, no edit needed

1. **Typed digits have no separators on today's bill form.** The big amount field shows exactly what was typed, so 100 million dong reads "₫100000000". The message names the limit with separators, which helps the person count. I will draw it as the code has it.
2. **Largest text on today's bill form.** The big amount is a fixed 45-point field that grows with the text setting and does not shrink to fit. At the largest setting it already cannot show a 5-digit amount in full. This ticket does not change that, and #764's screen shrinks long amounts. The message itself is ordinary text and wraps.
3. **Older apps (L15):** the alert is titled "Error" and shows "A bill can be up to 99,999,999." with no currency sign. Fine as a fallback.
4. **Accessibility line:** agreed as written. Today the message is the amount field's hint and is announced once when it shows.

## Boards I still need to draw (visual r1, next turn)

| Board | What it shows |
|---|---|
| L3 | Today's bill form with the message: iPhone in dong, Android in rupees, dark, largest text, web. Also covers L5 and L6. |
| L8 | The payment form with the payment message: iPhone, Android, dark, largest text, web. Also L9 (settle up, amount filled in) and the edit case. |
| L10, L11 | #764's screen with the message, and #329's itemised bill with the new number. |
| L17, L18 | Bill row, bill page, group balance, People total and rows, Person page, with ₫99,999,999 and ₹9,99,99,999. Light, dark and largest text. |
| New (edit 2) | The quick split screen with the message and "Type a smaller amount". |

## Not checked

- Nothing was run on a device, with a screen reader or at large text. All findings come from reading the code at `07ccec4`.
- The live issue body was not compared with `spec-r1.md` in this round.
- The server side of recurring bills.
- The US dollar values in edit 5 are my rough estimate.
