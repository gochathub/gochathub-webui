<script setup lang="ts">
import type { IConversation } from "@src/types";

import { inject } from "vue";
import type { Ref } from "vue";

import { getConversationIndex } from "@src/utils";
import useStore from "@src/store/store";

import { XCircleIcon } from "@heroicons/vue/24/outline";
import IconButton from "@src/components/ui/inputs/IconButton.vue";
import SlideTransition from "@src/components/ui/transitions/SlideTransition.vue";
import MessagePreview from "@src/components/views/HomeView/Chat/MessagePreview.vue";

const store = useStore();

const activeConversation = inject("activeConversation") as Ref<
  IConversation | undefined
>;

// (event) removes the reply or edit bar from top of the text message textarea
const handleRemoveReplyMessage = () => {
  if (activeConversation.value) {
    // get the active conversation index in the state store
    const activeConversationIndex = getConversationIndex(
      activeConversation.value.id,
    );

    if (
      store.conversations &&
      activeConversationIndex !== undefined &&
      activeConversationIndex !== null
    ) {
      // update the conversation in the state store
      const conv = store.conversations[activeConversationIndex];
      if (conv.editMessage) conv.editMessage = undefined;
      else conv.replyMessage = undefined;
    }
  }
};
</script>

<template>
  <SlideTransition animation="shelf-up">
    <div
      v-if="activeConversation?.editMessage || activeConversation?.replyMessage"
      class="absolute bottom-0 w-full px-5 py-2 bg-canvas border-t border-hairline flex items-center justify-between transition-colors duration-200"
    >
      <!--selected message overview-->
      <p v-if="activeConversation?.editMessage" class="body-3 text-muted">
        Editing message
      </p>
      <MessagePreview v-else :message="activeConversation!.replyMessage!" />

      <!--close selected Message-->
      <IconButton
        class="ic-btn-ghost-primary w-7 h-7"
        :title="
          activeConversation?.editMessage ? 'cancel edit' : 'remove reply'
        "
        :aria-label="
          activeConversation?.editMessage ? 'cancel edit' : 'remove reply'
        "
        @click="handleRemoveReplyMessage"
      >
        <XCircleIcon class="w-5 h-5" />
      </IconButton>
    </div>
  </SlideTransition>
</template>
