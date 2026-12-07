import { createClient, createAccount, generatePrivateKey } from "genlayer-js";
import * as M from "./markets";

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const short = (a: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
const txLink = (h: string) => `<a class="mono" target="_blank" rel="noopener" href="${M.EXPLORER}/tx/${h}">${short(h)}</a>`;
const toWei = (gen: number) => BigInt(Math.round(gen * 1e6)) * 10n ** 12n;
const when = (ts: number) => new Date(ts * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const reader = M.readClient();
let writer: M.Client | null = null;
let me = "";
let mode: "demo" | "metamask" | "" = "";
let busy = false;
let filter: "all" | "trading" | "resolve" | "resolved" | "mine" = "all";

// ------------------------------------------------------------------ wallet
const DEMO_KEY = "gl-oracle-demo";
const LAST = "gl-oracle-last";

async function fund(addr: string) {
  // studionet faucet RPC (test GEN only)
  await fetch(M.CHAIN.rpcUrls.default.http[0], {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sim_fundAccount", params: [addr, 10 ** 20] }),
  });
}

async function useDemo() {
  let k = localStorage.getItem(DEMO_KEY) as `0x${string}` | null;
  const fresh = !k;
  if (!k) {
    k = generatePrivateKey();
    localStorage.setItem(DEMO_KEY, k);
  }
  const acct = createAccount(k);
  writer = createClient({ chain: M.CHAIN, account: acct });
  me = acct.address;
  mode = "demo";
  localStorage.setItem(LAST, "demo");
  if (fresh) await fund(me);
  await renderWallet();
  await loadMarkets();
}

async function useMetaMask() {
  const eth = (window as any).ethereum;
  if (!eth) return alert("MetaMask not found. Use the demo wallet instead.");
  const [addr] = await eth.request({ method: "eth_requestAccounts" });
  writer = createClient({ chain: M.CHAIN, account: addr, provider: eth } as any);
  await writer.connect("studionet");
  me = addr;
  mode = "metamask";
  localStorage.removeItem(LAST);
  await renderWallet();
  await loadMarkets();
}

async function renderWallet() {
  const w = $("#wallet");
  if (!me) {
    w.innerHTML = `<b>Connect to create, stake or resolve</b>
      <div class="btns"><button id="mm">MetaMask</button><button id="demo" class="ghost">Demo wallet</button></div>
      <span class="small">The demo wallet is a throwaway studionet key kept in this browser and auto-funded with test GEN. Reading markets needs no wallet.</span>`;
    $("#mm").onclick = () => useMetaMask().catch(err);
    $("#demo").onclick = () => useDemo().catch(err);
    return;
  }
  const bal = await reader.getBalance({ address: me as M.Hex }).catch(() => 0n);
  w.innerHTML = `<div><b>${mode === "demo" ? "Demo wallet" : "MetaMask"}</b> <span class="mono">${esc(me)}</span></div>
    <div>Balance: <b>${M.fmtGen(bal)}</b> <span class="small">(test GEN)</span></div>
    <div class="btns">${mode === "demo" ? `<button id="fund" class="ghost">Top up test GEN</button>` : ""}<button id="out" class="ghost">Disconnect</button></div>`;
  $("#out").onclick = () => { me = ""; writer = null; mode = ""; localStorage.removeItem(LAST); renderWallet(); loadMarkets(); };
  if (mode === "demo") $("#fund").onclick = async () => { await fund(me); renderWallet(); };
}

function err(e: unknown) {
  console.error(e);
  alert(String((e as Error)?.message ?? e).slice(0, 400));
}

/** Run a write, streaming tx hash + outcome into a status element, then refresh. */
async function run(el: HTMLElement, label: string, fn: (cb: (h: string) => void) => Promise<M.WriteResult>, slow = false) {
  if (!writer) return err("Connect a wallet first (the demo wallet works instantly)");
  if (busy) return;
  busy = true;
  const locked = Array.from(document.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
  locked.forEach((b) => (b.disabled = true));
  el.className = "status";
  el.innerHTML = mode === "metamask" ? `${label}… confirm in MetaMask` : `${label}… signing with the demo key`;
  try {
    const r = await fn((h) =>
      (el.innerHTML = `${label}… tx ${txLink(h)} sent, waiting for validator consensus${slow ? " — every validator is reading the sources and answering on its own, this takes a few minutes" : ""}`));
    el.className = `status ${r.ok ? "ok" : "err"}`;
    el.innerHTML = `${r.ok ? "Done" : "Contract rejected it"} — tx ${txLink(r.hash)}${r.ok ? "" : " (see the explorer for the reason)"}`;
  } catch (e) {
    el.className = "status err";
    el.textContent = String((e as Error)?.message ?? e).slice(0, 300);
  } finally {
    busy = false;
    locked.forEach((b) => (b.disabled = false));
    const msg = el.innerHTML, cls = el.className, id = el.id;
    await renderWallet().catch(() => {});
    await loadMarkets().catch(() => {});
    const again = document.getElementById(id);
    if (again) { again.innerHTML = msg; again.className = cls; }
  }
}

// ----------------------------------------------------------------- markets
let cache: { m: M.Market; pos: M.Position | null }[] = [];

async function loadMarkets() {
  const box = $("#markets");
  let list: M.Market[];
  try {
    try {
      list = await M.listMarkets(reader);
    } catch {
      await new Promise((r) => setTimeout(r, 2500)); // studionet reads can fail transiently
      list = await M.listMarkets(reader);
    }
  } catch (e) {
    box.innerHTML = `<p class="status err">Could not read the contract: ${esc(String((e as Error).message ?? e))}</p>`;
    return;
  }
  const positions = me
    ? await Promise.all(list.map((m) => M.getPosition(reader, m.id, me).catch(() => null)))
    : list.map(() => null);
  cache = list.map((m, i) => ({ m, pos: positions[i] }));
  const pot = list.reduce((s, m) => s + m.yes_pool + m.no_pool, 0n);
  $("#stats").innerHTML = `<span><b>${list.length}</b> markets</span><span><b>${list.filter((m) => m.status === "resolved").length}</b> resolved by consensus</span><span><b>${M.fmtGen(pot)}</b> staked in total</span>`;
  render();
}

function render() {
  const box = $("#markets");
  const now = Date.now() / 1000;
  const shown = cache.filter(({ m, pos }) => {
    const ph = M.phase(m, now);
    if (filter === "trading") return ph === "trading";
    if (filter === "resolve") return ph === "resolvable" || ph === "cooldown";
    if (filter === "resolved") return ph === "resolved";
    if (filter === "mine") return !!pos && (pos.yes > 0n || pos.no > 0n);
    return true;
  });
  if (!shown.length) {
    box.innerHTML = `<p class="small">${cache.length ? "No markets match this filter." : "No markets yet. Create the first one below."}</p>`;
    return;
  }
  box.innerHTML = shown.map(({ m, pos }) => card(m, pos, now)).join("");
  shown.forEach(({ m }) => wire(m));
}

function bar(m: M.Market) {
  const y = M.yesShare(m);
  if (y === null) return `<div class="bar empty"><span>No stakes yet</span></div>`;
  return `<div class="bar"><div class="yes" style="width:${y}%"><span>YES ${y.toFixed(0)}%</span></div><div class="no" style="width:${100 - y}%"><span>NO ${(100 - y).toFixed(0)}%</span></div></div>`;
}

function sourcesList(m: M.Market) {
  return `<ol class="sources">${m.sources
    .map((u, i) => {
      const r = m.reachable.length === m.sources.length
        ? m.reachable[i] ? `<span class="mark y" title="read by the leader">✓ read</span>` : `<span class="mark n" title="could not be fetched">✗ unreachable</span>`
        : "";
      return `<li><span class="sid">S${i + 1}</span><a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u)}</a> ${r}</li>`;
    })
    .join("")}</ol>`;
}

function verdict(m: M.Market) {
  const head: Record<string, string> = {
    YES: m.refund ? "Resolved YES — nobody backed YES, so every stake is refunded" : "Resolved YES — YES stakers split the pot",
    NO: m.refund ? "Resolved NO — nobody backed NO, so every stake is refunded" : "Resolved NO — NO stakers split the pot",
    INVALID: "INVALID — the sources could not settle it, every stake is refunded",
  };
  return `<div class="verdict ${m.outcome.toLowerCase()}">
    <div class="verdict-head"><b>${head[m.outcome] ?? m.outcome}</b><span class="small">validators' consensus · ${when(m.resolved_at)}</span></div>
    <p>${esc(m.rationale)}</p></div>`;
}

function yourPosition(m: M.Market, pos: M.Position | null) {
  if (!pos || (pos.yes === 0n && pos.no === 0n)) return "";
  const parts = [pos.yes > 0n ? `YES ${M.fmtGen(pos.yes)}` : "", pos.no > 0n ? `NO ${M.fmtGen(pos.no)}` : ""].filter(Boolean).join(" · ");
  let tail = "";
  if (m.status === "resolved") {
    if (pos.claimed) tail = `<span class="ok">claimed ${M.fmtGen(pos.payout)}</span>`;
    else if (pos.payout > 0n) tail = `<button id="claim-${m.id}">Claim ${M.fmtGen(pos.payout)}</button>`;
    else tail = `<span class="small">your side lost</span>`;
  }
  return `<div class="you"><span>Your position: <b>${parts}</b></span>${tail}</div>`;
}

function actions(m: M.Market, now: number) {
  const ph = M.phase(m, now);
  if (ph === "trading")
    return `<div class="act inline"><input id="amt-${m.id}" type="number" min="0.0001" step="any" value="0.1" aria-label="Stake in GEN" />
      <button id="yes-${m.id}" class="yesbtn">Stake YES <span class="small">×${M.multiplier(m, "YES").toFixed(2)}</span></button>
      <button id="no-${m.id}" class="nobtn">Stake NO <span class="small">×${M.multiplier(m, "NO").toFixed(2)}</span></button></div>
      <span class="small">Payout multiple if that side wins, for 1 GEN at current pools. Staking closes ${when(m.deadline)}.</span>`;
  if (ph === "resolvable")
    return `<div class="act"><button id="resolve-${m.id}" class="primary">Resolve with GenLayer validators</button>
      <span class="small">Deadline passed. Anyone can trigger it: each validator reads the sources and the answer stands only if they agree.</span></div>`;
  if (ph === "cooldown")
    return `<span class="small">Last check: sources don't report the result yet (attempt ${m.attempts}/3). Next try after ${when(m.last_attempt + M.RETRY_COOLDOWN)}.</span>`;
  return "";
}

function card(m: M.Market, pos: M.Position | null, now: number) {
  const ph = M.phase(m, now);
  const label = { trading: "trading", resolvable: "awaiting resolve", cooldown: "too early, retry", resolved: m.outcome }[ph];
  return `<article class="card">
    <div class="card-top"><h3>#${m.id} · ${esc(m.question)}</h3><span class="pill ${ph} ${m.outcome.toLowerCase()}">${esc(label)}</span></div>
    <div class="meta"><span>Pot <b>${M.fmtGen(m.yes_pool + m.no_pool)}</b></span><span>YES ${M.fmtGen(m.yes_pool)} · NO ${M.fmtGen(m.no_pool)}</span>
      <span>${m.stakers} staker${m.stakers === 1 ? "" : "s"}</span><span>Deadline ${when(m.deadline)}</span><span>by <span class="mono">${short(m.creator)}</span></span></div>
    ${bar(m)}
    ${m.criteria ? `<details><summary>Resolution criteria</summary><p class="crit">${esc(m.criteria)}</p></details>` : ""}
    <div><b class="small">Resolution sources</b>${sourcesList(m)}</div>
    ${m.status === "resolved" ? verdict(m) : ""}
    ${yourPosition(m, pos)}
    ${actions(m, now)}
    <div class="status" id="st-${m.id}"></div>
  </article>`;
}

function wire(m: M.Market) {
  const st = () => $(`#st-${m.id}`);
  const on = (id: string, fn: () => void) => {
    const el = document.getElementById(`${id}-${m.id}`);
    if (el) el.onclick = fn;
  };
  const bet = (side: M.Side) => {
    const gen = Number((document.getElementById(`amt-${m.id}`) as HTMLInputElement).value);
    if (!(gen > 0)) return err("Enter a stake above 0");
    run(st(), `Staking ${gen} GEN on ${side}`, (cb) => M.stake(writer!, m.id, side, toWei(gen), cb));
  };
  on("yes", () => bet("YES"));
  on("no", () => bet("NO"));
  on("resolve", () => run(st(), "Resolving", (cb) => M.resolve(writer!, m.id, cb), true));
  on("claim", () => run(st(), "Claiming", (cb) => M.claim(writer!, m.id, cb)));
}

// ------------------------------------------------------------------ create
function defaultDeadline() {
  const d = new Date(Date.now() + 24 * 3600 * 1000);
  d.setSeconds(0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
$<HTMLInputElement>("[name=deadline]").value = defaultDeadline();

$<HTMLFormElement>("#create-form").onsubmit = (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target as HTMLFormElement);
  const sources = ["s1", "s2", "s3"].map((k) => String(f.get(k) ?? "").trim()).filter(Boolean);
  if (!sources.length) return err("Add at least one resolution source");
  if (sources.some((s) => !/^https:\/\/\S+$/.test(s))) return err("Sources must be public https:// links");
  const deadline = Math.floor(new Date(String(f.get("deadline"))).getTime() / 1000);
  if (!(deadline > Date.now() / 1000 + 150)) return err("Deadline must be at least a few minutes ahead");
  run($("#create-status"), "Creating market", (cb) =>
    M.createMarket(writer!, String(f.get("question")).trim(), String(f.get("criteria")).trim(), sources, deadline, cb));
};

document.querySelectorAll<HTMLButtonElement>(".filters button").forEach((b) => {
  b.onclick = () => {
    filter = b.dataset.f as typeof filter;
    document.querySelectorAll(".filters button").forEach((x) => x.classList.toggle("on", x === b));
    render();
  };
});
$("#refresh").onclick = () => loadMarkets();
const cl = $<HTMLAnchorElement>("#contract-link");
cl.href = `${M.EXPLORER}/address/${M.CONTRACT_ADDRESS}`;
cl.textContent = short(M.CONTRACT_ADDRESS);
(async () => {
  if (localStorage.getItem(LAST) === "demo") await useDemo().catch(() => renderWallet());
  else { await renderWallet(); await loadMarkets(); }
})();
