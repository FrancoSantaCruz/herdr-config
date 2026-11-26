import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, home, readTextFile, writeTextFile, appHome, shared, setShared, checking, exec, notify } from "herdr";

// Claude Code's status line (~/.claude/statusline.py) saves plan usage here.
const USAGE_FILE = () => `${home()}/.claude/usage.json`;
const REFRESH_MS = 5 * 60 * 1000;

// Background toggle (for screen sharing): edits only the background fields of the
// shown layout's file. Never layout.set: that replaces the tree and wipes the
// layout's saved clicks (sidebar width, panel sizes).
const BG_KEY = "bg-toggle.saved";
const BG_DEFAULT = { background: { image: "backgrounds/collage-v5.jpg", fit: "cover" }, opacity: 0.55, pane: "#00000000" };
const layoutFile = () => `${appHome()}/layouts/${shared("layout")}.json`;
function findNode(n, id) {
  if (!n || typeof n !== "object") return null;
  if (n.id === id) return n;
  for (const c of n.children ?? []) { const f = findNode(c, id); if (f) return f; }
  return null;
}

// New machine: install the Claude Code status line (it writes usage.json) from the repo copy.
async function installStatusLine() {
  const localPath = `${home()}/.claude/statusline.py`;
  if ((await readTextFile(localPath)) !== null) return;
  const repoLine = await readTextFile(`${appHome()}/claude/statusline.py`);
  if (repoLine !== null) await writeTextFile(localPath, repoLine, null);
}

function until(epoch) {
  const s = epoch - Date.now() / 1000;
  if (s <= 0) return "now";
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

function ago(epoch) {
  const m = Math.floor((Date.now() / 1000 - epoch) / 60);
  return m < 1 ? "just now" : m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ago`;
}

export default class WorkspaceStatus extends View {
  init(_props, cx) {
    this.usage = null;
    this.bgOn = null;   // null: unknown / this layout has no work-body
    this.load(cx);
    this.readBg(cx);
    cx.spawn(async () => { try { await installStatusLine(); } catch (e) { console.log("statusline install failed", String(e)); } });
    cx.timer.every(REFRESH_MS, (cx) => this.load(cx));
  }

  load(cx) {
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(USAGE_FILE());
        this.usage = text ? JSON.parse(text) : null;
      } catch {
        this.usage = null;
      }
      cx.notify();
    });
  }

  readBg(cx) {
    cx.spawn(async (cx) => {
      try {
        const d = JSON.parse(await readTextFile(layoutFile()) ?? "null");
        const wb = findNode(d, "work-body");
        this.bgLayout = shared("layout");
        this.bgOn = wb ? Boolean(wb.background) : null;
      } catch { this.bgOn = null; }
      cx.notify();
    });
  }

  toggleBg(cx) {
    if (this.bgBusy || checking()) return;
    this.bgBusy = true;
    cx.spawn(async (cx) => {
      try {
        const path = layoutFile(), text = await readTextFile(path);
        const d = JSON.parse(text);
        const wb = findNode(d, "work-body"), pane = findNode(d, "main")?.content?.pane;
        if (!wb) return;
        if (wb.background) {
          // Off: remember exactly what was there, then go back to Herdr's defaults.
          setShared(BG_KEY, { background: wb.background, opacity: d.terminal_opacity ?? null, pane: pane?.background ?? null });
          delete wb.background;
          delete d.terminal_opacity;
          if (pane) pane.background = "background";
          this.bgOn = false;
        } else {
          const saved = shared(BG_KEY) ?? BG_DEFAULT;
          wb.background = saved.background;
          if (saved.opacity != null) d.terminal_opacity = saved.opacity;
          if (pane && saved.pane != null) pane.background = saved.pane;
          this.bgOn = true;
        }
        await writeTextFile(path, JSON.stringify(d, null, 2) + "\n", text);
      } catch (e) {
        console.log("bg toggle failed", String(e));
        this.readBg(cx);
      } finally {
        this.bgBusy = false;
        cx.notify();
      }
    });
  }

  // Config sync: ~/.config/herdr-app is a git repo (see its .gitignore whitelist).
  // One click: commit local changes, rebase onto the other machine's, push.
  syncConfig(cx) {
    if (this.syncing || checking()) return;
    this.syncing = true; this.syncResult = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const cwd = appHome();
      const git = async (args, timeout = 60000) => {
        const r = await exec("git", args, { cwd, timeout });
        return { ...r, out: (r.stdout + r.stderr).trim() };
      };
      const fail = (why) => { throw new Error(why); };
      try {
        await git(["add", "-A"]);
        const dirty = (await git(["status", "--porcelain"])).stdout.trim();
        let committed = false;
        if (dirty) {
          const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
          const c = await git(["commit", "-m", `sync desde ${window()?.platform ?? "?"} · ${stamp}`]);
          if (c.code !== 0) fail(c.out);
          committed = true;
        }
        const before = (await git(["rev-parse", "HEAD"])).stdout.trim();
        const pull = await git(["pull", "--rebase"], 120000);
        if (pull.code !== 0) {
          await git(["rebase", "--abort"]);
          fail("Conflicto con la otra máquina: no se tocó nada. Resolvelo a mano en ~/.config/herdr-app.\n" + pull.out.slice(0, 300));
        }
        const after = (await git(["rev-parse", "HEAD"])).stdout.trim();
        const ahead = (await git(["rev-list", "--count", "@{u}..HEAD"])).stdout.trim();
        if (ahead !== "0") {
          const push = await git(["push"], 120000);
          if (push.code !== 0) fail(push.out.slice(0, 300));
        }
        await installStatusLine();
        const pulled = before !== after && !(committed && ahead === "0");
        const what = [committed || ahead !== "0" ? "subido" : null, before !== after ? "traje cambios de la otra máquina" : null].filter(Boolean);
        this.syncResult = { ok: true, text: what.length ? `Config: ${what.join(" · ")}` : "Config: ya estaba al día" };
        if (pulled) notify({ title: "Config sincronizada", body: "Se trajeron cambios de la otra máquina; Herdr ya los aplicó.", level: "info" });
      } catch (e) {
        this.syncResult = { ok: false, text: String(e?.message ?? e) };
        notify({ title: "No se pudo sincronizar la config", body: this.syncResult.text, level: "error" });
      } finally {
        this.syncing = false;
        cx.notify();
      }
    });
  }

  syncButton(t) {
    const r = this.syncResult;
    const color = this.syncing ? t.muted : r ? (r.ok ? t.ansi2 : t.blocked) : t.muted;
    const label = this.syncing ? "Sync…" : r ? (r.ok ? "Sync ✓" : "Sync ✗") : "Sync";
    return div().id("config-sync").px(8).py(1).rounded(6).cursor_pointer().border_1().border_color(t.border)
      .text_color(color).hover(s => s.bg(t.hover))
      .tooltip(this.syncing ? "Sincronizando…" : r ? r.text : "Subir/traer la config de Herdr (git)")
      .on_click((_e, cx) => this.syncConfig(cx))
      .child(label);
  }

  bgSwitch(t) {
    const on = this.bgOn;
    return h_flex().id("bg-toggle").gap(7).items_center().cursor_pointer()
      .tooltip(on ? "Fondo: on · click para apagar (compartir pantalla)" : "Fondo: off · click para prender")
      .on_click((_e, cx) => this.toggleBg(cx))
      .child(div().text_color(t.muted).child("Fondo"))
      .child(div().w(26).h(14).rounded(7).p(2).flex().items_center()
        .bg(on ? t.accent : t.raised).border_1().border_color(on ? t.accent : t.border)
        .when(on, el => el.justify_end())
        .child(div().size(8).rounded(4).bg(on ? t.accent_foreground : t.muted)));
  }

  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying.
  hint(t) {
    const mac = window()?.platform === "macos";
    const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
    return key ? `${key}  commands` : "commands";
  }

  // One limit: "Session ▓▓▓░░ 34%  resets 2h 10m"
  meter(t, id, name, w) {
    const passed = w && w.resets_at && w.resets_at <= Date.now() / 1000;
    const pct = w && !passed ? Math.max(0, Math.min(100, w.used_percentage ?? 0)) : 0;
    const color = pct >= 90 ? t.blocked : pct >= 70 ? t.done : t.accent;
    return h_flex().id(id).gap(7).items_center()
      .tooltip(w ? `${name}: ${pct.toFixed(1)}% used${passed ? " (window reset)" : ` · resets in ${until(w.resets_at)}`}` : `${name}: no data yet`)
      .child(div().text_color(t.muted).child(name))
      .child(div().w(64).h(6).rounded(3).bg(t.raised).overflow_hidden()
        .child(div().h_full().rounded(3).bg(color).w(Math.round(64 * pct / 100))))
      .child(div().text_color(t.foreground).font_semibold().child(w ? `${Math.round(pct)}%` : "–"))
      .when(Boolean(w && !passed), el => el.child(div().text_color(t.dim).child(`resets ${until(w.resets_at)}`)));
  }

  usageView(t) {
    const u = this.usage;
    if (!u?.rate_limits) {
      return div().text_color(t.dim).child("Claude usage: waiting for a Claude Code reply…");
    }
    return h_flex().gap(18).items_center()
      .child(this.meter(t, "u-session", "Session", u.rate_limits.five_hour))
      .child(this.meter(t, "u-week", "Week", u.rate_limits.seven_day))
      .child(div().text_color(t.dim).child(`updated ${ago(u.updated_at)}`));
  }

  render(cx) {
    const t = theme();
    if (this.bgLayout !== undefined && this.bgLayout !== shared("layout")) { this.bgLayout = shared("layout"); this.readBg(cx); }
    const space = spaces().find(s => s.active);
    const list = agents();
    const needs = list.filter(a => a.status === "blocked").length;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    return h_flex().size_full().px(14).gap(18).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(12.5).text_color(t.muted)
      .child(this.usageView(t))
      .child(div().flex_1())
      .when(this.bgOn !== null, el => el.child(this.bgSwitch(t)))
      .child(this.syncButton(t))
      .when(Boolean(space?.branch), el => el.child(label("branch", space.branch)))
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(list.some(a => a.status === "working") ? t.working : t.dim)).child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
        .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`· ${needs} needs you`))))
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));
  }
}
