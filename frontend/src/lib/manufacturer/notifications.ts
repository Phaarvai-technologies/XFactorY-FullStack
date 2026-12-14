"use client";

import { useAuth } from "@clerk/nextjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";

/** A message from the XfactorY team (GET /manufacturer/notifications). */
export type ManufacturerNotification = {
  id: string;
  kind: "needs_correction" | "profile_edit" | "admin_note";
  title: string;
  body: string;
  createdAt: string;
  read: boolean;
};

export type NotificationState = {
  items: ManufacturerNotification[];
  unread: number;
  /** Something arrived since the last visit: show the popup once. */
  popup: { count: number; needsCorrection: boolean } | null;
  /** Open correction request: the admin's reason and the notes they shared. */
  correction: { reason: string | null; requestedAt: string | null; notes: { id: string; note: string; createdAt: string }[] } | null;
};

const EMPTY: NotificationState = { items: [], unread: 0, popup: null, correction: null };
const REFRESH_MS = 60_000;

function valid(data: unknown): data is NotificationState {
  return !!data && Array.isArray((data as NotificationState).items);
}

/* One shared copy for the whole page (speed, 14 Dec 2026): the dashboard and the bell both use
 * this hook, and each used to load GET /manufacturer/notifications on its own (two requests per
 * page). Now a load already running, or finished in the last few seconds, is shared. */
const SHARE_MS = 5_000;
const shared: {
  state: NotificationState;
  listeners: Set<(s: NotificationState) => void>;
  inflight: Promise<void> | null;
  loadedAt: number;
} = { state: EMPTY, listeners: new Set(), inflight: null, loadedAt: 0 };

function publish(data: NotificationState) {
  shared.state = data;
  shared.listeners.forEach((listener) => listener(data));
}

/** Test helper: forget the shared copy (each test starts empty). */
export function resetNotificationsCache() {
  shared.state = EMPTY;
  shared.inflight = null;
  shared.loadedAt = 0;
}

/** Loads the manufacturer's notifications, refreshes every minute and when the tab gets focus. */
export function useManufacturerNotifications() {
  const { getToken, isSignedIn } = useAuth();
  const [state, setState] = useState<NotificationState>(shared.state);
  const alive = useRef(true);
  // Keep the latest getToken without re-running the effects below when its identity changes.
  const tokenRef = useRef(getToken);
  useEffect(() => {
    tokenRef.current = getToken;
  }, [getToken]);

  useEffect(() => {
    const listener = (s: NotificationState) => {
      if (alive.current) setState(s);
    };
    shared.listeners.add(listener);
    return () => {
      shared.listeners.delete(listener);
    };
  }, []);

  const send = useCallback(async (path: string, init?: RequestInit) => {
    const token = await tokenRef.current();
    if (!token) return;
    const data = await api<NotificationState>(`/manufacturer/notifications${path}`, token, init);
    if (valid(data)) publish(data);
  }, []);

  const refresh = useCallback(() => {
    if (shared.inflight) return shared.inflight;
    if (Date.now() - shared.loadedAt < SHARE_MS) return Promise.resolve();
    shared.inflight = send("")
      .then(() => {
        shared.loadedAt = Date.now();
      })
      .catch(() => undefined)
      .finally(() => {
        shared.inflight = null;
      });
    return shared.inflight;
  }, [send]);

  useEffect(() => {
    alive.current = true;
    if (!isSignedIn) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [isSignedIn, refresh]);

  const markRead = useCallback(
    (ids?: string[]) => {
      // Show it as read right away; the server answer replaces it.
      const s = shared.state;
      publish({
        ...s,
        popup: null,
        items: s.items.map((i) => (!ids || ids.includes(i.id) ? { ...i, read: true } : i)),
        unread: ids ? s.items.filter((i) => !i.read && !ids.includes(i.id)).length : 0,
      });
      return send("/read", { method: "POST", body: JSON.stringify(ids ? { ids } : {}) }).catch(() => undefined);
    },
    [send],
  );

  const popupSeen = useCallback(() => {
    publish({ ...shared.state, popup: null });
    return send("/popup-seen", { method: "POST" }).catch(() => undefined);
  }, [send]);

  return { ...state, refresh, markRead, popupSeen };
}
