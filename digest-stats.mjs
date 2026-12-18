import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const NEWS_DIR = join(homedir(), "newsdigest", "ai-news");
const LEGACY_NEWS_DIR = join(homedir(), "newsdigest");
const TZ = "America/Sao_Paulo";

const SOURCE_NAMES = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  xai: "xAI",
  claude: "Claude Code",
  "hacker-news": "Hacker News",
  cursor: "Cursor",
  deepmind: "DeepMind",
  "hugging-face": "Hugging Face",
  "meta-ai": "Meta AI",
};

function readFile(path) {
  try { return readFileSync(path, "utf8"); } catch { return null; }
}

function localDay(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit" });
}

const emptyDay = (date) => ({
  date,
  runs: 0,
  sent: 0,
  items: 0,
  rejected: 0,
  no_hot: 0,
  nothing: 0,
  errors: 0,
});

function parseLegacyDigestLog(raw, days) {
  const byDay = new Map();
  const lastRuns = [];
  const lineRe = /^\[([^\]]+)\]\s*(.*)$/;

  for (const line of String(raw || "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = lineRe.exec(trimmed);
    if (!match) continue;
    const [time, msg] = [match[1], match[2]];
    const day = localDay(time);
    if (day && !byDay.has(day)) byDay.set(day, emptyDay(day));
    const bucket = day ? byDay.get(day) : null;

    if (bucket) bucket.runs += 1;
    if (bucket) {
      const sent = msg.match(/enviado digest com (\d+) itens/);
      if (sent) {
        bucket.sent += 1;
        bucket.items += Number(sent[1]);
      } else if (msg.includes("LLM não aprovou nenhuma candidata")) {
        bucket.rejected += 1;
      } else if (msg.includes("sem notícia quente nesta hora")) {
        bucket.no_hot += 1;
      } else if (msg.includes("nada enviado") || msg.includes("nenhuma novidade")) {
        bucket.nothing += 1;
      } else if (msg.startsWith("ERRO")) {
        bucket.errors += 1;
      }
    }
    lastRuns.push({ time, msg });
  }

  return {
    days: [...byDay.values()].slice(-days),
    lastRuns: lastRuns.slice(-10).reverse(),
  };
}

function eventMessage(event, rejectedCount) {
  const count = Number.isFinite(event.count) ? Math.max(0, event.count) : 0;
  if (event.event === "run_failed") return `ERRO: ${event.errorMessage || event.errorName || "execução falhou"}`;
  switch (event.status) {
    case "enviado": return `enviado digest com ${count} itens`;
    case "sem-novidade": return "sem notícia quente nesta hora; nada enviado";
    case "vazio": return rejectedCount
      ? "LLM não aprovou nenhuma candidata; digest não enviado"
      : "nada enviado (nenhuma aprovação)";
    case "llm-erro": return `ERRO: LLM falhou em todos os modelos${event.error ? `: ${event.error}` : ""}`;
    case "coleta-parcial": return "ERRO: coleta parcial";
    case "entrega-parcial": return "ERRO: entrega parcial";
    case "ja-executando": return "nada enviado (rodada já em execução)";
    default: return `rodada finalizada: ${String(event.status || "sem status")}`;
  }
}

function parseOperationalLog(events, days) {
  const terminalByRun = new Map();
  const rejectedByRun = new Map();
  for (const [index, event] of events.entries()) {
    if (event.event === "editorial_decision" && event.decision === "rejected" && event.runId) {
      rejectedByRun.set(event.runId, (rejectedByRun.get(event.runId) || 0) + 1);
    }
    if (event.event !== "run_finished" && event.event !== "run_failed") continue;
    const key = event.runId || `event-${index}`;
    terminalByRun.set(key, event);
  }

  const terminalEvents = [...terminalByRun.values()]
    .filter(event => Number.isFinite(Date.parse(event.ts)))
    .sort((left, right) => Date.parse(left.ts) - Date.parse(right.ts));
  const byDay = new Map();
  const lastRuns = [];
  for (const event of terminalEvents) {
    const day = localDay(event.ts);
    if (!day) continue;
    if (!byDay.has(day)) byDay.set(day, emptyDay(day));
    const bucket = byDay.get(day);
    const rejected = rejectedByRun.get(event.runId) || 0;
    const count = Number.isFinite(event.count) ? Math.max(0, event.count) : 0;
    const status = event.event === "run_failed" ? "run_failed" : event.status;
    bucket.runs += 1;
    if (count > 0) {
      bucket.sent += 1;
      bucket.items += count;
    }
    if (status === "sem-novidade") bucket.no_hot += 1;
    else if (status === "vazio" && rejected) bucket.rejected += 1;
    else if (status === "vazio" || status === "ja-executando") bucket.nothing += 1;
    if (["run_failed", "llm-erro", "coleta-parcial", "entrega-parcial"].includes(status)) bucket.errors += 1;
    if (status === "enviado" && count === 0) bucket.sent += 1;
    lastRuns.push({ time: event.ts, msg: eventMessage(event, rejected) });
  }
  return {
    days: [...byDay.values()].slice(-days),
    lastRuns: lastRuns.slice(-10).reverse(),
  };
}

export function parseDigestLog(raw, days = 7) {
  const events = [];
  for (const line of String(raw || "").split("\n")) {
    try {
      const event = JSON.parse(line);
      if (event && typeof event === "object" && typeof event.event === "string" && typeof event.ts === "string") {
        events.push(event);
      }
    } catch { /* linha legada ou JSON truncado */ }
  }
  return events.length ? parseOperationalLog(events, days) : parseLegacyDigestLog(raw, days);
}

function latestFinishedAt(raw) {
  let latest = null;
  for (const line of String(raw || "").split("\n")) {
    try {
      const event = JSON.parse(line);
      if (event?.event !== "run_finished" || event.status === "ja-executando") continue;
      const timestamp = validTimestamp(event.ts);
      if (timestamp && (!latest || Date.parse(timestamp) > Date.parse(latest))) latest = timestamp;
    } catch { /* linha legada ou JSON truncado */ }
  }
  return latest;
}

function readSnapshot({ newsDir, legacyNewsDir, read = readFile }) {
  const readDir = dir => ({
    stateRaw: read(join(dir, "state.json")),
    logRaw: read(join(dir, "digest.log")),
  });
  let files = readDir(newsDir);
  let legacy = false;
  if (files.stateRaw === null && files.logRaw === null && legacyNewsDir) {
    files = readDir(legacyNewsDir);
    legacy = files.stateRaw !== null || files.logRaw !== null;
  }
  let state = null;
  try { state = files.stateRaw ? JSON.parse(files.stateRaw) : null; } catch { /* estado corrompido: degrada */ }
  const activeState = ["pendingDeliveries", "lastCollectedAt", "lastCuratedAt", "dedupedCandidates"]
    .some(key => state && Object.hasOwn(state, key));
  return { ...files, state, legacy: legacy || Boolean(state && !activeState) };
}

const validTimestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value))
  ? new Date(value).toISOString()
  : null;

function fallbackLastRun(state, legacy) {
  const candidates = legacy
    ? [state?.last_run]
    : [state?.lastRun, state?.lastCollectedAt, state?.lastCuratedAt];
  return candidates.map(validTimestamp).filter(Boolean)
    .sort((left, right) => Date.parse(right) - Date.parse(left))[0] || null;
}

function defaultDirectories(options) {
  const custom = Object.hasOwn(options, "newsDir");
  return {
    newsDir: options.newsDir || NEWS_DIR,
    legacyNewsDir: Object.hasOwn(options, "legacyNewsDir")
      ? options.legacyNewsDir
      : custom ? null : LEGACY_NEWS_DIR,
  };
}

export function collectDigestStatus(options = {}) {
  const snapshot = readSnapshot({ ...defaultDirectories(options), read: options.read });
  const parsed = parseDigestLog(snapshot.logRaw);
  const lastRun = parsed.lastRuns[0] || null;
  const stateLastRun = fallbackLastRun(snapshot.state, snapshot.legacy);
  const legacyLogLine = snapshot.legacy && snapshot.logRaw
    ? snapshot.logRaw.trim().split("\n").filter(Boolean).at(-1) || null
    : null;
  return {
    available: snapshot.stateRaw !== null || snapshot.logRaw !== null,
    last_run: snapshot.legacy
      ? stateLastRun || validTimestamp(lastRun?.time)
      : latestFinishedAt(snapshot.logRaw) || stateLastRun,
    sent: snapshot.state?.sent ? Object.keys(snapshot.state.sent).length : 0,
    log: snapshot.legacy ? legacyLogLine || lastRun?.msg || null : lastRun?.msg || null,
  };
}

export function collectDigestStats(options = {}) {
  const { days = 7 } = options;
  const snapshot = readSnapshot({ ...defaultDirectories(options), read: options.read });
  const { state, stateRaw, logRaw } = snapshot;

  const sources = state?.source_health
    ? Object.entries(state.source_health).map(([id, health]) => ({
        id,
        name: SOURCE_NAMES[id] || id,
        ok: health?.ok === true,
        count: health?.count ?? null,
        latest: health?.latestPublishedAt ?? null,
        error: health?.error || "",
        checkedAt: health?.checkedAt ?? null,
      })).sort((left, right) => left.name.localeCompare(right.name))
    : [];

  const parsed = parseDigestLog(logRaw, days);
  const today = localDay(new Date().toISOString());

  return {
    available: stateRaw !== null || logRaw !== null,
    last_run: snapshot.legacy
      ? fallbackLastRun(state, true) || validTimestamp(parsed.lastRuns[0]?.time)
      : latestFinishedAt(logRaw) || fallbackLastRun(state, false),
    sent_total: state ? Object.keys(state.sent || {}).length : null,
    pending_documente: !state ? null : state.documente_pending
      ? Object.keys(state.documente_pending).length
      : snapshot.legacy ? 0 : null,
    today,
    sources,
    days: parsed.days,
    last_runs: parsed.lastRuns,
  };
}

export function createDigestStats({ ttlMs = 30_000, newsDir } = {}) {
  let cache = null;
  return {
    async get() {
      if (cache && Date.now() - cache.at < ttlMs) return cache.data;
      const data = collectDigestStats(newsDir ? { newsDir } : {});
      cache = { at: Date.now(), data };
      return data;
    },
  };
}
