<script setup lang="ts">
import { ref } from 'vue';
import { RouterLink } from 'vue-router';
import { authClient } from '../lib/auth';

const email = ref('');
const submitting = ref(false);
const sent = ref(false);
const error = ref<string | null>(null);

async function submit() {
  if (submitting.value) return;
  submitting.value = true;
  error.value = null;
  try {
    const res = await authClient.requestPasswordReset({ email: email.value.trim() });
    if (res.error) {
      error.value = res.error.message ?? 'request failed';
      return;
    }
    sent.value = true;
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'request failed';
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
      <h1 class="text-xl font-semibold tracking-tight">💰 RevBudget — forgot password</h1>
      <!-- The same whether or not the account exists. -->
      <p v-if="sent" role="status" class="text-sm text-zinc-400">
        If there's an account with that email, a link to choose a new password is on its way. It
        works for 1 hour. Nothing after a few minutes? Check your spam folder.
      </p>
      <template v-else>
        <p class="text-sm text-zinc-400">
          Enter your account's email and we'll send you a link to choose a new password.
        </p>
        <label class="block space-y-1">
          <span class="text-sm text-zinc-400">Email</span>
          <input
            v-model="email"
            type="email"
            autocomplete="email"
            required
            autofocus
            class="w-full px-3 py-2 rounded-md bg-zinc-900 border border-zinc-800 focus:border-zinc-600 focus:outline-none"
          />
        </label>
        <p v-if="error" role="alert" class="text-sm text-red-400">{{ error }}</p>
        <button
          type="submit"
          :disabled="submitting"
          class="w-full px-3 py-2 rounded-md bg-zinc-100 text-zinc-900 font-medium hover:bg-zinc-50 disabled:opacity-50"
        >
          {{ submitting ? 'Sending…' : 'Send link' }}
        </button>
      </template>
      <RouterLink to="/login" class="block text-center text-sm text-zinc-400 hover:text-zinc-100">
        Back to sign in
      </RouterLink>
    </form>
  </div>
</template>
