import { getSession } from "../lib/auth.server";
import { deleteConversationMessage } from "../lib/conversation.server";
import type { AppEnv } from "../lib/env";
import { envContext } from "../lib/env-context";
import type { Route } from "./+types/api.conversations.$id.messages.$messageId";

async function handle({ request, params, context }: Route.ActionArgs) {
  const env = context.get(envContext) as AppEnv;
  const session = await getSession(env, request);
  if (!session) return Response.json({ error: "Đăng nhập để tiếp tục." }, { status: 401 });

  const user = session.user as {
    id: string;
    username?: string;
    name?: string;
    image?: string | null;
  };
  return deleteConversationMessage(
    request,
    env,
    String(params.id ?? ""),
    String(params.messageId ?? ""),
    {
      id: String(user.id),
      username: user.username,
      name: user.name,
      image: user.image ?? null,
    },
  );
}

export function action(args: Route.ActionArgs) {
  return handle(args);
}
