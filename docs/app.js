// @ts-check
"use strict";

/** @typedef {{id: string, slot: string}} Row */
/** @typedef {{baseline: Row[], guarded: Row[], conflict: string, key:string, calls:number[]}} Run */

const narration = [
  ["Call the tool", "The agent sends a booking request. Both versions start with an empty booking table."],
  ["Commit", "The server writes the booking. The guarded version also saves the outcome under a key that identifies this request."],
  ["Lose the reply", "The reply is lost after the commit. The agent has no confirmation, but the original booking is still in the database."],
  ["Retry", "The retry adds a second booking on the first server. The guarded server reuses the original result."],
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
  return { baseline, guarded, conflict, key, calls: ids };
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

/**
 * Project either the committed records or the acknowledgement that reached
 * the retrying agent. The observer deliberately withheld the first reply.
 * @param {Run} run
 * @param {number} step
 * @param {boolean} inbox
 */
function evidence(run, step, inbox) {
  const view = frame(run, step);
  if (!inbox) return view;
  const notes = [
    "The agent has sent the request. Neither server has replied yet.",
    "The booking is on disk, but the agent has no confirmation yet. Check Saved rows.",
    "The observer withheld the first reply. The agent sees an empty inbox on both paths.",
    "The agent gets one reply from each server. Switch to Saved rows to see what the replies hide.",
  ];
  return {
    baseline: step === 3 ? view.baseline.slice(-1) : [],
    guarded: step === 3 ? view.guarded.slice(-1) : [],
    text: notes[step],
  };
}

/** @param {Run} run */
function transcript(run) {
  const slot = run.baseline[0].slot;
  return [
    ["Agent", "Book the " + slot + " slot.", "RPC " + run.calls[0]],
    ["Booking tool", "Saved the appointment.", "Commit"],
    ["Observer", "First reply withheld.", "Lost reply"],
    ["Agent", "Try " + slot + " again with the same key.", "RPC " + run.calls[1]],
  ];
}

/** @param {Row[]} rows @param {boolean} guarded @param {number} step @param {boolean} inbox */
function ticket(rows, guarded, step, inbox) {
  const panel = el("article", "", guarded ? "guarded" : "baseline");
  const title = guarded ? "With an idempotency key" : "Without a guard";
  const top = el("div", "", "ticket-top");
  const count = inbox ? (rows.length === 1 ? "reply" : "replies") : (rows.length === 1 ? "booking" : "bookings");
  top.append(el("h3", title), el("strong", rows.length + " " + count));
  panel.append(top);
  const list = el("div", "", "records");
  if (!rows.length) {
    list.append(el("span", inbox ? "No reply received" : "No rows yet", "placeholder"));
  }
  for (const [i, row] of rows.entries()) {
    const record = el("div", "", "stub");
    const reason = inbox ? "Retry reply" : i === 1 ? "Duplicate" :
      guarded && step === 3 ? "Reused" : "Saved";
    record.append(
      el("strong", row.slot), el("span", row.id, "mono booking-id"), el("span", reason, "state")
    );
    list.append(record);
  }
  panel.append(list);
  return panel;
}

/** @param {Run} run */
function questions(run) {
  const saved = frame(run, 2);
  const final = frame(run, 3);
  const replies = evidence(run, 3, true);
  return [
    {
      ask: "The first reply disappears after commit. How many bookings remain on each server?",
      options: ["None", "One", "Two"],
      answer: saved.guarded.length,
      reason: "Both servers saved " + saved.guarded.length + " booking before the reply was lost. A timeout cannot tell the agent whether a write succeeded.",
    },
    {
      ask: "The agent retries with key " + run.key + " and RPC " + run.calls[1] + ". How many confirmations reach it from each server in total?",
      options: ["None", "One", "Two"],
      answer: replies.baseline.length,
      reason: "Only the retry reply arrives. The inbox shows " + replies.baseline[0].id + " on the unguarded path and " + replies.guarded[0].id + " on the guarded path.",
    },
    {
      ask: "How many bookings does the database contain after the retry?",
      options: ["One on both servers", "Two on both servers", "Two unguarded, one guarded", "One unguarded, two guarded"],
      answer: final.baseline.length === final.guarded.length ? final.baseline.length - 1 : final.baseline.length > final.guarded.length ? 2 : 3,
      reason: "The unguarded server has " + final.baseline.length + " rows. The guarded server returns the saved result for " + run.key + " and has " + final.guarded.length + " row.",
    },
  ];
}

/** @param {Run} run @param {() => void} reveal @param {() => void} pause */
function exercise(run, reveal, pause) {
  const modal = /** @type {HTMLDialogElement} */ (find("drill"));
  const steps = questions(run);
  const next = find("advance");
  const title = find("prompt");
  let index = 0;
  let correct = 0;
  function ask() {
    const item = steps[index];
    find("progress").textContent = "Question " + (index + 1) + " of " + steps.length;
    title.textContent = item.ask;
    find("verdict").textContent = "";
    next.hidden = true;
    /** @type {HTMLElement[]} */
    const options = item.options.map((label, i) => {
      const button = el("button", label);
      button.onclick = () => {
        if (!next.hidden) return;
        const match = i === item.answer;
        if (match) correct++;
        for (const option of options) option.setAttribute("disabled", "");
        options[item.answer].className = "correct";
        if (!match) button.className = "mistake";
        find("verdict").textContent = (match ? "Correct. " : "Answer: " + item.options[item.answer] + ". ") + item.reason;
        next.textContent = index + 1 === steps.length ? "Score " + correct + "/3 · Inspect saved rows →" : "Next question →";
        next.hidden = false;
        next.focus();
      };
      return button;
    });
    find("choices").replaceChildren(...options);
    title.focus();
  }
  next.onclick = () => {
    if (++index < steps.length) ask();
    else { modal.close(); reveal(); }
  };
  find("predict").onclick = () => {
    index = correct = 0;
    pause();
    modal.showModal();
    ask();
  };
}

/** @param {Run} run */
function display(run) {
  const steps = find("steps");
  const play = find("play");
  const scrub = /** @type {HTMLInputElement} */ (find("scrub"));
  let index = narration.length - 1;
  let inbox = false;
  /** @type {number | undefined} */
  let timer;
  const stop = () => {
    window.clearInterval(timer);
    timer = undefined;
    play.textContent = index === narration.length - 1 ? "Replay" : "Play";
  };
  /** @param {number} step */
  function show(step) {
    const view = evidence(run, step, inbox);
    index = step;
    find("counter").textContent = "Step " + (step + 1) + " / " + narration.length;
    scrub.value = String(step + 1);
    scrub.setAttribute("aria-valuetext", (step + 1) + " of " + narration.length + ", " + narration[step][0]);
    find("narrative").textContent = view.text;
    const panels = find("panels");
    panels.dataset.outcome = step === 3 && !inbox ? "retry" : "neutral";
    panels.replaceChildren(ticket(view.baseline, false, step, inbox), ticket(view.guarded, true, step, inbox));
    Array.from(steps.children).forEach((button, i) => {
      button.setAttribute("aria-pressed", String(i === step));
      button.classList.toggle("upcoming", i > step);
    });
    find("back").toggleAttribute("disabled", step === 0);
    find("next").toggleAttribute("disabled", step === narration.length - 1);
    if (step === narration.length - 1 || timer === undefined) stop();
  }
  /** @param {number} step */
  function jump(step) {
    stop();
    show(step);
  }
  /** @param {boolean} enabled */
  function switchView(enabled) {
    inbox = enabled;
    find("rows").setAttribute("aria-pressed", String(!inbox));
    find("inbox").setAttribute("aria-pressed", String(inbox));
    jump(index);
  }
  find("identity").textContent = "Booking key · " + run.key;
  transcript(run).forEach(([speaker, message, tag], i) => {
    const button = document.createElement("button");
    button.type = "button";
    const meta = el("span", "", "message-meta");
    meta.append(el("b", speaker), el("span", tag));
    button.append(el("span", "0" + (i + 1), "pin"), meta, el("span", message, "bubble"));
    button.setAttribute("aria-label", narration[i][0] + ". " + speaker + ". " + message + " " + tag);
    button.onclick = () => jump(i);
    steps.append(button);
  });
  scrub.oninput = () => jump(scrub.valueAsNumber - 1);
  find("rows").onclick = () => switchView(false);
  find("inbox").onclick = () => switchView(true);
  find("back").onclick = () => jump(index - 1);
  find("next").onclick = () => jump(index + 1);
  play.onclick = () => {
    if (timer !== undefined) { stop(); return; }
    if (index === narration.length - 1) show(0);
    play.textContent = "Pause";
    timer = window.setInterval(() => show(index + 1), 3800);
  };
  exercise(run, () => {
    switchView(false);
    jump(3);
    find("rows").focus();
  }, stop);
  const area = find("conflict");
  area.append(el("p", run.conflict));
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
