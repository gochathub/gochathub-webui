<script setup lang="ts">
import { onMounted, ref } from "vue";

import client, { ApiError, unwrap } from "@src/api/client";
import type { components } from "@src/api/schema";
import useStore from "@src/store/store";
import { disablePush, enablePush, pushSupported } from "@src/push";

import AccordionButton from "@src/components/ui/data-display/AccordionButton.vue";
import Collapse from "@src/components/ui/utils/Collapse.vue";
import SettingsSwitch from "@src/components/views/HomeView/Sidebar/Settings/SettingsAccordion/SettingsSwitch.vue";

const props = defineProps<{
  collapsed: boolean;
  handleToggle: () => void;
}>();

const store = useStore();

type Mode = "all" | "mentions" | "directs" | "never";
const MODES: { value: Mode; label: string }[] = [
  { value: "mentions", label: "Direct messages and @mentions" },
  { value: "directs", label: "Direct messages only" },
  { value: "all", label: "All messages" },
  { value: "never", label: "Nothing" },
];
// the server default (no explicit row) is "mentions"
const mode = ref<Mode>("mentions");
const modeError = ref(false);

onMounted(async () => {
  try {
    const rows = await unwrap(await client.GET("/users/me/notifications"));
    mode.value = rows.find((r) => r.room_id === "")?.mode ?? "mentions";
  } catch {
    // keep the displayed default; saving still works
  }
});

// (event) persist the account-wide default; room overrides are untouched
const handleModeChange = async (e: Event) => {
  const next = (e.target as HTMLSelectElement).value as Mode;
  const prev = mode.value;
  mode.value = next;
  modeError.value = false;
  try {
    await unwrap(
      await client.POST("/users/me/notifications", {
        body: { room_id: null, mode: next },
      }),
    );
  } catch {
    mode.value = prev;
    modeError.value = true;
  }
};

// email digest of unread messages; off until the user picks a delay
type Digest = components["schemas"]["EmailDigest"];
type Delay = 5 | 15 | 30 | 60;
const DELAYS: Delay[] = [5, 15, 30, 60];
const DISABLED: Record<string, string> = {
  bounced: "Turned off: an email to your address bounced.",
  suppressed: "Turned off: our email was marked as spam or blocked.",
  rejected: "Turned off: the mail service rejected your address.",
};
const digest = ref<Digest>();
const digestError = ref("");

const loadDigest = async () => {
  try {
    digest.value = await unwrap(await client.GET("/users/me/email-digest"));
  } catch {
    // section stays hidden
  }
};
onMounted(loadDigest);

const handleDigestChange = async (e: Event) => {
  const value = (e.target as HTMLSelectElement).value;
  digestError.value = "";
  try {
    digest.value = await unwrap(
      await client.PUT("/users/me/email-digest", {
        body: { delay_minutes: value ? (Number(value) as Delay) : null },
      }),
    );
  } catch (err) {
    digestError.value =
      err instanceof ApiError
        ? err.message
        : "Could not save. Please try again.";
    await loadDigest(); // a failed send still resets the server setting
  }
};

// (event) toggle browser notifications: permission comes from the platform;
// the switch persists the preference and requests when enabling.
const handleAllowToggle = async (value: boolean) => {
  store.settings.allowNotifications = value;
  if (!value) {
    await disablePush();
    return;
  }
  if (!("Notification" in window)) return;
  if (Notification.permission === "default") {
    await Notification.requestPermission();
  }
  // background push when supported; otherwise the WS path covers hidden tabs
  if (Notification.permission === "granted" && pushSupported()) {
    try {
      await enablePush();
    } catch {
      store.notifications = [
        ...store.notifications,
        {
          flag: "account-update",
          title: "Something went wrong",
          message: "Could not enable background notifications.",
        },
      ];
    }
  }
};
</script>

<template>
  <!--notifications settings-->
  <AccordionButton
    id="notifications-settings-toggler"
    class="w-full flex px-5 py-6 mb-3 rounded focus:outline-none"
    :collapsed="props.collapsed"
    chevron
    aria-controls="notifications-settings-collapse"
    @click="props.handleToggle()"
  >
    <p class="heading-2 text-fg mb-4">Notifications</p>
    <p class="body-2 text-muted">Customize notifications</p>
  </AccordionButton>

  <Collapse id="notifications-settings-collapse" :collapsed="props.collapsed">
    <SettingsSwitch
      title="Allow Notifications"
      help-to="/help/notifications#turn-them-on"
      description="Notifications for new messages, even when the app is closed"
      :value="!!store.settings.allowNotifications"
      :handle-toggle-switch="handleAllowToggle"
      class="mb-7"
    />
    <div class="mb-7">
      <label for="notify-mode" class="heading-2 text-fg block mb-1">
        Notify me about
      </label>
      <p class="body-2 text-muted mb-2">
        Applies to push and desktop notifications on every device
      </p>
      <select
        id="notify-mode"
        :value="mode"
        class="w-full h-[2.25rem] px-3 rounded border border-hairline bg-canvas text-fg body-2 focus:border-accent outline-none"
        @change="handleModeChange"
      >
        <option v-for="m in MODES" :key="m.value" :value="m.value">
          {{ m.label }}
        </option>
      </select>
      <p v-if="modeError" role="alert" class="body-2 text-muted mt-1">
        Could not save. Please try again.
      </p>
    </div>
    <div
      v-if="digest && (digest.available || digest.delay_minutes)"
      class="mb-7"
    >
      <label for="email-digest" class="heading-2 text-fg block mb-1">
        Email me about unread messages
      </label>
      <p class="body-2 text-muted mb-2">
        Sent when a message stays unread. No message text is included.
      </p>
      <select
        id="email-digest"
        :value="digest.disabled_reason ? '' : (digest.delay_minutes ?? '')"
        class="w-full h-[2.25rem] px-3 rounded border border-hairline bg-canvas text-fg body-2 focus:border-accent outline-none disabled:opacity-50"
        :disabled="!digest.email"
        @change="handleDigestChange"
      >
        <option value="">Off</option>
        <option v-for="d in DELAYS" :key="d" :value="d">
          After {{ d }} minutes
        </option>
      </select>
      <p v-if="!digest.email" class="body-2 text-muted mt-1">
        Add an email address to your account first.
      </p>
      <p v-else-if="digest.disabled_reason" class="body-2 text-error mt-1">
        {{ DISABLED[digest.disabled_reason] ?? "Turned off." }}
      </p>
      <p
        v-else-if="digest.delay_minutes && !digest.confirmed"
        class="body-2 text-muted mt-1"
      >
        Check {{ digest.email }} and confirm. To resend, choose Off, then pick a
        time again.
      </p>
      <p v-if="digestError" role="alert" class="body-2 text-error mt-1">
        {{ digestError }}
      </p>
    </div>
    <SettingsSwitch
      title="Keep Notifications"
      description="Save notifications after they are received"
      :value="!!store.settings.keepNotifications"
      :handle-toggle-switch="
        (value) => (store.settings.keepNotifications = value)
      "
      class="mb-7"
    />
  </Collapse>
</template>
