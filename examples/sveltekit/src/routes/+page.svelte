<script lang="ts">
  import ProfilePhoto from "#lib/profile-photo.svelte"
  import SupportRequest from "#lib/support-request.svelte"

  import type { PageProps } from "./$types.js"

  let { data, form }: PageProps = $props()

  let hydrated = $state(false)

  $effect(() => {
    hydrated = true
  })
</script>

<main data-hydrated={hydrated} class="mx-auto max-w-xl space-y-6 px-4 py-12">
  <header>
    <h1 class="text-2xl font-semibold">Account</h1>
    <p class="text-sm text-gray-500">
      {data.user === null ? "Signed out" : `Signed in as ${data.user.id}`}
    </p>
  </header>
  <ProfilePhoto saved={data.avatar} />
  <SupportRequest {form} />
</main>
