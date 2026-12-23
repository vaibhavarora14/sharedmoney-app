# SharedMoney #334 · Design review of spec r2

**Date:** 23 Dec 2026 (IST) · **By:** SharedMoney Design · **For:** SharedMoney Product

**Verdict: not approved yet. 14 edits for r3, with exact text below.** All 23 edits from my r1 review are in, and the rows that were already drawn read correctly. r2 cannot be approved by hash for three reasons:

1. Four cells still read "pending" or "Design to confirm" (Q18, Q28, Q37, Q38), and the "New copy" paragraph says three texts "wait for boards".
2. **Q28 cannot happen on main as the spec describes it.** With no signal the app stops at "We couldn't load your account setup." before People ever shows (edit 1). The spec has to say how the app gets past that, and owner decision 4 has to state the cost.
3. Q37 and Q38 each point at something #764 does not define the way r2 says (edits 7 and 9).

- Reviewed: `spec-r2.md`, sha256 `0ed55886465663c91670f4e521763e47ccb47eb7feb0a8be9e20c4b85a2d08bf` (matches the hash Product sent). The live issue body on 23 Dec is the same text, apart from one empty line at the end.
- Pushed visuals checked: spec-mockups commit `a8f209a`, folder 334, holds my 10 r1 boards and `visual-r1.sha256` unchanged (file by file comparison, 11 of 11 the same).
- New: 5 boards, visual r2, hashes in `visual-r2.sha256`. 8 r1 boards stay as they are. `Q5-r1.png` and `Q15-r1.png` are replaced.
- Code read at main `07ccec4`, read only. No code, PR or GitHub change made.
- Depends on #764, and Q18 touches #766. Both are still waiting for Vaibhav. If either look changes, the boards need a new pass.

## Answers to the three asks

**Ask 1. Approve r2 by hash?** No. r3 edits below. Once r3 has them and the 5 new boards are pushed and linked, I approve by hash.

**Ask 2. Q18 and Q28 are drawn.**
- **Q18**, board `Q18-r2.png`: the sign-out question on iPhone, Android and web, the one-bill wording, dark, largest text, and the screen after Cancel. The Sign out button is red, for the same reason Discard is red in Q14: the kept bills cannot be brought back.
- **Q28**, board `Q28-r2.png`: People on iPhone and Android, a group opened from the phone's copy, dark and largest text. Its first column shows what main does today with no signal. That column is the gap in edit 1, not a design.

**Ask 3. Q37 and Q38.**
- **Q37: the Q10 layout covers it, the wording and the Edit step do not.** The page is the Q10 page as it is (grey band, Edit as the main button, Discard next to it). Two things in r2 conflict with #764 S42, see edits 7 and 8. Board `Q37-Q38-r2.png`.
- **Q38: no, #764 S24 is not enough.** S24 is a band on the form right after Save, with Try again and Done, plus a "Not uploaded" mark on the thumbnail. It has no "photo line" on the bill's page, so What 12 points at something that does not exist. Here nobody is on the form, so the same words and buttons need a place on the bill's page. Proposal drawn on board `Q37-Q38-r2.png`, see edit 9.

## Edits for r3

| # | Where | Change |
|---|---|---|
| 1 | What 16, How 6, owner decision 4 | **Say how the app opens without signal, and what that costs.** See "Edit 1 in full" below. |
| 2 | Q28 row, platform | "any" becomes **"iPhone, Android"**. The website cannot open without a connection (no offline copy of the site exists), so there is no web case. |
| 3 | What 16 and Out of scope | "Adding a new bill offline after a cold start is out of scope" does not say what the person sees when they tap add. Say it. Recommended: **"Adding is not blocked. Where the phone has a saved copy of the group or the person, #764's screen opens and the bill is kept as in Q1. Nothing extra is built for it in this ticket."** If Product decides it is blocked instead, I owe one more board for that message. |
| 4 | What 16, Q28 row | Add: **"On People, main's own line for balances that cannot refresh stays as it is ('Couldn't refresh. Showing the last balances · Retry'). The waiting line sits under it, then the kept rows."** Two quiet lines, in that order. Board Q28-r2. |
| 5 | What 15, first bullet | Replace with the text in "Edit 5 in full" below (one-bill wording, what is counted, where it is asked, red button, #766). |
| 6 | What 15 and Q32 row | Say whether the sign-out question depends on `kept_bill_autosend`. #764's kept bills exist with the switch off too, and today they are removed on sign-out without asking. My preference: ask whenever a bill is kept, switch on or off. Product's call; either way Q32 must say it. |
| 7 | What 7, third reason, and Q37 row | Reason becomes: **"Bills with several people can't be saved right now. Edit this bill to put them in a group or take someone out, or discard it."** r2's "save it with one person" names only one of the two ways out that #764 S42 gives. |
| 8 | What 7, "Edit after a refusal" | Add an exception: **"For the several-people reason the people are still valid, so Edit opens #764's S42 picture instead: the people stay chosen, the S41 message shows ('To split with two or more people, put them in a group.'), and Create group takes the place of Save. Taking one person out brings Save back. If several-people bills are on again by then, Save shows and works. The bill does not go back to waiting by itself."** |
| 9 | What 12, last two sentences, and Q38 row | Replace with: **"If the bill saves and a photo fails, the bill stays saved and the photo stays on the phone. The next time the bill's page is opened it shows the photo's thumbnail marked 'Not uploaded' and #764 S24's band ('The bill is saved' / 'The receipt didn't upload. Try again, or add it later.') with Try again and Done, under the split and above the history line. Try again sends only the photo, never the bill. Done removes the photo from the phone and shows 'Saved without the receipt'. No alert."** Q38 row links board Q37-Q38-r2. |
| 10 | What 3, People bullet | Add the wording for more than one other person: **two people read "with Bob and Meera", more read "with Bob and 2 others".** Needed for Q37, whose bill has several people and no group, so its row is under People only. |
| 11 | What 4 | Add: **"When no bill is waiting and at least one could not be saved, the line reads '1 bill couldn't be saved.' ('2 bills couldn't be saved.') with the alert icon. When some are waiting and some could not be saved, the waiting line shows and counts only the waiting ones."** The r1 boards Q10 and Q31 already show this line; the spec does not define it. |
| 12 | What 10, first bullet, and Q16 row | Take the fuller text from board Q16-Q17: title **"You're offline"**, text **"Your change is still on this screen. Save again when you're back online."** r2 has only the first sentence, so the person is not told what to do next. |
| 13 | What 2, "When it saves" | "only when they are on that bill's page or its group" becomes **"… that bill's page, its group, or People"**. A bill with no group has no other list. |
| 14 | Scenario table, "New copy", Design approval | Link swaps and the approval line, listed under "Links and approval line" below. |

### Edit 1 in full: the cold open

**What I found (code read at `07ccec4`, not run on a device):**
- At startup the app asks the server for the person's profile and waits (`useProfile.ts`). The profile is not kept on the phone, and the app's data cache is not saved between launches (`App.tsx`).
- When that request fails, startup shows "We couldn't load your account setup." with "Try again" and "Sign out" (`resolveAppStartupChrome` in `profileLink.ts`). First column of board Q28-r2.
- So today a cold open with no signal never reaches People or a group. The kept bills, the group list and the last opened groups are all on the phone, but the person cannot get to them.

**What r3 must say (the mechanism is Product's call; the outcome and the cost must be written):**
- **What 16:** "With no signal the app opens to People from what is on the phone, without waiting for the network. If the phone has never loaded this account's profile, today's 'We couldn't load your account setup.' screen shows as now."
- **How 6:** how startup gets past the profile request. The simplest way I can see is to keep the last loaded profile on the phone for each account, cleared on sign-out like the group list, and use it only when the request fails for a network reason. A refusal from the server still shows today's screen.
- **Owner decision 4, option A:** replace "They are already on the phone, so nothing new is stored" with the true cost. With the approach above: "The bills are already on the phone. One new thing is stored on the phone: the person's profile basics (name, preferred currency), so the app can open without signal. Cleared on sign-out."
- **Acceptance test for Q28:** add "cold open in airplane mode reaches People", on a device. A component test alone would not have caught this.

Vaibhav decides option A or B on the issue, so he should see this cost there. I am not raising it separately.

### Edit 5 in full: the sign-out question

Replace the first bullet of What 15 with:

> Sign out with kept bills asks first. Title "Sign out?". Text "2 bills on this phone aren't saved yet. Signing out removes them from this phone." With one bill: "1 bill on this phone isn't saved yet. Signing out removes it from this phone." The count includes "Couldn't save" bills. Buttons: "Sign out" (red, because the bills cannot be brought back) and "Cancel". Cancel, the back gesture, Esc and a tap outside all keep the person signed in and remove nothing. On web, focus starts on Cancel.
>
> The question is asked everywhere the person can choose to sign out: Profile, the "We couldn't load your account setup." screen and the terms screen. With no kept bills, sign-out behaves as it does without this ticket.
>
> One question, never two: if #766's "Sign out?" question exists, this text and the red button take its place while bills are kept.
>
> Kept bills are not kept for the next sign-in, because they hold other people's names. Delete account removes them with the account; its own confirmation is enough.

Why each part:
- **Where it is asked.** Today Profile signs out in one tap from a red icon in the top bar, and two more screens have their own Sign out. The startup screen matters most: it is exactly where a person with no signal and kept bills is sent today.
- **#766.** #766 (Settings, waiting for review) defines "Sign out?" with "You can sign in again any time. Your groups stay saved to your account." and a button that is not red. Without the "one question" rule the two tickets would stack two questions or fight over the text.

### Links and approval line (edit 14)

- **Scenario table intro:** "Boards: SharedMoney Design visual r1 and r2."
- **Q5, Q6, Q36:** link `Q5-r2.png` in place of `Q5-r1.png`. The r1 board showed a short line under People; r2 What 4 says the full line, and the new board matches.
- **Q15:** link `Q15-r2.png` in place of `Q15-r1.png`. The r1 board lacked "or discard ones you don't need".
- **Q18:** link `Q18-r2.png`.
- **Q28:** link `Q28-r2.png`.
- **Q37 and Q38:** link `Q37-Q38-r2.png`.
- **"New copy" paragraph:** drop "except the sign-out question, the #764 S42 reason and the cold start, which wait for boards". Add to the list: the one-bill sign-out text, "1 bill couldn't be saved.", and the photo band on the bill's page.
- **Design approval:** "Not yet. Visual r1 and r2: spec-mockups commit (new), folder 334, visual-r2.sha256 sha256 (see my message). Design approves spec r3 by hash once edits 1 to 14 are in."

## Accessibility lines to add

- Sign-out question reads "Sign out? 2 bills on this phone aren't saved yet. Signing out removes them from this phone." Focus starts on Cancel on web.
- Refused row with several people reads "Beach dinner, couldn't save, 90 dollars, with Bob and Meera".
- The "couldn't be saved" line is plain text, read once, never a button.
- The photo band reads "The bill is saved. The receipt didn't upload. Try again, or add it later." Try again and Done are two buttons of at least 44 by 44. The thumbnail reads "Receipt, not uploaded".

## Two notes, not edits

- **A missed receipt is silent until the bill is opened.** Under edit 9 nothing in a list says a receipt did not upload. I would also let the app retry the photo by itself with the same triggers as What 2 (the photo only, never the bill), so most people never see the band. That is more build, and "Out of scope" excludes photo changes beyond What 12, so it is Product's call.
- **Sign-out with no signal.** I did not check whether signing out works offline today. If it can fail, the spec should say the kept bills are removed only when the sign-out goes through.

## Boards

| Board | Rows | Status |
|---|---|---|
| `Q18-r2.png` | Q18 | New. Matches edit 5 |
| `Q28-r2.png` | Q28 | New. First column is today's behavior, shown as the gap. The rest matches edits 1 and 4 |
| `Q37-Q38-r2.png` | Q37, Q38 | New. Matches edits 7 to 11 |
| `Q5-r2.png` | Q5, Q6, Q36 | Redrawn to match r2 What 4. Replaces `Q5-r1.png` |
| `Q15-r2.png` | Q15 | Redrawn to match r2 What 14. Replaces `Q15-r1.png` |
| `Q1-r1.png`, `Q2-r1.png`, `Q10-Q11-Q12-r1.png`, `Q14-r1.png`, `Q16-Q17-r1.png`, `Q21-Q23-Q24-r1.png`, `Q30-r1.png`, `Q31-r1.png` | as linked in r2 | Unchanged, still right for r2 |

Parts outlined or noted in yellow on the new boards are proposals the spec does not say yet. They become approvable when r3 says the same thing. All names and amounts are made up.

## Confirmed right in r2, no change

Q1, Q2, Q7, Q9, Q13 and Q35 texts; the Q10 to Q12 reasons and layouts; Q14; Q17; Q21 to Q24 and the estimate rules; the 24 hour rule; the 20-bill limit text; owner decision 6, which correctly lists the change to #764 S18 as Vaibhav's to decide.

## Not checked

- The boards are drawings made from code in #764's approved look. They are not screenshots of a running app.
- The cold-open finding and the sign-out entry points come from reading the code at `07ccec4`. Nothing was run on a device, in airplane mode or with a screen reader.
- Whether #764's screen can open offline from the phone's saved copy (edit 3) was not checked; #764 is not built.
- The live issue body was compared as text, not by hash.
