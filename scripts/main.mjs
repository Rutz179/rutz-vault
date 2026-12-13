/* ======================================================================== *
 * Rutz's Vault — log in (Patreon, or Discord when the vault has it) from inside Foundry and get the install
 * links of the Rutz modules you own.
 *
 * Foundry only installs packages on the Setup screen, where no module runs,
 * so the last step stays a paste: each owned module has a personal manifest
 * address; pasted once, Foundry's own update check keeps it current.
 *
 * Login: this window makes a random code, opens <hub>/pair/<code> (Patreon
 * login there), and asks <hub>/api/pair/<code> until the hub answers once.
 * What comes back (the personal addresses) is kept in this browser only
 * (a client setting), and only the GM sees this window.
 *
 * The GM's Settings tab gets an "External Modules" section (after Settings
 * and Configuration) with a Rutz's Vault button; other Rutz modules can add
 * their buttons to the same section.
 *
 * A login stored under the earlier id "rutz-hub" is carried over once, and
 * the GM is told when a module with that id is still on.
 *
 * API: game.rutzVault.open() (game.rutzHub is the same object)
 * ======================================================================== */

const MID = "rutz-vault";
const OLD_MID = "rutz-hub";
const HUB = "https://rutz-hub.rutz179.workers.dev";
const PATREON = "https://www.patreon.com/Rutz179";

/** Shown before the first login (the hub's list wins once logged in). */
const KNOWN_MODULES = [
  { id: "rutz-diorama", title: "Rutz's Tactics View" },
  { id: "rutz-pf2e-gacha-plus", title: "Rutz's Gacha & Loot" }
];

const t = (key, data) => (data ? game.i18n.format(`RHUB.${key}`, data) : game.i18n.localize(`RHUB.${key}`));
const esc = s => foundry.utils.escapeHTML(String(s ?? ""));
const hubUrl = () => String(game.settings.get(MID, "hub") || HUB).replace(/\/$/, "");
const account = () => game.settings.get(MID, "account") || null;
const setAccount = a => game.settings.set(MID, "account", a ?? null);
const safeUrl = u => (/^https:\/\//.test(String(u ?? "")) ? String(u) : "");

/** -1, 0, 1 like a sort comparator, for "1.10.0" vs "1.9.2". */
function compareVersions(a, b) {
  const pa = String(a ?? "").split(/[.-]/).map(n => Number(n) || 0), pb = String(b ?? "").split(/[.-]/).map(n => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0) ? -1 : 1;
  return 0;
}

/** What is installed here: null, or { version, fromHub, active }. */
function installed(id) {
  const mod = game.modules.get(id);
  if (!mod) return null;
  const manifest = String(mod.manifest ?? "");
  const fromHub = manifest.startsWith(hubUrl()) || /\/m\/[A-Za-z0-9_-]{20,}\//.test(manifest);
  return { version: mod.version, fromHub, active: mod.active };
}

function randomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function getJson(url) {
  const res = await fetch(url, { cache: "no-store" });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function copy(text) {
  try {
    if (game.clipboard?.copyPlainText) await game.clipboard.copyPlainText(text);
    else await navigator.clipboard.writeText(text);
    ui.notifications.info(t("Copied"));
    return true;
  } catch {
    ui.notifications.warn(t("CopyFailed"));
    return false;
  }
}

/* ---------------- the window ---------------- */

class RutzVaultApp extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "rutz-vault",
    classes: ["rutz-vault"],
    tag: "div",
    window: { title: "RHUB.Title", icon: "fa-solid fa-vault", resizable: true },
    position: { width: 560, height: "auto" },
    actions: {
      login: RutzVaultApp.#login,
      cancel: RutzVaultApp.#cancel,
      refresh: RutzVaultApp.#refresh,
      logout: RutzVaultApp.#logout,
      copyLink: RutzVaultApp.#copyLink,
      copyId: RutzVaultApp.#copyId,
      toSetup: RutzVaultApp.#toSetup
    }
  };

  /** Login in progress: { code, url, until } */
  pairing = null;
  #timer = null;
  busy = false;
  error = null;

  get modules() {
    const a = account();
    const list = a?.modules?.length
      ? a.modules.map(m => ({ id: m.id, title: String(m.title ?? m.id).replace(/ — Plus$/, ""), latest: m.version ?? null, owned: m.owned ?? !!a.manifests?.[m.id], link: a.manifests?.[m.id] ?? null, buyUrl: safeUrl(m.buyUrl) }))
      : KNOWN_MODULES.map(m => ({ ...m, latest: null, owned: false, link: null, buyUrl: "" }));
    return list.map(m => ({ ...m, here: installed(m.id) }));
  }

  async _renderHTML() {
    const a = account();
    const mods = this.modules;
    const owned = mods.filter(m => m.owned);
    const elsewhere = owned.filter(m => m.here && !m.here.fromHub);
    const updates = mods.filter(m => m.here?.fromHub && m.latest && compareVersions(m.here.version, m.latest) < 0);

    const statusOf = m => {
      if (!m.here) return `<span class="chip">${t("NotInstalled")}</span>`;
      const ver = esc(m.here.version);
      if (!m.here.fromHub) return `<span class="chip warn" data-tooltip="${esc(t("ElsewhereHint"))}">${ver} · ${t("Elsewhere")}</span>`;
      return m.latest && compareVersions(m.here.version, m.latest) < 0
        ? `<span class="chip new">${ver} → ${esc(m.latest)}</span>`
        : `<span class="chip ok">${ver}</span>`;
    };
    const actionOf = m => {
      if (m.owned && m.link && m.latest) return `<button type="button" class="primary" data-action="copyLink" data-id="${esc(m.id)}"><i class="fa-solid fa-copy"></i> ${t("Copy")}</button>`;
      if (m.owned) return `<span class="latest">${t("NotReleased")}</span>`;
      if (!a) return "";
      return m.buyUrl ? `<a class="btn" href="${esc(m.buyUrl)}" target="_blank" rel="noopener">${t("Buy")}</a>` : `<span class="latest">${t("NotOwned")}</span>`;
    };

    let head;
    if (this.pairing) {
      head = `<div class="card wait"><p><i class="fa-solid fa-spinner fa-spin"></i> ${t("Waiting")}</p>
        <p class="hint">${t("PopupHint")} <a href="${esc(this.pairing.url)}" target="_blank" rel="noopener">${t("OpenLogin")}</a></p>
        <button type="button" data-action="cancel">${t("Cancel")}</button></div>`;
    } else if (!a) {
      head = `<div class="card"><p>${t("Intro")}</p>
        <div class="row"><button type="button" class="primary" data-action="login"><i class="fa-brands fa-patreon"></i> ${t("Login")}</button></div>
        ${this.error ? `<p class="err">${esc(this.error)}</p>` : ""}</div>`;
    } else {
      head = `<div class="card"><div class="row"><span><b>${esc(a.name || "Patreon")}</b> · ${owned.length ? `<span class="chip ok">${t("OwnedN", { n: owned.length })}</span>` : `<span class="chip warn">${t("OwnedNone")}</span>`}</span>
        <span class="grow"></span><button type="button" data-action="refresh" ${this.busy ? "disabled" : ""}><i class="fa-solid fa-rotate"></i> ${t("Refresh")}</button>
        <button type="button" data-action="logout">${t("Logout")}</button></div>
        ${owned.length ? "" : `<p class="hint">${t("NoneHint")}${a.uid ? ` <a data-action="copyId">${t("CopyId", { id: esc(a.uid) })}</a>` : ""}</p>`}
        ${this.error ? `<p class="err">${esc(this.error)}</p>` : ""}</div>`;
    }

    const rows = mods.map(m => `<div class="mod ${m.owned || !a ? "" : "off"}">
        <span class="name">${esc(m.title)}</span>${statusOf(m)}
        <span class="latest">${m.latest ? `${t("Latest")} ${esc(m.latest)}` : ""}</span>${actionOf(m)}</div>`).join("");

    const steps = owned.some(m => m.link && m.latest) ? `<div class="card steps">
        <b>${t("HowTitle")}</b>
        <ol>
          ${elsewhere.length ? `<li>${t("StepRemove", { list: elsewhere.map(m => esc(m.title)).join(", ") })}</li>` : ""}
          <li>${t("StepCopy")}</li>
          <li>${t("StepPaste")}</li>
          <li>${t("StepUpdates")}</li>
        </ol>
        <div class="row"><span class="hint">${t("KeepNote")}</span><span class="grow"></span>
          <button type="button" data-action="toSetup"><i class="fa-solid fa-right-from-bracket"></i> ${t("ToSetup")}</button></div>
      </div>` : "";

    const updateNote = updates.length ? `<p class="note">${t("UpdatesHint", { list: updates.map(m => esc(m.title)).join(", ") })}</p>` : "";

    return `<div class="rutz-vault-body">${head}<div class="mods">${rows}</div>${updateNote}${steps}</div>`;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
  }

  async close(options) {
    this.#stopPolling();
    return super.close(options);
  }

  #stopPolling() {
    clearInterval(this.#timer);
    this.#timer = null;
    this.pairing = null;
  }

  static async #login() {
    this.error = null;
    const code = randomCode();
    const url = `${hubUrl()}/pair/${code}`;
    this.pairing = { code, url, until: Date.now() + 10 * 60000 };
    // The popup opens right away (a click is needed for that); the hub is asked at the same time
    // whether it can log in from Foundry at all — an older hub answers 404 to /api/pair.
    const popup = window.open(url, "rutz-vault-login", "width=520,height=760");
    this.render();
    const tooOld = () => {
      try { popup?.close(); } catch { /* already gone */ }
      this.#stopPolling();
      this.error = t("HubOld", { hub: hubUrl() });
      this.render();
    };
    getJson(`${hubUrl()}/api/pair/${code}`).then(({ status }) => { if (status === 404 && this.pairing?.code === code) tooOld(); })
      .catch(() => { if (this.pairing?.code === code) { this.#stopPolling(); this.error = t("HubDown", { hub: hubUrl() }); this.render(); } });
    let busy = false;
    this.#timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        if (!this.pairing || Date.now() > this.pairing.until) { this.#stopPolling(); this.error = t("LoginTimeout"); return this.render(); }
        const { status, body } = await getJson(`${hubUrl()}/api/pair/${code}`);
        if (status === 200 && !body.pending) {
          this.#stopPolling();
          await setAccount({ ...body, at: Date.now() });
          ui.notifications.info(t(body.active ? "LoggedIn" : "LoggedInNone", { name: body.name || "Patreon" }));
          this.render();
        } else if (status === 410) {
          this.#stopPolling(); this.error = t("LoginExpired"); this.render();
        } else if (status === 404) {
          tooOld();
        }
      } catch {
        /* the hub is unreachable for a moment: keep asking */
      } finally { busy = false; }
    }, 2000);
  }

  static #cancel() {
    this.#stopPolling();
    this.render();
  }

  static async #refresh() {
    const a = account();
    if (!a?.status) return;
    this.busy = true; this.error = null; this.render();
    try {
      const { status, body } = await getJson(a.status);
      // The hub's answer replaces the old one whole: a module no longer owned loses its link.
      if (status === 404) { await setAccount(null); this.error = t("LinkReplaced"); }
      else if (status === 200) await setAccount({ ...body, at: Date.now() });
      else this.error = t("HubError", { status });
    } catch { this.error = t("HubUnreachable"); }
    this.busy = false;
    this.render();
  }

  static async #logout() {
    await setAccount(null);
    this.render();
  }

  static async #copyLink(_event, target) {
    const m = this.modules.find(x => x.id === target?.dataset.id);
    if (m?.link) await copy(m.link);
  }

  static async #copyId() {
    const uid = account()?.uid;
    if (uid) await copy(String(uid));
  }

  static async #toSetup() {
    const ok = await foundry.applications.api.DialogV2.confirm({ window: { title: t("ToSetup") }, content: `<p>${t("ToSetupConfirm")}</p>` });
    if (ok) game.shutDown?.();
  }
}

/* ---------------- quiet update check (GM, once a day) ---------------- */

async function checkForUpdates() {
  const a = account();
  if (!a?.status || Date.now() - (a.checked ?? 0) < 86400000) return;
  try {
    const { status, body } = await getJson(a.status);
    if (status !== 200) return;
    await setAccount({ ...body, at: a.at, checked: Date.now() });
    const newer = (body.modules ?? []).filter(m => { const here = installed(m.id); return here?.fromHub && m.version && compareVersions(here.version, m.version) < 0; });
    if (newer.length) ui.notifications.info(t("UpdatesNotice", { list: newer.map(m => String(m.title).replace(/ — Plus$/, "")).join(", ") }));
  } catch { /* offline: try next time */ }
}

/* ---------------- login stored by the old module id ---------------- */

/**
 * One client setting of the old module: through game.settings while that module is on,
 * else from this browser's storage, where Foundry keeps client settings as
 * "<module>.<key>" = JSON text (assumed from Foundry's behaviour, not from its source).
 */
function oldSetting(key, storage) {
  try {
    if (game.settings.settings?.has?.(`${OLD_MID}.${key}`)) return game.settings.get(OLD_MID, key) ?? null;
    let v = storage?.getItem?.(`${OLD_MID}.${key}`);
    if (v === null || v === undefined) return null;
    for (let i = 0; i < 2 && typeof v === "string" && /^[{"]/.test(v.trim()); i++) v = JSON.parse(v);
    return v ?? null;
  } catch { return null; }
}

/** Copies the old module's login and address once, only where this module has none of its own. */
async function carryOver(storage = globalThis.localStorage) {
  try {
    if (game.settings.get(MID, "carried")) return;
    const oldAccount = oldSetting("account", storage);
    const oldHub = oldSetting("hub", storage);
    if (!account() && oldAccount && typeof oldAccount === "object" && !Array.isArray(oldAccount)) await setAccount(oldAccount);
    if (String(game.settings.get(MID, "hub") || HUB) === HUB && typeof oldHub === "string" && safeUrl(oldHub) && oldHub !== HUB) await game.settings.set(MID, "hub", oldHub);
    await game.settings.set(MID, "carried", true);
  } catch { /* nothing to carry over */ }
}

/* ---------------- setup ---------------- */

let app = null;
function open() {
  if (!game.user.isGM) return ui.notifications.warn(t("GMOnly"));
  app ??= new RutzVaultApp();
  return app.render({ force: true });
}

class RutzVaultMenu extends foundry.applications.api.ApplicationV2 {
  render() { open(); return this; }
}

Hooks.once("init", () => {
  game.settings.register(MID, "account", { scope: "client", config: false, type: Object, default: null });
  game.settings.register(MID, "hub", { scope: "client", config: false, type: String, default: HUB });
  game.settings.register(MID, "carried", { scope: "client", config: false, type: Boolean, default: false });
  game.settings.registerMenu(MID, "open", { name: "RHUB.Title", label: "RHUB.MenuLabel", hint: "RHUB.MenuHint", icon: "fa-solid fa-vault", type: RutzVaultMenu, restricted: true });
});

Hooks.once("ready", async () => {
  const api = { open, version: game.modules.get(MID)?.version };
  game.rutzVault = api;
  game.rutzHub = api;
  await carryOver();
  if (game.user.isGM && game.modules.get(OLD_MID)?.active) ui.notifications.warn(t("OldActive"));
  if (game.user.isGM) checkForUpdates();
});

/* ---------------- the Settings sidebar ---------------- */

/**
 * "External Modules": a section of its own right after Settings and Configuration,
 * styled like Foundry's own (its divider heading is copied from that section).
 * Shared: any Rutz module can call it and add a button.
 */
function externalSection(root) {
  const found = root.querySelector("section.rutz-external");
  if (found) return found;
  const anchor = root.querySelector('[data-app="configure"]')?.closest("section") ?? root.querySelector("section.settings");
  const section = document.createElement("section");
  section.className = `rutz-external ${anchor?.classList.contains("flexcol") ? "flexcol" : ""}`.trim();
  const model = anchor?.querySelector(":scope > .divider, :scope > h4, :scope > h3, :scope > h2");
  const head = document.createElement(model?.tagName ?? "h4");
  head.className = model?.className || "divider";
  head.textContent = t("Section");
  section.append(head);
  if (anchor) anchor.after(section); else root.append(section);
  return section;
}

Hooks.on("renderSettings", (_app, html) => {
  if (!game.user.isGM) return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root || root.querySelector(".rutz-vault-open")) return;
  const section = externalSection(root);
  const like = root.querySelector('[data-app="configure"]');
  const button = document.createElement("button");
  button.type = "button";
  button.className = `${like?.className ?? ""} rutz-vault-open`.trim();
  button.innerHTML = `<i class="fa-solid fa-vault"></i> ${t("Title")}`;
  button.addEventListener("click", open);
  section.append(button);
});
