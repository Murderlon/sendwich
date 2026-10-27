<script setup lang="ts">
const { data: config } = await useFetch("/api/config");

const ticketId = ref("T-1");

const shown = ref(true);

const hydrated = ref(false);

onMounted(() => {
  hydrated.value = true;
});
</script>

<template>
  <main :data-hydrated="hydrated">
    <h1>puppy playground</h1>

    <section aria-labelledby="attachments-title">
      <h2 id="attachments-title">Attachments</h2>
      <label>
        Ticket
        <input v-model="ticketId" name="ticket" />
      </label>
      <button type="button" @click="shown = !shown">
        {{ shown ? "Unmount attachments" : "Mount attachments" }}
      </button>
      <TicketAttachments
        v-if="shown"
        :ticket-id="ticketId"
        :config="config?.attachments"
      />
    </section>

    <section aria-labelledby="avatar-title">
      <h2 id="avatar-title">Avatar</h2>
      <AvatarField :config="config?.avatar" />
    </section>
  </main>
</template>

<style>
body {
  font-family: system-ui, sans-serif;
  margin: 2rem;
}

.drop {
  border: 2px dashed #888;
  border-radius: 8px;
  padding: 1.5rem;
  margin: 0.5rem 0;
}

.drop[data-state="dragging"] {
  border-color: #2563eb;
  background: #eff6ff;
}

.drop[data-state="disabled"] {
  opacity: 0.5;
}

#avatar-drop img {
  height: 8rem;
  object-fit: cover;
  width: 8rem;
}

li[data-state] {
  padding: 0.25rem 0.5rem;
  margin: 0.25rem 0;
  border-left: 4px solid #aaa;
}

li[data-state="uploading"],
li[data-state="queued"] {
  border-color: #2563eb;
}

li[data-state="complete"] {
  border-color: #16a34a;
  background: #f0fdf4;
}

li[data-state="failed"] {
  border-color: #dc2626;
  background: #fef2f2;
}

li[data-state="canceled"] {
  border-color: #6b7280;
  text-decoration: line-through;
}

[role="alert"] {
  color: #b91c1c;
}
</style>
