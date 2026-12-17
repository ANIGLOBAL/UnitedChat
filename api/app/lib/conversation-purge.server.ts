import type { AppEnv } from "./env";

type PurgeRoomStub = {
  purge(conversationId: string): Promise<{
    ok: boolean;
    alreadyPurged?: boolean;
    error?: string;
  }>;
};

const MAX_PURGE_ATTEMPTS = 3;

export async function purgeConversationRoom(
  env: AppEnv,
  conversationId: string,
): Promise<void> {
  const stub = env.CONVERSATION_ROOM.get(
    env.CONVERSATION_ROOM.idFromName(conversationId),
  ) as unknown as PurgeRoomStub;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < MAX_PURGE_ATTEMPTS; attempt += 1) {
    try {
      const result = await stub.purge(conversationId);
      if (result.ok) return;
      lastError = new Error(result.error ?? "Không xoá được dữ liệu phòng.");
    } catch (error) {
      lastError = error;
    }
    if (attempt < MAX_PURGE_ATTEMPTS - 1) {
      await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
    }
  }
  console.error("conversation_room_purge_failed", conversationId, lastError);
  throw lastError instanceof Error
    ? lastError
    : new Error("Không xoá được dữ liệu phòng.");
}
