# #334 · final frame map for visual r5 (phone first)

30 December 2026 · SharedMoney Design · for the Design approval of the r7 draft

- **Draft:** `phone-first-r7-draft.md`, SHA-256 `7f5488a6011bb18eceedd041742b79d86ba2df58921bb8be6a0757288c456532`
- **Screens compared:** People, Groups, the group page, Settings and sign-in as on main `19afd5f`; #764 as approved (issue body SHA-256 `1af94c92…7b4b`, visual r2); #766 as approved (issue body SHA-256 `7f2fe882…3f56`)
- **Boards:** four PNG files, 120 phone frames (74 iPhone at 390 points wide, 46 Android at 360; 12 of them dark). Made-up names and amounts. Drawings from code, not screenshots.
- **Replaces:** visual r4 (115 frames). The r4 and r3 files stay in the folder unchanged.
- **Yellow marks:** none. No outline and no yellow note on any board.
- **Board hashes:** in `SHA256SUMS` and in `design-review-r7-30dec.md`.

## 1. Scenario groups and platforms

| Group | What it covers | iPhone frames | Android frames | Dark frames |
|---|---|---|---|---|
| A1 | Last-updated line | A-01, A-03, A-04a, A-05, A-07, A-08 | A-02, A-04, A-06 | A-04a, A-08 |
| A2 | Empty group, group not loaded, no groups, no People data | A-09, A-10, A-12, A-13, A-15, A-16a | A-11, A-14, A-16 | A-12 |
| A3 | Actions that need the server | A-17, A-19, A-20 | A-18, A-19a, A-21, A-22 | A-22 |
| B1 | Offline editor and receipts | B-01, B-03, B-04, B-05a | B-02, B-05 | B-03 |
| B2 | Kept bill, the group list, People and Groups | B-06, B-07, B-09, B-11 to B-13, B-13a | B-08, B-10, B-14 | B-11 |
| B3 | 20-bill limit and storage failure | B-15, B-17, B-20 | B-16, B-18, B-19 | B-19 |
| B4 | Edit or discard a never-sent bill | B-21, B-23, B-24, B-26 | B-22, B-25 | — |
| C1 | Sending, oldest first | C-01, C-03 | C-02, C-04 | — |
| C2 | Saved, one notice per bill | C-05, C-07, C-08a | C-06, C-08 | — |
| C3 | Not known whether it saved | C-09, C-11, C-11a, C-12, C-12a, C-13 | C-10, C-11b, C-12b, C-14 | C-11 |
| C4 | Retries and the 24-hour stop | C-15, C-17, C-18, C-21 | C-16, C-19, C-20, C-22 | C-20 |
| D1 | Group changed, review in the editor | D-01, D-03, D-03a, D-03c, D-04, D-06, D-08 | D-02, D-03b, D-05, D-09 | — |
| D2 | Group unavailable | D-10, D-12, D-13, D-15 to D-17, D-17a | D-11, D-14, D-17b, D-17c | D-12, D-17c |
| D3 | Session expiry and account switch | D-18, D-19a, D-20, D-20a, D-20b | D-19 | — |
| D4 | Sign-out warning | D-21, D-22, D-24a, D-24c, D-24d, D-24e, D-24g | D-23, D-24, D-24b, D-24f, D-24h | D-24 |

All 15 groups have at least one iPhone and one Android frame. Dark is drawn once for each new kind of page, band or row. B4, C1, C2, D1 and D3 have no dark frame: they reuse r4, #764, #766 or main layouts with new words only. Secondary states inside a group are drawn on one phone only; the layout is the same on the other.

## 2. Android states asked for by name

| State | Frames |
|---|---|
| Phone clock set to 24-hour (the time line follows the phone) | A-02 People, A-04 Groups, A-06 group page |
| Sending stopped after 24 hours | C-19 light, C-20 dark |
| Still not known after 24 hours (locks stay) | C-22 |

## 3. The four lines r7 added, and where each is drawn

| Line | What r7 now says | Frames |
|---|---|---|
| D1 · flag words in the editor | The person’s row reads “No longer in [group]”. Above the currency picker: “[Group] now uses [currency]. Check the currency and the amount.” The person must choose the currency again and the amount must be valid. Opening the picker alone does not count. | D-04, D-05 (person’s row); D-03a, D-03b (currency); D-03c (after choosing) |
| D2 · several bills | “3 bills for this group are on this phone.” with the real number. Check again only. Two or more cannot be discarded, one by one or together, and keep their places in the 20 until access returns or sign-out is confirmed. | D-17a, D-17b |
| D3 · expiry against #764 S29 | With #334 on, expiry hides the editor for group and no-group bills and shows main’s sign-in page and alert in place of S29’s band. Expiry is not an explicit sign-out. Bills come back only for the same account: group bills in their group, a no-group bill on #764’s card. | D-18, D-19, D-19a (expiry); D-20 (another account); D-20a (group bills back); D-20b (no-group bill back) |
| D4 · one-bill and both-case wording | One bill: “It is being sent now and may already be in its group.” or “It may already have been saved.” One being sent and another not known: both plural sentences, sending first. | D-24c (one bill, neither); D-24e (one bill, being sent); D-24f (one bill, not known); D-24g, D-24h (both sentences) |

## 4. The 12 points of the r5 review, and where r7 is drawn

| Point | What r7 says | Frames |
|---|---|---|
| 1 · #764 People card | Group bills show no card on People, also after sign-in. A bill with no group keeps #764’s card. | B-13 (no card), B-13a (no-group bill, #764’s card), D-20a (after sign-in the group bills are back in their group), D-20b (after sign-in the no-group bill is back on #764’s card) |
| 2 · A1 | Line shows only while offline or after a failed refresh, under the status line or under the group header, phone’s own clock. | A-01 to A-08, A-04a |
| 3 · A2 | No button on either group message. No People data keeps “Couldn’t load balances · Retry”. | A-09 to A-16, A-16a |
| 4 · A3 | “Connect to continue”. New group and Settle up off everywhere offline. In the group menu only People opens. | A-17 to A-22, A-19a; grey buttons also on A-01 to A-08 and B-09 to B-14, B-26 |
| 5 · B1 | The draft’s receipt sentence. Add another off. Save off until the receipt is taken off. | B-04, B-05, B-05a |
| 6 · B2 | Oldest first, each bill counted once, one-bill and several-bill sentences. | B-09 to B-12 |
| 7 · C2 | One #764 notice per newly saved bill, in sequence. | C-05 to C-08, C-08a |
| 8 · C1, C3, C4 | A check holds its turn only while it runs. Try again off during the check. “Already saved” once. The draft’s words for retry, the 24-hour stop and unknown. | C-03, C-04, C-09 to C-22, C-11a, C-11b, C-12a, C-12b |
| 9 · D1 | Row says “Couldn’t save”, three reason sentences, the flag words in the editor, Save off until the flagged choice is fixed, currency chosen again after a currency change. | D-01 to D-06, D-03a, D-03b, D-03c, D-08, D-09. D-07 retired. |
| 10 · D2 | One locked “Group unavailable” row per affected group on Groups, no count. Several bills: the draft’s sentence, Check again only, no discard. | D-10 to D-17, D-17a, D-17b, D-17c |
| 11 · D3 | Expiry hides the editor for every bill and asks for sign-in. The previous account’s bills stay protected, with no 24-hour expiry. | D-18, D-19, D-19a, D-20, D-20a, D-20b |
| 12 · D4 | One #766 “Sign out?” prompt with the count sentence, the in-flight sentence and the uncertain sentence, in one-bill and several-bill forms, both when both apply. None pending keeps #766 unchanged. | D-21 to D-24, D-24a to D-24h |

## 5. N1–N10 from the coverage review of 30 December

| Gap | What was missing in the live spec r4 | Now drawn in |
|---|---|---|
| N1 | “Connect to load this group” on the group page and in the picker | A-10 to A-14 |
| N2 | Last-refresh mark | A-01 to A-08, A-04a |
| N3 | The phone could not store the bill | B-17 to B-20, B-23 |
| N4 | Add receipt with no connection | B-01 to B-05, B-05a |
| N5 | Not known whether it saved, locks, “Already saved” | C-09 to C-14, C-11a, C-11b, C-12a, C-12b, C-21, C-22 |
| N6 | Group changed, review in the editor | D-01 to D-06, D-03a, D-03b, D-03c, D-08, D-09 |
| N7 | Lost access hides private details | D-10 to D-17, D-17a, D-17b, D-17c |
| N8 | Other actions off without a connection | A-17 to A-22, A-19a |
| N9 | Waiting and “Couldn’t save” rows in one list | B-09 to B-12 |
| N10 | Where waiting bills show | B-13 People and B-14 Groups show nothing added; B-13a and D-20b are the no-group bill on #764’s card; D-17 and D-17c are the one locked row |

## 6. What changed from visual r4

Compared picture by picture, and board by board. All 115 r4 frame numbers are kept with the same caption, phone and origin, so earlier references still point at the same state. Boards A, B and C are the same pictures as r4, pixel for pixel, except the one footer line (now r7 and visual r5, without the yellow-mark sentence).

| Change | Count | Frames |
|---|---|---|
| New | 5 | D-20b, D-24e, D-24f, D-24g, D-24h |
| Yellow outline taken off, picture otherwise the same (r7 now gives the words) | 6 | D-03a, D-03b, D-04, D-05, D-17a, D-17b |
| Same picture as r4 | 109 | all other frames |
| Notes under the frame reworded, picture the same or as above | 5 | D-03a, D-04, D-17a, D-18, D-20a |
| Retired, as in r4 | 1 | D-07. The number is not reused. |

5 new + 6 cleaned + 109 same = 120 frames. For what changed between r3 and r4, see `frame-map-r4.md`.

## 7. Every frame

### Board A · What the phone knows · `A-what-the-phone-knows-r5.png` · 25 frames

| Frame | Group | State | Phone | Origin | Since r4 |
|---|---|---|---|---|---|
| A-01 | A1 | People, saved copy | iPhone, 390 | New | Same |
| A-02 | A1 | People, 24-hour clock | Android, 360, phone set to 24-hour | New | Same |
| A-03 | A1 | Groups, saved copy | iPhone, 390 | New | Same |
| A-04 | A1 | Groups, saved copy | Android, 360, 24-hour | New | Same |
| A-04a | A1 | Groups, saved copy, dark | iPhone, 390, dark | New | Same |
| A-05 | A1 | Group page, saved copy | iPhone, 390 | New | Same |
| A-06 | A1 | Group page, saved copy | Android, 360, 24-hour | New | Same |
| A-07 | A1 | Time not known | iPhone, 390 | New | Same |
| A-08 | A1 | People, dark | iPhone, 390, dark | New | Same |
| A-09 | A2 | An empty group that is on the phone | iPhone, 390 | New | Same |
| A-10 | A2 | Group not fully on the phone | iPhone, 390 | New | Same |
| A-11 | A2 | Group not fully on the phone | Android, 360 | New | Same |
| A-12 | A2 | Group not fully on the phone, dark | iPhone, 390, dark | New | Same |
| A-13 | A2 | The same group in the picker | iPhone, 390 · #764 S4, one row changed | New | Same |
| A-14 | A2 | The same group in the picker | Android, 360 | New | Same |
| A-15 | A2 | No groups on the phone | iPhone, 390 | New | Same |
| A-16 | A2 | No groups on the phone | Android, 360 | New | Same |
| A-16a | A2 | No People data on the phone | iPhone, 390 | Main as today, unchanged | Same |
| A-17 | A3 | Group page, things that need the server | iPhone, 390 | New | Same |
| A-18 | A3 | Group page, things that need the server | Android, 360 | New | Same |
| A-19 | A3 | Group menu | iPhone, 390 | New | Same |
| A-19a | A3 | Group menu | Android, 360 | New | Same |
| A-20 | A3 | A saved bill is read only | iPhone, 390 | New | Same |
| A-21 | A3 | A saved bill is read only | Android, 360 | New | Same |
| A-22 | A3 | A saved bill is read only, dark | Android, 360, dark | New | Same |

### Board B · Enter and keep · `B-enter-and-keep-r5.png` · 28 frames

| Frame | Group | State | Phone | Origin | Since r4 |
|---|---|---|---|---|---|
| B-01 | B1 | Editor, no connection | iPhone, 390 | New | Same |
| B-02 | B1 | Editor, no connection | Android, 360 | New | Same |
| B-03 | B1 | Editor, no connection, dark | iPhone, 390, dark | New | Same |
| B-04 | B1 | A receipt is on the bill and the connection drops | iPhone, 390 | New | Same |
| B-05 | B1 | A receipt is on the bill and the connection drops | Android, 360 | New | Same |
| B-05a | B1 | The receipt was taken off | iPhone, 390 | New | Same |
| B-06 | B2 | Save tapped | iPhone, 390 | Re-cut of r4 Q1, edited | Same |
| B-07 | B2 | The bill’s page | iPhone, 390 | Re-cut of r4 Q1, unchanged | Same |
| B-08 | B2 | The bill’s page | Android, 360 | Re-cut of r4 Q1, unchanged | Same |
| B-09 | B2 | The group’s bills: waiting and “Couldn’t save” together | iPhone, 390 | New | Same |
| B-10 | B2 | The group’s bills | Android, 360 | New | Same |
| B-11 | B2 | The group’s bills, dark | iPhone, 390, dark | New | Same |
| B-12 | B2 | One bill waiting | iPhone, 390 | Re-cut of r4 Q5, time line added | Same |
| B-13 | B2 | People while three group bills wait | iPhone, 390 | New | Same |
| B-13a | B2 | A bill with no group stays #764’s | iPhone, 390 | #764 S18 card, unchanged | Same |
| B-14 | B2 | Groups while three bills wait | Android, 360 | New | Same |
| B-15 | B3 | The 21st bill | iPhone, 390 | Re-cut of r4 Q15, edited | Same |
| B-16 | B3 | The 21st bill | Android, 360 | Re-cut of r4 Q15, edited | Same |
| B-17 | B3 | The phone could not store the bill | iPhone, 390 | New | Same |
| B-18 | B3 | The phone could not store the bill | Android, 360 | New | Same |
| B-19 | B3 | The phone could not store the bill, dark | Android, 360, dark | New | Same |
| B-20 | B3 | Leaving that form | iPhone, 390 | #764 S19, unchanged | Same |
| B-21 | B4 | Edit a bill that was never sent | iPhone, 390 | Re-cut of r4 Q13, receipt line changed | Same |
| B-22 | B4 | Edit a bill that was never sent | Android, 360 | Re-cut of r4 Q13, new platform | Same |
| B-23 | B4 | The change could not be stored | iPhone, 390 | New | Same |
| B-24 | B4 | Discard asks first | iPhone, 390 | Re-cut of r4 Q14, unchanged | Same |
| B-25 | B4 | Discard asks first | Android, 360 | Re-cut of r4 Q14, unchanged | Same |
| B-26 | B4 | After Discard | iPhone, 390 | Re-cut of r4 Q14, list updated | Same |

### Board C · Send once · `C-send-once-r5.png` · 27 frames

| Frame | Group | State | Phone | Origin | Since r4 |
|---|---|---|---|---|---|
| C-01 | C1 | Sending | iPhone, 390 | Re-cut of r4 Q7, unchanged | Same |
| C-02 | C1 | Sending | Android, 360 | Re-cut of r4 Q7, new platform | Same |
| C-03 | C1 | One at a time, oldest first | iPhone, 390 | New | Same |
| C-04 | C1 | One at a time, oldest first | Android, 360 | New | Same |
| C-05 | C2 | Saved | iPhone, 390 | Re-cut of r4 Q2, unchanged | Same |
| C-06 | C2 | Saved | Android, 360 | Re-cut of r4 Q2, unchanged | Same |
| C-07 | C2 | The group after one bill saved | iPhone, 390 | Re-cut of r4 Q2, one bill still waiting | Same |
| C-08 | C2 | The group after one bill saved | Android, 360 | Re-cut of r4 Q2, new platform | Same |
| C-08a | C2 | The next bill saved: its own notice | iPhone, 390 | New | Same |
| C-09 | C3 | The answer was lost: a check is running | iPhone, 390 | New | Same |
| C-10 | C3 | The answer was lost: a check is running | Android, 360 | New | Same |
| C-11 | C3 | The answer was lost: a check is running, dark | iPhone, 390, dark | New | Same |
| C-11a | C3 | Between checks | iPhone, 390 | New | Same |
| C-11b | C3 | Between checks | Android, 360 | New | Same |
| C-12 | C3 | The same bill in the group’s list, check running | iPhone, 390 | New | Same |
| C-12a | C3 | The check ran out of time: the next bill goes | iPhone, 390 | New | Same |
| C-12b | C3 | The check ran out of time: the next bill goes | Android, 360 | New | Same |
| C-13 | C3 | It had saved | iPhone, 390 | New | Same |
| C-14 | C3 | It had saved | Android, 360 | New | Same |
| C-15 | C4 | A passing failure | iPhone, 390 | Re-cut of r4 Q9, unchanged | Same |
| C-16 | C4 | A passing failure | Android, 360 | Re-cut of r4 Q9, new platform | Same |
| C-17 | C4 | A blocked bill does not hold the others | iPhone, 390 | New | Same |
| C-18 | C4 | Stopped after 24 hours | iPhone, 390 | Re-cut of r4 Q12, unchanged | Same |
| C-19 | C4 | Stopped after 24 hours | Android, 360 | Re-cut of r4 Q12, new platform | Same |
| C-20 | C4 | Stopped after 24 hours, dark | Android, 360, dark | Re-cut of r4 Q12, new platform | Same |
| C-21 | C4 | Still not known after 24 hours | iPhone, 390 | New | Same |
| C-22 | C4 | Still not known after 24 hours | Android, 360 | New | Same |

### Board D · Recover and protect · `D-recover-and-protect-r5.png` · 40 frames

| Frame | Group | State | Phone | Origin | Since r4 |
|---|---|---|---|---|---|
| D-01 | D1 | Someone left the group | iPhone, 390 | r4 Q10 layout, new reason | Same |
| D-02 | D1 | Someone left the group | Android, 360 | r4 Q10 layout, new reason | Same |
| D-03 | D1 | The group’s currency changed | iPhone, 390 | r4 Q10 layout, new reason | Same |
| D-03a | D1 | Edit tapped: currency and amount to check | iPhone, 390 | New | Mark taken off |
| D-03b | D1 | Edit tapped: currency and amount to check | Android, 360 | New | Mark taken off |
| D-03c | D1 | After the person chose | iPhone, 390 | New | Same |
| D-04 | D1 | Edit tapped: review in #764’s editor | iPhone, 390 | New | Mark taken off |
| D-05 | D1 | Edit tapped: review in #764’s editor | Android, 360 | New | Mark taken off |
| D-06 | D1 | After the person fixes it | iPhone, 390 | New | Same |
| D-08 | D1 | Refused for good | iPhone, 390 | r4 Q10 layout, new reason | Same |
| D-09 | D1 | Refused for good | Android, 360 | r4 Q10 layout, new reason | Same |
| D-10 | D2 | The group page after access is lost | iPhone, 390 | New | Same |
| D-11 | D2 | The group page after access is lost | Android, 360 | New | Same |
| D-12 | D2 | The group page after access is lost, dark | iPhone, 390, dark | New | Same |
| D-13 | D2 | One never-sent bill of that group | iPhone, 390 | New | Same |
| D-14 | D2 | One never-sent bill of that group | Android, 360 | New | Same |
| D-15 | D2 | One bill that may have been sent | iPhone, 390 | New | Same |
| D-16 | D2 | Discard asks first | iPhone, 390 | New | Same |
| D-17 | D2 | How the person gets back: one locked row in Groups | iPhone, 390 · Groups | New | Same |
| D-17a | D2 | Several bills of that group | iPhone, 390 | New | Mark taken off |
| D-17b | D2 | Several bills of that group | Android, 360 | New | Mark taken off |
| D-17c | D2 | The locked row in Groups | Android, 360, dark | New | Same |
| D-18 | D3 | Session expired | iPhone, 390 | Main as today, unchanged | Same |
| D-19 | D3 | Session expired | Android, 360 | Main as today, unchanged | Same |
| D-19a | D3 | After OK: sign in | iPhone, 390 | Main as today, unchanged | Same |
| D-20 | D3 | Another account signs in | iPhone, 390 · Groups | New | Same |
| D-20a | D3 | The first account signs in again | iPhone, 390 | New | Same |
| D-20b | D3 | The first account signs in again: a bill with no group | iPhone, 390 | #764 S18 card, unchanged | New |
| D-21 | D4 | Sign out with bills kept | iPhone, 390 | #766 S16, words changed | Same |
| D-22 | D4 | One of them is being sent | iPhone, 390 | #766 S16, words changed | Same |
| D-23 | D4 | One of them is being sent | Android, 360 | #766 S16, words changed | Same |
| D-24 | D4 | One of them is being sent, dark | Android, 360, dark | #766 S16, words changed | Same |
| D-24a | D4 | An answer is not known | iPhone, 390 | #766 S16, words changed | Same |
| D-24b | D4 | An answer is not known | Android, 360 | #766 S16, words changed | Same |
| D-24c | D4 | One bill kept | iPhone, 390 | #766 S16, words changed | Same |
| D-24d | D4 | No bills kept | iPhone, 390 | #766 S16, unchanged | Same |
| D-24e | D4 | One bill kept, and it is being sent | iPhone, 390 | #766 S16, words changed | New |
| D-24f | D4 | One bill kept, answer not known | Android, 360 | #766 S16, words changed | New |
| D-24g | D4 | One being sent, another not known | iPhone, 390 | #766 S16, words changed | New |
| D-24h | D4 | One being sent, another not known | Android, 360 | #766 S16, words changed | New |
| D-07 | D1 | Retired, not drawn | — | — | Retired |

Board A also has one column without a phone: five rules that reuse existing screens (A1 saved data only for the active account; A2 existing sign-in, drawn at D-18; A3 Split still opens #764’s editor, and New group and Settle up are grey everywhere offline; A3 nothing queued for invitations, settlements or link tokens; A3 a server refusal keeps #764 S28 and never shows “Connect …”).

## 8. What happened to the frames of the live spec r4

| Live r4 frame | In visual r5 (phone first) | Frames |
|---|---|---|
| Q1 Save tapped | Edited: receipt line off with “Connect to add a receipt” | B-06 |
| Q1 bill page | Unchanged | B-07, B-08 |
| Q2 saved | Unchanged, plus the group with one bill still waiting, Android, and the next bill’s own notice | C-05 to C-08, C-08a |
| Q5 one bill waiting | Edited: time line, the draft’s sentence, grey Settle up | B-12 |
| Q7 sending | Unchanged, Android added | C-01, C-02 |
| Q9 words for a passing failure | Unchanged, Android added. The draft gives these words itself. | C-15, C-16 |
| Q10 layout | Kept, reasons replaced by the draft’s sentences | D-01, D-02, D-03, D-08, D-09 |
| Q12 stopped after 24 hours | Unchanged, Android light and dark added. The draft gives these words itself. | C-18, C-19, C-20 |
| Q13 edit a never-sent bill | Edited: receipt line, Android added | B-21, B-22 |
| Q14 discard | Unchanged; the list after Discard now has grey Settle up | B-24, B-25, B-26 |
| Q15 the 21st bill | Edited: the draft’s words | B-15, B-16 |
| Q18 sign out | Replaced by #766’s “Sign out?” prompt with the draft’s sentences | D-21 to D-24, D-24a to D-24h |
| Q16, Q17 edit or delete a saved bill offline | Retired: saved bills are read only offline | replaced by A-20 to A-22 |
| Q36 and the People rows of Q10 and Q28 | Retired: nothing about waiting group bills on People | replaced by B-13 |
| Q10, Q11 reasons that name the group | Withdrawn: lost access must not name the group | replaced by D-10 to D-17c |
| Web frames | Out of scope for phone first | none |

## 9. Frames of approved tickets and of main, used as they are

| Source | Used in |
|---|---|
| #764 S4 picker | A-13, A-14 (one row changed) |
| #764 S14 saved notice | C-05, C-06, C-08a |
| #764 S18 “Not saved yet” card on People | B-13a and D-20b, for a bill with no group only |
| #764 S18 discard question | B-24, B-25 |
| #764 S19 leaving a form | B-20 |
| #764 S23 receipt row | B-01 to B-05, B-05a (state changed) |
| #764 S28 refusal while online | Board A rule column |
| #764 S29 session expired band in the editor | Not used. r7 D3 says that with #334 on, main’s sign-in page and alert take its place (D-18, D-19). #764 is not edited. |
| #764 S42 several people, no group | Not used. D-07 retired. |
| #766 S16 “Sign out?” prompt on Settings | D-21 to D-24, D-24a to D-24c and D-24e to D-24h with the draft’s sentences; D-24d unchanged |
| Main: sign-in page and “Session Expired” alert | D-18, D-19, D-19a |
| Main: People with no saved data, “Couldn’t load balances · Retry” | A-16a |
