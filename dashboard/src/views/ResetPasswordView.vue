<script setup lang="ts">
import { ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { authClient } from '../lib/auth';

const router = useRouter();
const route = useRoute();
const token = ref<string | null>(null);
const password = ref('');
const confirmation = ref('');
const submitting = ref(false);
const error = ref<string | null>(null);

// The emailed link is /reset-password#token=…. Keep the token in memory and
// take it out of the address bar. Watched because opening another link in this
// tab only changes the fragment.
watch(
  () => route.hash,
  (hash) => {
    const fromLink = new URLSearchParams(hash.slice(1)).get('token');
    if (!fromLink) return;
    token.value = fromLink;
    router.replace({ hash: '' });
  },
  { immediate: true },
);

async function submit() {
  if (submitting.value || !token.value) return;
  if (password.value !== confirmation.value) {
    error.value = "The passwords don't match.";
    return;
  }
  submitting.value = true;
  error.value = null;
  try {
    const res = await authClient.resetPassword({
      newPassword: password.value,
      token: token.value,
    });
    if (!res.error) {
      await router.replace({ name: 'login', query: { reset: '1' } });
    } else if (res.error.code === 'INVALID_TOKEN' || res.error.code === 'USER_NOT_FOUND') {
      token.value = null;
    } else {
      error.value = res.error.message ?? 'reset failed';
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'reset failed';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="min-h-[80vh] flex items-center justify-center">
    <form
      class="w-full max-w-sm space-y-4 p-6 rounded-xl border border-zinc-800 bg-zinc-950"
      @submit.prevent="submit"
    >
      <h1 class="text-xl font-semibold tracking-tight">💰 RevBudget — new password</h1>
      <template v-if="token">
        <label class="block space-y-1">
          <span class="text-sm text-zinc-400">New password (at least 12 characters)</span>
          <input
            v-model="password"
            type="password"
            autocomplete="new-password"
            required
            minlength="12"
            autofocus
            class="w-full px-3 py-2 rounded-md bg-zinc-900 border border-zinc-800 focus:border-zinc-600 focus:outline-none"
          />
        </label>
        <label class="block space-y-1">
          <span class="text-sm text-zinc-400">Repeat the new password</span>
          <input
            v-model="confirmation"
            type="password"
            autocomplete="new-password"
            required
            minlength="12"
            class="w-full px-3 py-2 rounded-md bg-zinc-900 border border-zinc-800 focus:border-zinc-600 focus:outline-none"
          />
        </label>
        <p v-if="error" role="alert" class="text-sm text-red-400">{{ error }}</p>
        <p class="text-sm text-zinc-400">This signs you out on every device.</p>
        <button
          type="submit"
          :disabled="submitting"
          class="w-full px-3 py-2 rounded-md bg-zinc-100 text-zinc-900 font-medium hover:bg-zinc-50 disabled:opacity-50"
        >
          {{ submitting ? 'Saving…' : 'Change password' }}
        </button>
      </template>
      <template v-else>
        <p role="alert" class="text-sm text-red-400">
          This reset link is incomplete, has expired or was already used.
        </p>
        <RouterLink
          to="/forgot-password"
          class="block w-full px-3 py-2 rounded-md bg-zinc-100 text-zinc-900 font-medium text-center hover:bg-zinc-50"
        >
          Request a new link
        </RouterLink>
      </template>
      <RouterLink to="/login" class="block text-center text-sm text-zinc-400 hover:text-zinc-100">
        Back to sign in
      </RouterLink>
    </form>
  </div>
</template>
