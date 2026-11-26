<script lang="ts">
  import Attachments from "#lib/attachments.svelte"
  import Avatar from "#lib/avatar.svelte"

  import type { PageProps } from "./$types.js"

  let { data }: PageProps = $props()

  let shown = $state(true)
</script>

<h1>sendwich playground</h1>
<h2>Avatar</h2>
<Avatar saved={data.avatar} />
<h2>Attachments</h2>
<label><input type="checkbox" bind:checked={shown} /> Show the uploader</label>
{#if shown}
  <Attachments ticketId="T-1" />
{/if}
<p><a href="/two">Two uploaders</a></p>
