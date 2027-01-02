<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { authClient } from '../lib/auth';

type AdminUser = {
  id: string;
  email: string;
  name: string;
  username?: string | null;
  role?: string | null;
  banned?: boolean | null;
  createdAt: string | Date;
};

const session = authClient.useSession();
const selfId = computed(() => session.value.data?.user.id);

const users = ref<AdminUser[]>([]);
const loading = ref(false);
const listError = ref<string | null>(null);

const newEmail = ref('');
const newUsername = ref('');
const newPassword = ref('');
const newName = ref('');
const newRole = ref<'user' | 'admin'>('user');
const submitting = ref(false);
const formError = ref<string | null>(null);

async function refresh() {
  loading.value = true;
  listError.value = null;
  try {
    const res = await authClient.admin.listUsers({ query: { limit: 100 } });
    if (res.error) {
      listError.value = res.error.message ?? 'failed to list users';
      return;
    }
    users.value = (res.data?.users ?? []) as AdminUser[];
  } catch (err) {
    listError.value = err instanceof Error ? err.message : 'failed to list users';
  } finally {
    loading.value = false;
  }
}

async function add() {
  if (submitting.value) return;
  submitting.value = true;
  formError.value = null;
  const username = newUsername.value.trim();
  try {
    const res = await authClient.admin.createUser({
      email: newEmail.value.trim(),
      password: newPassword.value,
      name: newName.value.trim() || newEmail.value.split('@')[0] || newEmail.value,
      role: newRole.value,
      // Left out when blank: better-auth would store '', which only one user can have.
      data: username ? { username } : undefined,
    });
    if (res.error) {
      formError.value = res.error.message ?? 'create failed';
      return;
    }
    newEmail.value = '';
    newUsername.value = '';
    newPassword.value = '';
    newName.value = '';
    newRole.value = 'user';
    await refresh();
  } catch (err) {
    formError.value = err instanceof Error ? err.message : 'create failed';
  } finally {
    submitting.value = false;
  }
}

async function editUsername(u: AdminUser) {
  const input = prompt(
    `Username for ${u.email} (3 to 30 letters, digits, "_" or "."):`,
    u.username ?? '',
  );
  const username = input?.trim().toLowerCase();
  // better-auth would store a blank one as '' and reject an unchanged one as taken.
  if (!username || username === u.username) return;
  listError.value = null;
  try {
    const res = await authClient.admin.updateUser({ userId: u.id, data: { username } });
    if (res.error) {
      // No message when it's the signed-in admin's own username: better-auth's
      // duplicate check misses that case and the unique index refuses it.
      listError.value = res.error.message ?? 'username not changed: it may already be taken';
      return;
    }
    await refresh();
  } catch (err) {
    listError.value = err instanceof Error ? err.message : 'username not changed';
  }
}

async function remove(id: string, email: string) {
  if (!confirm(`Remove user ${email}?`)) return;
  listError.value = null;
  try {
    const res = await authClient.admin.removeUser({ userId: id });
    if (res.error) {
      listError.value = res.error.message ?? 'remove failed';
      return;
    }
    await refresh();
  } catch (err) {
    listError.value = err instanceof Error ? err.message : 'remove failed';
  }
}

onMounted(refresh);
</script>

<template>
  <div class="space-y-8">
    <header class="space-y-1">
      <h1 class="text-2xl font-semibold tracking-tight">Users</h1>
      <p class="text-sm text-zinc-400">Invite collaborators by creating an account for them.</p>
    </header>

    <section class="space-y-3 p-4 rounded-xl border border-zinc-800 bg-zinc-950">
      <h2 class="text-sm font-medium text-zinc-200">Add user</h2>
      <form class="grid gap-3 md:grid-cols-6 md:items-end" @submit.prevent="add">
        <label class="md:col-span-2 space-y-1">
          <span class="text-xs text-zinc-400">Email</span>
          <input
            v-model="newEmail"
            type="email"
            required
            class="w-full px-3 py-2 rounded-md bg-zinc-900 border border-zinc-800 focus:border-zinc-600 focus:outline-none"
          />
        </label>
        <label class="space-y-1">
          <span class="text-xs text-zinc-400">Username (optional)</span>
          <input
            v-model="newUsername"
            type="text"
            autocapitalize="none"
            spellcheck="false"
            pattern="[A-Za-z0-9_.]{3,30}"
            title="3 to 30 letters, digits, _ or ."
            class="w-full px-3 py-2 rounded-md bg-zinc-900 border border-zinc-800 focus:border-zinc-600 focus:outline-none"
          />
        </label>
        <label class="space-y-1">
          <span class="text-xs text-zinc-400">Password</span>
          <input
            v-model="newPassword"
            type="password"
            required
            minlength="12"
            class="w-full px-3 py-2 rounded-md bg-zinc-900 border border-zinc-800 focus:border-zinc-600 focus:outline-none"
          />
        </label>
        <label class="space-y-1">
          <span class="text-xs text-zinc-400">Name</span>
          <input
            v-model="newName"
            type="text"
            class="w-full px-3 py-2 rounded-md bg-zinc-900 border border-zinc-800 focus:border-zinc-600 focus:outline-none"
          />
        </label>
        <label class="space-y-1">
          <span class="text-xs text-zinc-400">Role</span>
          <select
            v-model="newRole"
            class="w-full px-3 py-2 rounded-md bg-zinc-900 border border-zinc-800 focus:border-zinc-600 focus:outline-none"
          >
            <option value="user">user</option>
            <option value="admin">admin</option>
          </select>
        </label>
        <p v-if="formError" class="md:col-span-6 text-sm text-red-400">{{ formError }}</p>
        <button
          type="submit"
          :disabled="submitting"
          class="md:col-span-6 px-3 py-2 rounded-md bg-zinc-100 text-zinc-900 font-medium hover:bg-zinc-50 disabled:opacity-50"
        >
          {{ submitting ? 'Adding…' : 'Add user' }}
        </button>
      </form>
    </section>

    <section class="space-y-3">
      <h2 class="text-sm font-medium text-zinc-200">Existing users</h2>
      <p v-if="listError" class="text-sm text-red-400">{{ listError }}</p>
      <p v-if="loading" class="text-sm text-zinc-400">Loading…</p>
      <div v-else class="rounded-xl border border-zinc-800 overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-zinc-900 text-zinc-400">
            <tr>
              <th class="text-left px-3 py-2">Email</th>
              <th class="text-left px-3 py-2">Username</th>
              <th class="text-left px-3 py-2">Name</th>
              <th class="text-left px-3 py-2">Role</th>
              <th class="text-right px-3 py-2"></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="u in users" :key="u.id" class="border-t border-zinc-800">
              <td class="px-3 py-2">{{ u.email }}</td>
              <td class="px-3 py-2 text-zinc-400">{{ u.username ?? '—' }}</td>
              <td class="px-3 py-2 text-zinc-400">{{ u.name }}</td>
              <td class="px-3 py-2 text-zinc-400">{{ u.role ?? 'user' }}</td>
              <td class="px-3 py-2 text-right whitespace-nowrap">
                <button
                  class="text-xs text-zinc-400 hover:text-zinc-100"
                  @click="editUsername(u)"
                >
                  {{ u.username ? 'Change username' : 'Set username' }}
                </button>
                <button
                  v-if="u.id !== selfId"
                  class="ml-3 text-xs text-red-400 hover:text-red-300"
                  @click="remove(u.id, u.email)"
                >
                  Remove
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>
