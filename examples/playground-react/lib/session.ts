import { cookies } from "next/headers";

export interface User {
  readonly id: string;
}

// @effect-diagnostics-next-line asyncFunction:off -- Next reads cookies through an async function
export const currentUser = async (): Promise<User | null> => {
  const jar = await cookies();

  return jar.get("signed-out")?.value === "1" ? null : { id: "demo-user" };
};
