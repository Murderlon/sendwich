import { cookies } from "next/headers";

export interface User {
  readonly id: string;
}

export const currentUser = async (): Promise<User | null> => {
  const jar = await cookies();

  return jar.get("signed-out")?.value === "1" ? null : { id: "demo-user" };
};
