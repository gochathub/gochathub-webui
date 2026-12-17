<script setup lang="ts">
// Confirms a destructive admin action: the admin's own password (plus a
// TOTP/backup code when they have 2FA) goes in that action's request, and
// `confirmWord` (delete) must be typed first. The parent runs the request and
// keeps the dialog open with `error` set when the server refuses it.
import { computed, ref, watch } from "vue";

import useAuthStore from "@src/store/auth";
import type { Reauth } from "@src/store/adminUsers";

import Button from "@src/components/ui/inputs/Button.vue";
import PasswordInput from "@src/components/ui/inputs/PasswordInput.vue";
import TextInput from "@src/components/ui/inputs/TextInput.vue";
import Modal from "@src/components/ui/utils/Modal.vue";

const props = defineProps<{
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  // when set, the admin must type this exact text before confirming
  confirmWord?: string;
  busy: boolean;
  error: string;
  closeModal: () => void;
}>();
const emit = defineEmits<{ (e: "confirm", r: Reauth): void }>();

const auth = useAuthStore();
const password = ref("");
const code = ref("");
const typed = ref("");

// start clean each time the dialog opens
watch(
  () => props.open,
  (open) => {
    if (open) password.value = code.value = typed.value = "";
  },
);

const needsCode = computed(() => !!auth.me?.two_factor_enabled);
const ready = computed(
  () =>
    !!password.value &&
    (!needsCode.value || !!code.value.trim()) &&
    (!props.confirmWord || typed.value === props.confirmWord),
);

const submit = () => {
  if (!ready.value || props.busy) return;
  emit("confirm", { password: password.value, code: code.value.trim() });
};
</script>

<template>
  <Modal :open="props.open" :close-modal="props.closeModal">
    <template #content>
      <form
        class="w-full max-w-[26rem] p-6 bg-canvas rounded text-left"
        @submit.prevent="submit"
      >
        <p id="modal-title" class="heading-1 text-fg mb-2">{{ props.title }}</p>
        <p class="body-3 text-muted mb-5">{{ props.description }}</p>

        <label v-if="props.confirmWord" class="block body-2 text-muted mb-4">
          Type <strong class="text-fg">{{ props.confirmWord }}</strong> to
          confirm
          <TextInput
            :value="typed"
            bordered
            :input-attrs="{ autocomplete: 'off', 'aria-label': 'Confirm' }"
            @value-changed="(v) => (typed = v)"
          />
        </label>

        <PasswordInput
          class="mb-4"
          label="Your password"
          name="admin-reauth-password"
          bordered
          :value="password"
          :input-attrs="{ autocomplete: 'current-password' }"
          @value-changed="(v) => (password = v)"
        />
        <label v-if="needsCode" class="block body-2 text-muted mb-4">
          Authenticator or backup code
          <TextInput
            :value="code"
            bordered
            :input-attrs="{ autocomplete: 'one-time-code', inputmode: 'text' }"
            @value-changed="(v) => (code = v)"
          />
        </label>

        <p v-if="props.error" role="alert" class="body-3 text-error mb-4">
          {{ props.error }}
        </p>

        <div class="flex justify-end gap-3">
          <Button
            type="button"
            class="outlined-primary ghost-text"
            @click="props.closeModal"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            class="contained-text disabled:opacity-50"
            :class="props.danger ? 'contained-danger' : 'contained-primary'"
            :loading="props.busy"
            :disabled="!ready"
          >
            {{ props.confirmLabel }}
          </Button>
        </div>
      </form>
    </template>
  </Modal>
</template>
