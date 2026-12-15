<script setup lang="ts">
import { onMounted, watch, watchEffect } from "vue";

import useStore from "@src/store/store";
import useAuthStore from "@src/store/auth";
import { mapUser } from "@src/api/mappers";
import useRoomsStore from "@src/store/rooms";
import usePrefsStore from "@src/store/prefs";
import { syncPush } from "@src/push";
import { startWS, stopWS } from "@src/ws/connection";
import ws from "@src/ws/client";

import router from "@src/router";
import FadeTransition from "@src/components/ui/transitions/FadeTransition.vue";
import UpdatePrompt from "@src/components/shared/UpdatePrompt.vue";
import HelpDrawer from "@src/components/shared/HelpDrawer.vue";

// Refactoring code:
// todo refactor remove getters from utils file and add them to store folder.

const store = useStore();
const auth = useAuthStore();

// dark mode = the .dark class on <html> (not the app div): the dark token
// block re-declares the accent vars, and a class on a child would shadow the
// runtime accent set on document.documentElement in dark mode.
watchEffect(() => {
  document.documentElement.classList.toggle("dark", store.settings.darkMode);
});

// update localStorage with state changes
// ponytail: settings/emoji persistence only; the session lives in the
// httpOnly cookie and nothing else crosses a reload.
store.$subscribe((_mutation, state) => {
  localStorage.setItem("chat", JSON.stringify(state));
});

// bootstrap the session: fetch the logged-in user, then flip app status.
onMounted(async () => {
  store.status = "loading";
  await auth.bootstrap();

  if (auth.me) {
    store.$patch({ user: mapUser(auth.me), status: "success" });
  } else {
    store.status = "idle";
  }
  store.delayLoading = false;
});

// socket lives with the session; rooms load once per login.
watch(
  () => auth.me?.id,
  (id) => {
    const rooms = useRoomsStore();
    if (id) {
      startWS();
      rooms.loadRooms();
      // login/passkey/2FA paths don't load prefs; reload bootstrap does too
      // (ponytail: one duplicate GET on reload, dedupe if it ever matters)
      usePrefsStore()
        .load()
        .catch(() => {});
      if (store.settings.allowNotifications) syncPush().catch(() => {});
    } else {
      stopWS();
    }
  },
  { immediate: true },
);

// notification click on an already-open window: the SW asks us to navigate
navigator.serviceWorker?.addEventListener("message", (e) => {
  if (typeof e.data?.openRoom === "string") {
    void router.push({ name: "Chat", params: { id: e.data.openRoom } });
  }
});

// reconnect: REST is reauthoritative per WEBSOCKETS.md
watch(
  () => ws.status.value,
  (status) => {
    if (status === "open") useRoomsStore().resync();
  },
);
</script>

<template>
  <div>
    <div class="h-dvh bg-canvas transition-colors duration-500">
      <router-view v-slot="{ Component }">
        <FadeTransition>
          <component :is="Component" />
        </FadeTransition>
      </router-view>
    </div>
    <UpdatePrompt />
    <HelpDrawer />
  </div>
</template>
