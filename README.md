# Night Watch — Byte City Bank real-time fraud rule engine

TypeScript · Hono · SQLite (better-sqlite3, WAL) · Zod. One endpoint, `POST /decide`, receives the night's
event stream, puts it in `seq` order (out-of-order buffering with a gap timeout), compiles the bank's
plain-English rules, and answers every money event with a decision. Duplicates are replayed byte-for-byte.

## Run

```bash
npm ci
npm run build
npm start                 # PORT=3000, DB at ./data/nightwatch.db
# or, during development
npm run dev
```

Docker: `docker build -t night-watch . && docker run -p 3000:3000 -v nw-data:/app/data night-watch`

**Run exactly one instance per database.** Sequencing state (parked events, gap timers) lives in the process;
SQLite holds everything that must survive a restart (sessions, balances, holds, stored responses, `next_expected_seq`).

## Endpoints

| Method | Path | Answer |
|---|---|---|
| GET | `/health` | `200 {"status":"ok"}` |
| POST | `/decide` | event in, decision out (shapes below) |

- Non-money events → `200 {"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}`
- Money events → `200 {decision, reason_codes, matched_rules, actions, balance_after, facts?, explanation}`
  (`facts` only when the rule engine ran: built-in facts and `f.*` features read by the live ruleset)
- Errors → `{"error": CODE}`: `400` MALFORMED_JSON · MISSING_FIELD · INVALID_FIELD · UNKNOWN_TYPE · UNKNOWN_SESSION ·
  UNKNOWN_ACCOUNT; `409` PAYLOAD_MISMATCH · STALE_SEQ; `422` COMPILATION_FAILED (strict mode only).
  A 400 or 409 never changes state.

Field names follow the Night 0 JSON exactly (`session_id`, `seq`, `type`, `ts`, `received_at`, `config.accounts[]`,
`config.rules`, `customer.*`, `counterparty.*`, `ref_seq`, `verdict`, …).

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DB_PATH` | `./data/nightwatch.db` | SQLite file (`:memory:` for tests) |
| `COMPILE_FAILURE_MODE` | `partial` | `partial`: drop only a rule that cannot be compiled and ACK. `strict`: answer 422 (SESSION_START keeps an empty ruleset, RULES_UPDATE keeps the previous one) |
| `DECISION_COMBINER` | `SEVERITY` | how several matched rules combine: `SEVERITY` (DECLINE > HOLD > APPROVE), `FIRST_MATCH`, `LAST_MATCH` |
| `DEEPSEEK_API_KEY` | unset | enables the LLM fallback of the rule compiler. Unset → no outbound network calls at all |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | OpenAI-compatible base URL |
| `LLM_MODEL` | `deepseek-flash` | DeepSeek V4.1 Flash |
| `LLM_TIMEOUT_MS` | `5000` | per-rule LLM budget |
| `WATCHDOG_MS` | `6500` | hard cap on how long a parked request may wait |
| `LOG_LEVEL` | `info` | `debug` · `info` · `warn` · `error` (JSON lines; memos and names are never logged) |

## The rule compiler

`src/engine/compiler/` turns each enabled rule's English text into a condition tree:

1. **normalize** — NFC, quoted literals and parentheticals masked first (Bangla, commas and "or" inside them never
   split a condition), comparison phrases compounded (`60 minutes ago or less` → `lte 60`, `at least 50000 Taka` →
   `gte 50000`, `in the 10 minutes before this one` → window 10, `including this one` → inclusive).
2. **outcome** — decision, reason, freeze and stop/continue are fixed words (RL §1.7) and are cut out first.
3. **grammar** — recursive descent: `both … and …`, `either … or …`, `all of these:` / `N things come together:`,
   `any one of these:`, empty groups, `it's not the case that …`, mixed and/or at one level is an error.
4. **leaf** — enum/boolean phrases, then operator and value, then subject → fact: built-ins, the
   **feature-signature matcher** (agg · event kinds · filter · field · window · key · inclusion against all 49
   `f.*` keywords; an undefined window becomes a deliberately missing `unknown:<family>_<N>m`), the event-field lexicon,
   otherwise `unknown:<words>` (always missing, so a leaf on it never fires except `is missing`).

### DeepSeek V4.1 Flash fallback

When `DEEPSEEK_API_KEY` is set, a rule the parser cannot read (or that needed a soft guess) is sent to
`POST {DEEPSEEK_BASE_URL}/chat/completions` with model `deepseek-flash`, `thinking: {"type":"disabled"}` (non-thinking
mode, for latency), `response_format: {"type":"json_object"}`, `stream: false`, `max_tokens: 2048`.

- Only the rule text is sent, wrapped in `<rule_text>…</rule_text>`; event data never leaves the process.
- The answer is a flat node list, rebuilt into a tree and validated: Zod schema, depth ≤ 5, no cycles, every fact is a
  registry keyword or `unknown:*`, every string value is a quoted literal from the text or a canonical enum, every number
  appears in the text, and decision/reason/freeze/stop must equal what the deterministic outcome extractor found.
- HTTP errors, timeouts, `finish_reason` other than `stop`, or any validation failure fail the rule (see
  `COMPILE_FAILURE_MODE`). Successes are cached by `sha256(text)`.
- The client uses plain `fetch` rather than the `openai` SDK so the DeepSeek-specific `thinking` field sits in the body.
  `temperature` is not sent: in non-thinking mode `deepseek-flash` ignores it.

## Decision registry

| Id | Decision |
|---|---|
| D1 | Several matched rules combine by `DECISION_COMBINER` (default SEVERITY) |
| D2 | `reason_codes`: matched reasons in evaluation order, de-duplicated, `NONE` dropped when another code exists |
| D3 | `matched_rules`: every matched rule up to and including the first matched stop rule |
| D4 | `unknown:*` facts are never echoed in `facts` |
| D5 | FREEZE only from a matched DECLINE rule with freeze, and only when the final decision is DECLINE |
| D6 | Timestamps must be `YYYY-MM-DDTHH:MM:SS+06:00` |
| D7 | Gap timeout: each missing seq's deadline starts when a higher seq is first parked; consecutive gaps expire together; a 6.5 s watchdog backs it up |
| D8 | `COMPILE_FAILURE_MODE` (above); disabled rules are never compiled |
| D9 | A non-string `type` is INVALID_FIELD |
| D10 | The canonical payload for duplicate detection excludes top-level `received_at` |

## Tests

```bash
npm test                  # vitest: M1–M8 (validation, sequencer, compiler goldens + paraphrases, LLM client, pipeline, Night 0, load)
npm run typecheck
npm run replay:night0 -- --base-url http://localhost:3000 [--fresh-session]   # live byte-for-byte replay
```

## Layout

```
src/index.ts            boot, serve, watchdog            src/app.ts          createApp (Hono routes)
src/config.ts, log.ts   env config, JSON logger           src/http/decide.ts  validation steps A–D → sequencer
src/db/                 schema, client (WAL), repo (prepared statements only)
src/validation/         time, Zod schemas, canonical payload, validate
src/engine/             sequencer, processor, pipeline, facts, features (49), evaluator, explanation
src/engine/compiler/    normalize, outcome, grammar, leaf, lexicon, featureMatcher, llmFallback, ast, index
tools/replay-night.ts   live replay of a night fixture
```
