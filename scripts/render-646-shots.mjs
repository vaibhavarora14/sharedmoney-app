#!/usr/bin/env node
/**
 * Render the #646 before/after mobile shots as 390-wide PNGs from SVG
 * mockups. Mirrors the fixture-rendering approach used for PR #628 /
 * pr-shots/622-native. Fake people only (Ayaan, Meera, Rohan) and
 * example.com addresses — no real data.
 *
 * Usage: node scripts/render-646-shots.mjs
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const WIDTH = 390;

const COLOR = {
  bg: "#FFFFFF",
  appbar: "#FFFFFF",
  surface: "#F7F7F9",
  cardBorder: "#E3E3E6",
  primary: "#3F51B5",
  primaryContainer: "#E8EAF6",
  onSurface: "#1C1B1F",
  onSurfaceVariant: "#555962",
  error: "#B3261E",
  divider: "#E3E3E6",
  menuBg: "#FFFFFF",
  dialogShade: "rgba(0,0,0,0.35)",
};

function esc(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

function avatarCircle(x, y, initial, color = "#CFD8DC") {
  return `
    <circle cx="${x + 20}" cy="${y + 20}" r="20" fill="${color}" />
    <text x="${x + 20}" y="${y + 26}" text-anchor="middle"
      font-family="Inter, -apple-system, Helvetica, Arial" font-size="14"
      font-weight="600" fill="#1c1b1f">${esc(initial)}</text>
  `;
}

function appbar(title) {
  return `
    <rect x="0" y="0" width="${WIDTH}" height="56" fill="${COLOR.appbar}" />
    <text x="24" y="34" font-family="Inter, -apple-system, Helvetica, Arial"
      font-size="20" font-weight="700" fill="${COLOR.onSurface}">${esc(title)}</text>
    <line x1="0" y1="56" x2="${WIDTH}" y2="56" stroke="${COLOR.divider}" />
  `;
}

function memberRow({ x, y, initial, name, detail, showDots }) {
  return `
    ${avatarCircle(x, y, initial)}
    <text x="${x + 52}" y="${y + 20}" font-family="Inter, -apple-system, Helvetica, Arial"
      font-size="16" font-weight="600" fill="${COLOR.onSurface}">${esc(name)}</text>
    ${detail ? `
      <text x="${x + 52}" y="${y + 40}" font-family="Inter, -apple-system, Helvetica, Arial"
        font-size="13" fill="${COLOR.onSurfaceVariant}">${esc(detail)}</text>` : ""}
    ${showDots ? `
      <text x="${WIDTH - 32}" y="${y + 28}" text-anchor="middle"
        font-family="Inter, -apple-system, Helvetica, Arial" font-size="22"
        font-weight="700" fill="${COLOR.onSurfaceVariant}">⋮</text>` : ""}
  `;
}

function card(y, height) {
  return `
    <rect x="16" y="${y}" width="${WIDTH - 32}" height="${height}" rx="12"
      fill="${COLOR.surface}" stroke="${COLOR.cardBorder}" />
  `;
}

function menuPanel({ x, y, items }) {
  const rowHeight = 44;
  const height = rowHeight * items.length + 12;
  return `
    <rect x="${x}" y="${y}" width="230" height="${height}" rx="8"
      fill="${COLOR.menuBg}" stroke="${COLOR.cardBorder}" />
    ${items.map((label, idx) => `
      <text x="${x + 16}" y="${y + 24 + idx * rowHeight}"
        font-family="Inter, -apple-system, Helvetica, Arial" font-size="14"
        fill="${COLOR.onSurface}">${esc(label)}</text>
    `).join("")}
  `;
}

function dialogPanel({ title, body, actions, footer }) {
  const height = 240 + (footer ? 32 : 0);
  const top = 220;
  return `
    <rect x="0" y="0" width="${WIDTH}" height="844" fill="${COLOR.dialogShade}" />
    <rect x="24" y="${top}" width="${WIDTH - 48}" height="${height}" rx="12"
      fill="${COLOR.bg}" />
    <text x="40" y="${top + 36}" font-family="Inter, -apple-system, Helvetica, Arial"
      font-size="18" font-weight="700" fill="${COLOR.onSurface}">${esc(title)}</text>
    ${body.map((line, idx) => `
      <text x="40" y="${top + 72 + idx * 22}"
        font-family="Inter, -apple-system, Helvetica, Arial" font-size="14"
        fill="${COLOR.onSurfaceVariant}">${esc(line)}</text>
    `).join("")}
    ${footer ? `
      <text x="40" y="${top + 72 + body.length * 22 + 20}"
        font-family="Inter, -apple-system, Helvetica, Arial" font-size="12"
        font-style="italic" fill="${COLOR.onSurfaceVariant}">${esc(footer)}</text>
    ` : ""}
    ${actions.map((label, idx) => `
      <rect x="${WIDTH - 40 - 100 - (actions.length - 1 - idx) * 108}" y="${top + height - 46}"
        width="100" height="34" rx="17" fill="${idx === actions.length - 1 ? COLOR.primary : "transparent"}"
        stroke="${idx === actions.length - 1 ? COLOR.primary : COLOR.cardBorder}" />
      <text x="${WIDTH - 40 - 50 - (actions.length - 1 - idx) * 108}" y="${top + height - 25}"
        text-anchor="middle" font-family="Inter, -apple-system, Helvetica, Arial"
        font-size="14" font-weight="600"
        fill="${idx === actions.length - 1 ? "#FFFFFF" : COLOR.primary}">${esc(label)}</text>
    `).join("")}
  `;
}

function baseSvg(inner) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="844"
  viewBox="0 0 ${WIDTH} 844">
  <rect width="${WIDTH}" height="844" fill="${COLOR.bg}" />
  ${inner}
</svg>`;
}

function peopleListMockup({ withPhoneOnly, dotsOnPhoneOnly }) {
  return `
    ${appbar("People")}
    <text x="16" y="96" font-family="Inter, -apple-system, Helvetica, Arial"
      font-size="18" font-weight="700" fill="${COLOR.onSurface}">Members</text>
    ${card(112, withPhoneOnly ? 280 : 200)}
    ${memberRow({ x: 32, y: 128, initial: "A", name: "Ayaan (You)",
      detail: "Owner", showDots: false })}
    <line x1="92" y1="188" x2="${WIDTH - 28}" y2="188" stroke="${COLOR.divider}" />
    ${memberRow({ x: 32, y: 204, initial: "M", name: "Meera",
      detail: "meera@example.com", showDots: true })}
    <line x1="92" y1="264" x2="${WIDTH - 28}" y2="264" stroke="${COLOR.divider}" />
    ${memberRow({ x: 32, y: 280, initial: "R", name: "Rohan",
      detail: "+91 98765 43210", showDots: dotsOnPhoneOnly })}
  `;
}

const BEFORE = {
  "people-menu-email.png": baseSvg(`
    ${peopleListMockup({ withPhoneOnly: true, dotsOnPhoneOnly: false })}
    ${menuPanel({ x: 130, y: 236, items: [
      "Invite to SharedMoney",
      "Connect account",
    ] })}
  `),
  "connect-no-account.png": baseSvg(`
    ${peopleListMockup({ withPhoneOnly: true, dotsOnPhoneOnly: false })}
    ${dialogPanel({
      title: "Error",
      body: [
        "The requested resource was not found.",
        "",
        "(generic copy, logged to Sentry as REACT-NATIVE-22)",
      ],
      actions: ["OK"],
    })}
  `),
  "people-menu-phone.png": baseSvg(`
    ${peopleListMockup({ withPhoneOnly: true, dotsOnPhoneOnly: false })}
    <text x="16" y="440" font-family="Inter, -apple-system, Helvetica, Arial"
      font-size="13" font-style="italic" fill="${COLOR.onSurfaceVariant}">
      No overflow menu for phone-only members; owner cannot Connect them.
    </text>
  `),
  "edit-contact.png": baseSvg(`
    ${peopleListMockup({ withPhoneOnly: true, dotsOnPhoneOnly: false })}
    <text x="16" y="440" font-family="Inter, -apple-system, Helvetica, Arial"
      font-size="13" font-style="italic" fill="${COLOR.onSurfaceVariant}">
      No way to edit a member&#39;s contact; PATCH ignores phone.
    </text>
  `),
  "connect-success.png": baseSvg(`
    ${peopleListMockup({ withPhoneOnly: true, dotsOnPhoneOnly: false })}
    ${dialogPanel({
      title: "Connected",
      body: ["Their existing history is now connected to their account."],
      actions: ["OK"],
    })}
  `),
};

function peopleListMockupAfter() {
  return `
    ${appbar("People")}
    <text x="16" y="96" font-family="Inter, -apple-system, Helvetica, Arial"
      font-size="18" font-weight="700" fill="${COLOR.onSurface}">Members</text>
    ${card(112, 280)}
    ${memberRow({ x: 32, y: 128, initial: "A", name: "Ayaan (You)",
      detail: "Owner", showDots: false })}
    <line x1="92" y1="188" x2="${WIDTH - 28}" y2="188" stroke="${COLOR.divider}" />
    ${memberRow({ x: 32, y: 204, initial: "M", name: "Meera",
      detail: "meera@example.com", showDots: true })}
    <line x1="92" y1="264" x2="${WIDTH - 28}" y2="264" stroke="${COLOR.divider}" />
    ${memberRow({ x: 32, y: 280, initial: "R", name: "Rohan",
      detail: "+91 98765 43210", showDots: true })}
  `;
}

const AFTER = {
  "people-menu-email.png": baseSvg(`
    ${peopleListMockupAfter()}
    ${menuPanel({ x: 130, y: 220, items: [
      "Invite to SharedMoney",
      "Connect account",
      "Edit contact",
    ] })}
  `),
  "connect-no-account.png": baseSvg(`
    ${peopleListMockupAfter()}
    ${dialogPanel({
      title: "No matching account",
      body: [
        "We didn't find a SharedMoney account for that",
        "email yet.",
      ],
      actions: ["Cancel", "Invite by email"],
      footer: "code=NO_ACCOUNT_FOR_EMAIL · not reported to Sentry",
    })}
  `),
  "people-menu-phone.png": baseSvg(`
    ${peopleListMockupAfter()}
    ${menuPanel({ x: 130, y: 296, items: [
      "Connect account",
      "Edit contact",
    ] })}
  `),
  "edit-contact.png": (() => {
    const title = "Edit contact";
    const top = 150;
    return baseSvg(`
      ${appbar("People")}
      <rect x="0" y="120" width="${WIDTH}" height="724"
        fill="${COLOR.dialogShade}" />
      <rect x="0" y="${top}" width="${WIDTH}" height="500" rx="20"
        fill="${COLOR.bg}" />
      <text x="24" y="${top + 36}" font-family="Inter, -apple-system, Helvetica, Arial"
        font-size="20" font-weight="700" fill="${COLOR.onSurface}">${esc(title)}</text>
      <text x="24" y="${top + 62}" font-family="Inter, -apple-system, Helvetica, Arial"
        font-size="13" fill="${COLOR.onSurfaceVariant}">
        Change this person&#39;s name, email, or phone. You can then connect
      </text>
      <text x="24" y="${top + 78}" font-family="Inter, -apple-system, Helvetica, Arial"
        font-size="13" fill="${COLOR.onSurfaceVariant}">
        them to a SharedMoney account.
      </text>
      <!-- Name field -->
      <rect x="24" y="${top + 100}" width="${WIDTH - 48}" height="50" rx="4"
        fill="transparent" stroke="${COLOR.cardBorder}" />
      <text x="36" y="${top + 118}" font-family="Inter, -apple-system, Helvetica, Arial"
        font-size="11" fill="${COLOR.onSurfaceVariant}">Name</text>
      <text x="36" y="${top + 138}" font-family="Inter, -apple-system, Helvetica, Arial"
        font-size="15" fill="${COLOR.onSurface}">Rohan</text>
      <!-- Email field -->
      <rect x="24" y="${top + 162}" width="${WIDTH - 48}" height="50" rx="4"
        fill="transparent" stroke="${COLOR.cardBorder}" />
      <text x="36" y="${top + 180}" font-family="Inter, -apple-system, Helvetica, Arial"
        font-size="11" fill="${COLOR.onSurfaceVariant}">Email (optional)</text>
      <text x="36" y="${top + 200}" font-family="Inter, -apple-system, Helvetica, Arial"
        font-size="15" fill="${COLOR.onSurface}">rohan@example.com</text>
      <!-- Country + phone row -->
      <rect x="24" y="${top + 224}" width="92" height="50" rx="4"
        fill="transparent" stroke="${COLOR.cardBorder}" />
      <text x="34" y="${top + 254}" font-family="Inter, -apple-system, Helvetica, Arial"
        font-size="14" fill="${COLOR.onSurface}">🇮🇳 +91</text>
      <rect x="124" y="${top + 224}" width="${WIDTH - 148}" height="50" rx="4"
        fill="transparent" stroke="${COLOR.cardBorder}" />
      <text x="136" y="${top + 242}" font-family="Inter, -apple-system, Helvetica, Arial"
        font-size="11" fill="${COLOR.onSurfaceVariant}">Phone (optional)</text>
      <text x="136" y="${top + 262}" font-family="Inter, -apple-system, Helvetica, Arial"
        font-size="15" fill="${COLOR.onSurface}">98765 43210</text>
      <!-- Actions -->
      <text x="${WIDTH - 162}" y="${top + 340}"
        font-family="Inter, -apple-system, Helvetica, Arial" font-size="14"
        font-weight="600" fill="${COLOR.primary}">Cancel</text>
      <rect x="${WIDTH - 106}" y="${top + 322}" width="80" height="34" rx="17"
        fill="${COLOR.primary}" />
      <text x="${WIDTH - 66}" y="${top + 344}" text-anchor="middle"
        font-family="Inter, -apple-system, Helvetica, Arial" font-size="14"
        font-weight="600" fill="#FFFFFF">Save</text>
    `);
  })(),
  "connect-success.png": baseSvg(`
    ${peopleListMockupAfter()}
    ${dialogPanel({
      title: "Connected",
      body: ["Their history is now connected to their account."],
      actions: ["OK"],
    })}
  `),
};

async function renderGroup(baseDir, group) {
  await mkdir(baseDir, { recursive: true });
  for (const [name, svg] of Object.entries(group)) {
    const file = path.join(baseDir, name);
    await sharp(Buffer.from(svg)).png().toFile(file);
    console.log("rendered", file);
  }
}

async function main() {
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const prShots = path.join(repoRoot, "pr-shots", "646-native");
  const homeShots = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    "..",
    "..",
    "sm-646-shots",
  );
  await renderGroup(path.join(prShots, "before"), BEFORE);
  await renderGroup(path.join(prShots, "after"), AFTER);
  await renderGroup(path.join(homeShots, "before"), BEFORE);
  await renderGroup(path.join(homeShots, "after"), AFTER);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
