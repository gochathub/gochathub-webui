// Rooms + messages integration: REST is authoritative, WS delivers changes
// (WEBSOCKETS.md reliability model — reconnect refetches, no replay).
import { defineStore } from "pinia";
import { ref } from "vue";

import client, { unwrap } from "@src/api/client";
import { pushActive } from "@src/push";
import useStore from "@src/store/store";
import useAuthStore from "@src/store/auth";
import useInvitesStore from "@src/store/invites";
import useContactsStore from "@src/store/contacts";
import {
  mapAuthorStub,
  mapContact,
  mapMessage,
  mapRoom,
  roomExtras,
  receiptState,
} from "@src/api/mappers";
import type { IContact, IConversation, IMessage } from "@src/types";
import type { components } from "@src/api/schema";
import type { WSEnvelope } from "@src/ws/client";
import ws from "@src/ws/client";
import { plainText } from "@src/emoji";

type ServerRoom = components["schemas"]["Room"];
type ServerMessage = components["schemas"]["Message"];

export const useRoomsStore = defineStore("rooms", () => {
  const chat = useStore();
  const auth = useAuthStore();

  const loadingMessages = ref(false);
  // oldest cursor per room — next page of older history
  const olderCursor = ref<Record<string, string | undefined>>({});
  // user ids currently typing per room (ephemeral)
  const typingUsers = ref<Record<string, string[]>>({});

  // --- helpers -----------------------------------------------------------

  function convById(id: string): IConversation | undefined {
    return (
      chat.conversations.find((c) => c.id === id) ??
      chat.archivedConversations.find((c) => c.id === id)
    );
  }

  function patchRoom(id: string, patch: Partial<IConversation>) {
    for (const list of [chat.conversations, chat.archivedConversations]) {
      const conv = list.find((c) => c.id === id);
      if (conv) Object.assign(conv, patch);
    }
  }

  // sidebar preview for a message that just arrived (matches the server's
  // room-list last_message: body cut to 200 chars)
  function lastMessageOf(m: ServerMessage, conv: IConversation) {
    const peer = conv.contacts.find((c) => c.id === m.author_id);
    return {
      authorId: m.author_id,
      authorName:
        m.author?.display_name ??
        (peer ? `${peer.firstName} ${peer.lastName}`.trim() : ""),
      body: m.body.slice(0, 200),
      hasAttachment: (m.attachments?.length ?? 0) > 0,
      date: m.created_at,
    };
  }

  function serverMessage(m: ServerMessage): IMessage {
    return mapMessage(m, auth.me?.id ?? "");
  }

  // newest page first on the wire; the UI renders oldest-first
  function insertMessages(
    conv: IConversation,
    page: ServerMessage[],
    prepend: boolean,
  ) {
    const mapped = [...page].reverse().map(serverMessage);
    for (const msg of mapped) {
      const existing = conv.messages.findIndex((m) => m.id === msg.id);
      if (existing >= 0) conv.messages[existing] = msg;
      else if (prepend) conv.messages.unshift(msg);
      else conv.messages.push(msg);
    }
  }

  // (event) create a room: direct (one co-member) or group_direct (named).
  async function createRoom(
    type: "direct" | "group_direct",
    members: string[],
    name?: string,
  ) {
    const room = await unwrap(
      await client.POST("/rooms", {
        body: { type, name: name ?? null, members },
      }),
    );
    await loadRooms();
    return room.id;
  }

  // open a room from the UI: switch subscriptions, load or reload messages,
  // mark the newest as read.
  async function openRoom(roomId: string) {
    const prev = chat.conversationOpen;
    if (prev && prev !== roomId) ws.unsubscribeAll();
    chat.conversationOpen = roomId;
    ws.subscribe(roomId);
    await loadMessages(roomId);
  }

  // --- REST --------------------------------------------------------------

  async function loadRooms() {
    if (!auth.me) return;
    const rooms = (await unwrap(await client.GET("/rooms"))) as ServerRoom[];
    const active: IConversation[] = [];
    const archived: IConversation[] = [];

    for (const r of rooms) {
      const conv = convById(r.id);
      const view = conv ?? mapRoom(r, [], [], auth.me.id);
      view.unread = r.unread_count ?? 0;
      Object.assign(view, roomExtras(r));
      view.type = mapRoom(r, [], [], auth.me.id).type;
      view.name = r.name ?? undefined;
      if (r.archived) archived.push(view);
      else active.push(view);
    }

    // direct rooms render the peer's display name/avatar: GET /rooms embeds it
    const byId = new Map(active.concat(archived).map((c) => [c.id, c]));
    for (const r of rooms) {
      const conv = byId.get(r.id);
      if (conv && r.type === "direct" && r.peer && conv.contacts.length === 0) {
        conv.contacts = [mapContact(r.peer, r.peer.last_seen_at ?? null)];
      }
    }
    // older servers (no peer): the members endpoint, one call per direct room
    for (const conv of active.concat(archived)) {
      // ponytail: one members call per direct room; rooms are capped by
      // deployment size — batch/hydrate server-side if this ever sprawls.
      if (conv.type === "direct" && conv.contacts.length === 0) {
        try {
          const members = (await unwrap(
            await client.GET("/rooms/{roomId}/members", {
              params: { path: { roomId: conv.id } },
            }),
          )) as components["schemas"]["User"][];
          conv.contacts = members
            .filter((m) => m.id !== auth.me?.id)
            .map((u) => mapContact(u, u.last_seen_at ?? null));
        } catch {
          conv.contacts = [];
        }
      }
    }

    chat.conversations = active;
    chat.archivedConversations = archived;
    chat.status = "success";
  }

  async function loadMessages(roomId: string) {
    loadingMessages.value = true;
    try {
      const page = await unwrap(
        await client.GET("/rooms/{roomId}/messages", {
          params: { query: { limit: 50 }, path: { roomId } },
        }),
      );
      const conv = convById(roomId);
      if (!conv) return;
      conv.messages = [];
      insertMessages(conv, page.items, false);
      olderCursor.value[roomId] = page.next_cursor ?? undefined;

      await resyncMembers(roomId);

      // delivered receipts for this page + read cursor for the newest
      const received = page.items
        .filter((m) => m.author_id !== auth.me?.id)
        .map((m) => m.id);
      ws.ack(received);
      if (page.items.length > 0 && !document.hidden)
        void readUpTo(roomId, page.items[0].id);
    } finally {
      loadingMessages.value = false;
    }
  }

  // advance the server read cursor over REST (the WS read frame is dropped
  // while the socket is still connecting); clear the badge only on success.
  async function readUpTo(roomId: string, messageId: string) {
    try {
      await unwrap(
        await client.POST("/rooms/{roomId}/read", {
          params: { path: { roomId } },
          body: { message_id: messageId },
        }),
      );
      const conv = convById(roomId);
      if (conv) conv.unread = 0;
    } catch {
      // badge stays; the next room-list sync reflects the server's truth
    }
  }

  // one older-page fetch per room at a time; concurrent callers share it
  const olderInFlight = new Map<string, Promise<void>>();

  function loadOlderMessages(roomId: string): Promise<void> {
    const cursor = olderCursor.value[roomId];
    if (!cursor) return Promise.resolve();
    const running = olderInFlight.get(roomId);
    if (running) return running;
    const p = (async () => {
      const page = await unwrap(
        await client.GET("/rooms/{roomId}/messages", {
          params: { query: { limit: 50, before: cursor }, path: { roomId } },
        }),
      );
      const conv = convById(roomId);
      if (!conv) return;
      insertMessages(conv, page.items, true);
      olderCursor.value[roomId] = page.next_cursor ?? undefined;
    })().finally(() => olderInFlight.delete(roomId));
    olderInFlight.set(roomId, p);
    return p;
  }

  // advance the read cursor to the newest message. Rooms never opened have no
  // loaded messages, so fetch just the newest one.
  async function markRead(roomId: string) {
    const conv = convById(roomId);
    if (!conv) return;
    let newest = conv.messages[conv.messages.length - 1]?.id;
    if (!newest) {
      const page = await unwrap(
        await client.GET("/rooms/{roomId}/messages", {
          params: { query: { limit: 1 }, path: { roomId } },
        }),
      );
      newest = page.items[0]?.id;
    }
    if (newest) {
      await unwrap(
        await client.POST("/rooms/{roomId}/read", {
          params: { path: { roomId } },
          body: { message_id: newest },
        }),
      );
    }
    conv.unread = 0;
  }

  // message ChatMiddle should scroll to and highlight, then clear
  const focusMessageId = ref<string>();

  // page back through history until the message is loaded, then ask the
  // thread to focus it. ponytail: sequential pages; an "around" endpoint
  // would make very old hits instant.
  async function goToMessage(roomId: string, messageId: string) {
    const loaded = () =>
      convById(roomId)?.messages.some((m) => m.id === messageId);
    while (!loaded() && olderCursor.value[roomId]) {
      await loadOlderMessages(roomId);
    }
    if (loaded()) focusMessageId.value = messageId;
  }

  // server-side body search; results are not merged into the room's messages
  // ponytail: first page (newest 50 matches) only; follow next_cursor if needed
  async function searchMessages(roomId: string, q: string) {
    const page = await unwrap(
      await client.GET("/rooms/{roomId}/messages", {
        params: { query: { limit: 50, q }, path: { roomId } },
      }),
    );
    return page.items.map(serverMessage);
  }

  async function resyncMembers(roomId: string) {
    const conv = convById(roomId);
    if (!conv || !auth.me) return;
    // ponytail: full members refetch on membership events — deltas would be
    // premature without real-time member lists in the room payload.
    try {
      const members = (await unwrap(
        await client.GET("/rooms/{roomId}/members", {
          params: { path: { roomId } },
        }),
      )) as components["schemas"]["RoomMember"][];
      conv.contacts = members
        .filter((m) => m.id !== auth.me?.id)
        .map((u) => mapContact(u, u.last_seen_at ?? null));
      // admins now lists every room admin (me included when I am one)
      conv.admins = members
        .filter((m) => m.room_role === "admin")
        .map((m) => m.id);
    } catch {
      // not a member anymore — leave as-is
    }
  }

  // member management (room admins / server admins; the server enforces).
  // The room.member_* events refetch for everyone else; refetch here too so
  // the acting client updates without waiting for its own event.
  async function addMember(roomId: string, userId: string) {
    await unwrap(
      await client.POST("/rooms/{roomId}/members", {
        params: { path: { roomId } },
        body: { user_id: userId },
      }),
    );
    await resyncMembers(roomId);
  }

  async function removeMember(roomId: string, userId: string) {
    await unwrap(
      await client.DELETE("/rooms/{roomId}/members/{userId}", {
        params: { path: { roomId, userId } },
      }),
    );
    await resyncMembers(roomId);
  }

  async function setMemberRole(
    roomId: string,
    userId: string,
    role: "admin" | "member",
  ) {
    await unwrap(
      await client.PATCH("/rooms/{roomId}/members/{userId}", {
        params: { path: { roomId, userId } },
        body: { role },
      }),
    );
    await resyncMembers(roomId);
  }

  async function sendMessage(
    body: string,
    roomId: string,
    replyTo?: string,
    attachmentIds: string[] = [],
  ) {
    const result = await client.POST("/rooms/{roomId}/messages", {
      params: { path: { roomId } },
      body: {
        body,
        format: "markdown",
        reply_to_message_id: replyTo ?? null,
        attachment_ids: attachmentIds,
      },
    });
    const msg = serverMessage(await unwrap(result));
    const conv = convById(roomId);
    if (conv && !conv.messages.some((m) => m.id === msg.id)) {
      conv.messages.push(msg);
    }
    conv?.replyMessage && (conv.replyMessage = undefined);
    return msg;
  }

  // (event) a room left its lists for good (creator deleted, member left):
  // forget it and close it if it is open.
  function dropConversation(roomId: string) {
    chat.conversations = chat.conversations.filter((c) => c.id !== roomId);
    chat.archivedConversations = chat.archivedConversations.filter(
      (c) => c.id !== roomId,
    );
    if (chat.conversationOpen === roomId) {
      ws.unsubscribeAll();
      chat.conversationOpen = undefined;
    }
  }

  // a deleted message stays in the list as a tombstone
  function tombstone(roomId: string, messageId: string) {
    const existing = convById(roomId)?.messages.find((m) => m.id === messageId);
    if (!existing) return;
    existing.content = "Message deleted";
    existing.state = "deleted";
    existing.attachments = undefined;
    existing.sender = mapAuthorStub(existing.sender.id);
  }

  // swap in an edited message, from our own PATCH or another client's event
  function applyEdit(roomId: string, m: ServerMessage) {
    const conv = convById(roomId);
    const idx = conv?.messages.findIndex((x) => x.id === m.id) ?? -1;
    if (!conv || idx < 0) return;
    conv.messages[idx] = serverMessage(m);
    if (idx === conv.messages.length - 1 && conv.lastMessage) {
      conv.lastMessage.body = m.body.slice(0, 200);
    }
  }

  // (event) rewrite one's own message (author only — the server enforces)
  async function editMessage(roomId: string, messageId: string, body: string) {
    const msg = await unwrap(
      await client.PATCH("/messages/{messageId}", {
        params: { path: { messageId } },
        body: { body, format: "markdown" },
      }),
    );
    applyEdit(roomId, msg);
  }

  // (event) delete a message (author, room admin or server admin — the
  // server enforces); message.deleted also arrives over WS, this is idempotent.
  async function deleteMessage(roomId: string, messageId: string) {
    await unwrap(
      await client.DELETE("/messages/{messageId}", {
        params: { path: { messageId } },
      }),
    );
    tombstone(roomId, messageId);
  }

  // (event) per-member archive; moves the room between the two lists.
  async function setArchived(roomId: string, archived: boolean) {
    await unwrap(
      await client.PUT("/rooms/{roomId}/archived", {
        params: { path: { roomId } },
        body: { archived },
      }),
    );
    const [from, to] = archived
      ? [chat.conversations, chat.archivedConversations]
      : [chat.archivedConversations, chat.conversations];
    const conv = from.find((c) => c.id === roomId);
    if (!conv) return;
    from.splice(from.indexOf(conv), 1);
    to.push(conv);
  }

  // (event) delete a group (room admin — the creator): server soft-deletes
  // via archived_at and broadcasts room.archived.
  async function deleteRoom(roomId: string) {
    await unwrap(
      await client.DELETE("/rooms/{roomId}", {
        params: { path: { roomId } },
      }),
    );
    dropConversation(roomId);
  }

  // (event) leave a group (self-remove).
  async function leaveRoom(roomId: string) {
    await unwrap(
      await client.DELETE("/rooms/{roomId}/members/{userId}", {
        params: { path: { roomId, userId: auth.me!.id } },
      }),
    );
    dropConversation(roomId);
  }

  // --- WS ----------------------------------------------------------------

  async function handleEvent(raw: WSEnvelope) {
    const roomId = raw.room_id ?? "";
    const data = (raw.data ?? {}) as Record<string, any>;

    switch (raw.type) {
      case "connected":
        // server acked the upgrade; initial subscribe happens per room open
        break;

      case "message.created": {
        const msg = data.message as ServerMessage | undefined;
        if (!msg) return;
        const conv = convById(roomId);
        if (conv) {
          if (!conv.messages.some((m) => m.id === msg.id)) {
            conv.messages.push(serverMessage(msg));
          }
          conv.lastMessage = lastMessageOf(msg, conv);
          if (
            msg.author_id !== auth.me?.id &&
            !conv.firstUnreadId &&
            chat.conversationOpen !== roomId
          ) {
            conv.firstUnreadId = msg.id;
          }
        } else {
          pushNotification(
            "message",
            "New room activity",
            `A message arrived in a room that is not loaded (event ${raw.id ?? ""}).`,
          );
        }
        ws.ack([msg.id]);
        if (conv && msg.author_id !== auth.me?.id) {
          conv.unread = (conv.unread ?? 0) + 1;
          // opening state tracks the newest message; keep the cursor fresh
          if (chat.conversationOpen === roomId && !document.hidden) {
            void readUpTo(roomId, msg.id);
          } else if (
            document.hidden &&
            !pushActive() && // background push already notifies
            chat.settings.allowNotifications &&
            "Notification" in window &&
            Notification.permission === "granted"
          ) {
            const who = msg.author?.display_name ?? "New message";
            const title =
              conv.type === "group" ? `${conv.name ?? "Room"} — ${who}` : who;
            const body = plainText(msg.body);
            try {
              new Notification(title, { body });
            } catch {
              // notifications can throw on some platforms; delivery is best effort
            }
          }
        }
        break;
      }

      case "message.updated": {
        const msg = data.message as ServerMessage | undefined;
        if (msg) applyEdit(roomId, msg);
        break;
      }

      case "message.deleted": {
        const msg = data.message as ServerMessage | undefined;
        if (!msg) return;
        tombstone(roomId, msg.id);
        break;
      }

      case "message.receipts_changed": {
        const messageId = data.message_id as string | undefined;
        const conv = convById(roomId);
        const existing = conv?.messages.find((m) => m.id === messageId);
        if (
          !conv ||
          !messageId ||
          !existing ||
          existing.sender.id !== auth.me?.id
        )
          return;
        const fresh = await unwrap(
          await client.GET("/messages/{messageId}", {
            params: { path: { messageId } },
          }),
        );
        existing.state = receiptState(fresh, true);
        break;
      }

      case "message.reaction_added":
      case "message.reaction_removed":
        // reactions render from the message payload (stage 4)
        break;

      case "room.pinned_changed": {
        const conv = convById(roomId);
        if (!conv) return;
        void (data.pinned_message_id as string | null); // stage 4: fetch pinned message body
        break;
      }

      case "room.read_state_changed":
        // my other device read this room: clear the badge here too
        if (data.user_id === auth.me?.id) {
          const conv = convById(roomId);
          if (conv) conv.unread = 0;
          break;
        }
        // someone else read: a read covers every older message too, and the
        // event names only the newest, so re-check my own not-yet-read messages
        // (REST holds the aggregate; groups need every member)
        {
          const conv = convById(roomId);
          const mine = (conv?.messages ?? [])
            .filter((m) => m.sender.id === auth.me?.id && m.state !== "read")
            .slice(-20);
          await Promise.all(
            mine.map(async (m) => {
              try {
                const fresh = await unwrap(
                  await client.GET("/messages/{messageId}", {
                    params: { path: { messageId: m.id } },
                  }),
                );
                m.state = receiptState(fresh, true);
              } catch {
                // keep the current state; the next event or reload corrects it
              }
            }),
          );
        }
        break;

      case "room.archived": {
        // group (soft-)deleted by its creator: it vanishes for everyone
        dropConversation(roomId);
        break;
      }

      case "room.member_added":
      case "room.member_role_changed":
        await resyncMembers(roomId);
        break;

      case "room.member_removed":
        if (data.user_id === auth.me?.id) {
          // we left — same handling as the delete
          dropConversation(roomId);
        } else {
          await resyncMembers(roomId);
        }
        break;

      case "typing.started":
      case "typing.stopped": {
        const started = raw.type === "typing.started";
        const who = (data.user_id as string) ?? "";
        if (!who) return;
        const list = new Set(typingUsers.value[roomId] ?? []);
        if (started) list.add(who);
        else list.delete(who);
        typingUsers.value = { ...typingUsers.value, [roomId]: [...list] };
        break;
      }

      case "presence.changed": {
        // online stamps the contact (and the dot); offline keeps the existing
        // last-seen stamp — erasing it would blank the line entirely
        const userId = (data.user_id as string) ?? "";
        const state = (data.state as string) ?? "";
        if (!userId) return;
        const online = state === "online";
        for (const list of [chat.conversations, chat.archivedConversations]) {
          for (const conv of list) {
            const peer = conv.contacts.find((c) => c.id === userId);
            if (peer) {
              if (online) peer.lastSeen = new Date();
              if (conv.type === "direct") conv.peerOnline = online;
            }
          }
        }
        break;
      }

      case "invite.created": {
        await useInvitesStore().loadInvites();
        pushNotification(
          "added-to-group",
          "New invitation",
          (data.room_name as string) ?? "You have a new room invitation",
        );
        break;
      }

      case "invite.accepted":
      case "invite.revoked":
        // sidebar notifications stage 4
        break;

      case "contact.added":
      case "contact.removed":
      case "contact.updated": {
        const contacts = useContactsStore();
        if (raw.type !== "contact.updated") {
          await contacts.loadContacts();
        }
        if (raw.type === "contact.added") {
          pushNotification(
            "account-update",
            "New contact",
            "Someone added you as a contact",
          );
        }
        break;
      }

      default:
        break;
    }
  }

  function pushNotification(flag: string, title: string, message: string) {
    chat.notifications = [...chat.notifications, { flag, title, message }];
  }

  // reconnect resync: REST reauthoritative, then re-subscribe
  async function resync() {
    await loadRooms();
    if (chat.conversationOpen) {
      await loadMessages(chat.conversationOpen);
      ws.subscribe(chat.conversationOpen);
    }
  }

  // A hidden tab never marks read. The server skips push for rooms with a
  // live WS subscription, so with push registered a hidden tab unsubscribes
  // (push covers it) and resyncs over REST when it returns.
  document.addEventListener("visibilitychange", () => {
    const open = chat.conversationOpen;
    if (!open) return;
    if (document.hidden) {
      if (pushActive()) ws.unsubscribeAll();
      return;
    }
    void resync();
  });

  function setDraft(draft: string, roomId: string) {
    patchRoom(roomId, { draftMessage: draft });
  }

  return {
    loadingMessages,
    olderCursor,
    typingUsers,
    loadRooms,
    loadMessages,
    loadOlderMessages,
    searchMessages,
    focusMessageId,
    goToMessage,
    markRead,
    resyncMembers,
    sendMessage,
    editMessage,
    setArchived,
    addMember,
    removeMember,
    setMemberRole,
    deleteMessage,
    openRoom,
    createRoom,
    deleteRoom,
    leaveRoom,
    setDraft,
    handleEvent,
    resync,
    convById,
  };
});
export default useRoomsStore;
