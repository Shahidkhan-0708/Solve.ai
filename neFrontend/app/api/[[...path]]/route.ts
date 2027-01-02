import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'node:crypto';

// Solve API shim. Honesty rules:
// - No fake auth, no fake AI answer, no seeded workspace data.
// - GROQ_API_KEY alone never enables AI: a durable (shared-store) rate
//   limiter must also be configured, otherwise AI stays gated off (503).
// - Every record is owner-scoped to the guest cookie; unknown or
//   other-owner IDs are 404, never fabricated.
// - Persistence is in-memory per instance (db_configured:false in health)
//   until a real DB/FastAPI deployment replaces this shim.

interface ProfileData {
  name: string;
  age: number | null;
  education: string;
  course: string;
  interface_language: string;
  explanation_language: string;
  detail: 'concise' | 'balanced' | 'detailed';
  playback_speed: number;
  motion: 'device' | 'reduced';
  text_size: 'standard' | 'large';
  onboarding_complete: boolean;
  notifications: boolean;
  revision: number;
}

interface ConversationData {
  id: string;
  owner: string;
  mode: string;
  title: string;
  updated: number;
  revision: number;
  session_id: string | null;
  scope?: string;
  messages: Array<{
    id?: string;
    role: 'user' | 'assistant';
    text: string;
    operation_id?: string;
    status?: string;
    error?: string;
  }>;
}

interface SessionData {
  id: string;
  owner: string;
  goal: string;
  title?: string;
  workspace: string;
  level: string;
  minutes: number;
  remaining_minutes: number;
  target: string;
  deadline: string;
  demo: boolean;
  updated: number;
  revision: number;
  course: any;
  task: any;
  progress: any[];
  sources: any[];
  attempt_count: number;
}

interface GoalData {
  id: string;
  owner: string;
  title: string;
  weekly_hours: number;
  months: number;
  timezone: string;
  archived: boolean;
  revision: number;
  session_ids: string[];
  milestones: Array<{ id: string; title: string; completed: boolean }>;
}

interface CardData { id: string; owner: string; front: string; back: string; revision: number; reviews: any[] }
interface NotificationData { id: string; owner: string; title: string; due: string; url: string; read: boolean }

const store = {
  profiles: new Map<string, ProfileData>(),
  conversations: new Map<string, ConversationData>(),
  sessions: new Map<string, SessionData>(),
  goals: new Map<string, GoalData>(),
  cards: new Map<string, CardData>(),
  notifications: new Map<string, NotificationData>(),
};

function defaultProfile(): ProfileData {
  return {
    name: 'Learner', age: null, education: '', course: '',
    interface_language: 'English', explanation_language: 'English',
    detail: 'balanced', playback_speed: 1.0, motion: 'device',
    text_size: 'standard', onboarding_complete: false,
    notifications: false, revision: 1,
  };
}

function profileFor(owner: string): ProfileData {
  let profile = store.profiles.get(owner);
  if (!profile) { profile = defaultProfile(); store.profiles.set(owner, profile); }
  return profile;
}

// Explicit demo only (POST /api/demo). Never seeded into the workspace,
// progress starts at zero.
function demoSession(owner: string): SessionData {
  return {
    id: 'session-demo', owner,
    goal: 'Understand recursion and trace factorial calls',
    title: 'Recursion and Divide-and-Conquer',
    workspace: 'study', level: 'some', minutes: 45, remaining_minutes: 45,
    target: 'Exam preparation', deadline: '2 weeks', demo: true,
    updated: Math.floor(Date.now() / 1000), revision: 1,
    course: {
      title: 'Recursion and Divide-and-Conquer',
      concepts: [
        {
          title: 'Base Case vs Recursive Step',
          explanation: 'Every recursive function needs a halting condition to prevent infinite stack overflow.',
          steps: ['Identify the smallest sub-problem', 'Return an immediate non-recursive result', 'Call with a decremented parameter'],
          references: [{ quote: 'A recursive algorithm solves a problem by solving smaller instances of the same problem.' }],
        },
        {
          title: 'Call Stack and Stack Frames',
          explanation: 'Each function invocation allocates a stack frame holding local variables and return address.',
          steps: ['Push stack frame upon call', 'Evaluate base condition', 'Pop stack frame upon return'],
          references: [{ quote: 'Stack frames unwind in LIFO order upon reaching the base case.' }],
        },
      ],
    },
    task: null,
    progress: [
      { status: 'new', successes: 0, independent_successes: 0, needs_repair: false, review_at: null },
      { status: 'new', successes: 0, independent_successes: 0, needs_repair: false, review_at: null },
    ],
    sources: [{ id: 'src-1', title: 'Algorithms: Divide & Conquer', passages: [{ text: 'Recursive algorithms break a problem down into smaller sub-problems until base cases are met.' }] }],
    attempt_count: 0,
  };
}

// ---------- owner cookie ----------
const OWNER_RE = /^guest-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveOwner(request: NextRequest): { id: string; isNew: boolean } {
  const existing = request.cookies.get('solve_owner')?.value || '';
  if (OWNER_RE.test(existing)) return { id: existing, isNew: false };
  return { id: 'guest-' + crypto.randomUUID(), isNew: true };
}

function applyCookie(response: NextResponse, owner: { id: string; isNew: boolean }): NextResponse {
  if (owner.isNew) {
    response.cookies.set('solve_owner', owner.id, {
      path: '/', httpOnly: true, sameSite: 'strict', secure: true, maxAge: 31536000,
    });
  }
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

function pub<T extends { owner: string }>(record: T): Omit<T, 'owner'> {
  const { owner: _owner, ...rest } = record;
  return rest;
}

function json(body: any, owner: { id: string; isNew: boolean }, status = 200): NextResponse {
  return applyCookie(NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } }), owner);
}

function notFound(owner: { id: string; isNew: boolean }): NextResponse {
  return json({ error: 'not_found', detail: 'Not found.' }, owner, 404);
}

// ---------- rate limiting ----------
const MAX_JSON_BYTES = 64 * 1024;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
let aiInFlight = 0;
const AI_MAX_CONCURRENT = 4;

function clientIp(request: NextRequest): string {
  // Only trust forwarded headers when the platform sets/overwrites them
  // (Vercel) or the operator explicitly opts in. Otherwise every caller
  // shares one bucket, which fails safe instead of trusting spoofed IPs.
  if (process.env.VERCEL || process.env.SOLVE_TRUST_PROXY === '1') {
    const forwarded = request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim()
      || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      || request.headers.get('x-real-ip')?.trim();
    if (forwarded) return forwarded;
  }
  return 'unknown';
}

function hashKey(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

function memoryRateLimit(key: string, limit: number, windowMs: number): number {
  const now = Date.now();
  if (rateBuckets.size > 10000) {
    for (const [k, v] of rateBuckets) if (v.resetAt <= now) rateBuckets.delete(k);
  }
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return 0;
  }
  bucket.count += 1;
  return bucket.count > limit ? Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) : 0;
}

function durableLimiterConfigured(): boolean {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

// Shared-store limiter (Upstash Redis REST). Returns retry-after seconds,
// 0 when allowed, -1 when the durable store is unreachable (fail closed).
async function durableRateLimit(key: string, limit: number, windowSeconds: number): Promise<number> {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return -1;
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify([
        ['INCR', key],
        ['EXPIRE', key, String(windowSeconds), 'NX'],
        ['TTL', key],
      ]),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return -1;
    const results = await res.json();
    const count = Number(results?.[0]?.result);
    const ttl = Number(results?.[2]?.result);
    if (!Number.isFinite(count)) return -1;
    if (count > limit) return ttl > 0 ? ttl : windowSeconds;
    return 0;
  } catch {
    return -1;
  }
}

function aiEnabled(): boolean {
  // A Groq key without a durable limiter would be an open proxy across
  // serverless instances, so AI stays off until both are configured.
  return Boolean(process.env.GROQ_API_KEY) && durableLimiterConfigured();
}

function tooMany(retryAfter: number, owner: { id: string; isNew: boolean }): NextResponse {
  const res = json({ error: 'rate_limited', detail: 'Too many requests. Try again later.' }, owner, 429);
  res.headers.set('Retry-After', String(Math.max(1, retryAfter)));
  return res;
}

function writeGuard(request: NextRequest, owner: { id: string; isNew: boolean }): NextResponse | null {
  const length = Number(request.headers.get('content-length') || 0);
  if (length > MAX_JSON_BYTES) return json({ error: 'payload_too_large' }, owner, 413);
  const retry = memoryRateLimit(`writes:${hashKey(clientIp(request))}`, 60, 60_000);
  return retry ? tooMany(retry, owner) : null;
}

async function readJson(request: NextRequest): Promise<any> {
  const text = await request.text().catch(() => '');
  if (new TextEncoder().encode(text).length > MAX_JSON_BYTES) return { __too_large: true };
  try { return text ? JSON.parse(text) : {}; } catch { return {}; }
}

function cleanString(value: unknown, fallback: string, max: number): string {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback;
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function pick(body: any, keys: string[]): any {
  const out: any = {};
  if (body && typeof body === 'object') for (const k of keys) if (k in body) out[k] = body[k];
  return out;
}

type Ctx = { params: Promise<{ path?: string[] }> };

export async function GET(request: NextRequest, context: Ctx) {
  const { path: rawPath = [] } = await context.params;
  const path = rawPath.join('/');
  const owner = resolveOwner(request);
  const retry = memoryRateLimit(`reads:${hashKey(clientIp(request))}`, 300, 60_000);
  if (retry) return tooMany(retry, owner);
  const searchParams = request.nextUrl.searchParams;

  if (path === 'health') {
    return json({
      ok: true,
      ai_configured: aiEnabled(),
      search_configured: false,
      db_configured: false,
      persistence: 'memory',
      rate_limit_durable: durableLimiterConfigured(),
      version: '1.0.0',
    }, owner);
  }

  if (path === 'capabilities') {
    return json({
      google_sign_in: false,
      ai: aiEnabled(),
      ocr: false,
      transcription: false,
      speech: false,
      push: false,
      file_limit_mb: 0,
      audio_limit_seconds: 0,
      formats: [],
    }, owner);
  }

  if (path === 'me') {
    return json({ id: owner.id, authenticated: false, email: null, profile: profileFor(owner.id) }, owner);
  }

  if (path === 'conversations') {
    const mode = searchParams.get('mode');
    const q = (searchParams.get('q') || '').toLowerCase().trim();
    let filtered = Array.from(store.conversations.values()).filter(c => c.owner === owner.id);
    if (mode) filtered = filtered.filter(c => c.mode === mode);
    if (q) filtered = filtered.filter(c => c.title.toLowerCase().includes(q) || c.messages.some(m => m.text.toLowerCase().includes(q)));
    return json({
      items: filtered.map(c => ({
        ...pub(c),
        matches: q ? c.messages.filter(m => m.text.toLowerCase().includes(q)).map(m => ({ excerpt: m.text })) : [],
      })),
      total: filtered.length,
    }, owner);
  }

  if (path.startsWith('conversations/')) {
    const parts = path.split('/');
    const conv = store.conversations.get(parts[1]);
    if (!conv || conv.owner !== owner.id) return notFound(owner);
    if (parts.length === 2) return json(pub(conv), owner);
    if (parts.length === 3 && parts[2] === 'attachments') return json([], owner);
    return notFound(owner);
  }

  if (path === 'sessions') {
    const workspace = searchParams.get('workspace');
    let filtered = Array.from(store.sessions.values()).filter(s => s.owner === owner.id);
    if (workspace) filtered = filtered.filter(s => s.workspace === workspace);
    return json(filtered.map(s => ({
      id: s.id, goal: s.goal, demo: s.demo, updated: s.updated,
      title: s.title || s.goal,
      concepts: s.course?.concepts?.length || 0,
      demonstrated: Array.isArray(s.progress) ? s.progress.filter((p: any) => p?.status === 'demonstrated').length : 0,
    })), owner);
  }

  if (path.startsWith('sessions/')) {
    const parts = path.split('/');
    const session = store.sessions.get(parts[1]);
    if (!session || session.owner !== owner.id) return notFound(owner);
    if (parts.length === 2) return json(pub(session), owner);
    if (parts.length === 3 && parts[2] === 'evidence') return json({ items: [], total: 0 }, owner);
    return notFound(owner);
  }

  if (path === 'goals') {
    const archived = searchParams.get('archived') === 'true';
    const items = Array.from(store.goals.values()).filter(g => g.owner === owner.id && Boolean(g.archived) === archived);
    return json(items.map(pub), owner);
  }

  if (path === 'cards') {
    return json(Array.from(store.cards.values()).filter(c => c.owner === owner.id).map(pub), owner);
  }

  if (path === 'notifications') {
    return json(Array.from(store.notifications.values()).filter(n => n.owner === owner.id).map(pub), owner);
  }

  if (path === 'study-history') return json([], owner);

  if (path === 'auth/config') {
    return json({ google_enabled: false, client_id: null, reason: 'Google sign-in is unavailable until its client is configured.' }, owner);
  }

  if (path === 'push/config') return json({ public_key: null }, owner);

  return notFound(owner);
}

export async function POST(request: NextRequest, context: Ctx) {
  const { path: rawPath = [] } = await context.params;
  const path = rawPath.join('/');
  const owner = resolveOwner(request);
  const guard = writeGuard(request, owner);
  if (guard) return guard;

  if (path === 'conversations') {
    const body = await readJson(request);
    if (body.__too_large) return json({ error: 'payload_too_large' }, owner, 413);
    const id = 'conv-' + crypto.randomUUID();
    const conv: ConversationData = {
      id, owner: owner.id,
      mode: cleanString(body.mode, 'chat', 32),
      title: cleanString(body.title, 'New conversation', 120),
      updated: Math.floor(Date.now() / 1000), revision: 1,
      session_id: typeof body.session_id === 'string' ? body.session_id.slice(0, 128) : null,
      messages: [],
    };
    store.conversations.set(id, conv);
    return json(pub(conv), owner);
  }

  if (path.startsWith('conversations/') && path.endsWith('/messages')) {
    const convId = path.split('/')[1];
    const conv = store.conversations.get(convId);
    if (!conv || conv.owner !== owner.id) return notFound(owner);
    const body = await readJson(request);
    if (body.__too_large) return json({ error: 'payload_too_large' }, owner, 413);
    const userText = typeof body.text === 'string' ? body.text.trim() : '';
    if (!userText || userText.length > 4000) {
      return json({ error: 'invalid_request', detail: 'Message must be 1-4000 characters.' }, owner, 422);
    }
    if (!aiEnabled()) {
      return json({
        error: 'ai_unavailable',
        detail: 'AI is not enabled yet. Your message was not answered by a model.',
      }, owner, 503);
    }
    const ip = hashKey(clientIp(request));
    const ownerKey = hashKey(owner.id);
    const globalCap = clampNumber(process.env.SOLVE_AI_GLOBAL_DAILY_CAP, 200, 1, 100000);
    const checks: Array<[string, number, number]> = [
      [`solve:ai:global:day`, globalCap, 86_400],
      [`solve:ai:ip:min:${ip}`, 10, 60],
      [`solve:ai:ip:day:${ip}`, 100, 86_400],
      [`solve:ai:owner:day:${ownerKey}`, 20, 86_400],
    ];
    for (const [key, limit, windowSeconds] of checks) {
      const retry = await durableRateLimit(key, limit, windowSeconds);
      if (retry === -1) {
        return json({ error: 'ai_unavailable', detail: 'AI rate limiting is unavailable, so AI is paused.' }, owner, 503);
      }
      if (retry > 0) return tooMany(retry, owner);
    }
    if (aiInFlight >= AI_MAX_CONCURRENT) return tooMany(5, owner);

    const operationId = cleanString(body.operation_id, 'op-' + crypto.randomUUID(), 128);
    conv.messages.push({ id: 'msg-' + crypto.randomUUID(), role: 'user', text: userText, operation_id: operationId, status: 'complete' });
    conv.updated = Math.floor(Date.now() / 1000);
    store.conversations.set(convId, conv);

    const encoder = new TextEncoder();
    const apiKey = process.env.GROQ_API_KEY as string;
    const history = conv.messages.slice(-20).map(m => ({ role: m.role, content: m.text.slice(0, 12000) }));
    const stream = new ReadableStream({
      async start(controller) {
        aiInFlight += 1;
        let assistantAnswer = '';
        let failed = false;
        try {
          const groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
              messages: [
                { role: 'system', content: 'You are Solve.ai, a friendly and expert AI learning mentor. Explain concepts with clear formatting, math, or code when appropriate. Be engaging and concise.' },
                ...history,
              ],
              stream: true,
              max_tokens: 1024,
            }),
            signal: AbortSignal.timeout(60_000),
          });
          if (!groqRes.ok || !groqRes.body) throw new Error('provider_error');
          const reader = groqRes.body.getReader();
          const decoder = new TextDecoder();
          let lineBuffer = '';
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            lineBuffer += decoder.decode(value, { stream: true });
            const lines = lineBuffer.split('\n');
            lineBuffer = lines.pop() || '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith('data: ') || trimmed === 'data: [DONE]') continue;
              try {
                const delta = JSON.parse(trimmed.slice(6)).choices?.[0]?.delta?.content || '';
                if (delta) {
                  assistantAnswer += delta;
                  controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'delta', text: delta })}\n\n`));
                }
              } catch {}
            }
          }
          if (!assistantAnswer.trim()) throw new Error('provider_empty');
        } catch {
          failed = true;
        } finally {
          aiInFlight -= 1;
        }
        const messageId = 'msg-' + crypto.randomUUID();
        if (failed) {
          conv.messages.push({ id: messageId, role: 'assistant', text: assistantAnswer, operation_id: operationId, status: 'error', error: 'ai_provider_error' });
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'error', message: 'AI could not answer right now. Please try again.', message_id: messageId })}\n\n`));
        } else {
          conv.messages.push({ id: messageId, role: 'assistant', text: assistantAnswer, operation_id: operationId, status: 'complete' });
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'done', message_id: messageId })}\n\n`));
        }
        conv.updated = Math.floor(Date.now() / 1000);
        conv.revision++;
        store.conversations.set(convId, conv);
        controller.close();
      },
    });
    const response = new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' },
    });
    if (owner.isNew) {
      response.headers.append('Set-Cookie', `solve_owner=${owner.id}; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=31536000`);
    }
    return response;
  }

  if (path === 'sessions') {
    const body = await readJson(request);
    if (body.__too_large) return json({ error: 'payload_too_large' }, owner, 413);
    const id = 'sess-' + crypto.randomUUID();
    const minutes = clampNumber(body.minutes, 120, 1, 10080);
    const session: SessionData = {
      id, owner: owner.id,
      goal: cleanString(body.goal, 'Study my material', 500),
      title: cleanString(body.goal, 'Study session', 120),
      workspace: cleanString(body.workspace, 'study', 32),
      level: cleanString(body.level, 'some', 32),
      minutes, remaining_minutes: minutes,
      target: cleanString(body.target, '', 200),
      deadline: cleanString(body.deadline, '', 64),
      demo: false, updated: Math.floor(Date.now() / 1000), revision: 1,
      course: null, task: null, progress: [], sources: [], attempt_count: 0,
    };
    store.sessions.set(id, session);
    return json(pub(session), owner);
  }

  if (path === 'demo') {
    return json(pub(demoSession(owner.id)), owner);
  }

  if (path === 'goals') {
    const body = await readJson(request);
    if (body.__too_large) return json({ error: 'payload_too_large' }, owner, 413);
    const id = 'goal-' + crypto.randomUUID();
    const goal: GoalData = {
      id, owner: owner.id,
      title: cleanString(body.title, 'Learning goal', 120),
      weekly_hours: clampNumber(body.weekly_hours, 10, 0, 168),
      months: clampNumber(body.months, 3, 0, 120),
      timezone: cleanString(body.timezone, 'UTC', 64),
      archived: false, revision: 1, session_ids: [], milestones: [],
    };
    store.goals.set(id, goal);
    return json(pub(goal), owner);
  }

  if (path === 'cards') {
    const body = await readJson(request);
    if (body.__too_large) return json({ error: 'payload_too_large' }, owner, 413);
    const card: CardData = { id: 'card-' + crypto.randomUUID(), owner: owner.id, front: cleanString(body.front, '', 2000), back: cleanString(body.back, '', 4000), revision: 1, reviews: [] };
    store.cards.set(card.id, card);
    return json(pub(card), owner);
  }

  if (path === 'notifications') {
    const body = await readJson(request);
    if (body.__too_large) return json({ error: 'payload_too_large' }, owner, 413);
    const notif: NotificationData = { id: 'notif-' + crypto.randomUUID(), owner: owner.id, title: cleanString(body.title, 'Reminder', 120), due: cleanString(body.due, '', 64), url: cleanString(body.url, '/chat', 256), read: false };
    store.notifications.set(notif.id, notif);
    return json(pub(notif), owner);
  }

  if (path === 'auth/challenge' || path === 'auth/google' || path === 'auth/logout') {
    return json({ error: 'auth_unavailable', detail: 'Google sign-in is not configured yet.' }, owner, 501);
  }

  if (path.startsWith('sessions/') && (path.endsWith('/plan') || path.endsWith('/report'))) {
    const sessId = path.split('/')[1];
    const sess = store.sessions.get(sessId);
    if (!sess || sess.owner !== owner.id) return notFound(owner);
    const body = await readJson(request);
    if (path.endsWith('/plan') && body.remaining_minutes !== undefined) {
      sess.remaining_minutes = clampNumber(body.remaining_minutes, sess.remaining_minutes, 0, 10080);
    }
    sess.revision++;
    sess.updated = Math.floor(Date.now() / 1000);
    store.sessions.set(sessId, sess);
    return json(path.endsWith('/plan') ? pub(sess) : { ok: true }, owner);
  }

  return notFound(owner);
}

export async function PUT(request: NextRequest, context: Ctx) {
  const { path: rawPath = [] } = await context.params;
  const path = rawPath.join('/');
  const owner = resolveOwner(request);
  const guard = writeGuard(request, owner);
  if (guard) return guard;

  if (path === 'me/profile') {
    const body = await readJson(request);
    if (body.__too_large) return json({ error: 'payload_too_large' }, owner, 413);
    const current = profileFor(owner.id);
    const updated: ProfileData = {
      ...current,
      ...pick(body, ['name','age','education','course','interface_language','explanation_language','detail','playback_speed','motion','text_size','onboarding_complete','notifications']),
      revision: (current.revision || 1) + 1,
    };
    store.profiles.set(owner.id, updated);
    return json(updated, owner);
  }

  if (path.startsWith('sessions/') && path.endsWith('/intake')) {
    const sessId = path.split('/')[1];
    const sess = store.sessions.get(sessId);
    if (!sess || sess.owner !== owner.id) return notFound(owner);
    const body = await readJson(request);
    if (body.__too_large) return json({ error: 'payload_too_large' }, owner, 413);
    Object.assign(sess, pick(body, ['goal','title','workspace','level','minutes','remaining_minutes','target','deadline','course','task','progress','sources']));
    sess.revision++;
    sess.updated = Math.floor(Date.now() / 1000);
    store.sessions.set(sessId, sess);
    return json(pub(sess), owner);
  }

  return notFound(owner);
}

export async function PATCH(request: NextRequest, context: Ctx) {
  const { path: rawPath = [] } = await context.params;
  const path = rawPath.join('/');
  const owner = resolveOwner(request);
  const guard = writeGuard(request, owner);
  if (guard) return guard;
  const body = await readJson(request);
  if (body.__too_large) return json({ error: 'payload_too_large' }, owner, 413);
  const parts = path.split('/');
  if (parts.length !== 2) return notFound(owner);

  if (parts[0] === 'conversations') {
    const conv = store.conversations.get(parts[1]);
    if (!conv || conv.owner !== owner.id) return notFound(owner);
    Object.assign(conv, pick(body, ['title','mode','session_id','scope']));
    conv.revision++;
    conv.updated = Math.floor(Date.now() / 1000);
    store.conversations.set(conv.id, conv);
    return json(pub(conv), owner);
  }

  if (parts[0] === 'sessions') {
    const sess = store.sessions.get(parts[1]);
    if (!sess || sess.owner !== owner.id) return notFound(owner);
    Object.assign(sess, pick(body, ['goal','title','workspace','level','minutes','remaining_minutes','target','deadline','course','task','progress','sources']));
    sess.revision++;
    sess.updated = Math.floor(Date.now() / 1000);
    store.sessions.set(sess.id, sess);
    return json(pub(sess), owner);
  }

  if (parts[0] === 'goals') {
    const goal = store.goals.get(parts[1]);
    if (!goal || goal.owner !== owner.id) return notFound(owner);
    Object.assign(goal, pick(body, ['title','weekly_hours','months','timezone','archived','milestones']));
    goal.revision++;
    store.goals.set(goal.id, goal);
    return json(pub(goal), owner);
  }

  return notFound(owner);
}

export async function DELETE(request: NextRequest, context: Ctx) {
  const { path: rawPath = [] } = await context.params;
  const path = rawPath.join('/');
  const owner = resolveOwner(request);
  const guard = writeGuard(request, owner);
  if (guard) return guard;
  const parts = path.split('/');
  if (parts.length !== 2) return notFound(owner);

  const collections = { goals: store.goals, cards: store.cards, notifications: store.notifications, conversations: store.conversations, sessions: store.sessions } as const;
  const collection = collections[parts[0] as keyof typeof collections] as Map<string, { owner: string }> | undefined;
  if (!collection) return notFound(owner);
  const record = collection.get(parts[1]);
  if (!record || record.owner !== owner.id) return notFound(owner);
  collection.delete(parts[1]);
  return json({ ok: true }, owner);
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      Allow: 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, If-Match, Idempotency-Key',
    },
  });
}
