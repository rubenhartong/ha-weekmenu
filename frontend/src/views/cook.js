import { html, nothing } from "lit";
import { I, icon } from "../icons.js";
import { DISH, cap, dayName, eur, isoDay, mmss, plural, shortDate, timerFromText } from "../format.js";

function chosenRecipes(p) {
  if (!p.days) return (p.plan?.recipes || []).map((r) => ({ r, day: null, date: null }));
  return p.days
    .filter((d) => d.choice && d.choice !== "none")
    .map((d) => ({ r: p.recipe(d.choice), day: d.day, date: d.date }))
    .filter((x) => x.r);
}

export function cookPick(p) {
  const list = chosenRecipes(p);
  const today = isoDay();
  const week = list.length
    ? html`<div class="sh" style="margin-top:4px"><h2>Deze week</h2></div>
      <div class="pick">${list.map(({ r, day, date }) => {
        const now = date === today;
        return pickRow({
          cls: now ? "now" : "",
          r,
          over: day ? (now ? "Vanavond" : cap(dayName(day))) : "",
          meta: [r.minutes ? `${r.minutes} min` : "", plural((r.steps || []).length, "stap", "stappen")],
          rating: r.rating,
          go: () => p.openCook(r.id),
        });
      })}</div>`
    : html`<div class="note">${icon(I.info, "sm")}<span>${p.days ? "Nog geen gerechten gekozen voor deze week. Hieronder vind je alle recepten." : "Nog geen recepten deze week."}</span></div>`;
  return html`${timersBar(p)}${week}${recipeBook(p, new Set(list.map((x) => x.r.id)))}`;
}

function pickRow({ cls = "", r, over = "", meta = [], rating = null, go }) {
  const src = DISH(r);
  return html`<button class=${cls} @click=${go}>
    <span class="pthumb">${src ? html`<img loading="lazy" referrerpolicy="no-referrer" src=${src} alt="" @error=${(e) => e.target.remove()}>` : html`<span aria-hidden="true">${r.emoji || "🍽️"}</span>`}</span>
    <span class="grow">${over ? html`<span class="muted xs">${over}</span><br>` : nothing}<span style="font-weight:500">${r.title}</span><br>
      <span class="muted sm">${meta.filter(Boolean).join(" · ")}</span></span>
    ${rating ? icon(rating > 0 ? I.up : I.down, "", rating > 0 ? "Lekker gevonden" : "Niet weer") : nothing}${icon(I.chevron)}</button>`;
}

const BOOK_PAGE = 20;
const isoToDate = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ""); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };

/** Every recipe that was ever proposed: this week's other options and earlier weeks, searchable. */
function recipeBook(p, chosen) {
  const q = (p.ui.rq || "").trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const hit = (text) => words.every((w) => text.includes(w));
  const planText = (r) => [r.title, ...(r.ingredients || []).map((x) => (typeof x === "string" ? x : x.text || x.name))].join(" ").toLowerCase();

  const thisWeek = (p.plan?.recipes || []).filter((r) => !chosen.has(r.id) && (!words.length || hit(planText(r))));
  const book = p.book;
  const earlier = (book || [])
    .filter((e) => !e.plan_id && (!words.length || hit(e.search || e.title.toLowerCase())))
    .sort((a, b) => (b.rating === 1) - (a.rating === 1) || (b.chosen || 0) - (a.chosen || 0) || String(b.last_seen).localeCompare(String(a.last_seen)));
  const all = words.length || p.ui.rall;
  const shown = all ? earlier : earlier.slice(0, BOOK_PAGE);

  const thisWeekRows = thisWeek.map((r) => pickRow({
    r,
    meta: [r.minutes ? `${r.minutes} min` : "", r.price != null ? eur(r.price) : "", optionDay(p, r.id)],
    rating: r.rating,
    go: () => p.openCook(r.id),
  }));
  const earlierRows = shown.map((e) => pickRow({
    r: e,
    meta: [e.minutes ? `${e.minutes} min` : "", e.chosen ? `${e.chosen}× gekozen` : "", e.last_seen ? `voorgesteld ${shortDate(isoToDate(e.last_seen))}` : ""],
    rating: e.rating,
    go: () => p.openBook(e.key),
  }));
  const nothingFound = words.length && !thisWeek.length && book && !earlier.length;
  return html`<section class="section" aria-label="Alle recepten" style="margin-top:var(--wm-s6)">
    <div class="sh"><h2>Alle recepten</h2>${book ? html`<span class="meta">${plural(book.length || (p.plan?.recipes || []).length, "recept", "recepten")}</span>` : nothing}</div>
    <div class="field" role="search" style="margin-bottom:var(--wm-s3)">${icon(I.search)}
      <input class="input" id="rsearch" placeholder="Zoek op gerecht of ingrediënt" aria-label="Zoek recept" autocomplete="off" enterkeyhint="search"
        .value=${p.ui.rq || ""} @input=${(e) => p.setUi({ rq: e.target.value })}
        @keydown=${(e) => e.key === "Escape" && p.setUi({ rq: "" })}></div>
    ${thisWeekRows.length ? html`<div class="gh"><span>Ook voorgesteld deze week</span></div><div class="pick">${thisWeekRows}</div>` : nothing}
    ${book === null
      ? html`<div class="skel" style="height:72px;margin-top:var(--wm-s4)"></div>`
      : earlierRows.length
        ? html`<div class="gh"><span>Eerdere weken</span></div><div class="pick">${earlierRows}</div>
          ${!all && earlier.length > BOOK_PAGE ? html`<div class="actions" style="margin-top:var(--wm-s3)"><button class="btn plain" @click=${() => p.setUi({ rall: true })}>Toon alle ${earlier.length}</button></div>` : nothing}`
        : nothing}
    ${nothingFound ? html`<div class="empty">${icon(I.search)}<p>Geen recept gevonden met “${p.ui.rq.trim()}”.</p></div>` : nothing}
  </section>`;
}

function optionDay(p, rid) {
  const d = (p.days || []).find((x) => (x.options || []).includes(rid));
  return d ? `optie ${dayName(d.day)}` : "";
}

function timersBar(p) {
  const timers = p.data?.timers || [];
  if (!timers.length) return nothing;
  return html`<div class="timers" style="margin-bottom:16px" role="status">${timers.map((t) => timerChip(p, t))}</div>`;
}

function timerChip(p, t) {
  const left = Math.max(0, Math.round((Date.parse(t.end) - p.now) / 1000));
  const done = t.done || left === 0;
  return html`<button class="tchip ${done ? "done" : ""}" aria-label="${t.label}: ${done ? "klaar" : mmss(left)}. Tik om te stoppen" @click=${() => p.stopTimer(t.id)}>
    ${icon(I.timer, "sm")}${t.label} ${done ? "klaar!" : mmss(left)}${icon(I.close, "sm")}</button>`;
}

export function cookView(p) {
  const c = p.ui.cook;
  const r = p.cookRecipe();
  if (!r) return nothing;
  const steps = r.steps || [];
  const n = steps.length;
  const i = c.step; // -1 = klaarzetten, n = klaar
  const ings = r.ingredients || [];
  const toggle = (k) => p.setUi({ cook: { ...c, checked: { ...c.checked, [k]: !c.checked[k] } } });
  const ingList = html`<ul class="ing">${ings.map((x, k) => html`<li><button role="checkbox" aria-checked=${!!c.checked[k]} @click=${() => toggle(k)}>
      <span class="box">${c.checked[k] ? icon(I.check, "sm") : nothing}</span>${typeof x === "string" ? x : x.text || x.name}</button></li>`)}</ul>`;
  let content;
  let side = null;
  if (i < 0) {
    content = html`<div class="stepno">Klaarzetten</div>
      <div style="font-size:var(--wm-fs-lg);font-weight:500">${r.servings || "2 volw. + Kai"}${r.minutes ? ` · ${r.minutes} min` : ""}</div>
      ${ingList}
      ${(r.pantry || []).length ? html`<div class="muted">Uit de kast: ${r.pantry.join(", ")}</div>` : nothing}`;
  } else if (i >= n) {
    content = html`<div class="stepno">Klaar</div><div class="txt">Eet smakelijk!</div>
      <div class="muted">Hoe was het?</div>
      <div class="rate">
        <button aria-pressed=${r.rating > 0} @click=${() => p.rate(r.id, 1)}>${icon(I.up)}Lekker</button>
        <button aria-pressed=${r.rating < 0} @click=${() => p.rate(r.id, -1)}>${icon(I.down)}Niet weer</button></div>`;
  } else {
    const s = steps[i];
    const tsec = timerFromText(s);
    const tips = [];
    if (i === 0 && r.tips?.kai) tips.push(html`<b>Kai</b> · ${r.tips.kai}`);
    if (i === n - 1 && r.tips?.michelle) tips.push(html`<b>Michelle</b> · ${r.tips.michelle}`);
    if (s.tip) tips.push(s.tip);
    const label = `${r.title.split(" ").slice(0, 2).join(" ")} · stap ${i + 1}`;
    content = html`<div class="stepno">Stap ${i + 1} van ${n}</div>
      <div class="txt">${s.text}</div>
      ${tips.map((t) => html`<div class="note">${icon(I.tip, "sm")}<span>${t}</span></div>`)}
      ${tsec ? html`<div><button class="btn tonal" @click=${() => p.startTimer(tsec, label)}>${icon(I.timer)}Timer ${Math.round(tsec / 60)} min</button></div>` : nothing}`;
    side = html`<div class="stepno" style="margin-bottom:8px">Ingrediënten</div>${ingList}`;
  }
  const timers = p.data?.timers || [];
  return html`<div class="cook" role="dialog" aria-modal="true" aria-label="Koken: ${r.title}">
    <div class="top"><span class="t">${r.title}</span><button class="iconbtn" aria-label="Sluiten" @click=${() => p.closeCook()}>${icon(I.close)}</button></div>
    <div class="stage ${side ? "split" : ""}"
      @touchstart=${(e) => { p._cx = e.touches[0].clientX; p._cy = e.touches[0].clientY; }}
      @touchend=${(e) => {
        if (p._cx == null) return;
        const dx = e.changedTouches[0].clientX - p._cx, dy = e.changedTouches[0].clientY - p._cy;
        p._cx = null;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.3) p.cookStep(dx < 0 ? 1 : -1);
      }}>
      ${side ? html`<div class="side">${side}</div>` : nothing}
      <div class="main">${content}${timers.length ? html`<div class="timers" role="status">${timers.map((t) => timerChip(p, t))}</div>` : nothing}</div>
      ${i >= 0 && i < n ? html`<button class="tap l" aria-label="Vorige stap" @click=${() => p.cookStep(-1)}></button><button class="tap r" aria-label="Volgende stap" @click=${() => p.cookStep(1)}></button>` : nothing}
    </div>
    <div class="bottom">
      <button class="nav" aria-label="Vorige" ?disabled=${i < 0} @click=${() => p.cookStep(-1)}>${icon(I.back)}</button>
      <div class="dots" aria-hidden="true">${[-1, ...steps.map((_, k) => k)].map((k) => html`<i class=${k === i ? "on" : ""}></i>`)}</div>
      ${i >= n
        ? html`<button class="nav p" aria-label="Klaar" @click=${() => p.closeCook()}>${icon(I.check)}</button>`
        : html`<button class="nav p" aria-label="Volgende" @click=${() => p.cookStep(1)}>${icon(I.next)}</button>`}
    </div></div>`;
}
