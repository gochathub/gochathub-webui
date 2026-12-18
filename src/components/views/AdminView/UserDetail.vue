<script setup lang="ts">
// One user's admin panel: state, role, credentials, notification prefs.
// Role / password / 2FA / passkey / delete go through ReauthDialog.
import { computed, onMounted, ref, watch } from "vue";

import useAuthStore from "@src/store/auth";
import * as api from "@src/store/adminUsers";
import type {
  AdminUserDetail,
  NotifMode,
  Reauth,
  Role,
} from "@src/store/adminUsers";

import Button from "@src/components/ui/inputs/Button.vue";
import PasswordInput from "@src/components/ui/inputs/PasswordInput.vue";
import ReauthDialog from "@src/components/views/AdminView/ReauthDialog.vue";

const props = defineProps<{ userId: string }>();
const emit = defineEmits<{ (e: "changed"): void; (e: "deleted"): void }>();

const auth = useAuthStore();
const user = ref<AdminUserDetail | null>(null);
const loadError = ref("");
const busy = ref(false);
const message = ref("");
const error = ref("");
const role = ref<Role>("user");
const newPassword = ref("");
const defaultMode = ref<NotifMode>("all");

const isSelf = computed(() => auth.me?.id === props.userId);
const defaultNotif = computed(
  () => user.value?.notif_modes.find((m) => !m.room_id)?.mode,
);
const roomModes = computed(
  () => user.value?.notif_modes.filter((m) => m.room_id) ?? [],
);

async function load() {
  loadError.value = "";
  try {
    user.value = await api.getUser(props.userId);
    role.value = user.value.role as Role; // bots are hidden server-side
    defaultMode.value = (defaultNotif.value as NotifMode) ?? "all";
  } catch (e) {
    user.value = null;
    loadError.value = api.adminErrorText(e, "");
  }
}
onMounted(load);
watch(
  () => props.userId,
  () => {
    message.value = error.value = "";
    void load();
  },
);

// run a no-reauth action
async function run(fn: () => Promise<unknown>, done: string, conflict: string) {
  message.value = error.value = "";
  busy.value = true;
  try {
    await fn();
    message.value = done;
    emit("changed");
    await load();
  } catch (e) {
    error.value = api.adminErrorText(e, conflict);
  } finally {
    busy.value = false;
  }
}

const toggleEnabled = () => {
  const enable = !user.value?.enabled;
  return run(
    () => api.setEnabled(props.userId, enable),
    enable ? "Account enabled." : "Account disabled.",
    "You cannot disable yourself or the last enabled admin.",
  );
};

const saveDefaultMode = () =>
  run(
    () => api.setNotifMode(props.userId, null, defaultMode.value),
    "Notification default saved.",
    "Could not save.",
  );

const turnOffDigest = () =>
  run(
    () => api.disableDigest(props.userId),
    "Email digest turned off.",
    "Could not change the digest.",
  );

// --- re-authenticated actions ---
type Pending = {
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  confirmWord?: string;
  conflict: string;
  done: string;
  call: (r: Reauth) => Promise<unknown>;
  after?: () => void;
};
const pending = ref<Pending | null>(null);
const dialogBusy = ref(false);
const dialogError = ref("");

const closeDialog = () => {
  pending.value = null;
  dialogError.value = "";
};

async function confirm(r: Reauth) {
  const p = pending.value;
  if (!p) return;
  dialogBusy.value = true;
  dialogError.value = "";
  try {
    await p.call(r);
    closeDialog();
    message.value = p.done;
    emit("changed");
    if (p.after) p.after();
    else await load();
  } catch (e) {
    dialogError.value = api.adminErrorText(e, p.conflict);
  } finally {
    dialogBusy.value = false;
  }
}

const ask = (p: Pending) => {
  message.value = error.value = "";
  dialogError.value = "";
  pending.value = p;
};

const changeRole = () =>
  ask({
    title: "Change role",
    description: `Set ${user.value?.username} to ${role.value}.`,
    confirmLabel: "Change role",
    conflict: "You cannot remove your own admin role or the last admin.",
    done: "Role changed.",
    call: (r) => api.setRole(props.userId, role.value, r),
  });

const setPassword = () =>
  ask({
    title: "Set password",
    description: `Replace ${user.value?.username}'s password. Their sessions end and they are emailed. Give them the password yourself.`,
    confirmLabel: "Set password",
    conflict: "Could not set the password.",
    done: "Password set.",
    call: (r) => api.setPassword(props.userId, newPassword.value, r),
    after: () => {
      newPassword.value = "";
      void load();
    },
  });

const resetTotp = () =>
  ask({
    title: "Reset two-factor",
    description: `Remove ${user.value?.username}'s authenticator and backup codes.`,
    confirmLabel: "Reset 2FA",
    danger: true,
    conflict: "Could not reset 2FA.",
    done: "Two-factor removed.",
    call: (r) => api.resetTotp(props.userId, r),
  });

const resetPasskeys = () =>
  ask({
    title: "Remove passkeys",
    description: `Remove all of ${user.value?.username}'s passkeys.`,
    confirmLabel: "Remove passkeys",
    danger: true,
    conflict: "Could not remove passkeys.",
    done: "Passkeys removed.",
    call: (r) => api.resetPasskeys(props.userId, r),
  });

const remove = () =>
  ask({
    title: "Delete account",
    description:
      "Permanent. Their sessions end and they are emailed. Accounts with messages, rooms or webhooks cannot be deleted: disable them instead.",
    confirmLabel: "Delete",
    danger: true,
    confirmWord: user.value?.username,
    conflict:
      "This account cannot be deleted (it is you, the last admin, or it has messages, rooms or webhooks). Disable it instead.",
    done: "Account deleted.",
    call: (r) => api.deleteUser(props.userId, r),
    after: () => emit("deleted"),
  });

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString() : "never";
const modes: NotifMode[] = ["all", "mentions", "directs", "never"];
const roles: Role[] = ["user", "moderator", "admin"];
</script>

<template>
  <section class="border border-hairline rounded p-5 mb-6 max-w-3xl">
    <p v-if="loadError" role="alert" class="body-3 text-error">
      {{ loadError }}
    </p>
    <template v-else-if="user">
      <div class="flex justify-between items-start mb-4">
        <div>
          <p class="heading-2 text-fg">{{ user.display_name }}</p>
          <p class="body-3 text-muted">
            @{{ user.username }} · {{ user.email || "no email" }}
          </p>
          <p class="body-3 text-muted">
            {{ user.role }} · {{ user.enabled ? "enabled" : "disabled" }} ·
            joined {{ fmt(user.created_at) }} · last seen
            {{ fmt(user.last_seen_at) }}
          </p>
          <p class="body-3 text-muted">
            {{ user.session_count }} active sessions ·
            {{ user.totp_enabled ? "2FA on" : "no 2FA" }} ·
            {{ user.passkey_count }} passkeys
          </p>
        </div>
      </div>

      <p v-if="message" role="status" class="body-3 text-fg mb-3">
        {{ message }}
      </p>
      <p v-if="error" role="alert" class="body-3 text-error mb-3">
        {{ error }}
      </p>

      <div class="flex flex-col gap-5 body-2 text-fg">
        <div>
          <Button
            type="button"
            class="outlined-primary ghost-text"
            :disabled="busy || (isSelf && user.enabled)"
            :title="isSelf ? 'You cannot disable yourself' : ''"
            @click="toggleEnabled"
          >
            {{ user.enabled ? "Disable account" : "Enable account" }}
          </Button>
        </div>

        <div class="flex items-end gap-3">
          <label class="body-2 text-muted">
            Role
            <select
              v-model="role"
              class="block mt-2 bg-surface border border-hairline rounded p-2 text-fg"
            >
              <option v-for="r in roles" :key="r" :value="r">{{ r }}</option>
            </select>
          </label>
          <Button
            type="button"
            class="outlined-primary ghost-text"
            :disabled="busy || role === user.role"
            @click="changeRole"
          >
            Change role
          </Button>
        </div>

        <div class="flex items-end gap-3">
          <PasswordInput
            class="grow"
            label="New password (8-128 characters)"
            name="admin-new-password"
            bordered
            :value="newPassword"
            :input-attrs="{ autocomplete: 'new-password' }"
            @value-changed="(v) => (newPassword = v)"
          />
          <Button
            type="button"
            class="outlined-primary ghost-text"
            :disabled="
              busy || newPassword.length < 8 || newPassword.length > 128
            "
            @click="setPassword"
          >
            Set password
          </Button>
        </div>

        <div class="flex gap-3 flex-wrap">
          <Button
            v-if="user.totp_enabled"
            type="button"
            class="outlined-danger ghost-text"
            :disabled="busy"
            @click="resetTotp"
          >
            Reset 2FA
          </Button>
          <Button
            v-if="user.passkey_count > 0"
            type="button"
            class="outlined-danger ghost-text"
            :disabled="busy"
            @click="resetPasskeys"
          >
            Remove passkeys
          </Button>
          <Button
            type="button"
            class="outlined-danger ghost-text"
            :disabled="busy || isSelf"
            :title="isSelf ? 'You cannot delete yourself' : ''"
            @click="remove"
          >
            Delete account
          </Button>
        </div>

        <div>
          <p class="body-2 text-muted mb-2">Notifications</p>
          <div class="flex items-center gap-3 mb-2">
            <label class="body-2">
              Default
              <select
                v-model="defaultMode"
                class="ml-2 bg-surface border border-hairline rounded p-2 text-fg"
              >
                <option v-for="m in modes" :key="m" :value="m">{{ m }}</option>
              </select>
            </label>
            <Button
              type="button"
              class="outlined-primary ghost-text"
              :disabled="busy || defaultMode === (defaultNotif ?? 'all')"
              @click="saveDefaultMode"
            >
              Save
            </Button>
          </div>
          <ul v-if="roomModes.length" class="body-3 text-muted">
            <li v-for="m in roomModes" :key="m.room_id">
              room {{ m.room_id }}: {{ m.mode }}
            </li>
          </ul>
          <Button
            v-if="user.digest?.enabled"
            type="button"
            class="outlined-primary ghost-text mt-3"
            :disabled="busy"
            @click="turnOffDigest"
          >
            Turn off email digest
          </Button>
        </div>
      </div>
    </template>
    <p v-else class="body-3 text-muted">Loading…</p>

    <ReauthDialog
      v-if="pending"
      :open="!!pending"
      :title="pending.title"
      :description="pending.description"
      :confirm-label="pending.confirmLabel"
      :danger="pending.danger"
      :confirm-word="pending.confirmWord"
      :busy="dialogBusy"
      :error="dialogError"
      :close-modal="closeDialog"
      @confirm="confirm"
    />
  </section>
</template>
