import { routeConfig } from "puppy/server";

import { AvatarField } from "../components/avatar-field";
import { TicketAttachments } from "../components/ticket-attachments";
import { Toggle } from "../components/toggle";
import { saved } from "../server/saved";
import { uploadRouter } from "../server/uploads";
import { saveProfile } from "./actions";

export const dynamic = "force-dynamic";

const Page = () => (
  <main>
    <h1>puppy playground</h1>

    <section aria-labelledby="avatar-title">
      <h2 id="avatar-title">Avatar</h2>
      <form action={saveProfile}>
        <AvatarField config={routeConfig(uploadRouter).avatar} />
      </form>
      {saved.avatar.url === "" ? null : (
        <p id="saved-avatar">
          Saved avatar:{" "}
          <img src={saved.avatar.url} alt="Saved avatar" width={64} />
        </p>
      )}
    </section>

    <section aria-labelledby="attachments-title">
      <h2 id="attachments-title">Attachments</h2>
      <Toggle label="attachments">
        <TicketAttachments ticketId="ticket-1" />
      </Toggle>
      <ul id="saved-attachments">
        {saved.attachments.map(({ key, size, ticketId }) => (
          <li key={key}>
            Saved {key} ({size} bytes) on {ticketId}
          </li>
        ))}
      </ul>
    </section>
  </main>
);

export default Page;
