# Interview Rack

Voice mock interviews for network engineering roles. 79 built-in questions in 11 sections, four interviewers, live follow-up questions and per-answer feedback from an AI model. Bring your resume and a job listing and it builds the interview around them. Everything is saved on your own server.

Self-hosted, one person per deployment. The AI can be Claude, a local model through Ollama, or anything that speaks the OpenAI chat API.

## Run it

```bash
git clone https://github.com/iamgadgetman/interview-rack.git && cd interview-rack
cp .env.example .env        # pick an AI provider, set AUTH_USER and AUTH_PASS
docker compose up -d --build
# open http://localhost:8080
```

Without Docker: `LLM_API_KEY=... DATA_DIR=./data node server.js` (Node 18+, no `npm install` needed). `npm test` runs the tests.

Then open the **Resume** tab: set your name, your job preferences, and paste your resume. That is what the interviewers know about you.

## AI providers

The AI writes the follow-up questions, the feedback, made-up job listings and extra practice questions. Without a provider the app still runs interviews, just without those parts.

| Provider | Settings |
|---|---|
| **Anthropic (Claude)** | `LLM_PROVIDER=anthropic`, `LLM_API_KEY=sk-ant-...`. Both models default to `claude-haiku-5-5`. For sharper feedback set `LLM_MODEL=claude-sonnet-5-5`; it costs about 20 times as much. |
| **Ollama** (local) | `docker compose --profile ollama up -d`, then `docker compose exec ollama ollama pull qwen3:14b`. Set `LLM_PROVIDER=openai`, `LLM_BASE_URL=http://ollama:11434/v1`, `LLM_MODEL=qwen3:14b`. An Ollama that already runs elsewhere works the same way with its own URL. |
| **Any OpenAI-compatible API** | OpenAI, OpenRouter, Groq, Together, LM Studio, vLLM, llama.cpp server. Set `LLM_PROVIDER=openai`, `LLM_BASE_URL` (ending in `/v1` for most), `LLM_API_KEY` if it needs one, and `LLM_MODEL`. |

| Variable | Purpose |
|---|---|
| `LLM_PROVIDER` | `anthropic` or `openai` (any OpenAI-compatible server). |
| `LLM_BASE_URL` | Provider address. Defaults to Anthropic's or OpenAI's API. |
| `LLM_API_KEY` | API key. Optional for servers that don't need one, such as a local Ollama. |
| `LLM_MODEL` | Model for feedback and listings. Required for `openai`. |
| `LLM_MODEL_QUICK` | Faster model for follow-ups and summaries. Defaults to `LLM_MODEL`. |
| `LLM_MAX_TOKENS` | Reply length for a call that asks for none. Default 2500. The interview build asks for up to 8000 (or this value, when higher). A reply cut off at its limit shows as cut off. |
| `AI_NAME` | What the UI calls the AI. Default "Claude" for Anthropic, "the AI" otherwise. |

`ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `CLAUDE_MODEL` and `CLAUDE_MODEL_QUICK` from older versions still work.

**About local models.** The app asks for JSON replies and judges technical answers, so model size matters. A full interview was tested with `qwen2.5:7b` on an 8 GB RTX 2070:
- Every step worked: listing, follow-ups, feedback, extra questions and summary.
- Most replies took 1 to 3 seconds; a generated listing took about 8.
- The weak points were judgment. Feedback was lenient on good answers. After a deliberately vague answer, it asked a follow-up 6 times in 10, and some follow-ups asked the candidate things only the employer would know.
- 1 reply in about 35 was malformed JSON. The app retries once by itself before showing "reply could not be read".

A 7B model is fine for practice. For sharper feedback, use 14B or larger and keep the small model as `LLM_MODEL_QUICK`.

**Context window.** Prompts run about 1,300 tokens with a short resume, and a long resume adds roughly 1,000 more. Depending on the version, Ollama's default context window is 2,048 or 4,096 tokens, and it cuts longer prompts off without warning. The bundled compose service sets `OLLAMA_CONTEXT_LENGTH=16384`; on any other Ollama, set it to at least 8192.

**Sharing an Ollama with other apps.** If that Ollama sets `OLLAMA_MAX_LOADED_MODELS=1`, choosing a different model here unloads the other app's model on every call. Use the model it already keeps loaded, or raise the limit if the GPU has room.

Reasoning models that print `<think>` blocks are fine: the server strips them.

## Other settings

| Variable | Purpose |
|---|---|
| `AUTH_USER`, `AUTH_PASS` | HTTP basic auth. Set these before exposing the app beyond your LAN. |
| `ALLOW_FROM` | Comma list of source IPs allowed in (others get 403). Use the reverse proxy's IP when SSO in front of the app replaces basic auth. |
| `STT_URL`, `STT_MODEL`, `STT_API_KEY` | Optional OpenAI-compatible `/v1/audio/transcriptions` endpoint (Whisper). |
| `TTS_URL`, `TTS_MODEL`, `TTS_VOICES`, `TTS_API_KEY` | Optional OpenAI-compatible `/v1/audio/speech` endpoint. `TTS_VOICES` is a comma list; interviewers pick from it in order. |
| `DATA_DIR` | Where history is stored. Default `/data` (the `rack-data` volume). |
| `GOALS_URL`, `GOALS_CLIENT_ID`, `GOALS_CLIENT_SECRET` | Optional: POST each session's scores to `GOALS_URL/api/interviews/sessions` behind a Cloudflare Access service token. Leave unset. |

## Voice

Browser voice works with no setup but has limits:

- **Microphone needs HTTPS** (or `localhost`). Over plain `http://` on a LAN address the browser blocks it.
- **Chrome and Edge** have built-in speech recognition, which sends audio to Google. **Firefox has none.**
- Browser voices on Linux depend on what speech-dispatcher or Chrome provides, and often sound rough.

For a setup that works the same in any browser and keeps audio on your network, run a speech server and set `STT_URL` and `TTS_URL`. `docker compose --profile speech up -d` starts a Speaches container (OpenAI-compatible Whisper and Kokoro/Piper). Check its docs for current image tags and model names, and set `STT_MODEL`, `TTS_MODEL` and `TTS_VOICES` to match. In the app, the Speech recognition and Voice engine selectors appear once these are set.

## Publishing it

Put it behind something that terminates TLS, then keep basic auth on. Anyone who can open the page can spend your AI credits.

- **Traefik:** attach the container to your proxy network and add the usual router labels for port 8080.
- **Cloudflare Tunnel:** point a public hostname at `http://interview-rack:8080`, and add an Access policy if you want SSO instead of basic auth.
- **Caddy:** `interview.example.com { reverse_proxy interview-rack:8080 }`

## Resume and scenarios

The **Resume** tab holds your name, your job preferences and your resume as plain text. The resume is shown as a reference panel during interviews and is the AI's only source of facts about you. Without it, feedback stays generic.

On the setup screen, **Make up a job listing** has the AI invent a fictional company and opening that fits your resume and your job preferences. With it switched on, the interviewer names the role, the listing is viewable during the interview, and follow-ups and feedback are framed around that job. Each session saves the listing it used.

To keep made-up listings close to the jobs you are actually applying for, put a `data/store/inspiration.json` in the volume: `{"jobs": [{"title", "industry", "org_scale", "location", "pay", "environment", "team", "responsibilities": [], "stack": [], "requirements": [], "nice_to_have": [], "weight"}]}`. Each new listing riffs on one entry at random (`weight` 2 doubles its chance). Leave employer names out. Without the file the generator uses a generic senior network engineer role.

## Job packs

A job pack is a real opening to practice for: one JSON file in `jobs/` (baked into the image) or in `/data/store/jobs/` (picked up without a rebuild; it wins if both have the same id). `jobs/example-campus-network-engineer.json` is a fictional pack that shows the format:

| Field | Purpose |
|---|---|
| `id`, `title` | Pack id (letters, digits, `_`, `-`) and the name shown in the Job selector. `status` is an optional note shown under it. |
| `listing` | The real posting: `company`, `role`, `location`, `terms`, `summary`, `responsibilities`, `required`, `preferred`, `benefits`. |
| `personas` | Extra interviewers, same fields as `PERSONAS` in `public/data.js`. Write `{name}` in `greet` and it is replaced with the name from the Resume tab. |
| `sections`, `questions` | Extra sections and questions, same tuple format as `RAW`: `[id, section, difficulty 1-3, question, key points]`. |
| `defaultSections` | Pack and built-in section ids preselected when the pack is picked. |
| `screenPersona` | Interviewer for the **Recruiter screen** preset (sections `heb` + `beh`, 7 questions, 1 follow-up). |
| `screenSections` | Optional sections for that preset, replacing the default `heb` + `beh`. Unknown ids are dropped. |

Picking a pack on the setup screen pins its listing as the scenario, adds its interviewers and questions, and selects its first interviewer. Feedback then checks answers against the listing's required and preferred items. The resume stays the AI's source of facts about you. Sessions save the pack id and title.

Packs are checked when the server loads them. A bad file is logged and skipped, and ids may not reuse a built-in section, interviewer or question. `GET /api/jobs` returns the packs that loaded.

## Your own questions

The **Question pool** tab lets you exclude or star built-in questions, add your own, and have the AI write five more for any section. Your additions are saved in the data volume, so they survive upgrades. The **Your Experience** section ships with general resume deep-dives; the follow-up questions make them specific to what your resume says. Add questions that name your real projects there.

## Data

Settings, your question tweaks and every session (answers and feedback) are JSON files in `/data/store`. Back up the volume to keep history. The store has no per-user separation, so treat one deployment as one person.

## Cloud build

The same app can also run as a public, multi-user site on Cloudflare Workers. `cloud/` holds the Worker. It serves `public/`, and the browser switches to cloud mode when `/api/config` says `"mode": "cloud"`. The Docker build is unaffected.

The cloud build is built to hold no visitor data:
- **AI key:** visitors bring their own key, from Anthropic or OpenRouter. The browser calls the provider directly, and the key never reaches the Worker. It is kept only for the tab's lifetime, in `sessionStorage`, and is never saved on the device.
- **Speech key (optional):** Chrome and Edge dictate with the browser's own recognition. For Firefox and Safari, a visitor can add a Groq, OpenAI or ElevenLabs key. Each recorded answer then goes from the browser straight to that provider's speech-to-text endpoint (`whisper-large-v3-turbo`, `whisper-1` or `scribe_v3`). The same key also voices the interviewer, instead of the browser's built-in voice: ElevenLabs (`eleven_flash_v2_5`, with the account's own voice list), OpenAI (`gpt-4o-mini-tts`) or Groq (`canopylabs/orpheus-v1-english`). The key follows the same rules as the AI key: tab only, never saved, never sent to the Worker.
- **Everything else:** the resume, listing, answers and feedback also live in the tab, and are gone when it closes. "Remember on this device" (off by default) copies them, but not the keys, to `localStorage`. Turning it off erases that copy, and "Wipe everything now" clears both.
- **The Worker** stores nothing and has Workers Logs turned off. The hosted site's privacy page is `public/privacy.html` (served at `/privacy`, linked only in cloud mode); edit or drop it if you host your own. Its only jobs are fetching a page a visitor asks for and searching public job boards.

How the interview is built:
1. The visitor pastes a job listing, gives its URL, or uploads it. The resume works the same way.
2. Files are read in the browser and never uploaded: PDF through the vendored pdf.js, `.docx` through the browser's own unzip, and plain text.
3. One model call turns the listing and resume into a job pack: an interviewer, sections and 12 questions. The pack is checked by the same validator as server packs (`public/pack.js`), and shown for review before the interview starts.
4. The built-in question bank becomes an optional "Network engineering" pack.

Worker endpoints:

| Endpoint | What it does |
|---|---|
| `POST /api/fetch-text` | Returns a page as text, or a PDF's bytes for the browser to read. Requires a Turnstile token and is rate-limited per IP. The check appears under the Fetch button only when Cloudflare needs a click. Allows https only, public hosts only (checked through DNS and again after every redirect), 1 MB and 10 seconds. If a site refuses automated access, the visitor is asked to paste the text instead. |
| `GET /api/company-jobs?company=&city=` | Looks the company up on its public Greenhouse, Lever and Ashby job boards. |
| `GET /api/usajobs?title=&city=&radius=` | Searches USAJOBS. Enabled only when the `USAJOBS_API_KEY` and `USAJOBS_EMAIL` secrets are set. |

The Find a job tab shows these results, plus search links to Indeed, LinkedIn and Google. More sources can be added through `SOURCES` in `public/cloud.js`.

**Run it locally:**

```sh
cd cloud
cp .dev.vars.example .dev.vars    # Cloudflare's public Turnstile test keys
npx wrangler dev
```

**Deploy:**
1. Create a Turnstile widget, and put its sitekey in `TURNSTILE_SITE_KEY` in `cloud/wrangler.jsonc`.
2. `npx wrangler secret put TURNSTILE_SECRET_KEY`. Optionally add the two USAJOBS secrets the same way.
3. Check that the `ratelimits` namespace IDs are unused in your account.
4. Set `routes` in `cloud/wrangler.jsonc` to your own hostname (a zone in the same Cloudflare account). The workers.dev URL and preview URLs are off, since the Turnstile widget only allows your hostname.
5. `npx wrangler deploy`.

The site's security policy lets the page connect only to itself, `api.anthropic.com`, `openrouter.ai`, `api.groq.com`, `api.openai.com`, `api.elevenlabs.io` and Turnstile.

Some Anthropic organizations block browser calls: those with zero data retention or a customer-managed key. Their keys fail with a clear message, and OpenRouter still works for them.

## Layout

`server.js` (AI and speech proxy, storage, static files, no npm dependencies) and `public/` (the app). The browser never sees an API key in the Docker build. `jobs/` holds packs baked into the image. `cloud/` is the Cloudflare Worker for the cloud build, `public/vendor/pdfjs/` is pdf.js (Apache-2.0), and `public/vendor/fonts/` holds the UI fonts (SIL Open Font License), so no page loads anything from Google. `test/` runs the server against fake AI providers, and covers pack validation, the Worker's URL safety checks, the job-board converters and the cloud speech key.

## License

[AGPL-3.0](LICENSE). You can use, change and host it. If you run a modified version for other people over a network, you must offer them its source under the same license.

The license covers the code, not the names. "Interview Rack" and "GadgetCraft", and their logos (the files in `public/gadgetcraft/icons/`), are trademarks of Gadget and are not licensed for reuse. If you publish or host a modified copy, give it your own name and logo.
