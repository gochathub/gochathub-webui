<script setup lang="ts">
// Admin user list: server-side search + paging; a row opens its UserDetail.
import { onMounted, ref, watch } from "vue";

import * as api from "@src/store/adminUsers";
import type { AdminUser } from "@src/store/adminUsers";

import Button from "@src/components/ui/inputs/Button.vue";
import TextInput from "@src/components/ui/inputs/TextInput.vue";
import UserDetail from "@src/components/views/AdminView/UserDetail.vue";

const q = ref("");
const offset = ref(0);
const items = ref<AdminUser[]>([]);
const total = ref(0);
const selected = ref<string | null>(null);
const loadFailed = ref(false);

async function load() {
  loadFailed.value = false;
  try {
    const page = await api.listUsers(q.value.trim(), offset.value);
    items.value = page.items;
    total.value = page.total;
  } catch {
    loadFailed.value = true;
  }
}
onMounted(load);

// debounce typing; a new search restarts at the first page
let timer: ReturnType<typeof setTimeout> | undefined;
watch(q, () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    offset.value = 0;
    void load();
  }, 300);
});

const page = (delta: number) => {
  offset.value = Math.max(0, offset.value + delta * api.PAGE_SIZE);
  void load();
};

// a delete can empty the last page: step back
async function deleted() {
  selected.value = null;
  await load();
  if (!items.value.length && offset.value > 0) page(-1);
}
</script>

<template>
  <section class="max-w-3xl">
    <p class="heading-2 text-fg mb-2">Users</p>
    <p class="body-3 text-muted mb-4">
      Search by username, name or email. To add someone, send a signup invite.
    </p>

    <label class="block mb-4 body-2 text-muted">
      Search
      <TextInput
        :value="q"
        bordered
        placeholder="Username, name or email"
        :input-attrs="{ autocomplete: 'off', type: 'search' }"
        @value-changed="(v) => (q = v)"
      />
    </label>

    <UserDetail
      v-if="selected"
      :key="selected"
      :user-id="selected"
      @changed="load"
      @deleted="deleted"
    />

    <p v-if="loadFailed" role="alert" class="body-3 text-error">
      Could not load users.
    </p>
    <table v-else class="w-full body-2 text-fg">
      <thead class="text-muted text-left">
        <tr>
          <th class="py-2">User</th>
          <th>Email</th>
          <th>Role</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="u in items"
          :key="u.id"
          class="border-t border-hairline cursor-pointer"
          :class="u.id === selected ? 'bg-surface' : ''"
        >
          <td class="py-2">
            <button type="button" class="underline" @click="selected = u.id">
              {{ u.display_name }} (@{{ u.username }})
            </button>
          </td>
          <td>{{ u.email }}</td>
          <td>{{ u.role }}</td>
          <td>{{ u.enabled ? "enabled" : "disabled" }}</td>
        </tr>
      </tbody>
    </table>
    <p v-if="!loadFailed && !items.length" class="body-3 text-muted mt-4">
      No users found.
    </p>

    <div class="flex items-center gap-3 mt-4 body-3 text-muted">
      <Button
        type="button"
        class="outlined-primary ghost-text py-2"
        :disabled="offset === 0"
        @click="page(-1)"
      >
        Previous
      </Button>
      <span>
        {{ total ? offset + 1 : 0 }}–{{ offset + items.length }} of {{ total }}
      </span>
      <Button
        type="button"
        class="outlined-primary ghost-text py-2"
        :disabled="offset + api.PAGE_SIZE >= total"
        @click="page(1)"
      >
        Next
      </Button>
    </div>
  </section>
</template>
