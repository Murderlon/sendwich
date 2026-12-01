import { ProfilePhoto } from "../components/profile-photo";
import { SupportRequest } from "../components/support-request";
import { savedAvatar } from "../lib/avatar-uploads";
import { currentUser } from "../lib/session";

const Page = async () => {
  const user = await currentUser();

  return (
    <main className="mx-auto max-w-xl space-y-6 px-4 py-12">
      <header>
        <h1 className="text-2xl font-semibold">Account</h1>
        <p className="text-sm text-gray-500">
          {user === null ? "Signed out" : `Signed in as ${user.id}`}
        </p>
      </header>
      <ProfilePhoto saved={await savedAvatar(user)} />
      <SupportRequest />
    </main>
  );
};

export default Page;
