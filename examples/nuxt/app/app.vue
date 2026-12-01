<script setup lang="ts">
const user = useState("user", () => useRequestEvent()?.context.user ?? null);

const hydrated = ref(false);

onMounted(() => {
  hydrated.value = true;
});
</script>

<template>
  <main :data-hydrated="hydrated" class="mx-auto max-w-xl space-y-6 px-4 py-12">
    <header>
      <h1 class="text-2xl font-semibold">Account</h1>
      <p class="text-sm text-gray-500">
        {{ user === null ? "Signed out" : `Signed in as ${user.id}` }}
      </p>
    </header>
    <ProfilePhoto />
    <SupportRequest />
  </main>
</template>
