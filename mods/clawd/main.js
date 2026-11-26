// Clawd: a floating pet that watches your agents and turns your voice into prompts.
// Press the talk key (clawd.talk) to start listening, press it again to transcribe
// and send the text to the terminal that was focused when you started.
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, hc, agents, focused, theme, notify, nextCommand, appHome, playSound, setShared, window } from "herdr";

// Voice prompting is Windows-only (whisper/ffmpeg/taskkill). Elsewhere the mod stays off and draws nothing.
const unsupported = () => Boolean(window()) && window().platform !== "windows";

const DIR = "mods/clawd";
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

// What Clawd says in each mood. A new line is picked whenever the mood changes.
const LINES = {
  listening: ["I'm all ears", "go ahead", "listening…", "talk to me"],
  thinking:  ["writing it down", "hmm…", "got it, one sec"],
  blocked:   ["psst! they need you", "hey! over here", "decision time", "you're up!"],
  working:   ["on it…", "cooking…", "thinking hard", "beep boop", "crunching tokens", "busy busy"],
  done:      ["done!", "ta-da!", "all finished", "nailed it"],
  idle:      ["zzz", "napping…", "wake me up", "zzz… mm… zzz"],
  late:      ["it's late…", "go to bed", "one more prompt?"],
  lonely:    ["no agents", "lonely…", "start an agent?"],
  hover:     ["hi!", "need something?", "ctrl+shift+space to talk", "hey you", "click me to talk"],
};
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const IDLE_UNLOAD_MS = 30 * 60 * 1000; // free the GPU after 30 minutes without talking

function stopServer() {
  return exec("taskkill", ["/IM", "whisper-server.exe", "/F"], { timeout: 5000 }).catch(() => null);
}

export default class Clawd extends View {
  init(_props, cx) {
    if ((this.off = unsupported())) return;
    this.mode = "idle"; // idle | listening | thinking
    this.target = null;
    this.bubble = null; // last thing Clawd heard
    this.bubbleToken = 0;
    this.cheer = false; // arms up after a prompt is sent
    this.hovered = false;
    this.blink = false;
    this.look = null; // "left" | "right" | null
    this.moodKey = null;
    this.line = "";
    this.lastUse = 0; // when the whisper server was last used by this copy
    cx.timer.every(60000, (_cx) => {
      if (this.lastUse && this.mode === "idle" && Date.now() - this.lastUse > IDLE_UNLOAD_MS) {
        this.lastUse = 0;
        stopServer();
      }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "talk") this.toggle(cx);
        else if (c === "cancel") this.cancel(cx);
      }
    });
    // Life: blink now and then, glance around. Only redraws when something visible changes.
    cx.timer.every(2600, (cx) => {
      if (!this.awake()) return;
      const r = Math.random();
      if (r < 0.45) {
        this.blink = true;
        cx.notify();
        cx.timer.after(130, (cx) => { this.blink = false; cx.notify(); });
      } else if (r < 0.65) {
        this.look = this.look ? null : pick(["left", "right"]);
        cx.notify();
      }
    });
  }

  // Herdr is quitting or Clawd was removed: don't leave the model on the GPU.
  // Herdr allows ~250 ms here, so the server goes first; a recording left running
  // stops on its own after 5 minutes.
  async close(_cx) {
    await stopServer();
    if (this.mode === "listening") await this.ptt("cancel").catch(() => null);
  }

  awake() {
    const k = this.moodKey;
    return k === "working" || k === "done" || k === "hover" || k === "lonely";
  }

  sound(name) {
    playSound(`${DIR}/sounds/${name}.mp3`);
  }

  script() {
    return `${appHome()}/mods/clawd/ptt.py`;
  }

  async ptt(cmd) {
    const r = await exec("python", [this.script(), cmd], { timeout: 180000 });
    try {
      return JSON.parse(r.stdout.trim().split("\n").pop());
    } catch {
      return { error: (r.stderr || r.stdout || "no output").trim().slice(-300) };
    }
  }

  say(text, cx, ms = 7000, cheer = false) {
    this.bubble = text;
    this.cheer = cheer;
    const token = ++this.bubbleToken;
    cx.timer.after(ms, (cx) => {
      if (this.bubbleToken === token) { this.bubble = null; this.cheer = false; cx.notify(); }
    });
  }

  toggle(cx) {
    if (this.mode === "thinking") return;
    if (this.mode === "idle") return this.start(cx);
    return this.stop(cx);
  }

  start(cx) {
    const f = focused();
    this.target = f?.terminal ?? f?.agent ?? null;
    if (!this.target) {
      notify({ title: "Clawd", body: "Focus a terminal first, then talk.", level: "warning" });
      return;
    }
    this.sound("start");
    this.lastUse = Date.now();
    this.mode = "listening";
    this.bubble = null;
    this.cheer = false;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await this.ptt("start");
      if (r.error) {
        this.mode = "idle";
        notify({ title: "Clawd couldn't listen", body: r.error, level: "error" });
      }
      cx.notify();
    });
  }

  stop(cx) {
    this.sound("stop");
    this.mode = "thinking";
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await this.ptt("stop");
      this.lastUse = Date.now();
      this.mode = "idle";
      if (r.error) {
        notify({ title: "Clawd didn't catch that", body: r.error, level: "error" });
      } else if (!r.text) {
        this.say("…didn't hear anything", cx, 3000);
      } else {
        const short = r.text.length > 90 ? `${r.text.slice(0, 87).trimEnd()}…` : r.text;
        this.say(r.took != null ? `${short}  · ${r.took}s` : short, cx, 7000, true);
        setShared("clawd.heard", { id: Date.now(), text: r.text }); // for the English coach panel
        const s = await hc(["send", this.target, r.text]);
        if (s.code !== 0) {
          this.cheer = false;
          notify({ title: "Clawd couldn't send it", body: (s.stderr || s.stdout).trim(), level: "error" });
        }
      }
      cx.notify();
    });
  }

  cancel(cx) {
    if (this.mode !== "listening") return;
    this.sound("stop");
    this.mode = "idle";
    this.say("ok, never mind", cx, 2000);
    cx.notify();
    cx.spawn(async (cx) => { await this.ptt("cancel"); cx.notify(); });
  }

  // What Clawd is doing decides his pose; what the agents are up to decides his mood.
  mood() {
    if (this.mode === "listening") return { key: "listening", sprite: "clawd-listen", bob: true, fast: true };
    if (this.mode === "thinking") return { key: "thinking", sprite: "clawd", spin: true };
    if (this.cheer) return { key: "cheer", sprite: "clawd-cheer", bob: true, fast: true };
    if (this.hovered) return { key: "hover", sprite: "clawd-happy" };
    const list = agents();
    const has = (s) => list.some((a) => a.status === s);
    if (has("blocked")) return { key: "blocked", sprite: "clawd-alert", bob: true, fast: true };
    if (has("working")) return { key: "working", sprite: "clawd", bob: true };
    if (has("done")) return { key: "done", sprite: "clawd-happy" };
    if (!list.length) return { key: "lonely", sprite: "clawd" };
    const h = new Date().getHours();
    return { key: h < 6 ? "late" : "idle", sprite: "clawd-sleep" };
  }

  sprite(m) {
    if (m.sprite !== "clawd") return m.sprite;
    if (this.blink) return "clawd-sleep";
    return this.look ? `clawd-${this.look}` : "clawd";
  }

  render(_cx) {
    if (this.off) return div();
    const t = theme();
    const m = this.mood();
    if (m.key !== this.moodKey) {
      this.moodKey = m.key;
      this.line = m.key === "cheer" ? "sent!" : pick(LINES[m.key] ?? [""]);
      this.look = null;
    }

    let pet = div().relative().w(75).h(50).child(image(`${DIR}/${this.sprite(m)}.svg`).size_full());
    if (m.bob) pet = pet.loop("top", { from: 0, to: -4, period: m.fast ? 360 : 700 });
    else if (m.key === "idle" || m.key === "late") pet = pet.loop("top", { from: 0, to: 1.5, period: 2600 }); // breathing

    const dot = this.mode === "listening"
      ? div().w(8).h(8).rounded(4).bg(t.blocked).loop("opacity", { from: 0.2, to: 1, period: 700 })
      : null;

    let label = div().text_size(11).text_color(this.mode === "listening" || m.key === "blocked" ? t.foreground : t.muted);
    label = m.spin
      ? h_flex().gap(4).child(div().text_size(11).text_color(t.accent).frames(SPINNER, 80)).child(label.child(this.line))
      : label.child(this.line);

    return v_flex()
      .id("clawd")
      .items_center()
      .gap(4)
      .px(10)
      .py(6)
      .max_w(240)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click((_e, cx) => this.toggle(cx))
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.cancel(cx); })
      .child(pet)
      .child(h_flex().gap(6).items_center().when(!!dot, (el) => el.child(dot)).child(label))
      .when(!!this.bubble, (el) =>
        el.child(div().mt(2).px(8).py(4).rounded(6).bg(t.raised).text_size(12)
          .text_color(t.foreground).child(this.bubble)));
  }
}
