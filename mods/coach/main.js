// English coach: every prompt Clawd transcribes is checked by Claude (Haiku) and
// shown here with a more natural version and the mistakes explained.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, shared, theme, appHome, run, window } from "herdr";

// The coach only reads what Clawd transcribes, and Clawd is Windows-only.
// Elsewhere it hides its sidebar block (a per-machine layout click, never synced).
const unsupported = () => Boolean(window()) && window().platform !== "windows";

const MAX_ITEMS = 40;
const SYSTEM = `You are a friendly English tutor for a native Spanish speaker (Argentina) who is a software developer practicing spoken English.
You receive a speech-to-text transcription of a prompt they dictated to a coding assistant.
Ignore punctuation, capitalization and filler words: those come from the transcription, not from them.
Focus on grammar, verb tenses, prepositions, word choice, word order, natural phrasing and Spanish-influenced patterns.
Keep technical terms, names (Clawd, Claude, Herdr) and the meaning unchanged.
Reply with ONLY a JSON object, no markdown:
{"ok": true|false, "score": 1-10, "better": "the most natural way to say it", "fixes": [{"from": "what they said", "to": "better", "why": "max 12 words"}], "tip": "one short encouraging tip, max 15 words"}
"ok" is true when it already sounds natural (then "fixes" is []). At most 4 fixes, most important first.`;

function parse(stdout) {
  const s = stdout.indexOf("{"), e = stdout.lastIndexOf("}");
  if (s < 0 || e <= s) throw new Error(stdout.trim().slice(0, 200) || "empty reply");
  return JSON.parse(stdout.slice(s, e + 1));
}

export default class Coach extends View {
  init(_props, cx) {
    if ((this.off = unsupported())) { run("layout.hide", { id: "coach" }); return; }
    this.items = JSON.parse(localStorage.getItem("items") ?? "[]");
    this.lastId = Number(localStorage.getItem("lastId") ?? 0);
    this.busy = false;
    cx.timer.every(1500, (cx) => this.poll(cx));
  }

  save() {
    localStorage.setItem("items", JSON.stringify(this.items.slice(0, MAX_ITEMS)));
    localStorage.setItem("lastId", String(this.lastId));
  }

  poll(cx) {
    const heard = shared("clawd.heard");
    if (!heard || heard.id <= this.lastId || this.busy) return;
    this.lastId = heard.id;
    const item = { id: heard.id, text: heard.text, state: "checking" };
    this.items = [item, ...this.items].slice(0, MAX_ITEMS);
    this.busy = true;
    this.save();
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("claude", [
          "-p", "--model", "haiku", "--no-session-persistence", "--strict-mcp-config",
          "--tools", "", "--system-prompt", SYSTEM, `Transcription: ${heard.text}`,
        ], { cwd: `${appHome()}/mods/coach`, timeout: 90000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().slice(0, 200));
        Object.assign(item, parse(r.stdout), { state: "done" });
      } catch (e) {
        Object.assign(item, { state: "error", error: String(e?.message ?? e) });
      }
      this.busy = false;
      this.save();
      cx.notify();
    });
  }

  card(t, it) {
    const head = h_flex().gap(6).items_center().text_size(10.5).text_color(t.dim)
      .child(div().child(new Date(it.id).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })))
      .child(div().flex_1())
      .when(it.state === "checking", el => el.child(div().text_color(t.accent).frames(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"], 80)).child("checking"))
      .when(it.state === "done" && it.score != null, el => el.child(
        div().px(5).rounded(4).bg(t.raised).text_color(it.score >= 8 ? t.working : it.score >= 5 ? t.done : t.blocked).child(`${it.score}/10`)));

    let body = v_flex().gap(5)
      .child(div().text_size(12).text_color(t.muted).child(it.text));

    if (it.state === "done") {
      if (it.ok) {
        body = body.child(div().text_size(12).text_color(t.working).child("✓ Sounds natural"));
      } else {
        body = body.child(h_flex().gap(6).items_start()
          .child(div().text_size(12).text_color(t.accent).flex_none().child("→"))
          .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).child(it.better ?? "")));
        for (const f of (it.fixes ?? []).slice(0, 4)) {
          body = body.child(v_flex().pl(14).gap(1).min_w(0).text_size(11.5)
            .child(div().text_color(t.blocked).child(`✗ ${f.from}`))
            .child(div().text_color(t.working).child(`✓ ${f.to}`))
            .child(div().text_size(11).text_color(t.dim).child(f.why ?? "")));
        }
      }
      if (it.tip) body = body.child(div().text_size(11).text_color(t.dim).child(`Tip: ${it.tip}`));
    } else if (it.state === "error") {
      body = body.child(div().text_size(11).text_color(t.blocked).child(`Couldn't check: ${it.error}`));
    }

    return v_flex().id(`c-${it.id}`).gap(4).p(8).rounded(8).bg(t.surface).border(1).border_color(t.border)
      .child(head).child(body);
  }

  render(_cx) {
    if (this.off) return div();
    const t = theme();
    const header = h_flex().h(30).px(12).gap(6).items_center().flex_none()
      .child(div().text_size(11).font_semibold().text_color(t.muted).child("ENGLISH COACH"))
      .child(div().flex_1())
      .when(this.items.length > 0, el => el.child(
        div().id("coach-clear").px(6).rounded(4).text_size(11).text_color(t.dim)
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.items = []; this.save(); cx.notify(); })
          .child("clear")));

    const list = this.items.length
      ? v_flex().id("coach-list").flex_1().min_h(0).px(8).pb(8).gap(6).overflow_y_scrollbar()
          .children(this.items.map(it => this.card(t, it)))
      : v_flex().flex_1().items_center().justify_center().px(16).text_size(12).text_color(t.dim)
          .child("Talk to Clawd (Ctrl+Shift+Space) and your English gets checked here.");

    return v_flex().size_full().bg(t.chrome).child(header).child(list);
  }
}
