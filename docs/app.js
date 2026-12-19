// @ts-check
"use strict";

/** @typedef {{id: string, slot: string}} Row */
/** @typedef {{baseline: Row[], guarded: Row[], conflict: string}} Run */

const narration = [
  ["Call the tool", "The agent sends a booking request. Both versions start with an empty booking table."],
  ["Commit", "The server writes the booking. The guarded version also saves the outcome under a key that identifies this request."],
  ["Lose the reply", "The reply is lost after the commit. The agent has no confirmation, but the original booking is still in the database."],
  ["Retry", "The agent repeats the same request. Compare the rows left behind by each server."],
];

/**
 * The replay explains the recorded lost-reply fixture only. Do not show its
 * conclusions if a future run records a different sequence of commits.
 * @param {unknown} value
 * @returns {Run}
 */
function decode(value) {
  /** @param {unknown} item @returns {Record<string, unknown>} */
  function record(item) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new TypeError("Missing record");
    return /** @type {Record<string, unknown>} */ (item);
  }
  /** @param {unknown} field */
  function label(field) {
    if (typeof field !== "string" || !field.trim()) throw new TypeError("Missing label");
    return field;
  }
  const data = record(value);
  const key = label(data.key);
  /** @param {unknown} item @returns {Row[]} */
  function bookings(item) {
    if (!Array.isArray(item)) throw new Error("Missing rows");
    return item.map(entry => {
      const row = record(entry);
      return { id: label(row.id), slot: label(row.slot) };
    });
  }
  const baseline = bookings(data.baseline);
  const guarded = bookings(data.guarded);
  if (baseline.length !== 2 || guarded.length !== 1 || baseline[0].id === baseline[1].id
    || baseline[0].slot !== data.slot || baseline[1].slot !== data.slot || guarded[0].slot !== data.slot) {
    throw new Error("Unexpected row counts or booking identity");
  }
  const ids = data.attempt_ids;
  if (!Array.isArray(ids) || ids.length !== 2 || ids[0] === ids[1] || !ids.every(Number.isInteger)) {
    throw new Error("Unexpected request IDs");
  }
  // Final rows alone cannot show when the first write committed or which IDs the caller saw.
  const reports = record(data.reports);
  for (const [name, rows] of Object.entries({ baseline, guarded })) {
    const report = record(reports[name]);
    const calls = report.rpc_ids;
    if (report.first_writes !== 1 || report.total_writes !== rows.length
      || report.first_id !== rows[0].id || report.retry_id !== rows[rows.length - 1].id
      || report.passed !== (name === "guarded")
      || !Array.isArray(calls) || calls.length !== ids.length
      || calls[0] !== ids[0] || calls[1] !== ids[1]) {
      throw new Error("Inconsistent " + name + " report");
    }
  }
  const conflict = label(data.conflict) + " · The original calls used distinct JSON-RPC IDs "
    + ids[0] + " and " + ids[1] + " with the same booking key, " + key + ".";
  return { baseline, guarded, conflict };
}

/** @param {Run} run @param {number} step */
function frame(run, step) {
  if (!Number.isInteger(step) || step < 0 || step >= narration.length) {
    throw new RangeError("Unknown replay step");
  }
  const end = step === 0 ? 0 : step === 3 ? undefined : 1;
  return {
    baseline: run.baseline.slice(0, end),
    guarded: run.guarded.slice(0, end),
    text: narration[step][1],
  };
}

/** @param {string} id */
function find(id) {
  const node = document.getElementById(id);
  if (!node) throw new Error("Missing element " + id);
  return node;
}

/** @param {string} tag @param {string} [text] @param {string} [style] */
function el(tag, text = "", style = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = style;
  return node;
}

/** @param {Row[]} rows @param {boolean} guarded @param {number} step */
function card(rows, guarded, step) {
  const panel = el("article", "", guarded ? "guarded" : "baseline");
  const title = guarded ? "With an idempotency key" : "Without a guard";
  const label = step === 3 ? (guarded ? "Replayed" : "Duplicate") : ["Pending","Saved","No reply"][step];
  const top = el("div", "", "card-top");
  top.append(el("h3", title), el("span", label, "badge"));
  const score = el("div", "", "score");
  score.append(el("b", String(rows.length)), el("span", rows.length === 1 ? "booking row" : "booking rows"));
  const message = guarded
    ? ["The key travels with the request.", "The booking and its result are stored together.", "The saved result survives the lost reply.", "The server returns the original result. The booking ID stays the same."]
    : ["Each call can create a new booking.", "The first booking is saved.", "The saved booking survives the lost reply.", "The server repeats the write. A second booking ID appears for the same slot."];
  const box = el("div", "", "box");
  const table = document.createElement("table");
  table.setAttribute("aria-label", "Booking rows · " + title);
  const header = table.createTHead().insertRow();
  for (const name of ["Booking ID", "Slot"]) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = name;
    header.append(th);
  }
  const body = table.createTBody();
  if (rows.length === 0) {
    const empty = body.insertRow().insertCell();
    empty.colSpan = 2;
    empty.textContent = "No rows yet";
  }
  for (const row of rows) {
    const tr = body.insertRow();
    tr.insertCell().textContent = row.id;
    tr.insertCell().textContent = row.slot;
  }
  box.append(table);
  panel.append(top, score, el("p", message[step]), box);
  return panel;
}

/** @param {Run} run */
function display(run) {
  const steps = find("steps");
  const play = find("play");
  let index = narration.length - 1;
  /** @type {number | undefined} */
  let timer;
  const stop = () => {
    window.clearInterval(timer);
    timer = undefined;
    play.textContent = "Replay";
  };
  /** @param {number} step */
  function show(step) {
    const view = frame(run, step);
    index = step;
    find("counter").textContent = "Step " + (step + 1) + " / " + narration.length;
    find("narrative").textContent = view.text;
    find("panels").replaceChildren(card(view.baseline, false, step), card(view.guarded, true, step));
    Array.from(steps.children).forEach((button, i) => button.setAttribute("aria-pressed", String(i === step)));
    find("back").toggleAttribute("disabled", step === 0);
    find("next").toggleAttribute("disabled", step === narration.length - 1);
    if (step === narration.length - 1) stop();
  }
  narration.forEach(([name], i) => {
    const button = document.createElement("button");
    button.type = "button";
    button.append(el("span", "0" + (i + 1)), document.createTextNode(name));
    button.onclick = () => { stop(); show(i); };
    steps.append(button);
  });
  find("back").onclick = () => { stop(); show(index - 1); };
  find("next").onclick = () => { stop(); show(index + 1); };
  play.onclick = () => {
    if (timer !== undefined) { stop(); return; }
    if (index === narration.length - 1) show(0);
    play.textContent = "Pause";
    timer = window.setInterval(() => show(index + 1), 3800);
  };
  const area = find("conflict");
  area.append(el("h3", "What if the same key arrives with a different request?"), el("p", run.conflict));
  area.hidden = false;
  show(index);
  find("status").hidden = true;
  find("experiment").hidden = false;
}

async function setup() {
  find("theme").onclick = () => {
    const root = document.documentElement;
    const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    root.dataset.theme = dark ? "light" : "dark";
    find("theme").setAttribute("aria-label", dark ? "Use dark theme" : "Use light theme");
  };
  find("copy").onclick = async () => {
    const copy = find("copy");
    const commands = find("commands");
    try {
      await navigator.clipboard.writeText(commands.textContent || "");
      copy.textContent = "Copied";
    } catch {
      window.getSelection()?.selectAllChildren(commands);
      copy.textContent = "Selected · copy manually";
    }
    window.setTimeout(() => { copy.textContent = "Copy commands"; }, 2400);
  };
  try {
    const response = await fetch("./results.json");
    if (!response.ok) throw new Error("Missing run");
    display(decode(await response.json()));
  } catch {
    const link = document.createElement("a");
    link.href = "./results.json";
    link.textContent = "Inspect the results file";
    find("status").replaceChildren("Could not verify this recording. ", link);
  }
}

if (typeof document !== "undefined") void setup();
