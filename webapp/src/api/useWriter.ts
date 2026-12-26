import { useQuery } from "@tanstack/react-query";
import { workspacesApi } from "./client";

/** Who a comment is written by: the signed-in person, without asking. Only a session on an API token has nobody behind
 *  it, and is asked for a name (`asks`). */
export function useWriter(): { asks: boolean; name: string } {
  const me = useQuery({ queryKey: ["me"], queryFn: workspacesApi.me, staleTime: 300_000 }).data;
  const name = me && me.auth_type !== "pat" ? me.name || me.email || me.user_id || "" : "";
  return { asks: !name, name };
}
