"use client";

import Link from "next/link";
import { Fragment, useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { refreshSession } from "@/lib/api-client";
import { sessionStore } from "@/lib/session";
import { useAuth } from "./providers";
import { ChatIcon, CloseIcon, SendIcon } from "./icons";

/**
 * Shopping assistant (Module 9, BOT-1). Talks to the chat service at
 * /api/v1/chat on the shop's own origin and reads its Server-Sent Events.
 *
 * - Signed in: sends the in-memory access token, so the assistant can look up
 *   the customer's own orders. An expired token is refreshed once and retried.
 * - Guest: an httpOnly chat_session cookie identifies the conversation.
 * - The assistant's text is rendered as PLAIN TEXT (no HTML). Only site paths
 *   such as /products/canvas-tote become links, and only to this site.
 * - The transcript survives page navigation and reloads within the tab
 *   (sessionStorage) and starts over when the user signs in or out, because
 *   the server ties each conversation to one owner.
 */

type ChatMessage = { id: string; role: "user" | "assistant"; text: string; error?: boolean };
type Stored = { owner: string; conversationId: string | null; messages: ChatMessage[] };

const STORAGE_KEY = "kestrel.chat";
const MAX_CHARS = 2000;
const SUGGESTIONS = ["What bags do you have?", "Is the Canvas Tote in stock?", "How much is shipping?"];
const SIGNED_IN_SUGGESTION = "Where is my latest order?";
const FALLBACK = "Sorry, I'm having trouble answering right now. Please try again in a moment.";

let idCounter = 0;
const newId = () => `m${Date.now().toString(36)}${(idCounter++).toString(36)}`;

function load(owner: string): Stored {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      const s = JSON.parse(raw) as Stored;
      if (s.owner === owner && Array.isArray(s.messages)) return s;
    }
  } catch {
    // unavailable or corrupt storage: start fresh
  }
  return { owner, conversationId: null, messages: [] };
}

function save(s: Stored): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // storage full or blocked: the chat still works for this page
  }
}

/** Site paths the assistant may link to. Anything else stays plain text. */
const PATH_RE = /(\/(?:products|categories)\/[a-z0-9]+(?:-[a-z0-9]+)*|\/orders\/(?:lookup|ORD-[0-9A-Z]{8})|\/(?:products|cart|checkout|account|login|register)(?![\w/-]))/g;

function renderText(text: string): ReactNode {
  return text.split(PATH_RE).map((part, i) =>
    i % 2 === 1 ? (
      <Link key={i} href={part} className="chat-link">
        {part}
      </Link>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}

type SseHandlers = {
  start(d: { conversationId: string }): void;
  status(d: { label: string }): void;
  delta(d: { text: string }): void;
  error(d: { message: string }): void;
};

/** Reads an SSE response body and dispatches each event. */
async function readEvents(body: ReadableStream<Uint8Array>, on: SseHandlers): Promise<"done" | "error" | "cut"> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return "cut";
    buffer += decoder.decode(value, { stream: true });
    let sep: number;
    while ((sep = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      let event = "message";
      let data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event: ")) event = line.slice(7);
        else if (line.startsWith("data: ")) data += line.slice(6);
      }
      if (!data) continue;
      const payload = JSON.parse(data) as Record<string, string>;
      if (event === "start") on.start(payload as { conversationId: string });
      else if (event === "status") on.status(payload as { label: string });
      else if (event === "delta") on.delta(payload as { text: string });
      else if (event === "error") {
        on.error(payload as { message: string });
        return "error";
      } else if (event === "done") return "done";
    }
  }
}

export function ChatWidget() {
  const { session } = useAuth();
  const owner = session.status === "signed-in" ? `user:${session.user.id}` : session.status === "anonymous" ? "guest" : null;

  const [open, setOpen] = useState(false);
  const [state, setState] = useState<Stored>({ owner: "", conversationId: null, messages: [] });
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const panelId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Load this owner's transcript; a sign-in or sign-out starts a new one.
  useEffect(() => {
    if (owner === null) return;
    abortRef.current?.abort();
    setState(load(owner));
    setBusy(false);
    setStatus(null);
  }, [owner]);

  useEffect(() => {
    if (state.owner) save(state);
  }, [state]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.messages, status, open]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const close = useCallback(() => {
    setOpen(false);
    launcherRef.current?.focus();
  }, []);

  const updateLast = (fn: (m: ChatMessage) => ChatMessage) =>
    setState((s) => {
      const messages = s.messages.slice();
      const last = messages[messages.length - 1];
      if (last?.role === "assistant") messages[messages.length - 1] = fn(last);
      return { ...s, messages };
    });

  async function post(message: string, conversationId: string | null, signal: AbortSignal, retried = false): Promise<Response> {
    const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "text/event-stream", "X-Requested-With": "XMLHttpRequest" };
    const token = sessionStore.accessToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch("/api/v1/chat", {
      method: "POST",
      headers,
      body: JSON.stringify(conversationId ? { conversationId, message } : { message }),
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
    if (res.status === 401 && token && !retried) {
      const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
      if (body?.error?.code === "TOKEN_EXPIRED" && (await refreshSession())) return post(message, conversationId, signal, true);
    }
    return res;
  }

  async function send(raw: string) {
    const text = raw.trim();
    if (!text || busy || owner === null) return;
    setInput("");
    setBusy(true);
    setStatus("Thinking…");
    setState((s) => ({
      ...s,
      messages: [...s.messages, { id: newId(), role: "user", text }, { id: newId(), role: "assistant", text: "" }],
    }));

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await post(text, state.conversationId, controller.signal);
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as { error?: { message?: string; details?: Array<{ message?: string }> } } | null;
        const msg = body?.error?.details?.[0]?.message ?? body?.error?.message ?? FALLBACK;
        updateLast((m) => ({ ...m, text: msg, error: true }));
        return;
      }
      const end = await readEvents(res.body, {
        start: (d) => setState((s) => ({ ...s, conversationId: d.conversationId })),
        status: (d) => setStatus(d.label),
        delta: (d) => {
          setStatus(null);
          updateLast((m) => ({ ...m, text: m.text + d.text }));
        },
        error: (d) => updateLast((m) => ({ ...m, text: m.text ? `${m.text}\n\n${d.message}` : d.message, error: true })),
      });
      if (end === "cut") updateLast((m) => ({ ...m, text: m.text || FALLBACK, error: !m.text }));
    } catch (e) {
      if ((e as Error).name !== "AbortError") updateLast((m) => ({ ...m, text: m.text || FALLBACK, error: true }));
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setBusy(false);
      setStatus(null);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void send(input);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(input);
    }
  }

  function newChat() {
    abortRef.current?.abort();
    if (owner) setState({ owner, conversationId: null, messages: [] });
    inputRef.current?.focus();
  }

  const suggestions = session.status === "signed-in" ? [...SUGGESTIONS.slice(0, 2), SIGNED_IN_SUGGESTION] : SUGGESTIONS;
  const empty = state.messages.length === 0;

  return (
    <>
      <button suppressHydrationWarning
        ref={launcherRef}
        type="button"
        className="chat-launcher"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {open ? <CloseIcon /> : <ChatIcon />}
        <span className={open ? "sr-only" : "chat-launcher-label"}>{open ? "Close assistant" : "Ask us"}</span>
      </button>

      <section
        id={panelId}
        className="chat-panel"
        role="dialog"
        aria-label="Shopping assistant"
        hidden={!open}
        onKeyDown={(e) => {
          if (e.key === "Escape") close();
        }}
      >
        <header className="chat-head">
          <div>
            <p className="chat-title">Shopping assistant</p>
            <p className="chat-sub">Answers come from our live catalog{session.status === "signed-in" ? " and your orders" : ""}.</p>
          </div>
          <div className="chat-head-actions">
            {!empty && (
              <button suppressHydrationWarning type="button" className="chat-text-button" onClick={newChat}>
                New chat
              </button>
            )}
            <button suppressHydrationWarning type="button" className="chat-icon-button" onClick={close} aria-label="Close assistant">
              <CloseIcon />
            </button>
          </div>
        </header>

        <div ref={logRef} className="chat-log" role="log" aria-live="polite" aria-relevant="additions">
          {empty ? (
            <div className="chat-empty">
              <p>Hi! I can help you find products, check sizes and stock{session.status === "signed-in" ? ", and look up your orders" : ""}.</p>
              <div className="chat-suggestions">
                {suggestions.map((s) => (
                  <button suppressHydrationWarning key={s} type="button" className="chat-chip" onClick={() => void send(s)} disabled={busy || owner === null}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            state.messages.map((m) =>
              m.role === "assistant" && !m.text ? null : (
                <div key={m.id} className={`chat-msg chat-msg-${m.role}${m.error ? " chat-msg-error" : ""}`}>
                  {m.role === "assistant" ? renderText(m.text) : m.text}
                </div>
              ),
            )
          )}
          {status && (
            <div className="chat-status">
              <span className="chat-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              {status}
            </div>
          )}
        </div>

        <form className="chat-form" onSubmit={onSubmit}>
          <label htmlFor={`${panelId}-input`} className="sr-only">
            Message the shopping assistant
          </label>
          <textarea suppressHydrationWarning
            id={`${panelId}-input`}
            ref={inputRef}
            rows={1}
            value={input}
            maxLength={MAX_CHARS}
            placeholder="Ask about products, sizes or orders…"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            disabled={owner === null}
          />
          <button suppressHydrationWarning type="submit" className="chat-send" disabled={busy || !input.trim() || owner === null} aria-label="Send message">
            <SendIcon />
          </button>
        </form>
        <p className="chat-note">AI assistant: it can make mistakes. Prices and stock are confirmed at checkout.</p>
      </section>
    </>
  );
}
