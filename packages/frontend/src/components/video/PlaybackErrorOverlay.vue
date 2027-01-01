<script setup lang="ts">
import { ref } from "vue";
import { Check, Copy, RotateCcw } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { useToast } from "@/composables/useToast";

/**
 * Fatal playback error overlay.
 *
 * The important part is the report: the whole point is that a user can copy one
 * block and hand an AI agent every piece of context — build commit included.
 * The text is the same block that `console.error` received and that
 * `window.__yutooobPlaybackError` holds.
 */
const props = defineProps<{
  message: string;
  report: string | null;
  /** YouTube's bot check on this server: the player works, so no bug report is wanted. */
  blockedByYouTube?: boolean;
}>();

const emit = defineEmits<{ retry: [] }>();

const copied = ref(false);
const toast = useToast();

async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Permission denied or an insecure context: fall back to execCommand.
  }

  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

async function copyReport(): Promise<void> {
  if (!props.report) return;

  if (!(await writeClipboard(props.report))) {
    toast.show("Could not copy the playback report", "error");
    return;
  }

  copied.value = true;
  window.setTimeout(() => {
    copied.value = false;
  }, 2_500);
}
</script>

<template>
  <div
    class="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/85 p-4 text-center text-sm"
    data-testid="player-error-overlay"
  >
    <template v-if="blockedByYouTube">
      <p class="text-base font-medium text-white" data-testid="player-blocked-title">
        YouTube is blocking this server
      </p>
      <p class="max-w-xl text-white/80">{{ message }}</p>
      <p class="max-w-xl text-xs text-white/70">
        YouTube currently sends no video to this server's network. The block is on YouTube's side
        and usually lifts after a while; the player itself needs no fix.
      </p>
    </template>
    <template v-else>
      <p class="text-destructive">{{ message }}</p>
      <p class="max-w-xl text-xs text-white/70">
        Copy the report below and paste it into a bug report or an AI coding agent. It includes the
        build commit, the Shaka error and the player state, with tokens redacted.
      </p>
    </template>

    <div class="flex flex-wrap justify-center gap-2">
      <Button size="sm" data-testid="retry-playback" @click="emit('retry')">
        <RotateCcw :size="14" />
        Try again
      </Button>

      <Button
        variant="secondary"
        size="sm"
        data-testid="copy-playback-error"
        :disabled="!report"
        @click="copyReport"
      >
        <Check v-if="copied" :size="14" />
        <Copy v-else :size="14" />
        <span aria-live="polite">{{ copied ? "Copied!" : "Copy error details" }}</span>
      </Button>
    </div>

    <details class="w-full max-w-2xl text-left max-sm:hidden" data-testid="playback-error-details">
      <summary class="cursor-pointer text-xs text-white/70">Show playback report</summary>
      <pre
        class="mt-2 max-h-48 overflow-auto rounded bg-black/60 p-2 text-[10px] leading-tight whitespace-pre-wrap break-words text-white/80"
        data-testid="playback-error-report"
        >{{ report }}</pre>
    </details>

    <p class="text-[10px] text-white/50 max-sm:hidden">
      Also available in devtools as <code>copy(window.__yutooobPlaybackError)</code>.
    </p>
  </div>
</template>
