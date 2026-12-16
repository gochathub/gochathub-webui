<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRoute } from "vue-router";

import client, { ApiError, unwrap } from "@src/api/client";

import Button from "@src/components/ui/inputs/Button.vue";
import Wordmark from "@src/components/ui/brand/Wordmark.vue";

const route = useRoute();

// the token lives in the link fragment (never sent in a URL or Referer);
// strip it from the address bar once read
const token = new URLSearchParams(route.hash.slice(1)).get("token") ?? "";
const state = ref<"ready" | "done" | "invalid">(token ? "ready" : "invalid");
const error = ref("");
const submitting = ref(false);

onMounted(() => history.replaceState(history.state, "", route.path));

// a button, not on load: mail scanners that open links must not confirm
const confirm = async () => {
  error.value = "";
  submitting.value = true;
  try {
    await unwrap(
      await client.POST("/email-digest/confirm", { body: { token } }),
    );
    state.value = "done";
  } catch (e) {
    if (e instanceof ApiError && e.code === "not_found")
      state.value = "invalid";
    else error.value = "Something went wrong. Please try again.";
  } finally {
    submitting.value = false;
  }
};
</script>

<template>
  <div class="w-full h-full flex justify-center items-center p-5">
    <div class="w-full max-w-md">
      <Wordmark size="lg" class="mb-4" />
      <template v-if="state === 'ready'">
        <p class="heading-2 text-fg mb-4">Confirm email notifications</p>
        <p class="body-3 text-muted font-light mb-6">
          Get an email when messages to you stay unread.
        </p>
        <p v-if="error" role="alert" class="body-3 text-error mb-4">
          {{ error }}
        </p>
        <Button
          class="contained-primary contained-text w-full"
          :loading="submitting"
          @click="confirm"
        >
          Confirm
        </Button>
      </template>
      <template v-else>
        <p class="heading-2 text-fg mb-4">
          {{ state === "done" ? "Confirmed" : "Link not valid" }}
        </p>
        <p class="body-3 text-muted font-light mb-6">
          {{
            state === "done"
              ? "Email notifications are on."
              : "This link is invalid or has expired. Turn email notifications off and on again in Settings."
          }}
        </p>
        <RouterLink to="/chat/" class="body-2 text-accent"
          >Open chat</RouterLink
        >
      </template>
    </div>
  </div>
</template>
