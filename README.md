# Pocket Budget

A private monthly budget that installs on your phone as an app (PWA). There is no server and no account: your budget is kept in the browser's storage on your phone, and nothing is sent anywhere. Back it up with **Settings → Export backup file**.

## What it does

- **Pay cycles, not calendar months.** Each month runs from pay day (default the 24th, moved to the Friday before when it lands on a weekend) to the day before the next one.
- **Split your income** into Expenses / Guilt-free / Savings pots (default 68 / 15 / 17) and see what's planned against each allowance. Whatever isn't planned is your **Float**.
- **Regular payments** (standing orders, direct debits, savings, debt payments) roll into every month automatically.
- **Flexible per month:** change an amount for one month only, skip it this month, stop it from a given month, or delete it everywhere. Every change has an undo.
- **Move savings into spending:** take some of a savings standing order this month and put it into Expenses, Guilt-free or Float.
- **Pause** any regular payment (handy for subscriptions) from a month until you resume it, without deleting it.
- **Projected salary:** months without a real salary yet use a projected one (your last salary, or a figure you set in Settings), clearly marked as projected.
- **Year ahead:** plan holidays, big costs and savings goals in future months. Pay from that month's budget, or from a savings pot with a suggested monthly amount to be ready in time. The chart labels spikes and explains what's in each month.
- **Move money** between savings pots, the float and your spending for any month (e.g. top up Holiday Expenses ahead of a trip).
- **One-offs**, paid ticks, debt balances with a payoff estimate, savings balances, goals.
- **Charts:** income split, pot meters, spending by category, 12-month history (with a table view).

## Install on Android

Open the site in Chrome, then menu ⋮ → **Add to Home screen** (or **Install app**). It works offline after the first load.

## Files

Plain HTML, CSS and JavaScript modules, no build step: `index.html`, `styles.css`, `app.js`, `charts.js`, `sw.js`, `manifest.webmanifest`, `icons/`.

## Backup file format

Export/import is a JSON file with `settings`, `items` (regular payments) and `months` (per-cycle income, overrides, one-offs and moves), keyed by the month the cycle ends in, e.g. `2026-12` = 24 Nov to 23 Dec.
