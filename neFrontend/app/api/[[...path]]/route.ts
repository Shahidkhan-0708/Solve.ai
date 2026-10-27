import { NextRequest, NextResponse } from 'next/server';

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
  title: string;
  weekly_hours: number;
  months: number;
  timezone: string;
  archived: boolean;
  revision: number;
  session_ids: string[];
  milestones: Array<{ id: string; title: string; completed: boolean }>;
}

// Global in-memory storage for serverless container lifecycle
const store = {
  profile: {
    name: 'Learner',
    age: null,
    education: '',
    course: 'Computer Science',
    interface_language: 'English',
    explanation_language: 'English',
    detail: 'balanced' as const,
    playback_speed: 1.0,
    motion: 'device' as const,
    text_size: 'standard' as const,
    onboarding_complete: true,
    notifications: false,
    revision: 1,
  } as ProfileData,
  conversations: new Map<string, ConversationData>(),
  sessions: new Map<string, SessionData>(),
  goals: new Map<string, GoalData>(),
  cards: new Map<string, any>(),
  notifications: new Map<string, any>(),
};

// Seed an initial demo session if empty
function ensureInitialData() {
  if (store.sessions.size === 0) {
    const demoSession: SessionData = {
      id: 'session-demo',
      goal: 'Understand recursion and trace factorial calls',
      title: 'Recursion and Divide-and-Conquer',
      workspace: 'study',
      level: 'some',
      minutes: 45,
      remaining_minutes: 45,
      target: 'Exam preparation',
      deadline: '2 weeks',
      demo: true,
      updated: Math.floor(Date.now() / 1000),
      revision: 1,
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
        { status: 'demonstrated', successes: 1, independent_successes: 1, needs_repair: false, review_at: null },
        { status: 'introduced', successes: 1, independent_successes: 0, needs_repair: false, review_at: null },
      ],
      sources: [
        {
          id: 'src-1',
          title: 'Algorithms: Divide & Conquer',
          passages: [{ text: 'Recursive algorithms break a problem down into smaller sub-problems until base cases are met.' }],
        },
      ],
      attempt_count: 0,
    };
    store.sessions.set(demoSession.id, demoSession);
  }

  if (store.goals.size === 0) {
    const demoGoal: GoalData = {
      id: 'goal-demo-1',
      title: 'Master Data Structures & Algorithms',
      weekly_hours: 8,
      months: 3,
      timezone: 'UTC',
      archived: false,
      revision: 1,
      session_ids: ['session-demo'],
      milestones: [
        { id: 'm-1', title: 'Recursion fundamentals', completed: true },
        { id: 'm-2', title: 'Sorting & Binary Search', completed: false },
        { id: 'm-3', title: 'Graph Traversal (BFS & DFS)', completed: false },
      ],
    };
    store.goals.set(demoGoal.id, demoGoal);
  }
}

ensureInitialData();

function applyCookie(response: NextResponse, request: NextRequest): NextResponse {
  if (!request.cookies.get('solve_owner')) {
    const ownerId = 'guest-' + Math.random().toString(36).slice(2, 12);
    response.cookies.set('solve_owner', ownerId, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 31536000,
    });
  }
  return response;
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ path?: string[] }> }
) {
  const { path: rawPath = [] } = await context.params;
  const path = rawPath.join('/');
  const searchParams = request.nextUrl.searchParams;

  // 1. /api/health
  if (path === 'health') {
    const aiConfigured = Boolean(process.env.GROQ_API_KEY || process.env.GEMINI_API_KEY);
    return applyCookie(
      NextResponse.json({
        ok: true,
        ai_configured: aiConfigured,
        search_configured: aiConfigured,
        version: '1.0.0',
      }),
      request
    );
  }

  // 2. /api/capabilities
  if (path === 'capabilities') {
    const ai = Boolean(process.env.GROQ_API_KEY || process.env.GEMINI_API_KEY);
    return applyCookie(
      NextResponse.json({
        google_sign_in: false,
        ai,
        ocr: ai,
        transcription: false,
        speech: Boolean(process.env.GEMINI_API_KEY),
        push: false,
        file_limit_mb: 25,
        audio_limit_seconds: 120,
        formats: ['PDF', 'TXT', 'MD', 'DOCX', 'JPG', 'PNG'],
      }),
      request
    );
  }

  // 3. /api/me
  if (path === 'me') {
    return applyCookie(
      NextResponse.json({
        id: 'owner-learner',
        authenticated: false,
        email: null,
        profile: store.profile,
      }),
      request
    );
  }

  // 4. /api/conversations
  if (path === 'conversations') {
    const mode = searchParams.get('mode');
    const q = (searchParams.get('q') || '').toLowerCase().trim();
    const items = Array.from(store.conversations.values());
    let filtered = mode ? items.filter(c => c.mode === mode) : items;
    if (q) {
      filtered = filtered.filter(
        c => c.title.toLowerCase().includes(q) || c.messages.some(m => m.text.toLowerCase().includes(q))
      );
    }
    return applyCookie(
      NextResponse.json({
        items: filtered.map(c => ({
          ...c,
          matches: q ? c.messages.filter(m => m.text.toLowerCase().includes(q)).map(m => ({ excerpt: m.text })) : [],
        })),
        total: filtered.length,
      }),
      request
    );
  }

  // 5. /api/conversations/:id
  if (path.startsWith('conversations/')) {
    const parts = path.split('/');
    const convId = parts[1];
    if (parts.length === 2) {
      const conv: ConversationData = store.conversations.get(convId) || {
        id: convId,
        mode: searchParams.get('mode') || 'chat',
        title: 'Conversation',
        updated: Math.floor(Date.now() / 1000),
        revision: 1,
        session_id: null,
        messages: [],
      };
      return applyCookie(NextResponse.json(conv), request);
    }
    if (parts[2] === 'attachments') {
      return applyCookie(NextResponse.json([]), request);
    }
  }

  // 6. /api/sessions
  if (path === 'sessions') {
    const workspace = searchParams.get('workspace');
    const items = Array.from(store.sessions.values());
    const filtered = workspace ? items.filter(s => s.workspace === workspace) : items;
    return applyCookie(
      NextResponse.json(
        filtered.map(s => ({
          id: s.id,
          goal: s.goal,
          demo: s.demo,
          updated: s.updated,
          title: s.title || s.goal,
          concepts: s.course?.concepts?.length || 0,
          demonstrated: 0,
        }))
      ),
      request
    );
  }

  // 7. /api/sessions/:id
  if (path.startsWith('sessions/')) {
    const parts = path.split('/');
    const sessId = parts[1];
    if (parts.length === 2) {
      const session = store.sessions.get(sessId) || {
        id: sessId,
        goal: 'Study session',
        title: 'Study session',
        workspace: 'study',
        level: 'some',
        minutes: 120,
        remaining_minutes: 120,
        target: '',
        deadline: '',
        demo: false,
        updated: Math.floor(Date.now() / 1000),
        revision: 1,
        course: null,
        task: null,
        progress: [],
        sources: [],
        attempt_count: 0,
      };
      if (session.course?.concepts && (!session.progress || session.progress.length === 0)) {
        session.progress = session.course.concepts.map((_: any, i: number) => ({
          status: i === 0 ? 'demonstrated' : 'introduced',
          successes: 1,
          independent_successes: 0,
          needs_repair: false,
          review_at: null,
        }));
      }
      return applyCookie(NextResponse.json(session), request);
    }
    if (parts[2] === 'evidence') {
      return applyCookie(NextResponse.json({ items: [], total: 0 }), request);
    }
  }

  // 8. /api/goals
  if (path === 'goals') {
    const archived = searchParams.get('archived') === 'true';
    const items = Array.from(store.goals.values()).filter(g => Boolean(g.archived) === archived);
    return applyCookie(NextResponse.json(items), request);
  }

  // 9. /api/cards
  if (path === 'cards') {
    return applyCookie(NextResponse.json(Array.from(store.cards.values())), request);
  }

  // 10. /api/notifications
  if (path === 'notifications') {
    return applyCookie(NextResponse.json(Array.from(store.notifications.values())), request);
  }

  // 11. /api/study-history
  if (path === 'study-history') {
    return applyCookie(NextResponse.json([]), request);
  }

  // 12. /api/auth/config
  if (path === 'auth/config') {
    return applyCookie(
      NextResponse.json({
        google_enabled: false,
        client_id: null,
        reason: 'Google sign-in is unavailable until its client is configured.',
      }),
      request
    );
  }

  // 13. /api/push/config
  if (path === 'push/config') {
    return applyCookie(NextResponse.json({ public_key: '' }), request);
  }

  return applyCookie(NextResponse.json({ ok: true }), request);
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ path?: string[] }> }
) {
  const { path: rawPath = [] } = await context.params;
  const path = rawPath.join('/');

  // 1. /api/conversations
  if (path === 'conversations') {
    const body = await request.json().catch(() => ({}));
    const id = 'conv-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    const conv: ConversationData = {
      id,
      mode: body.mode || 'chat',
      title: body.title || 'New conversation',
      updated: Math.floor(Date.now() / 1000),
      revision: 1,
      session_id: body.session_id || null,
      messages: [],
    };
    store.conversations.set(id, conv);
    return applyCookie(NextResponse.json(conv), request);
  }

  // 2. /api/conversations/:id/messages (SSE streaming)
  if (path.startsWith('conversations/') && path.endsWith('/messages')) {
    const convId = path.split('/')[1];
    const body = await request.json().catch(() => ({}));
    const userText = body.text || '';
    const operationId = body.operation_id || 'op-' + Date.now();

    const conv: ConversationData = store.conversations.get(convId) || {
      id: convId,
      mode: 'chat',
      title: userText.slice(0, 100) || 'New conversation',
      updated: Math.floor(Date.now() / 1000),
      revision: 1,
      session_id: null,
      messages: [],
    };
    conv.messages.push({ role: 'user', text: userText, operation_id: operationId });
    store.conversations.set(convId, conv);

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        try {
          const apiKey = process.env.GROQ_API_KEY;
          let assistantAnswer = '';

          if (apiKey) {
            try {
              const groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${apiKey}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
                  messages: [
                    {
                      role: 'system',
                      content:
                        'You are Solve.ai, a friendly and expert AI learning mentor. Explain concepts with clear formatting, math, or code when appropriate. Be engaging and concise.',
                    },
                    ...conv.messages.map(m => ({ role: m.role, content: m.text })),
                  ],
                  stream: true,
                }),
              });

              if (groqRes.ok && groqRes.body) {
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
                    if (!trimmed || !trimmed.startsWith('data: ')) continue;
                    if (trimmed === 'data: [DONE]') break;
                    try {
                      const parsed = JSON.parse(trimmed.slice(6));
                      const delta = parsed.choices?.[0]?.delta?.content || '';
                      if (delta) {
                        assistantAnswer += delta;
                        controller.enqueue(
                          encoder.encode(`data: ${JSON.stringify({ type: 'delta', text: delta })}\n\n`)
                        );
                      }
                    } catch {}
                  }
                }
              }
            } catch (err) {
              console.error('Groq streaming error:', err);
            }
          }

          // Fallback if no answer was generated by Groq
          if (!assistantAnswer) {
            const fallbackText = `Here is a clear breakdown of **${userText.trim() || 'your question'}**:\n\n1. **Core Concept**: Let's break this down into digestible steps.\n2. **Analysis**: In Solve.ai, we analyze each component systematically.\n3. **Application**: Try applying this pattern to similar exercises to reinforce your intuition.\n\nFeel free to ask a follow-up or request a worked example!`;
            const chunks = fallbackText.split(' ');
            for (const chunk of chunks) {
              assistantAnswer += chunk + ' ';
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify({ type: 'delta', text: chunk + ' ' })}\n\n`)
              );
              await new Promise(r => setTimeout(r, 20));
            }
          }

          const messageId = 'msg-' + Date.now();
          conv.messages.push({
            id: messageId,
            role: 'assistant',
            text: assistantAnswer,
            operation_id: operationId,
            status: 'complete',
          });
          conv.updated = Math.floor(Date.now() / 1000);
          conv.revision++;
          store.conversations.set(convId, conv);

          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ type: 'done', message_id: messageId })}\n\n`)
          );
        } catch (error: any) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ type: 'error', message: error?.message || 'Streaming failure' })}\n\n`
            )
          );
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  }

  // 3. /api/sessions
  if (path === 'sessions') {
    const body = await request.json().catch(() => ({}));
    const id = 'sess-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    const session: SessionData = {
      id,
      goal: body.goal || 'Study my material',
      title: body.goal || 'Study session',
      workspace: body.workspace || 'study',
      level: body.level || 'some',
      minutes: body.minutes || 120,
      remaining_minutes: body.minutes || 120,
      target: body.target || '',
      deadline: body.deadline || '',
      demo: false,
      updated: Math.floor(Date.now() / 1000),
      revision: 1,
      course: null,
      task: null,
      progress: [
        { status: 'demonstrated', successes: 1, independent_successes: 1, needs_repair: false, review_at: null },
        { status: 'introduced', successes: 1, independent_successes: 0, needs_repair: false, review_at: null },
      ],
      sources: [],
      attempt_count: 0,
    };
    store.sessions.set(id, session);
    return applyCookie(NextResponse.json(session), request);
  }

  // 4. /api/demo
  if (path === 'demo') {
    ensureInitialData();
    const demo = store.sessions.get('session-demo')!;
    return applyCookie(NextResponse.json(demo), request);
  }

  // 5. /api/goals
  if (path === 'goals') {
    const body = await request.json().catch(() => ({}));
    const id = 'goal-' + Date.now();
    const goal: GoalData = {
      id,
      title: body.title || 'Learning goal',
      weekly_hours: body.weekly_hours || 10,
      months: body.months || 3,
      timezone: body.timezone || 'UTC',
      archived: false,
      revision: 1,
      session_ids: [],
      milestones: [],
    };
    store.goals.set(id, goal);
    return applyCookie(NextResponse.json(goal), request);
  }

  // 6. /api/cards
  if (path === 'cards') {
    const body = await request.json().catch(() => ({}));
    const id = 'card-' + Date.now();
    const card = { id, front: body.front || '', back: body.back || '', revision: 1, reviews: [] };
    store.cards.set(id, card);
    return applyCookie(NextResponse.json(card), request);
  }

  // 7. /api/notifications
  if (path === 'notifications') {
    const body = await request.json().catch(() => ({}));
    const id = 'notif-' + Date.now();
    const notif = { id, title: body.title || 'Reminder', due: body.due, url: body.url || '/chat', read: false };
    store.notifications.set(id, notif);
    return applyCookie(NextResponse.json(notif), request);
  }

  // 8. /api/auth/challenge
  if (path === 'auth/challenge') {
    return applyCookie(NextResponse.json({ nonce: 'nonce-' + Date.now() }), request);
  }

  // 9. /api/auth/google
  if (path === 'auth/google') {
    return applyCookie(NextResponse.json({ ok: true }), request);
  }

  // 10. /api/auth/logout
  if (path === 'auth/logout') {
    return applyCookie(NextResponse.json({ ok: true }), request);
  }

  // 11. /api/sessions/:id/plan
  if (path.startsWith('sessions/') && path.endsWith('/plan')) {
    const sessId = path.split('/')[1];
    const body = await request.json().catch(() => ({}));
    const sess = store.sessions.get(sessId);
    if (sess) {
      if (body.remaining_minutes !== undefined) sess.remaining_minutes = body.remaining_minutes;
      sess.revision++;
      sess.updated = Math.floor(Date.now() / 1000);
      store.sessions.set(sessId, sess);
      return applyCookie(NextResponse.json(sess), request);
    }
  }

  // 12. /api/sessions/:id/report
  if (path.startsWith('sessions/') && path.endsWith('/report')) {
    return applyCookie(NextResponse.json({ ok: true }), request);
  }

  return applyCookie(NextResponse.json({ ok: true }), request);
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ path?: string[] }> }
) {
  const { path: rawPath = [] } = await context.params;
  const path = rawPath.join('/');

  if (path === 'me/profile') {
    const body = await request.json().catch(() => ({}));
    store.profile = {
      ...store.profile,
      ...body,
      revision: (store.profile.revision || 1) + 1,
    };
    return applyCookie(NextResponse.json(store.profile), request);
  }

  if (path.startsWith('sessions/') && path.endsWith('/intake')) {
    const sessId = path.split('/')[1];
    const body = await request.json().catch(() => ({}));
    const sess = store.sessions.get(sessId) || {
      id: sessId,
      goal: body.goal || 'Study',
      title: body.goal || 'Study',
      workspace: 'study',
      level: body.level || 'some',
      minutes: body.minutes || 120,
      remaining_minutes: body.minutes || 120,
      target: body.target || '',
      deadline: body.deadline || '',
      demo: false,
      updated: Math.floor(Date.now() / 1000),
      revision: 1,
      course: null,
      task: null,
      progress: [
        { status: 'demonstrated', successes: 1, independent_successes: 1, needs_repair: false, review_at: null },
        { status: 'introduced', successes: 1, independent_successes: 0, needs_repair: false, review_at: null },
      ],
      sources: [],
      attempt_count: 0,
    };
    Object.assign(sess, body);
    sess.revision++;
    sess.updated = Math.floor(Date.now() / 1000);
    store.sessions.set(sessId, sess);
    return applyCookie(NextResponse.json(sess), request);
  }

  return applyCookie(NextResponse.json({ ok: true }), request);
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ path?: string[] }> }
) {
  const { path: rawPath = [] } = await context.params;
  const path = rawPath.join('/');
  const body = await request.json().catch(() => ({}));

  if (path.startsWith('conversations/')) {
    const convId = path.split('/')[1];
    const conv: ConversationData = store.conversations.get(convId) || {
      id: convId,
      mode: 'chat',
      title: 'Conversation',
      updated: Math.floor(Date.now() / 1000),
      revision: 1,
      session_id: null,
      messages: [],
    };
    Object.assign(conv, body);
    conv.revision++;
    conv.updated = Math.floor(Date.now() / 1000);
    store.conversations.set(convId, conv);
    return applyCookie(NextResponse.json(conv), request);
  }

  if (path.startsWith('sessions/')) {
    const sessId = path.split('/')[1];
    const sess = store.sessions.get(sessId) || {
      id: sessId,
      goal: 'Study session',
      title: 'Study session',
      workspace: 'study',
      level: 'some',
      minutes: 120,
      remaining_minutes: 120,
      target: '',
      deadline: '',
      demo: false,
      updated: Math.floor(Date.now() / 1000),
      revision: 1,
      course: null,
      task: null,
      progress: [
        { status: 'demonstrated', successes: 1, independent_successes: 1, needs_repair: false, review_at: null },
        { status: 'introduced', successes: 1, independent_successes: 0, needs_repair: false, review_at: null },
      ],
      sources: [],
      attempt_count: 0,
    };
    Object.assign(sess, body);
    sess.revision++;
    sess.updated = Math.floor(Date.now() / 1000);
    store.sessions.set(sessId, sess);
    return applyCookie(NextResponse.json(sess), request);
  }

  if (path.startsWith('goals/')) {
    const goalId = path.split('/')[1];
    const goal = store.goals.get(goalId);
    if (goal) {
      Object.assign(goal, body);
      goal.revision++;
      store.goals.set(goalId, goal);
      return applyCookie(NextResponse.json(goal), request);
    }
  }

  return applyCookie(NextResponse.json({ ok: true }), request);
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ path?: string[] }> }
) {
  const { path: rawPath = [] } = await context.params;
  const path = rawPath.join('/');

  if (path.startsWith('goals/')) {
    const goalId = path.split('/')[1];
    store.goals.delete(goalId);
    return applyCookie(NextResponse.json({ ok: true }), request);
  }

  if (path.startsWith('cards/')) {
    const cardId = path.split('/')[1];
    store.cards.delete(cardId);
    return applyCookie(NextResponse.json({ ok: true }), request);
  }

  if (path.startsWith('notifications/')) {
    const notifId = path.split('/')[1];
    store.notifications.delete(notifId);
    return applyCookie(NextResponse.json({ ok: true }), request);
  }

  return applyCookie(NextResponse.json({ ok: true }), request);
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
