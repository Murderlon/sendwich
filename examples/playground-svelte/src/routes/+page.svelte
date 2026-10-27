<script lang="ts">
  import Attachments from "#lib/attachments.svelte"

  let { data } = $props()

  let shown = $state(true)
</script>

<h1>puppy playground</h1>
<label><input type="checkbox" bind:checked={shown} /> Show the uploader</label>
{#if shown}
  <Attachments ticketId="T-1" config={data.config} />
{/if}
<p><a href="/two">Two uploaders</a></p>
