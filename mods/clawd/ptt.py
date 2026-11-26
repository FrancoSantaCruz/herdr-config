"""Push-to-talk helper for the Clawd mod.

  python ptt.py start   -> starts recording the mic in the background
  python ptt.py stop    -> stops, transcribes with whisper.cpp, prints {"text": ...}
  python ptt.py cancel  -> stops and throws the recording away

Settings live in config.json next to this file.
"""
import json
import os
import signal
import subprocess
import sys
import time
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
HOME = os.path.expanduser("~")
WORK = os.path.join(HOME, ".local", "whisper", "ptt")
PCM = os.path.join(WORK, "rec.pcm")
WAV = os.path.join(WORK, "rec.wav")
OUT = os.path.join(WORK, "rec")  # whisper writes rec.txt
PID = os.path.join(WORK, "rec.pid")
STOP = os.path.join(WORK, "rec.stop")
DONE = os.path.join(WORK, "rec.done")
LOG = os.path.join(WORK, "ffmpeg.log")
RATE = 16000
MAX_SECONDS = 300


def config():
    with open(os.path.join(HERE, "config.json"), encoding="utf-8") as f:
        c = json.load(f)
    c["ffmpeg"] = os.path.expandvars(os.path.expanduser(c["ffmpeg"]))
    c["whisper"] = os.path.expandvars(os.path.expanduser(c["whisper"]))
    c["model"] = os.path.expandvars(os.path.expanduser(c["model"]))
    if c.get("server"):
        c["server"] = os.path.expandvars(os.path.expanduser(c["server"]))
    return c


# --- whisper-server: keeps the model loaded on the GPU between recordings ---

SERVER_LOG = os.path.join(WORK, "server.log")


def server_url(c):
    return f"http://127.0.0.1:{c.get('port', 8178)}"


def server_up(c):
    import urllib.request
    try:
        urllib.request.urlopen(server_url(c) + "/", timeout=0.5)
        return True
    except Exception as e:  # an HTTP error still means it's listening
        return hasattr(e, "code")


def ensure_server(c):
    """Starts whisper-server in the background if it isn't running. Doesn't wait."""
    if not c.get("server") or server_up(c):
        return
    base = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
    args = [c["server"], "-m", c["model"], "-l", c.get("language", "auto"),
            "--host", "127.0.0.1", "--port", str(c.get("port", 8178))]
    kw = dict(stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
              stderr=open(SERVER_LOG, "w"), cwd=os.path.dirname(c["server"]), close_fds=True)
    try:
        subprocess.Popen(args, creationflags=base | subprocess.CREATE_BREAKAWAY_FROM_JOB, **kw)
    except OSError:
        subprocess.Popen(args, creationflags=base, **kw)


def transcribe_server(c):
    import urllib.request
    for _ in range(300):  # first start loads the model: up to 30 s
        if server_up(c):
            break
        time.sleep(0.1)
    else:
        return None
    boundary = "----clawd" + str(int(time.time() * 1000))
    fields = {"response_format": "text", "temperature": "0.0",
              "language": c.get("language", "auto")}
    if c.get("prompt"):
        fields["prompt"] = c["prompt"]
    body = b""
    for k, v in fields.items():
        body += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n").encode("utf-8")
    with open(WAV, "rb") as f:
        body += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"rec.wav\"\r\n"
                 "Content-Type: audio/wav\r\n\r\n").encode() + f.read() + b"\r\n"
    body += f"--{boundary}--\r\n".encode()
    req = urllib.request.Request(server_url(c) + "/inference", data=body,
                                 headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return " ".join(line.strip() for line in r.read().decode("utf-8", "replace").splitlines() if line.strip())


def reply(**kw):
    # ASCII-escaped JSON, so the Windows console code page can't mangle accents.
    print(json.dumps(kw))
    sys.exit(0 if "error" not in kw else 1)


def alive(pid):
    out = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/NH"],
                         capture_output=True, text=True,
                         creationflags=subprocess.CREATE_NO_WINDOW).stdout
    return str(pid) in out


def stop_recorder():
    """Asks the background recorder to finish and waits until the audio is on disk."""
    if not os.path.exists(PID):
        return False
    with open(PID) as f:
        pid = int(f.read().strip() or 0)
    open(STOP, "w").close()
    for _ in range(60):  # up to 3 s
        if os.path.exists(DONE) or not (pid and alive(pid)):
            break
        time.sleep(0.05)
    if pid and alive(pid) and not os.path.exists(DONE):
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass
    for p in (PID, STOP):
        if os.path.exists(p):
            os.remove(p)
    return True


def record():
    """Runs in the background: pipes ffmpeg's raw audio into rec.pcm until rec.stop appears."""
    c = config()
    with open(LOG, "w") as log, open(PCM, "wb") as out:
        ff = subprocess.Popen(
            [c["ffmpeg"], "-hide_banner", "-loglevel", "error", "-nostdin",
             "-f", "dshow", "-audio_buffer_size", "50", "-i", f"audio={c['mic']}",
             "-ac", "1", "-ar", str(RATE), "-f", "s16le", "pipe:1"],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=log,
            creationflags=subprocess.CREATE_NO_WINDOW, bufsize=0)
        import threading
        stop = threading.Event()

        def pump():
            while True:
                chunk = ff.stdout.read(3200)  # 0.1 s
                if not chunk:
                    break
                out.write(chunk)
                out.flush()
                if stop.is_set():
                    break

        t = threading.Thread(target=pump, daemon=True)
        t.start()
        began = time.time()
        while ff.poll() is None and not os.path.exists(STOP) and time.time() - began < MAX_SECONDS:
            time.sleep(0.05)
        time.sleep(0.15)  # keep the last syllable
        stop.set()
        ff.kill()
        t.join(1)
    open(DONE, "w").close()


def start():
    c = config()
    os.makedirs(WORK, exist_ok=True)
    stop_recorder()
    for p in (PCM, WAV, OUT + ".txt", STOP, DONE):
        if os.path.exists(p):
            os.remove(p)
    base = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
    args = [sys.executable, os.path.abspath(__file__), "record"]
    kw = dict(stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
    try:
        # Leave the launcher's job, so the recorder outlives this helper.
        p = subprocess.Popen(args, creationflags=base | subprocess.CREATE_BREAKAWAY_FROM_JOB, **kw)
    except OSError:
        p = subprocess.Popen(args, creationflags=base, **kw)
    with open(PID, "w") as f:
        f.write(str(p.pid))
    time.sleep(0.8)
    if p.poll() is not None or (os.path.exists(DONE) and os.path.getsize(PCM) == 0):
        if os.path.exists(PID):
            os.remove(PID)
        with open(LOG, encoding="utf-8", errors="replace") as f:
            reply(error="Recorder stopped: " + (f.read().strip() or "unknown error"))
    ensure_server(c)  # warms up while you talk
    reply(ok=True, mic=c["mic"])


def stop():
    c = config()
    if not stop_recorder():
        reply(error="Not recording")
    if not os.path.exists(PCM):
        reply(error="No audio was recorded")
    with open(PCM, "rb") as f:
        pcm = f.read()
    seconds = len(pcm) / (RATE * 2)
    if seconds < 0.4:
        reply(text="", seconds=seconds)
    with wave.open(WAV, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(pcm)
    t0 = time.time()
    try:
        text = transcribe_server(c)
    except Exception as e:
        text = None
        with open(SERVER_LOG, "a") as f:
            f.write(f"\n[clawd] server request failed: {e}\n")
    if text is not None:
        reply(text=text, seconds=round(seconds, 1), took=round(time.time() - t0, 1), via="server")
    args = [c["whisper"], "-m", c["model"], "-f", WAV, "-l", c.get("language", "auto"),
            "-nt", "-np", "-otxt", "-of", OUT]
    if c.get("prompt"):
        args += ["--prompt", c["prompt"]]
    r = subprocess.run(args, capture_output=True, cwd=os.path.dirname(c["whisper"]),
                       creationflags=subprocess.CREATE_NO_WINDOW, timeout=170)
    if r.returncode != 0 or not os.path.exists(OUT + ".txt"):
        err = r.stderr.decode("utf-8", "replace").strip().splitlines()[-3:]
        reply(error="Whisper failed: " + " | ".join(err))
    with open(OUT + ".txt", encoding="utf-8", errors="replace") as f:
        text = " ".join(line.strip() for line in f if line.strip())
    reply(text=text, seconds=round(seconds, 1), took=round(time.time() - t0, 1), via="cli")


def cancel():
    stop_recorder()
    reply(ok=True)


if __name__ == "__main__":
    {"start": start, "stop": stop, "cancel": cancel, "record": record}.get(
        sys.argv[1] if len(sys.argv) > 1 else "", lambda: reply(error="usage: start|stop|cancel"))()
