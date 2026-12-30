# Latest sign-in choice across tabs and app processes · Design review

SharedMoney Design approved reviewed spec r5 for #818 on 31 December 2026. The review covers all 28 scenarios: A1, A2, B1–B3, C1–C4, D1–D3, D4a–D4c, D5(i)/(ii), D5(iii), E1, E2(a), E2(a) guest, E2(b)/(c), E2(d), E2(e), E3, E4, F, G and H.

No visual set is attached. The change adds no screens, wording, buttons or recovery steps, and it reuses every existing screen unchanged.

What Design checked for the person using the app:

- The latest choice wins. A late, earlier sign-in, return or refresh never replaces a newer account switch or sign-out.
- Damaged or mismatched session records never delete anything. The person sees the existing sign-in entry. "Try it without an account" brings back the same guest, but only in that case or when no record exists. After a deliberate sign-out, it starts a new guest as it does today.
- A sign-in in progress never signs the current person out. Their session keeps refreshing while the sign-in runs. If they cancel, they stay on the same screen with the same account or guest data. If the sign-in completes, only the chosen account remains.
- A cached profile name is shown only for the account it belongs to. Otherwise the shell shows "Your Profile".

These are spec-level checks against synthetic scenarios. Running screens on web, iOS and Android still need a visual parity check after implementation (scenario H).
