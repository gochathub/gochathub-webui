<script setup lang="ts">
// Admin audit log: newest first, optional action filter, keyset "load more".
import { onMounted, ref } from "vue";

import * as api from "@src/store/adminUsers";
import type { AuditEntry } from "@src/store/adminUsers";

import Button from "@src/components/ui/inputs/Button.vue";

const entries = ref<AuditEntry[]>([]);
const next = ref<{ before: string; id: string } | null>(null);
const action = ref("");
const busy = ref(false);
const failed = ref(false);

async function load(more: boolean) {
  busy.value = true;
  failed.value = false;
  try {
    const page = await api.listAudit(
      action.value.trim(),
      more ? next.value : null,
    );
    entries.value = more ? [...entries.value, ...page.items] : page.items;
    next.value =
      page.next_before && page.next_before_id
        ? { before: page.next_before, id: page.next_before_id }
        : null;
  } catch {
    failed.value = true;
  } finally {
    busy.value = false;
  }
}
onMounted(() => load(false));

const fmt = (iso: string) => new Date(iso).toLocaleString();
</script>

<template>
  <section class="max-w-4xl">
    <p class="heading-2 text-fg mb-2">Audit log</p>
    <p class="body-3 text-muted mb-4">
      Account and admin actions, newest first.
    </p>

    <form class="flex items-end gap-3 mb-4" @submit.prevent="load(false)">
      <label class="grow body-2 text-muted">
        Action (exact, e.g. admin.user.delete)
        <input
          v-model="action"
          class="text-input bordered-input"
          autocomplete="off"
        />
      </label>
      <Button
        type="submit"
        class="outlined-primary ghost-text"
        :disabled="busy"
      >
        Filter
      </Button>
    </form>

    <p v-if="failed" role="alert" class="body-3 text-error">
      Could not load the audit log.
    </p>
    <table class="w-full body-3 text-fg">
      <thead class="text-muted text-left">
        <tr>
          <th class="py-2">When</th>
          <th>Who</th>
          <th>Action</th>
          <th>Target</th>
          <th>IP</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="e in entries" :key="e.id" class="border-t border-hairline">
          <td class="py-2 whitespace-nowrap">{{ fmt(e.created_at) }}</td>
          <td>{{ e.actor?.username ?? "system" }}</td>
          <td>{{ e.action }}</td>
          <td class="break-all">{{ e.target_type }} {{ e.target_id }}</td>
          <td>{{ e.ip ?? "" }}</td>
        </tr>
      </tbody>
    </table>
    <p
      v-if="!entries.length && !busy && !failed"
      class="body-3 text-muted mt-4"
    >
      No entries.
    </p>
    <Button
      v-if="next"
      type="button"
      class="outlined-primary ghost-text mt-4"
      :loading="busy"
      @click="load(true)"
    >
      Load more
    </Button>
  </section>
</template>
