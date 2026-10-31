<script lang="ts">
  import Attachments from "#lib/attachments.svelte"
  import Avatar from "#lib/avatar.svelte"

  let shown = $state(true)
</script>

<h1>puppy playground</h1>
<h2>Avatar</h2>
<Avatar />
<h2>Attachments</h2>
<label><input type="checkbox" bind:checked={shown} /> Show the uploader</label>
{#if shown}
  <Attachments ticketId="T-1" />
{/if}
<p><a href="/two">Two uploaders</a></p>
