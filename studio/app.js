// Rudransh Studio: a static screen over the private pipeline repo. This file is public, so it holds no keys and no
// episode data. The owner's GitHub token stays in this browser and is sent only to api.github.com.
"use strict";

const REPO = "rudranshtoons/rudransh-pipeline";
const API = `https://api.github.com/repos/${REPO}`;
const TOKEN_URL = "https://github.com/settings/personal-access-tokens/new?" + new URLSearchParams({
  name: "Rudransh Studio", description: "Studio screen: read episodes, start pipeline jobs",
  target_name: "rudranshtoons", expires_in: "365", contents: "read", actions: "write",
});
const STORY_COST = 45, VIDEO_COST = 180;

const $app = document.getElementById("app");
const store = {
  get token() { return localStorage.getItem("studio.token") || ""; },
  set token(v) { v ? localStorage.setItem("studio.token", v) : localStorage.removeItem("studio.token"); },
  get jobs() { try { return JSON.parse(localStorage.getItem("studio.jobs")) || []; } catch { return []; } },
  set jobs(v) { localStorage.setItem("studio.jobs", JSON.stringify(v)); },
};
const state = { episodes: [], ideas: null, config: {}, spend: 0, previews: {}, runs: [], error: "" };
const blobs = new Map(), media = new Map();
let timer, shown = "";

// ---------- helpers ----------

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}
const link = (href, text) => h("a", { href, target: "_blank", rel: "noopener noreferrer" }, text);
const rupees = (n) => "₹" + Math.round(n).toLocaleString("en-IN");
const views = (n) => n >= 1e7 ? (n / 1e7).toFixed(1) + " crore" : n >= 1e5 ? (n / 1e5).toFixed(1) + " lakh" : n.toLocaleString("en-IN");
const when = (d) => new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

function toast(text) {
  const t = document.getElementById("toast");
  t.textContent = text;
  t.classList.add("on");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("on"), 4500);
}

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function api(path, { accept = "application/vnd.github+json", ...opts } = {}) {
  let r;
  try {
    r = await fetch(API + path, {
      cache: "no-store", ...opts,
      headers: { Accept: accept, Authorization: `Bearer ${store.token}`, "X-GitHub-Api-Version": "2022-11-28" },
    });
  } catch {
    throw new ApiError(0, "Internet nahi mil raha. Connection dekh kar dobara koshish karo.");
  }
  if (r.status === 401) throw new ApiError(401, "GitHub token galat hai ya expire ho gaya. Naya token banao.");
  if (!r.ok) throw new ApiError(r.status, `GitHub ne mana kiya (${r.status}).`);
  return r;
}

async function json(sha) {
  if (!blobs.has(sha)) {
    const r = await api(`/git/blobs/${sha}`, { accept: "application/vnd.github.raw+json" });
    blobs.set(sha, JSON.parse(await r.text()));
  }
  return blobs.get(sha);
}

async function mediaUrl(file, type) {
  if (!media.has(file.sha)) {
    const r = await api(`/git/blobs/${file.sha}`, { accept: "application/vnd.github.raw+json" });
    media.set(file.sha, URL.createObjectURL(new Blob([await r.arrayBuffer()], { type })));
  }
  return media.get(file.sha);
}

// ---------- loading ----------

async function load() {
  const [main, prev, runs] = await Promise.all([
    api("/git/trees/main?recursive=1").then((r) => r.json()),
    api("/git/trees/previews?recursive=1").then((r) => r.json()).catch((e) => {
      if (e.status === 404 || e.status === 409) return { tree: [] };
      throw e;
    }),
    api("/actions/runs?event=workflow_dispatch&per_page=30").then((r) => r.json()),
  ]);
  const files = Object.fromEntries(main.tree.map((f) => [f.path, f.sha]));
  const month = new Date().toISOString().slice(0, 7);
  const get = (p) => (files[p] ? json(files[p]) : null);
  const ids = Object.keys(files).map((p) => p.match(/^data\/episodes\/([^/]+)\/status\.json$/)?.[1]).filter(Boolean);
  const [config, ideas, spend, episodes] = await Promise.all([
    get("config/channel.json"), get("data/ideas.json"), get(`data/spend/${month}.json`),
    Promise.all(ids.map(async (id) => ({
      id, st: await get(`data/episodes/${id}/status.json`), script: await get(`data/episodes/${id}/script.json`),
    }))),
  ]);
  state.config = config || {};
  state.ideas = ideas;
  state.spend = Object.values(spend || {}).reduce((a, b) => a + b, 0);
  state.episodes = episodes.filter((e) => e.script && e.st).sort((a, b) => b.id.localeCompare(a.id));
  state.previews = {};
  for (const f of prev.tree) {
    const [ep, name] = f.path.split("/");
    if (name) (state.previews[ep] ||= {})[name] = { sha: f.sha, size: f.size };
  }
  state.runs = runs.workflow_runs;
  settleJobs();
}

// Match what was started here to its GitHub run, and drop it once the run has finished well.
function settleJobs() {
  store.jobs = store.jobs.map((j) => {
    const run = state.runs.find((r) => r.display_title.split(" ").includes(j.tag));
    if (run) return { ...j, url: run.html_url, status: run.status, conclusion: run.conclusion };
    return Date.now() - j.at > 10 * 60e3 ? { ...j, status: "completed", conclusion: "lost" } : j;
  }).filter((j) => j.conclusion !== "success");
}
const busy = (test) => store.jobs.some((j) => !j.conclusion && test(j));

async function refresh() {
  clearTimeout(timer);
  if (!store.token) return draw();
  try {
    await load();
    state.error = "";
  } catch (e) {
    state.error = e.message;
    if (e.status === 401) { store.token = ""; }
    if (e.status === 404 || e.status === 403) state.error += " Token mein sahi repository chuni hai kya?";
  }
  draw();
  timer = setTimeout(refresh, store.jobs.some((j) => !j.conclusion) ? 8000 : 60000);
}

const LABEL = {
  ideas: "Agent naye ideas dhoondh raha hai", story: "Agent story likh raha hai", ok: "Approve save ho raha hai",
  no: "Aapka faisla save ho raha hai", preview: "Preview taiyar ho raha hai", make: "Video ban raha hai",
};
const TIME = { ideas: "1-2 minute", story: "3-5 minute", ok: "1 minute se kam", no: "1 minute se kam", preview: "2-4 minute", make: "1-2 ghante" };

async function start(job, inputs = {}, name = "") {
  const tag = "s" + crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
  const wf = job === "make" ? "pipeline.yml" : "studio.yml";
  document.querySelectorAll("button").forEach((b) => { b.disabled = true; });
  try {
    await api(`/actions/workflows/${wf}/dispatches`, {
      method: "POST", body: JSON.stringify({ ref: "main", inputs: { job, tag, ...inputs } }),
    });
    store.jobs = [...store.jobs.filter((j) => !j.conclusion), { job, tag, name, at: Date.now(), ep: inputs.episode || "", idea: inputs.idea_id || "" }];
    toast(LABEL[job] + "…");
    if (location.hash && ["ok", "no", "story", "make"].includes(job)) location.hash = "";
    draw(true);
    clearTimeout(timer);
    timer = setTimeout(refresh, 5000);
    return true;
  } catch (e) {
    toast(e.status === 403 ? "Token mein 'Actions: Read and write' permission nahi hai." : e.message);
    draw(true);
    return false;
  }
}

// ---------- screens ----------

const STATUS = {
  script_review: ["Story aapke approval par", true], story_ok: ["Story pasand, video banna baaki"], scripted: ["Story taiyar"],
  making: ["Video ban raha hai"], made: ["Quality check ho raha hai"], qa_passed: ["Quality check pass"],
  in_review: ["Video aapke approval par", true], approved: ["Approved, shaam 6 baje post hoga"],
  posting_reels: ["Post ho gaya, reels ja rahi hain"], posted: ["Post ho gaya"], rejected: ["Reject kiya"],
  qa_failed: ["Quality check mein ruka"], archived: ["Purana test"],
};
const title = (e) => e.script.title_hi || e.script.title_en;

function draw(force) {
  const [, view, id] = location.hash.match(/^#(ep)\/([a-z0-9-]+)$/) || [];
  const money = document.getElementById("money");
  const cap = state.config.budget_total_inr_per_month;
  money.hidden = !store.token || !cap;
  if (cap) money.replaceChildren(`${rupees(state.spend)} / ${rupees(cap)} is mahine`,
    h("progress", { max: cap, value: Math.min(cap, state.spend), "aria-label": "Is mahine ka kharcha" }));
  // Do not redraw over someone typing or watching; only when something really changed.
  const now = JSON.stringify([location.hash, !!store.token, state, store.jobs]);
  if (!force && now === shown) return;
  const active = document.activeElement;
  const typing = /TEXTAREA|INPUT/.test(active?.tagName || "") || [...document.querySelectorAll("textarea")].some((t) => t.value.trim());
  if (!force && (typing || document.querySelector("video")) && $app.dataset.view === location.hash && store.token) return;
  shown = now;
  $app.dataset.view = location.hash;
  if (!store.token) return $app.replaceChildren(...setup());
  const ep = view && state.episodes.find((e) => e.id === id);
  $app.replaceChildren(...(ep ? episode(ep) : home()));
}

function setup() {
  const input = h("input", { type: "password", id: "tok", autocomplete: "off", placeholder: "github_pat_…", spellcheck: false });
  const save = async (ev) => {
    ev.preventDefault();
    store.token = input.value.trim();
    if (!store.token) return;
    state.error = "";
    try {
      await load();
    } catch (e) {
      state.error = e.message + (e.status === 404 || e.status === 403 ? " Token mein rudransh-pipeline repository chuno." : "");
      store.token = "";
    }
    draw(true);
    if (store.token) refresh();
  };
  return [
    h("h1", {}, "Is phone ya computer ko ek baar jodo"),
    h("p", {}, "Aapke episodes private hain, isliye screen ko aapke GitHub ki ek chhoti chaabi (token) chahiye. Yeh sirf isi browser mein rehti hai."),
    state.error && h("p", { class: "note", role: "alert" }, state.error),
    h("ol", { class: "steps card" }, ...[
      [link(TOKEN_URL, "GitHub par token page kholo"), ". Zyadatar cheezein pehle se bhari hongi."],
      ["Repository access mein ", h("b", {}, "Only select repositories"), " chuno, phir ", h("b", {}, "rudransh-pipeline"), "."],
      ["Permissions mein dekh lo: ", h("b", {}, "Actions: Read and write"), " aur ", h("b", {}, "Contents: Read-only"), "."],
      [h("b", {}, "Generate token"), " dabao, copy karo aur yahan paste karo."],
    ].map((x) => h("li", { class: "" }, ...x))),
    h("form", { onsubmit: save }, h("br"), h("label", { htmlFor: "tok" }, "Token"), input, h("button", { class: "go", type: "submit" }, "Jodo")),
    h("p", { class: "quiet" }, "Kisi aur ke phone ya computer par mat jodna."),
  ];
}

function home() {
  const jobs = store.jobs;
  const need = state.episodes.filter((e) => STATUS[e.st.status]?.[1] && !busy((j) => j.ep === e.id));
  const rest = state.episodes.filter((e) => e.st.status !== "replaced" && !need.includes(e));
  return [
    state.error && h("p", { class: "note", role: "alert" }, state.error),
    jobs.length > 0 && h("section", { "aria-label": "Chal raha kaam" }, jobs.map(work)),
    need.length > 0 && h("section", {}, h("div", { class: "head" }, h("div", {}, h("h2", {}, "Aapka faisla chahiye"))),
      h("div", { class: "need" }, need.map(needCard))),
    ideas(),
    rest.length > 0 && h("section", {}, h("div", { class: "head" }, h("h2", {}, "Sab episodes")),
      h("ul", { class: "list" }, rest.map((e) => h("li", {}, h("a", { href: `#ep/${e.id}` },
        h("span", {}, h("strong", {}, title(e))), h("span", { class: "tag" }, (STATUS[e.st.status] || [e.st.status])[0])))))),
    h("p", { class: "quiet" }, h("button", { onclick: () => { store.token = ""; store.jobs = []; location.hash = ""; draw(true); } }, "Is browser se token hatao")),
  ].filter(Boolean);
}

function work(j) {
  if (!j.conclusion) {
    return h("div", { class: "work" }, h("span", { class: "spin", "aria-hidden": "true" }),
      h("div", {}, h("p", {}, h("b", {}, LABEL[j.job])), h("p", { class: "quiet" }, [j.name, `lagbhag ${TIME[j.job]}`].filter(Boolean).join(" · "))));
  }
  return h("div", { class: "work fail", role: "alert" }, h("div", {}, h("p", {}, h("b", {}, "Yeh kaam poora nahi hua: "), LABEL[j.job]),
    h("p", { class: "quiet" }, j.name, " ", j.url && link(j.url, "GitHub par wajah dekho"))),
  h("button", { onclick: () => { store.jobs = store.jobs.filter((x) => x.tag !== j.tag); draw(true); } }, "Hatao"));
}

function thumb(e) {
  const f = state.previews[e.id]?.["thumb.jpg"];
  if (!f) return null;
  const img = h("img", { class: "thumb", alt: "" });
  mediaUrl(f, "image/jpeg").then((u) => { img.src = u; }).catch(() => img.remove());
  return img;
}

function needCard(e) {
  const video = e.st.status === "in_review";
  return h("div", { class: "card" }, video && thumb(e),
    h("div", { class: "txt" }, h("h3", {}, title(e)), h("p", { class: "quiet" }, video ? autoApprove(e) : e.script.logline)),
    h("a", { class: "btn go", href: `#ep/${e.id}` }, video ? "Video dekho" : "Story padho"));
}

function autoApprove(e) {
  const hrs = state.config.auto_approve_after_hours;
  if (!hrs || !e.st.sent_at) return "Dekh kar approve ya reject karo.";
  return `Reject nahi kiya to ${when(new Date(e.st.sent_at).getTime() + hrs * 3600e3)} ke baad apne aap approve ho jayega.`;
}

function ideas() {
  const data = state.ideas;
  const open = (data?.ideas || []).filter((i) => !i.used && !busy((j) => j.idea === i.id));
  const writing = busy((j) => j.job === "story");
  const finding = busy((j) => j.job === "ideas");
  const own = h("textarea", { id: "own", maxLength: 2000, placeholder: "Jaise: Dadi pehli baar video call karti hain aur ulta camera on ho jata hai" });
  return h("section", {},
    h("div", { class: "head" },
      h("div", {}, h("h2", {}, "Trend se nikle ideas"),
        h("p", { class: "quiet" }, !data ? "Agent ne abhi ideas nahi banaye." : data.trend_videos
          ? `${data.trend_videos} trending videos dekh kar, ${when(data.made_at)}`
          : `YouTube ka trend data nahi mila, isliye bina trend ke. ${when(data.made_at)}`)),
      h("button", { disabled: finding, onclick: () => start("ideas") }, finding ? "Dhoondh raha hai…" : "Naye ideas lao")),
    h("div", { class: "ideas" }, open.map((i) => h("article", { class: "card idea" },
      h("div", {}, h("h3", {}, i.title), h("p", {}, i.pitch)),
      h("p", { class: "trend" }, i.why_now, " ", i.trends.slice(0, 1).map((t) =>
        link(`https://www.youtube.com/watch?v=${encodeURIComponent(t.id)}`, `Trend dekho (${views(t.views)} views)`))),
      h("button", { class: "go", disabled: writing, onclick: () => start("story", { idea_id: i.id }, i.title) }, "Iski story likho")))),
    data && !open.length && h("p", { class: "note" }, "Saare ideas use ho gaye. Naye ideas lao dabao."),
    h("details", {}, h("summary", {}, "Apna idea dena hai?"),
      h("form", { onsubmit: (ev) => { ev.preventDefault(); const v = own.value.trim(); if (v) { own.value = ""; start("story", { idea: v }, v.slice(0, 60)); } } },
        h("label", { htmlFor: "own" }, "Aapka idea"), own, h("button", { class: "go", type: "submit", disabled: writing }, "Story likho"))),
    h("p", { class: "quiet" }, `Ek story ka kharcha lagbhag ${rupees(STORY_COST)}. Video ka kharcha story pasand karne ke baad hi lagta hai.`));
}

function player(e, name, label, cls = "") {
  const f = state.previews[e.id]?.[name];
  if (!f) return null;
  const box = h("div", { class: `player ${cls}` });
  const poster = thumb(e);
  if (poster) { poster.className = ""; box.append(poster); }
  const btn = h("button", { class: "go", onclick: async () => {
    btn.disabled = true;
    btn.textContent = "Video aa raha hai…";
    try {
      const src = await mediaUrl(f, "video/mp4");
      const v = h("video", { src, controls: true, playsInline: true });
      box.classList.add("on");
      box.replaceChildren(v);
      v.play().catch(() => {});
    } catch (err) {
      btn.disabled = false;
      btn.textContent = "Dobara koshish karo";
      toast(err.message);
    }
  } }, `▶ ${label} (${(f.size / 1e6).toFixed(1)} MB)`);
  box.append(btn);
  return box;
}

function episode(e) {
  const s = e.st.status, paused = !!state.config.making_paused, waiting = busy((j) => j.ep === e.id);
  const pv = state.previews[e.id];
  const reels = Object.keys(pv || {}).filter((n) => /^reel_\d+\.mp4$/.test(n)).sort();
  const videoMade = ["in_review", "approved", "posting_reels", "posted", "archived", "qa_passed"].includes(s);
  const cost = `lagbhag ${rupees(VIDEO_COST)}`;
  return [
    h("p", {}, h("a", { href: "#" }, "← Wapas")),
    h("span", { class: STATUS[s]?.[1] ? "tag sun" : "tag" }, (STATUS[s] || [s])[0]),
    h("h1", {}, title(e)),
    h("p", {}, e.script.logline),
    s === "in_review" && h("p", { class: "note" }, autoApprove(e)),
    ["rejected", "qa_failed"].includes(s) && e.st.reason && h("p", { class: "note" }, "Wajah: ", e.st.reason),
    ["script_review", "story_ok", "scripted"].includes(s) && paused &&
      h("p", { class: "note" }, "Video banana abhi ruka hua hai, jab tak aap naye engine ka sample approve nahi karte. Story abhi pasand kar sakte ho."),
    player(e, "episode.mp4", "Poora episode dekho"),
    reels.length > 0 && h("details", {}, h("summary", {}, `${reels.length} reels dekho`), reels.map((n, i) => player(e, n, `Reel ${i + 1}`, "reel"))),
    videoMade && h("p", { class: "row" },
      !pv?.["episode.mp4"] && h("button", { disabled: waiting, onclick: () => start("preview", { episode: e.id }, title(e)) }, waiting ? "Preview ban raha hai…" : "Preview taiyar karo"),
      link(`https://github.com/${REPO}/releases/tag/ep-${encodeURIComponent(e.id)}`, "HD file GitHub par")),
    h("details", { open: !videoMade }, h("summary", {}, "Poori story"),
      e.script.scenes.map((sc) => h("div", { class: "scene" }, sc.lines.map((l) => h("p", { class: "line" }, h("b", {}, l.speaker), h("span", { lang: "hi" }, l.hi))))),
      h("p", { class: "scene" }, h("b", {}, "Seekh: "), e.script.moral)),
    waiting ? h("p", { class: "note" }, "Is episode par kaam chal raha hai…") : actions(e, s, paused, cost),
  ].filter(Boolean);
}

function actions(e, s, paused, cost) {
  const bar = h("div", { class: "bar" });
  const name = title(e);
  const go = (job, inputs = {}) => start(job, { episode: e.id, ...inputs }, name);
  const make = () => h("button", { class: "go", onclick: () => go("make") }, `Video banao (${cost})`);
  const ask = (label, button, cls, send, required) => {
    const box = h("textarea", { id: "why", maxLength: 1000 });
    bar.replaceChildren(h("form", { onsubmit: (ev) => {
      ev.preventDefault();
      const v = box.value.trim();
      if (required && !v) { box.focus(); return; }
      box.value = "";
      send(v);
    } }, h("label", { htmlFor: "why" }, label), box,
    h("div", { class: "row" }, h("button", { class: cls, type: "submit" }, button), h("button", { type: "button", onclick: () => { box.value = ""; draw(true); } }, "Rehne do"))));
    box.focus();
  };
  const reject = h("button", { class: "no", onclick: () => ask("Kya pasand nahi aaya? Agent agli baar dhyan rakhega.", "Reject karo", "no", (reason) => go("no", { reason })) }, "Reject");
  const rewrite = h("button", { onclick: () => ask(`Kya badalna hai? (nayi story, lagbhag ${rupees(STORY_COST)})`, "Dobara likho", "go", (reason) => go("story", { reason }), true) }, "Badlav karao");
  const row = {
    script_review: () => [paused ? h("button", { class: "go", onclick: () => go("ok") }, "Story pasand hai") : make(), rewrite, reject],
    story_ok: () => [!paused && make(), rewrite, reject],
    scripted: () => [!paused && make()],
    in_review: () => [h("button", { class: "go", onclick: () => go("ok") }, "Approve karo"), reject],
    approved: () => [reject],
  }[s]?.().filter(Boolean);
  if (!row?.length) return null;
  bar.append(h("div", { class: "row" }, row));
  return bar;
}

addEventListener("hashchange", () => { draw(true); scrollTo(0, 0); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
refresh();
