import { NextResponse } from "next/server";
import { isCompanyConversationParticipant, markCompanyConversationRead } from "../../../../lib/serverCompanyChatsStore";
import { isListingConversationParticipant, markListingConversationRead } from "../../../../lib/serverListingChatsStore";
import { denyIfMutationOriginForbidden } from "../../../../lib/serverCsrf";
import { getUserIdFromSessionCookie } from "../../../../lib/serverSession";
import { moderationBlockedForbidden } from "../../../../lib/serverUserModerationBlock";

import { denyIfPublicChatDisabledForCaller } from "../../../../lib/platformChatGate";
export const runtime = "nodejs";

export async function POST(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  const chatDisabled = await denyIfPublicChatDisabledForCaller();
  if (chatDisabled) return chatDisabled;
  const csrf = denyIfMutationOriginForbidden(req);
  if (csrf) return csrf;

  const uid = ((await getUserIdFromSessionCookie()) ?? "").trim();
  if (!uid) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  const modForbidden = await moderationBlockedForbidden(uid);
  if (modForbidden) return modForbidden;

  const { chatId: raw } = await ctx.params;
  const chatId = decodeURIComponent((raw ?? "").trim());
  if (chatId.startsWith("company:")) {
    if (!chatId || !isCompanyConversationParticipant(uid, chatId)) {
      return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
    }
    const n = await markCompanyConversationRead(chatId, uid);
    return NextResponse.json({ ok: true, marked: n });
  }
  if (!chatId || !isListingConversationParticipant(uid, chatId)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  const n = await markListingConversationRead(chatId, uid);
  return NextResponse.json({ ok: true, marked: n });
}
