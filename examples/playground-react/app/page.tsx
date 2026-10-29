import { AvatarField } from "../components/avatar-field";
import { TicketAttachments } from "../components/ticket-attachments";
import { Toggle } from "../components/toggle";

const Page = () => (
  <main>
    <h1>puppy playground</h1>

    <section aria-labelledby="avatar-title">
      <h2 id="avatar-title">Avatar</h2>
      <AvatarField />
    </section>

    <section aria-labelledby="attachments-title">
      <h2 id="attachments-title">Attachments</h2>
      <Toggle label="attachments">
        <TicketAttachments ticketId="ticket-1" />
      </Toggle>
    </section>
  </main>
);

export default Page;
