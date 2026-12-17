# VOX_ — offline voice AI for your PC

Talk to a local LLM with your actual voice. Nothing leaves your machine — no cloud,
no accounts, no API keys. `git clone`, two commands, open localhost, talk.

```
 YOU SPEAK ──▶ whisper (ears) ──▶ ollama (brain) ──▶ piper (voice) ──▶ you hear it back
   └────────── natural turn-taking, interruption, full chat log on disk ──────────┘
```

---

## What you get

- 🎙️ **Real conversation** — hold-tap or hands-free continuous listening; speak over
  the reply and it stops talking and listens (barge-in, like a human)
- 🧠 **Your Ollama brain** — detects the Ollama server running on your machine,
  lists your local models live, lets you pick one
- 👂 **Downloadable ears** — speech-to-text models picked & downloaded *inside the app*
  (tiny → small, with sizes and progress bars)
- 🗣️ **Downloadable voices** — 38 Piper neural voices across languages (English,
  Hindi, Urdu, Spanish, French, German, Chinese …), one-click download + ▶ preview
- 💾 **Everything persists** — conversations (as text), chosen models, voice settings,
  even mid-download progress targets: close the app, reopen, it's all still there
- 🗑️ **Delete anything** — single session or wipe all, with confirm
- 🟩 **Cyber-brutalist UI** — dark grid, acid lime, zero fluff; a guided first-run
  wizard so a beginner is live in under 5 minutes

## Requirements

| Thing | Notes |
|---|---|
| **Python 3.10+** | [python.org](https://python.org) — check `python --version` |
| **Ollama** | [ollama.com/download](https://ollama.com/download) — the local LLM engine |
| Mic + speakers | OS will ask for microphone permission on first use |
| Disk | ears ≈ 75–464 MB · each voice ≈ 25–115 MB · all stored in `data/` |

## Quick start

```bash
git clone https://github.com/Nischith7102005/ai_voice_chat.git
cd ai_voice_chat

python -m venv .venv
# mac/linux:  source .venv/bin/activate
# windows:    .venv\Scripts\activate

pip install -r requirements.txt
python run.py
```

`python run.py` prints the URL and opens **http://localhost:8000** automatically
(port busy? it steps to the next free one).

### Get a brain (once)

In another terminal — or as the wizard will tell you:

```bash
ollama serve            # skip if the Ollama app is already running
ollama pull llama3.2    # ~2 GB — any model you like works
```

### First run = the wizard

The app opens on **SETUP** and walks you through:

1. **/01 BRAIN** — detects Ollama, shows your models, pick one
2. **/02 EARS** — pick a speech model, hit download, watch the bar
3. **/03 VOICE** — browse voices by language, download, ▶ preview
4. **/04 LINK** — ready check → **ENTER VOX →**

Come back to SETUP any time from the top tabs.

## Using it

| Action | How |
|---|---|
| Talk hands-free | click **● MIC** (continuous mode — default) |
| Push to talk | SETTINGS → mic mode **HOLD**, then hold **SPACE** |
| Interrupt the reply | just start talking — it cuts itself off |
| Type instead | box at the bottom, **ENTER** sends |
| Switch / delete sessions | sidebar; hover a session for **✕** |
| Change voice / model / speed | **MODELS** and **SETTINGS** tabs (autosave) |

Every reply is stored as plain text — open `data/vox.db` with any SQLite viewer.

## How it works

```
browser mic ──VAD──▶ utterance WAV ──▶ faster-whisper ──▶ text
                                                  │
text ───────────────▶ Ollama /api/chat (streamed) ─┤
                                                  ▼ tokens
                              sentence splitter ──▶ Piper TTS ──▶ audio chunks
                                                  │
                          UI: text streams in  ◀──┘   audio queues gapless
```

- **Sentence-level streaming** — the voice starts speaking the first sentence while
  the model is still writing the next one (low perceived latency)
- **Adaptive VAD** — noise-floor tracking + configurable end-of-speech pause
  (default 700 ms) + sensitivity slider
- **Barge-in** — a `cancel` tears down the LLM stream and the TTS queue instantly;
  whatever was already said stays in the transcript (marked *interrupted*)
- **Dual-mirror downloads** — HuggingFace first, sherpa-onnx GitHub release as
  automatic fallback, with resumable-style progress reporting

## Where things live

```
data/
├── vox.db          ← all conversations, messages, settings (SQLite)
└── models/
    ├── stt/        ← whisper model files (data/models/stt/base/…)
    └── tts/        ← piper voices (data/models/tts/en_US-lessac-medium.onnx)
```

Delete `data/` to factory-reset. Everything else is code.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `OLLAMA DOWN` chip | `ollama serve` in a terminal, then **RECHECK** in SETUP |
| `No local models found` | `ollama pull llama3.2` |
| Download fails | check network; the app auto-falls-back HuggingFace → GitHub. Retry the button |
| `MIC BLOCKED` | allow mic for `localhost` in the browser address bar → reload |
| Replies feel slow | SETTINGS → smaller model? or MODELS → EARS: use `TINY`/`BASE.EN`; brain: pick a smaller Ollama model |
| Voice too fast/slow | SETTINGS → SPEECH SPEED (0.5×–2×) |
| Wrong words | set SPOKEN LANGUAGE instead of auto-detect; raise mic sensitivity |
| Port in use | `python run.py --port 8123` |
| No audio replies | MODELS → VOICE: download a voice (wizard step /03) |

## Development

```bash
python run.py --no-browser          # server only
VOX_TEST_MODE=1 python run.py       # canned STT/TTS — try the UI with zero downloads
python tests/mock_ollama.py         # fake brain on :11434 for UI work

python tests/test_downloads.py      # downloader/mirror/extract tests (19 checks)
node tests/frontend_smoke.mjs       # boots the real UI headless (needs server running)
```

`npm install` is only needed for the headless UI test — **the app itself is
pure Python + vanilla JS, no build step, no node required.**

## Stack

FastAPI + WebSocket · faster-whisper (STT) · Piper (TTS) · Ollama (LLM) ·
SQLite · vanilla ES modules — dark, fast, local.

## License

Open source — see the repository. Issues and PRs welcome.
