import { getSession } from "../lib/auth.server";
import type { AppEnv } from "../lib/env";
import { envContext } from "../lib/env-context";
import { handleMeetingSplat } from "../lib/meeting.server";
import type { Route } from "./+types/api.conversations.$id.meeting.$";

async function handle({ request, params, context }: Route.LoaderArgs | Route.ActionArgs) {
  const env = context.get(envContext) as AppEnv;
  const session = await getSession(env, request);
  const user = session?.user as
    | {
        id: string;
        username?: string;
        name?: string;
        image?: string | null;
      }
    | undefined;
  return handleMeetingSplat(
    request,
    env,
    String(params.id ?? ""),
    user
      ? {
          id: String(user.id),
          username: user.username,
          name: user.name,
          image: user.image ?? null,
        }
      : null,
    String(params["*"] ?? ""),
  );
}

export function loader(args: Route.LoaderArgs) {
  return handle(args);
}

export function action(args: Route.ActionArgs) {
  return handle(args);
}
