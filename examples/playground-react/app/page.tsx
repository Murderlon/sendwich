import { AvatarField } from "../components/avatar-field";
import type { SavedAvatar } from "../components/avatar-field";
import { TicketAttachments } from "../components/ticket-attachments";
import { Toggle } from "../components/toggle";
import { avatars } from "../lib/avatar-uploads";
import { savedAvatar } from "../lib/saved-avatars";
import { currentUser } from "../lib/session";

const currentAvatar = async (): Promise<SavedAvatar | null> => {
  const user = await currentUser();
  const object = user === null ? null : savedAvatar(user.id);

  if (object === null) {
    return null;
  }

  const url = await avatars.url(object.key);

  return {
    id: object.key,
    meta: {},
    name: "Current avatar",
    preview: url,
    relativePath: null,
    result: { key: object.key, url },
    size: object.size,
    status: "complete",
    type: object.type,
  };
};

const Page = async () => (
  <main>
    <h1>puppy playground</h1>

    <section aria-labelledby="avatar-title">
      <h2 id="avatar-title">Avatar</h2>
      <AvatarField saved={await currentAvatar()} />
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
