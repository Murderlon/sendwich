<script lang="ts">
  import Attachments from "#lib/attachments.svelte"

  let { data } = $props()
</script>

<h1>puppy playground</h1>
<section id="first"><h2>Ticket T-1</h2><Attachments ticketId="T-1" config={data.config} /></section>
<section id="second"><h2>Ticket T-2</h2><Attachments ticketId="T-2" config={data.config} /></section>
