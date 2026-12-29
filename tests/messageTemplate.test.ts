import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// Nothing may sit between the text paragraph's v-if and <Recording v-else-if>:
// an element with its own v-if there steals the v-else-if, and every text
// message also renders as a voice recording.
test("classic message row keeps Recording paired with the text paragraph", () => {
  const sfc = readFileSync(
    "src/components/views/HomeView/Chat/ChatMiddle/Message/Message.vue",
    "utf8",
  );
  expect(sfc).toMatch(
    /><\/p>\s*(<!--[^>]*-->\s*)*<Recording\s+v-else-if="props\.message\.content"/,
  );
});
