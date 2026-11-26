// A file viewer/editor that lives as a pane beside the terminals.
// Opened by my-files: pane.split {mod: "file-viewer", props: {file, on}}.
// my-files retargets an open viewer through shared("file-viewer:<tab>"), so one
// viewer per tab follows whatever file you click. Reloads when the file changes
// on disk, unless you have unsaved edits (then it asks). Ctrl+S saves.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView } from "gpui-base";
import { props, shared, focused, readTextFile, writeTextFile, watchFolder, theme, settings, window, checking, nextCommand } from "herdr";

const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const MAX = 400000;
const norm = p => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const dirOf = p => p.replace(/[\\/][^\\/]*$/, "");
const nameOf = p => p.split(/[\\/]/).pop();
const extOf = p => { const n = nameOf(p); return n.includes(".") ? n.split(".").pop().toLowerCase() : "txt"; };
const lf = s => s.replace(/\r\n/g, "\n");

export default class FileViewer extends View {
  init(_props, cx) {
    // A pane mod starts the first time its tab is shown, so the focused tab is ours.
    this.tab = focused()?.tab ?? null;
    this.handle = cx.focus_handle();
    this.drafts = new Map();     // file -> unsaved text, kept when you switch files
    this.wrap = true;
    this.rendered = true;        // Markdown: rendered view by default
    this.reset();
    this.target = this.wanted();
    this.load(cx);
    if (checking()) return;
    // Fallback poll (remote machines, missed watch events): cheap, only while visible.
    cx.timer.every(3000, cx => { if (window()?.visible !== false && window()?.active !== false) this.load(cx); });
    cx.spawn(async cx => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus") this.focusText();
        else if (c === "save") this.save(cx);
        cx.notify();
      }
    });
  }

  reset() {
    this.code?.release();
    this.code = null; this.codeFile = null;
    this.disk = null;      // raw text last read from / written to disk
    this.error = null; this.note = null;
    this.dirty = false; this.stale = null; this.saving = false;
    this.readonly = false; this.mdSel = null;
  }

  wanted() {
    const s = this.tab ? shared(`file-viewer:${this.tab}`) : null;
    const p = props() ?? {};
    return s?.file ? { file: s.file, on: s.on ?? null } : { file: p.file ?? null, on: p.on ?? null };
  }

  focusText() {
    if (this.code && !(this.isMd() && this.rendered)) this.code.focus();
    else this.handle.focus();
  }

  isMd() { const f = this.target.file; return Boolean(f) && ["md", "markdown", "mdx"].includes(extOf(f)); }

  watch(cx) {
    const { file, on } = this.target;
    if (!file || on || this.watching === dirOf(file)) return;
    this.pending?.cancel();
    const dir = dirOf(file), me = this.watching = dir;
    cx.spawn(async cx => {
      try {
        while (this.watching === me) {
          this.pending = watchFolder(dir);
          const paths = await this.pending;
          if (this.watching !== me) return;
          const f = norm(this.target.file), d = norm(dir);
          if (paths.some(p => { const n = norm(p); return n === f || n === d || f.endsWith("/" + nameOf(n)); })) this.load(cx);
        }
      } catch { if (this.watching === me) this.watching = null; }
    });
  }

  load(cx) {
    const target = this.target;
    if (!target.file || this.saving) return;
    this.watch(cx);
    cx.spawn(async cx => {
      let text = null, error = null;
      try {
        text = await readTextFile(target.file, { on: target.on });
        if (text === null) error = "El archivo ya no existe";
        else if (text.includes("\0")) { error = "Archivo binario · sin vista de texto"; text = null; }
      } catch { error = "No se puede leer el archivo (binario, muy grande o sin permisos)"; }
      if (this.target !== target || this.saving) return;
      if (text === this.disk && error === this.error) return;   // nothing new
      this.error = error;
      if (text === null) { cx.notify(); return; }
      if (this.dirty && this.disk !== null) {                   // don't clobber your edits
        if (text !== this.stale) { this.stale = text; cx.notify(); }
        return;
      }
      this.apply(text);
      cx.notify();
    });
  }

  // Shows `text` (raw disk content) in the editor; restores a draft if there is one.
  apply(text) {
    const file = this.target.file;
    const truncated = text.length > MAX;
    this.readonly = truncated || Boolean(this.target.on);
    this.note = truncated ? "Archivo muy grande: se muestra recortado y en solo lectura"
      : this.target.on ? "Archivo en otra máquina: solo lectura" : null;
    this.disk = text; this.stale = null;
    const shown = truncated ? text.slice(0, MAX) + "\n… (archivo truncado)" : text;
    const draft = this.drafts.get(file);
    if (this.code && this.codeFile === file) this.code.set_value(shown);
    else this.makeEditor(shown, file);
    if (draft !== undefined && !this.readonly) { this.code.set_value(draft); this.drafts.delete(file); }
    this.dirty = this.isDirty();
  }

  isDirty() {
    return Boolean(this.code) && !this.readonly && this.disk !== null && lf(this.code.value()) !== lf(this.disk);
  }

  makeEditor(text, file) {
    this.code?.release();
    const t = theme(), ext = extOf(file);
    this.codeFile = file;
    this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: this.readonly, value: text, soft_wrap: this.wrap,
      font_family: settings().font_family, font_size: settings().font_size,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6, heading: t.ansi4, link: t.ansi6 } });
    this.code.on("change", (_e, cx) => {
      const d = this.isDirty();
      if (d !== this.dirty) { this.dirty = d; cx.notify(); }
    });
  }

  save(cx) {
    if (!this.code || this.readonly || this.saving || !this.target.file) return;
    if (!this.dirty && !this.stale) return;
    const target = this.target, expected = this.disk;
    let text = this.code.value();
    if (expected?.includes("\r\n")) text = lf(text).replace(/\n/g, "\r\n");  // keep Windows line endings
    this.saving = true; this.note = null;
    cx.spawn(async cx => {
      try {
        await writeTextFile(target.file, text, expected);
        if (this.target === target) { this.disk = text; this.stale = null; this.dirty = this.isDirty(); }
      } catch (e) {
        // Rejected snapshot: the file changed on disk since we read it.
        if (this.target === target) {
          const now = await readTextFile(target.file).catch(() => null);
          this.stale = now ?? this.stale;
          this.note = now !== null && now !== expected ? "No se guardó: el archivo cambió en disco. Elegí qué hacer abajo." : `No se pudo guardar: ${e}`;
        }
      } finally { this.saving = false; cx.notify(); }
    });
  }

  // Overwrite disk with your version even though it changed there.
  forceSave(cx) {
    if (this.stale === null) return;
    this.disk = this.stale; this.stale = null;
    this.dirty = true;
    this.save(cx);
  }

  reloadFromDisk(cx) {
    const text = this.stale;
    this.drafts.delete(this.target.file);
    this.dirty = false;
    if (text !== null) this.apply(text); else { this.disk = null; this.load(cx); }
    this.note = null;
  }

  retarget(next) {
    if (this.dirty && this.code && this.target.file) this.drafts.set(this.target.file, this.code.value());
    this.target = next;
    this.reset();
  }

  copySelection(cx) {
    let text = null;
    if (this.isMd() && this.rendered) text = this.mdSel;
    else if (this.code) {
      const r = this.code.selected_range?.();
      if (r && r.end !== r.start) text = this.code.value().slice(Math.min(r.start, r.end), Math.max(r.start, r.end));
    }
    if (text) cx.write_to_clipboard(text);
    return Boolean(text);
  }

  close() { this.watching = null; this.pending?.cancel(); this.code?.release(); }

  render(cx) {
    const next = this.wanted();
    if (next.file !== this.target.file || next.on !== this.target.on) { this.retarget(next); this.load(cx); }
    const t = theme(), file = this.target.file, md = this.isMd();
    const btn = (id, label, opts, onClick) => div().id(id).px(8).py(2).rounded(6).text_size(12).cursor_pointer().flex_none()
      .text_color(opts?.strong ? t.solid_foreground : opts?.active ? t.foreground : t.muted)
      .when(Boolean(opts?.strong), el => el.bg(t.solid)).when(Boolean(opts?.active), el => el.bg(t.selected))
      .hover(s => s.bg(opts?.strong ? t.solid : t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { onClick(cx); cx.notify(); }).child(label);

    let body;
    if (!file) body = div().p(16).text_color(t.dim).child("Elegí un archivo en el árbol");
    else if (!this.code) body = div().p(16).text_color(t.dim).child(this.error || "Cargando…");
    else if (md && this.rendered) body = div().id("md-scroll").flex_1().min_h(0).overflow_y_scrollbar().px(24).py(16).text_size(14)
      .track_focus(this.handle)
      .child(TextView.markdown("md", this.code.value()).selectable(true)
        .on_selection_change((s, cx) => { this.mdSel = s?.text ?? null; }));
    else body = div().flex_1().min_h(0).flex().flex_col()
      .on_mouse_down("left", () => this.code?.focus())
      .child(Editor.new(this.code).flex_1().min_h(0));

    const banner = (color, text, actions) => h_flex().flex_none().px(10).py(6).gap(8).items_center().border_b(1).border_color(t.border).bg(t.raised)
      .child(div().flex_1().min_w(0).text_size(12).text_color(color).child(text)).children(actions);

    // No track_focus here: a focus-tracking root takes the keyboard back on every click,
    // so typing never reached the editor. Keys still bubble up here from the editor.
    return v_flex().id("file-viewer").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        const k = e.keystroke;
        if (k === "ctrl-s" || k === "cmd-s") { this.save(cx); cx.stop_propagation(); cx.notify(); }
        else if (k === "ctrl-c" || k === "cmd-c" || k === "ctrl-insert") { this.copySelection(cx); }
      })
      .child(h_flex().h(34).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border).bg(t.chrome)
        .child(div().font_semibold().flex_none().child(file ? nameOf(file) : "Visor"))
        .when(this.dirty, el => el.child(div().flex_none().text_color(t.done).tooltip("Cambios sin guardar").child("●")))
        .when(this.readonly && Boolean(this.code), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child("solo lectura")))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(file ? dirOf(file) : ""))
        .when(this.dirty && !this.readonly, el => el.child(btn("fv-save", this.saving ? "Guardando…" : "Guardar  Ctrl+S", { strong: true }, cx => this.save(cx))))
        .when(md, el => el.child(btn("fv-md", this.rendered ? "Código" : "Vista", null, () => { this.rendered = !this.rendered; })))
        .when(!(md && this.rendered), el => el.child(btn("fv-wrap", "Ajustar", { active: this.wrap }, () => { this.wrap = !this.wrap; this.code?.set_soft_wrap(this.wrap); })))
        .when(!this.dirty, el => el.child(btn("fv-reload", "↻", null, cx => { this.disk = null; this.load(cx); }))))
      .when(this.stale !== null, el => el.child(banner(t.done, "El archivo cambió en disco y tenés cambios sin guardar.", [
        btn("fv-take-disk", "Recargar (perder lo mío)", null, cx => this.reloadFromDisk(cx)),
        btn("fv-keep-mine", "Guardar lo mío", { strong: true }, cx => this.forceSave(cx)),
      ])))
      .when(Boolean(this.note) && this.stale === null, el => el.child(banner(t.dim, this.note, [])))
      .child(body);
  }
}
