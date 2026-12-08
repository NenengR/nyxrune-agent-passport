import { config } from "./config.js";

const wallet = window.ethereum;
const ui = Object.fromEntries(
  ["connect", "refresh", "wallet", "gate", "status", "activity", "badge", "poll",
    "options", "checkIn", "mintBadge", "vote", "copyPrompt", "agent-prompt"].map(id => [id, document.getElementById(id)])
);
const selectors = {
  balanceOf: "70a08231", getCheckIn: "0786e6e4", getBadge: "c254de88",
  getPoll: "1a8cbcaa", hasVoted: "43859632", checkIn: "183ff085",
  mintBadge: "da1b3cb0", vote: "b384abef",
};
const isAddress = value => /^0x[0-9a-f]{40}$/i.test(value ?? "") && !/^0x0{40}$/i.test(value);
const word = n => BigInt(n).toString(16).padStart(64, "0");
const dataFor = (method, ...args) => "0x" + selectors[method] + args.map(word).join("");
const request = (method, params = []) => wallet.request({ method, params });
const read = (to, method, ...args) => request("eth_call", [{ to, data: dataFor(method, ...args) }, "latest"]);
const show = (message, kind = "") => {
  ui.status.textContent = message;
  ui.status.className = kind;
};
const showTx = hash => {
  ui.status.replaceChildren();
  ui.status.className = "ok";
  ui.status.append("Transaction sent: ");
  const link = document.createElement("a");
  link.href = "https://bscscan.com/tx/" + hash;
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = hash.slice(0, 10) + "…" + hash.slice(-6);
  ui.status.append(link, ". Refresh the status after the transaction is confirmed.");
};
const messageFor = error => Number(error?.code) === 4001
  ? "Request rejected in wallet." : (error?.message || "Wallet request failed.");

let ready;
let busy = false;
let revision = 0;
let selectedOption = 0;
let lastPoll = null;

function reset() {
  ready = undefined;
  selectedOption = 0;
  for (const key of ["checkIn", "mintBadge", "vote"]) ui[key].disabled = true;
  ui.options.replaceChildren();
  ui.options.classList.remove("locked");
  ui.activity.textContent = "Days are counted in UTC.";
  ui.badge.textContent = "One badge per wallet. Badges cannot be transferred.";
  ui.poll.textContent = "Poll not loaded yet.";
}

async function identity(method = "eth_accounts") {
  const [account] = await request(method);
  const chain = BigInt(await request("eth_chainId"));
  return { account, chain };
}

function uintAt(data, byteOffset) {
  const start = 2 + byteOffset * 2;
  const hex = data.slice(start, start + 64);
  if (!Number.isSafeInteger(start) || !/^[0-9a-f]{64}$/i.test(hex)) {
    throw new Error("Invalid contract response.");
  }
  return BigInt("0x" + hex);
}

function decodePoll(data) {
  const uint = offset => uintAt(data, offset);
  const stringAt = offset => {
    const length = Number(uint(offset));
    const start = 2 + (offset + 32) * 2;
    const bytes = data.slice(start, start + length * 2);
    if (length > 200 || bytes.length !== length * 2 || !/^[0-9a-f]*$/i.test(bytes)) {
      throw new Error("Invalid poll text.");
    }
    return new TextDecoder().decode(Uint8Array.from(bytes.match(/../g) ?? [], b => parseInt(b, 16)));
  };
  const optionsOffset = Number(uint(32));
  const length = Number(uint(optionsOffset));
  if (length > 6) throw new Error("Invalid poll options.");
  const head = optionsOffset + 32;
  const options = Array.from({ length }, (_, index) => stringAt(head + Number(uint(head + index * 32))));
  const votesOffset = Number(uint(96));
  const votesLength = Number(uint(votesOffset));
  if (votesLength !== length) throw new Error("Votes/options length mismatch.");
  const votes = Array.from({ length: votesLength }, (_, index) => Number(uint(votesOffset + 32 + index * 32)));
  return { question: stringAt(Number(uint(0))), options, deadline: uint(64), votes };
}

function pollMetaText(poll) {
  const total = poll.votes.reduce((a, b) => a + b, 0);
  const deadlineMs = Number(poll.deadline) * 1000;
  const left = deadlineMs - Date.now();
  const date = new Date(deadlineMs).toLocaleString("en-GB", {
    day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC",
  });
  const timing = left <= 0
    ? "Poll closed · "
    : "Closes in " + Math.floor(left / 86_400_000) + "d " + Math.floor((left % 86_400_000) / 3_600_000) + "h " + Math.floor((left % 3_600_000) / 60_000) + "m · ";
  return timing + date + " UTC · " + total + " vote" + (total === 1 ? "" : "s") + " total";
}

// Live poll results, shown to every visitor without a wallet.
// showQuestion is true for the public path; the wallet path already
// shows the question in the poll paragraph above.
function renderPollResults(poll, showQuestion = true) {
  const box = document.getElementById("poll-results");
  const meta = document.getElementById("poll-meta");
  if (!box) return;
  lastPoll = poll;
  const total = poll.votes.reduce((a, b) => a + b, 0);
  const best = total > 0 ? Math.max(...poll.votes) : 0;
  const rows = poll.options.map((option, index) => {
    const count = poll.votes[index] ?? 0;
    const pct = total > 0 ? Math.round((count / total) * 100) : 0;
    const row = document.createElement("div");
    row.className = "result-row" + (best > 0 && count === best ? " leading" : "");
    const label = document.createElement("div");
    label.className = "result-label";
    const name = document.createElement("span");
    name.textContent = option;
    const value = document.createElement("span");
    value.className = "result-count";
    value.textContent = count + " vote" + (count === 1 ? "" : "s") + " · " + pct + "%";
    label.append(name, value);
    const bar = document.createElement("div");
    bar.className = "result-bar";
    const fill = document.createElement("span");
    fill.style.width = pct + "%";
    bar.append(fill);
    row.append(label, bar);
    return row;
  });
  const children = showQuestion ? [questionLine(poll.question), ...rows] : rows;
  box.replaceChildren(...children);
  if (meta) meta.textContent = pollMetaText(poll);
}

// The countdown in the poll meta ticks every second from the last poll
// loaded, so the "Closes in" line stays live without a page refresh.
setInterval(() => {
  if (!lastPoll) return;
  const meta = document.getElementById("poll-meta");
  if (meta) meta.textContent = pollMetaText(lastPoll);
}, 1000);

function renderOptions(poll, interactive) {
  selectedOption = 0;
  ui.options.replaceChildren(...poll.options.map((option, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "option" + (index === 0 ? " selected" : "");
    button.textContent = option;
    button.setAttribute("role", "radio");
    button.setAttribute("aria-checked", index === 0 ? "true" : "false");
    button.disabled = !interactive;
    button.addEventListener("click", () => {
      selectedOption = index;
      for (const child of ui.options.children) {
        child.classList.remove("selected");
        child.setAttribute("aria-checked", "false");
      }
      button.classList.add("selected");
      button.setAttribute("aria-checked", "true");
    });
    return button;
  }));
}

function questionLine(question) {
  const element = document.createElement("p");
  element.className = "result-question";
  element.textContent = question;
  return element;
}

async function loadPublicPoll() {
  const data = dataFor("getPoll", BigInt(config.pollId));
  for (const rpc of config.publicRpcs ?? []) {
    try {
      const response = await fetch(rpc, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "eth_call", params: [{ to: config.passport, data }, "latest"], id: 1 }),
      });
      if (!response.ok) continue;
      const json = await response.json();
      if (typeof json?.result !== "string") continue;
      const poll = decodePoll(json.result);
      if (poll.options.length < 2) continue;
      renderPollResults(poll);
      return;
    } catch {
      // Try the next RPC, then the stats snapshot below.
    }
  }
  try {
    const response = await fetch("./data/stats.json?v=" + Date.now(), { cache: "no-store" });
    if (!response.ok) return;
    const stats = await response.json();
    const snapshot = stats.poll;
    if (snapshot && Array.isArray(snapshot.options) && Array.isArray(snapshot.votes) && snapshot.options.length >= 2) {
      renderPollResults({
        question: snapshot.question,
        options: snapshot.options,
        deadline: BigInt(snapshot.deadline),
        votes: snapshot.votes.map(Number),
      });
    }
  } catch {
    const meta = document.getElementById("poll-meta");
    if (meta) meta.textContent = "Live results unavailable right now, try refreshing.";
  }
}

function buildAgentPrompt(poll) {
  const options = poll.options.map((option, index) => `${index} ${option}`).join(", ");
  return `Use my Binance Agentic Wallet (baw) on BNB Smart Chain (chain ${config.chainId}) to interact with the NyxRune Agent Passport contract at ${config.passport}.\n\nDo these three things, one at a time, each with a fresh preview first and only after my confirmation:\n1. checkIn() once per UTC day.\n2. mintBadge() once to claim my soulbound badge.\n3. Vote on poll ${config.pollId}, "${poll.question}": ${options}. I choose option N (replace N with the option number you want).\n\nAll calls are free except gas. Do not sign or send anything else.`;
}

async function copyPrompt() {
  const text = ui["agent-prompt"].textContent;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
  ui.copyPrompt.textContent = "Copied";
  setTimeout(() => { ui.copyPrompt.textContent = "Copy prompt"; }, 2000);
}
ui.copyPrompt.addEventListener("click", copyPrompt);

async function refresh() {
  const current = ++revision;
  reset();
  ui.gate.textContent = "Agent ID not checked yet";
  if (!wallet?.request) {
    show("Open this page in a browser with a wallet installed.");
    return;
  }
  try {
    const { account, chain } = await identity();
    if (current !== revision) return;
    ui.wallet.textContent = isAddress(account) ? account : "Wallet not connected";
    if (!isAddress(account)) return;
    if (chain !== BigInt(config.chainId)) {
      show("Switch your wallet to chain ID " + config.chainId + ".");
      return;
    }
    const balance = uintAt(await read(config.agentId, "balanceOf", account), 0);
    if (current !== revision) return;
    ui.gate.textContent = balance > 0n ? "Agent ID active" : "This wallet does not hold an Agent ID";
    if (!isAddress(config.passport)) {
      show("Passport contract address is not configured.");
      return;
    }

    const [activity, badge] = await Promise.all([
      read(config.passport, "getCheckIn", account), read(config.passport, "getBadge", account),
    ]);
    if (current !== revision) return;
    const day = uintAt(activity, 0);
    const total = uintAt(activity, 32);
    const streak = uintAt(activity, 64);
    const minted = uintAt(badge, 0) === 1n;
    const today = BigInt(Math.floor(Date.now() / 86_400_000));
    ui.activity.textContent = `${total} check-ins · streak ${streak} days · UTC`;
    if (minted) ui.badge.textContent = "Badge #" + uintAt(badge, 32) + " already minted.";
    const available = balance > 0n && !busy;
    ready = { account, chain };
    ui.checkIn.disabled = !available || (total > 0n && day === today);
    ui.mintBadge.disabled = !available || minted;

    const pollId = BigInt(config.pollId);
    if (pollId < 1n || pollId >= 2n ** 256n) throw new Error("Poll ID in the config is invalid.");
    const [pollData, voted] = await Promise.all([
      read(config.passport, "getPoll", pollId), read(config.passport, "hasVoted", pollId, account),
    ]);
    if (current !== revision) return;
    const poll = decodePoll(pollData);
    if (poll.options.length < 2) {
      ui.poll.textContent = "No poll exists for ID " + pollId + ".";
      return;
    }
    ui["agent-prompt"].textContent = buildAgentPrompt(poll);
    renderPollResults(poll, false);
    const ended = poll.deadline < BigInt(Math.floor(Date.now() / 1000));
    const alreadyVoted = uintAt(voted, 0) === 1n;
    ui.poll.textContent = poll.question
      + (alreadyVoted ? " · Vote already recorded." : ended ? " · Poll closed." : "");
    renderOptions(poll, available && !ended && !alreadyVoted);
    ui.vote.disabled = !available || ended || alreadyVoted;
  } catch (error) {
    if (current === revision) show(messageFor(error), "err");
  }
}

async function send(method, ...args) {
  if (busy || !ready || ui[method].disabled) return;
  const expected = ready;
  const current = ++revision;
  busy = true;
  const button = ui[method];
  const originalText = button.textContent;
  button.textContent = "Sending…";
  ui.options.classList.add("locked");
  for (const key of ["checkIn", "mintBadge", "vote", "connect", "refresh"]) ui[key].disabled = true;
  try {
    const { account, chain } = await identity();
    if (current !== revision || account?.toLowerCase() !== expected.account.toLowerCase() || chain !== expected.chain) {
      throw new Error("Wallet or network changed. Check the status and try again.");
    }
    show("Review and confirm the transaction in your wallet.");
    const hash = await request("eth_sendTransaction", [{
      from: account, to: config.passport, data: dataFor(method, ...args), value: "0x0",
    }]);
    if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error("Wallet returned an invalid transaction hash.");
    showTx(hash);
  } catch (error) {
    show(messageFor(error), "err");
  } finally {
    busy = false;
    button.textContent = originalText;
    ui.options.classList.remove("locked");
    ui.connect.disabled = ui.refresh.disabled = false;
    await refresh();
  }
}

ui.connect.disabled = ui.refresh.disabled = !wallet?.request;
ui.connect.addEventListener("click", async () => {
  ui.connect.disabled = true;
  show("");
  try {
    await request("eth_requestAccounts");
    await refresh();
  } catch (error) {
    show(messageFor(error), "err");
  } finally {
    ui.connect.disabled = false;
  }
});
function onChange() {
  if (!busy) show("");
  void refresh();
}
ui.refresh.addEventListener("click", onChange);
wallet?.on?.("accountsChanged", onChange);
wallet?.on?.("chainChanged", onChange);
ui.checkIn.addEventListener("click", () => send("checkIn"));
ui.mintBadge.addEventListener("click", () => send("mintBadge"));
ui.vote.addEventListener("click", () => send("vote", config.pollId, selectedOption));
// No auto-connect on page load: the wallet is only touched after the user
// clicks Connect or Refresh, so installed extensions (OKX, Phantom, and
// others) never pop up a connect prompt on refresh.
// Stats count up from zero on load. Skipped when the user prefers
// reduced motion, so the numbers simply appear.
const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
function animateCount(element, target) {
  if (!element || !Number.isFinite(target)) return;
  if (prefersReducedMotion) {
    element.textContent = String(target);
    return;
  }
  const start = performance.now();
  const duration = 800;
  const step = now => {
    const progress = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    element.textContent = String(Math.round(target * eased));
    if (progress < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
async function loadStats() {
  try {
    const response = await fetch("./data/stats.json?v=" + Date.now(), { cache: "no-store" });
    if (!response.ok) return;
    const stats = await response.json();
    const set = (id, value) => animateCount(document.getElementById(id), Number(value));
    set("stat-addresses", stats.unique_addresses);
    set("stat-checkins", stats.checkins);
    set("stat-badges", stats.badges);
    set("stat-votes", stats.votes);
    set("stat-polls", stats.polls);
    if (stats.label) {
      const note = document.getElementById("stats-note");
      if (note) note.textContent = stats.label + ".";
    }
    if (Number.isFinite(Number(stats.unique_addresses))) {
      const count = Number(stats.unique_addresses);
      const fill = document.getElementById("target-fill");
      const label = document.getElementById("target-label");
      if (fill) fill.style.width = Math.min(100, (count / 30) * 100) + "%";
      if (label) label.textContent = count + " of 30 target Agent ID addresses";
    }
  } catch {
    // The static numbers in the HTML stay visible if the stats file cannot be loaded.
  }
}
void loadStats();
void loadPublicPoll();

// Reveal sections as they scroll into view. The hidden state only applies
// when JS runs (html.js), so content is never invisible without JS.
document.documentElement.classList.add("js");
if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add("visible");
        observer.unobserve(entry.target);
      }
    }
  }, { threshold: 0.12 });
  for (const element of document.querySelectorAll(".reveal")) observer.observe(element);
} else {
  for (const element of document.querySelectorAll(".reveal")) element.classList.add("visible");
}
